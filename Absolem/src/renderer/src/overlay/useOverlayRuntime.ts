import { useEffect, type MutableRefObject, type RefObject } from 'react'
import { DEFAULT_AVATAR_ACCENT } from '../../../shared/avatar'
import type { OverlayLayout } from '../../../shared/config'
import type { CaptureIndicatorPush } from '../../../shared/screen'
import type { SearchIndicatorPush } from '../../../shared/search'
import type { VoiceState } from '../../../shared/voice'
import { VOICE_REASONS } from '../../../shared/voice'
import type { AvatarHandle } from './avatar'
import { createDeviceWatcher, type DeviceWatcher } from '../audio/devices'
import { parseOverlayFlags, qaInitialState } from './overlayFlags'
import { isPageHidden } from './visibility'
import { createAudioPipeline, createAudioRuntime } from './overlayAudio'
import { setInteractive } from './overlayBridge'
import { sameOverlayLayout } from './overlayLayout'
import { createOverlayLoops } from './overlayLoops'
import { sendCaptureFrame } from './overlayCapture'

export interface AvatarColors {
  primary: string
  belly: string
  detail: string
}

export interface OverlayRuntimeOptions {
  canvasRef: RefObject<HTMLCanvasElement | null>
  layoutRef: MutableRefObject<OverlayLayout>
  voiceToggleRef: MutableRefObject<() => void>
  setLayout: (layout: OverlayLayout) => void
  setDebugLine: (line: string | null) => void
  setFallback: (value: boolean) => void
  setAvatarColors: (colors: AvatarColors) => void
  setThemePresetId: (presetId: string) => void
  setVoiceState: (state: VoiceState) => void
  setCaptureIndicator: (push: CaptureIndicatorPush | null) => void
  setSearchIndicator: (push: SearchIndicatorPush | null) => void
  setConfigured: (value: boolean | null) => void
  setTranscript: (text: string | null) => void
}

/**
 * Efeito de montagem do overlay: motor (Three.js), status/tema/layout, voz e
 * captura. É um efeito único de propósito — os refs e a ordem das assinaturas
 * (status → tema → avatar → pushes) são o contrato com o main.
 */
export function useOverlayRuntime(options: OverlayRuntimeOptions): void {
  const {
    canvasRef,
    layoutRef,
    voiceToggleRef,
    setLayout,
    setDebugLine,
    setFallback,
    setAvatarColors,
    setThemePresetId,
    setVoiceState,
    setCaptureIndicator,
    setSearchIndicator,
    setConfigured,
    setTranscript
  } = options

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return

    const flags = parseOverlayFlags(window.location.hash, { enabled: import.meta.env.DEV })
    let disposed = false
    let handle: AvatarHandle | null = null
    let unsubscribeStatus: (() => void) | null = null
    let unsubscribeApply: (() => void) | null = null
    let unsubscribeTheme: (() => void) | null = null
    let motionMedia: MediaQueryList | null = null
    let visible = true
    let pageVisible = !isPageHidden(typeof document === 'undefined' ? undefined : document)
    let themeReducedMotion = false
    // HUD de QA: preenchidos depois que o tema/status chegam; o loop lê sempre
    // o valor vigente.
    let debugLook = 'storybook'
    let debugScale = 1

    const applyLayout = (next: OverlayLayout): void => {
      if (disposed) return
      // `overlay:status-changed` chega a cada show/hide com o mesmo layout; sem
      // esta comparação o React re-renderiza a casca (e o balão) à toa.
      if (sameOverlayLayout(layoutRef.current, next)) return
      layoutRef.current = next
      setLayout(next)
    }

    // Voz (task 06): captura PCM, reprodução e VAD vivem no renderer; o main
    // é o dono do estado. Estas variáveis são recriadas a cada mount.
    const audio = createAudioRuntime()
    let unsubscribeVoiceState: (() => void) | null = null
    let unsubscribeVoiceAudio: (() => void) | null = null
    let unsubscribeVoiceTranscript: (() => void) | null = null
    let unsubscribeCaptureRequest: (() => void) | null = null
    let unsubscribeCaptureIndicator: (() => void) | null = null
    let unsubscribeSearchIndicator: (() => void) | null = null
    let currentVoiceState: VoiceState = 'off'
    let inputDeviceId: string | null = null
    let outputDeviceId: string | null = null
    let outputVolume = 1
    let bargeInEnabled = true
    let deviceWatcher: DeviceWatcher | null = null

    const pipeline = createAudioPipeline(audio, {
      isDisposed: () => disposed,
      getInputDeviceId: () => inputDeviceId,
      getOutputDeviceId: () => outputDeviceId,
      getOutputVolume: () => outputVolume,
      getBargeInEnabled: () => bargeInEnabled,
      getVoiceState: () => currentVoiceState,
      sendAudioChunk: (chunk) => window.absolem.voice.sendAudioChunk(chunk),
      sendBargeIn: () => window.absolem.voice.sendBargeIn(),
      sendSilence: () => window.absolem.voice.sendSilence(),
      stopVoice: () => {
        void window.absolem.voice.stop()
      }
    })

    const loops = createOverlayLoops({
      isVisible: () => visible && pageVisible,
      getAvatar: () => handle,
      getVoiceState: () => currentVoiceState,
      getPlaybackLevel: () => audio.playback?.getLastLevel() ?? 0,
      getMicLevel: () => audio.lastMicLevel,
      decayMicLevel: () => {
        audio.lastMicLevel *= 0.82
      },
      getLayout: () => layoutRef.current,
      getDebugLook: () => debugLook,
      getDebugScale: () => debugScale,
      setDebugLine: (line) => setDebugLine(line)
    })

    const onVisibilityChange = (): void => {
      pageVisible = !isPageHidden(document)
      loops.sync()
    }
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibilityChange)
    }

    const applyVoiceState = (change: { state: VoiceState; reason?: string }): void => {
      currentVoiceState = change.state
      setVoiceState(change.state)
      if (
        change.state === 'listening' &&
        (change.reason === VOICE_REASONS.interrupted || change.reason === VOICE_REASONS.bargeIn)
      ) {
        // Interrupção pedida pelo main (botão "interromper") ou barge-in:
        // corta o áudio já agendado no renderer. O fim natural do turno não
        // flusha, para não cortar a cauda da resposta.
        audio.playback?.flush()
      }
      const wantsLevel =
        change.state === 'listening' ||
        change.state === 'speaking' ||
        change.state === 'connecting' ||
        change.state === 'thinking'
      loops.setLevelEnabled(wantsLevel)
      if (change.state === 'listening' || change.state === 'speaking') {
        void pipeline.startCapture()
      } else if (change.state === 'connecting' || change.state === 'thinking') {
        // Sem captura: só o nível/HUD acompanham o estado.
      } else {
        pipeline.reset()
        handle?.setLevel(0)
      }
    }

    const onAvatarActivate = (): void => {
      setInteractive(true)
      void (async () => {
        await pipeline.ensurePlayback()
        await window.absolem.voice.toggle()
      })()
    }
    voiceToggleRef.current = onAvatarActivate

    const onMotionChange = (): void => {
      handle?.setReducedMotion(motionMedia?.matches === true || themeReducedMotion)
    }

    void (async () => {
      try {
        // Status e chunk do motor são independentes: uma falha de status não
        // impede o avatar de montar (e vice-versa).
        const statusPromise = window.absolem.overlayStatus().catch(() => null)
        const avatarStatusPromise = window.absolem.avatar.getStatus().catch(() => null)
        const themePromise = window.absolem.themeGet().catch(() => null)
        const voiceStatusPromise = window.absolem.voice.status().catch(() => null)
        const captureStatusPromise = window.absolem.capture.status().catch(() => null)
        const geminiStatusPromise = window.absolem.gemini.status().catch(() => null)

        // Captura (task 07): o main pede um frame e o overlay responde. O
        // indicador de olho aparece enquanto a captura está em curso.
        unsubscribeCaptureRequest = window.absolem.capture.onRequest((push) => {
          if (!disposed) void sendCaptureFrame(push)
        })
        unsubscribeCaptureIndicator = window.absolem.capture.onIndicator((push) => {
          if (!disposed) setCaptureIndicator(push.active ? push : null)
        })
        // Indicador discreto de pesquisa/abertura de página (task 10, T7).
        unsubscribeSearchIndicator = window.absolem.search.onIndicator((push) => {
          if (!disposed) setSearchIndicator(push.active ? push : null)
        })

        const module = await import('./avatar')
        const [status, avatarStatus, themeResult, voiceStatusResult, captureStatus, geminiStatus] =
          await Promise.all([
            statusPromise,
            avatarStatusPromise,
            themePromise,
            voiceStatusPromise,
            captureStatusPromise,
            geminiStatusPromise
          ])
        if (disposed) return

        if (geminiStatus?.ok) setConfigured(geminiStatus.status.configured)

        if (captureStatus?.ok && captureStatus.status.active) {
          setCaptureIndicator({
            active: true,
            ...(captureStatus.status.kind ? { kind: captureStatus.status.kind } : {})
          })
        }

        if (voiceStatusResult?.ok) {
          inputDeviceId = voiceStatusResult.status.inputDeviceId
          outputDeviceId = voiceStatusResult.status.outputDeviceId
          outputVolume = Math.min(1, Math.max(0, voiceStatusResult.status.outputVolume))
          bargeInEnabled = voiceStatusResult.status.bargeIn !== false
        }

        // Hot-swap: se o dispositivo escolhido sumir, o main encerra a sessão
        // e a preferência volta ao default. Nunca troca no meio de uma fala.
        if (typeof navigator !== 'undefined' && navigator.mediaDevices) {
          deviceWatcher = createDeviceWatcher({
            mediaDevices: navigator.mediaDevices,
            getSelection: () => ({ inputDeviceId, outputDeviceId }),
            onSelectionLost: (kind) => {
              if (kind === 'input') {
                inputDeviceId = null
                void window.absolem.voice.setDevice({ inputDeviceId: null })
              } else {
                outputDeviceId = null
                void window.absolem.voice.setDevice({ outputDeviceId: null })
              }
            },
            onError: (err) => console.warn('devices: falha ao atualizar a lista', err)
          })
          void deviceWatcher.refresh()
        }
        if (status?.ok) {
          visible = status.status.visible
          applyLayout(status.status.layout)
        }
        const systemReducedMotion =
          typeof window.matchMedia === 'function' &&
          window.matchMedia('(prefers-reduced-motion: reduce)').matches
        const theme = themeResult?.ok ? themeResult.theme : null
        themeReducedMotion = theme?.reducedMotion === true
        if (theme) {
          setThemePresetId(theme.presetId)
          setAvatarColors({
            primary: theme.primaryColor,
            belly: theme.bellyColor,
            detail: theme.detailColor
          })
        }
        const reducedMotion = systemReducedMotion || themeReducedMotion
        // HUD de QA (task 22, T5): só leitura, nunca altera comportamento.
        debugLook = flags.look ?? theme?.look ?? 'storybook'
        debugScale = theme?.scale ?? 1

        handle = module.mountAvatar(canvas, {
          theme: { accent: DEFAULT_AVATAR_ACCENT },
          ...(theme ? { themeConfig: theme } : {}),
          visible,
          reducedMotion,
          debug: flags.debug,
          slow: flags.slow,
          ...(flags.look ? { look: flags.look } : {}),
          // T4: o SVG de fallback é montado pelo React; a classe continua
          // sendo adicionada pelo `mountAvatar` (contrato da task 03).
          onFallback: () => {
            if (!disposed) setFallback(true)
          }
        })
        // Métrica de fps exposta ao diagnóstico do main (task 11, T8).
        ;(window as unknown as { __absolemAvatarMetrics?: () => unknown }).__absolemAvatarMetrics =
          () => (handle ? handle.getMetrics() : null)

        if (typeof window.matchMedia === 'function') {
          motionMedia = window.matchMedia('(prefers-reduced-motion: reduce)')
          motionMedia.addEventListener('change', onMotionChange)
        }

        // Push `theme:changed`: aplicar a quente, sem remontar a cena.
        unsubscribeTheme = window.absolem.onThemeChanged((next) => {
          themeReducedMotion = next.reducedMotion
          document.documentElement.dataset.themeReceivedAt = String(Date.now())
          setThemePresetId(next.presetId)
          setAvatarColors({
            primary: next.primaryColor,
            belly: next.bellyColor,
            detail: next.detailColor
          })
          handle?.applyTheme(next)
          debugLook = next.look
          debugScale = next.scale
          if (motionMedia) {
            handle?.setReducedMotion(motionMedia.matches || next.reducedMotion)
          }
        })

        unsubscribeStatus = window.absolem.onOverlayStatusChanged((next) => {
          visible = next.visible
          handle?.setVisible(visible)
          // O main empurra o layout novo depois de `overlay:set-layout`; a área
          // do avatar acompanha sem remontar a cena.
          applyLayout(next.layout)
          loops.sync()
        })

        // Push do main (`avatar:apply`) mantém estado e nível sincronizados.
        unsubscribeApply = window.absolem.avatar.onApply((payload) => {
          if (payload.state) handle?.setState(payload.state)
          if (typeof payload.level === 'number') handle?.setLevel(payload.level)
        })

        // Voz: o main manda o estado; o renderer só reflete e alimenta o
        // áudio local (captura, reprodução e VAD).
        unsubscribeVoiceState = window.absolem.voice.onState((change) => {
          if (!disposed) applyVoiceState(change)
        })
        unsubscribeVoiceAudio = window.absolem.voice.onAudio((push) => {
          if (disposed) return
          if (!audio.playback) {
            void pipeline.ensurePlayback().then(() => {
              audio.playback?.enqueue(push.data, push.sampleRate)
            })
            return
          }
          audio.playback.enqueue(push.data, push.sampleRate)
        })
        // Transcrição curta perto do avatar (task 11); a UI não duplica estado.
        unsubscribeVoiceTranscript = window.absolem.voice.onTranscript((push) => {
          if (disposed) return
          if (push.role === 'user' && push.text.trim()) setTranscript(push.text)
        })

        // Hidratação no mount: cobre o caso de o overlay abrir depois que a
        // task 06 já mudou o estado.
        if (voiceStatusResult?.ok) {
          applyVoiceState({
            state: voiceStatusResult.status.state,
            ...(voiceStatusResult.status.reason ? { reason: voiceStatusResult.status.reason } : {})
          })
        }
        if (avatarStatus?.ok) {
          handle.setState(avatarStatus.state)
          handle.setLevel(avatarStatus.level)
        }

        if (flags.fakeVoice) {
          // Driver de demonstração: sem a task 06, gera amplitude suave para a
          // boca. `speaking` só é forçado se nenhum estado real chegou.
          if (!avatarStatus?.ok || avatarStatus.state === 'idle') handle.setState('speaking')
          loops.setFakeEnabled(true)
        }

        // QA visual (task 22, T5): `?state=` muda só o avatar, nunca a voz.
        const qaState = qaInitialState(flags)
        if (qaState) handle.setState(qaState)

        if (flags.debug) {
          loops.setHudEnabled(true)
        }
      } catch (err) {
        // Falha de carregamento do chunk nunca deixa a área preta/sem conteúdo.
        console.warn('avatar: fallback', err)
        canvas.parentElement?.classList.add('overlay-avatar--fallback')
        if (!disposed) setFallback(true)
      }
    })()

    return () => {
      disposed = true
      loops.stop()
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibilityChange)
      }
      deviceWatcher?.stop()
      pipeline.dispose()
      motionMedia?.removeEventListener('change', onMotionChange)
      unsubscribeStatus?.()
      unsubscribeApply?.()
      unsubscribeTheme?.()
      unsubscribeVoiceState?.()
      unsubscribeVoiceAudio?.()
      unsubscribeVoiceTranscript?.()
      unsubscribeCaptureRequest?.()
      unsubscribeCaptureIndicator?.()
      unsubscribeSearchIndicator?.()
      handle?.dispose()
      handle = null
      delete (window as unknown as { __absolemAvatarMetrics?: () => unknown })
        .__absolemAvatarMetrics
    }
  }, [
    canvasRef,
    layoutRef,
    voiceToggleRef,
    setLayout,
    setDebugLine,
    setFallback,
    setAvatarColors,
    setThemePresetId,
    setVoiceState,
    setCaptureIndicator,
    setSearchIndicator,
    setConfigured,
    setTranscript
  ])
}
