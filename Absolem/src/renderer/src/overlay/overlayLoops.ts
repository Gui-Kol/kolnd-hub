import type { VoiceState } from '../../../shared/voice'
import type { OverlayLayout } from '../../../shared/config'
import type { AvatarHandle } from './avatar'
import { createPausableLoop } from './visibility'

export interface OverlayLoopsOptions {
  isVisible: () => boolean
  getAvatar: () => AvatarHandle | null
  getVoiceState: () => VoiceState
  getPlaybackLevel: () => number
  getMicLevel: () => number
  decayMicLevel: () => void
  getLayout: () => OverlayLayout
  getDebugLook: () => string
  getDebugScale: () => number
  setDebugLine: (line: string) => void
}

export interface OverlayLoops {
  level: ReturnType<typeof createPausableLoop>
  fakeVoice: ReturnType<typeof createPausableLoop>
  hud: ReturnType<typeof createPausableLoop>
  sync: () => void
  stop: () => void
  setLevelEnabled: (enabled: boolean) => void
  setFakeEnabled: (enabled: boolean) => void
  setHudEnabled: (enabled: boolean) => void
}

/**
 * Timers de nível/HUD/demonstração: um único intervalo por consumidor, pausado
 * quando o overlay está oculto (atalho, bandeja, captura) ou a página foi para
 * segundo plano. O estado de voz não muda ao pausar; ao reaparecer, o próximo
 * tick (≤60 ms) reaplica o nível corrente.
 */
export function createOverlayLoops(options: OverlayLoopsOptions): OverlayLoops {
  const level = createPausableLoop({
    intervalMs: 60,
    isVisible: options.isVisible,
    run: () => {
      const avatar = options.getAvatar()
      const state = options.getVoiceState()
      if (state === 'speaking') {
        avatar?.setLevel(options.getPlaybackLevel())
      } else if (state === 'listening' || state === 'thinking') {
        avatar?.setLevel(options.getMicLevel())
        options.decayMicLevel()
      } else {
        avatar?.setLevel(0)
      }
    }
  })
  const fakeVoice = createPausableLoop({
    intervalMs: 60,
    isVisible: options.isVisible,
    run: () => {
      const time = performance.now() / 1000
      const level = 0.18 + 0.5 * Math.abs(Math.sin(time * 2.4) * Math.sin(time * 3.3))
      options.getAvatar()?.setLevel(level)
    }
  })
  const hud = createPausableLoop({
    intervalMs: 500,
    isVisible: options.isVisible,
    run: () => {
      const avatar = options.getAvatar()
      if (!avatar) return
      const metrics = avatar.getMetrics()
      const area = options.getLayout()
      options.setDebugLine(
        `fps ${metrics.fps} | frame ${metrics.frameMs} ms | draws ${metrics.drawCalls} | tris ${metrics.triangles} | deg ${metrics.degradation} | look ${options.getDebugLook()} | state ${avatar.getState()} | scale ${options.getDebugScale().toFixed(2)} | area ${area.width}x${area.height}`
      )
    }
  })

  return {
    level,
    fakeVoice,
    hud,
    sync: () => {
      level.sync()
      fakeVoice.sync()
      hud.sync()
    },
    stop: () => {
      level.stop()
      fakeVoice.stop()
      hud.stop()
    },
    setLevelEnabled: (enabled) => level.setEnabled(enabled),
    setFakeEnabled: (enabled) => fakeVoice.setEnabled(enabled),
    setHudEnabled: (enabled) => hud.setEnabled(enabled)
  }
}
