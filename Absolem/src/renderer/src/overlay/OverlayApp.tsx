import { useEffect, useRef, useState } from 'react'
import { DEFAULT_OVERLAY_LAYOUT } from '../../../shared/overlay'
import type { CaptureIndicatorPush } from '../../../shared/screen'
import type { SearchIndicatorPush } from '../../../shared/search'
import {
  DEFAULT_BELLY_COLOR,
  DEFAULT_DETAIL_COLOR,
  DEFAULT_PRIMARY_COLOR
} from '../../../shared/theme'
import type { VoiceState } from '../../../shared/voice'
import { AvatarArea } from './AvatarArea'
import { FallbackAvatar } from './avatar/FallbackAvatar'
import { ConversationLayer } from './conversation/ConversationLayer'
import { ErrorBoundary } from '../components/ErrorBoundary'
import { FirstRunCard } from './FirstRunCard'
import { CaptureIndicator, SearchIndicator, VoiceIndicator } from './OverlayIndicators'
import { setInteractive } from './overlayBridge'
import { useAvatarDrag } from './useAvatarDrag'
import { useOverlayRuntime } from './useOverlayRuntime'

/**
 * Casca do overlay do avatar (task 02).
 *
 * O fundo é totalmente transparente e o contêiner raiz usa
 * `pointer-events: none`; só a área do avatar recebe cliques. O canvas ocupa
 * essa área e o motor (Three.js) vive em um chunk carregado dinamicamente
 * apenas aqui. Ao entrar na área, o renderer pede ao main para parar de ignorar
 * o mouse (`overlay:set-interactive`), e ao sair pede de volta.
 *
 * A barreira fica por fora do conteúdo: um erro de render vira um cartão com
 * "Recarregar" em vez de deixar a janela transparente sem nada.
 */
export function OverlayApp() {
  return (
    <ErrorBoundary area="o overlay">
      <OverlayContent />
    </ErrorBoundary>
  )
}

function OverlayContent() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const [debugLine, setDebugLine] = useState<string | null>(null)
  // Tamanho do frame vem do main (task 22, T1); o CSS do avatar consome as vars.
  const [layout, setLayout] = useState(DEFAULT_OVERLAY_LAYOUT)
  const layoutRef = useRef(DEFAULT_OVERLAY_LAYOUT)
  // Fallback estático (task 22, T4): o SVG herda as cores do tema vigente.
  const [fallback, setFallback] = useState(false)
  const [avatarColors, setAvatarColors] = useState({
    primary: DEFAULT_PRIMARY_COLOR,
    belly: DEFAULT_BELLY_COLOR,
    detail: DEFAULT_DETAIL_COLOR
  })
  // Observável de smoke: prova que o push `theme:changed` chegou e foi aplicado.
  const [themePresetId, setThemePresetId] = useState('')
  const [voiceState, setVoiceState] = useState<VoiceState>('off')
  const [captureIndicator, setCaptureIndicator] = useState<CaptureIndicatorPush | null>(null)
  const [searchIndicator, setSearchIndicator] = useState<SearchIndicatorPush | null>(null)
  const [configured, setConfigured] = useState<boolean | null>(null)
  const [firstRunDismissed, setFirstRunDismissed] = useState(false)
  const [transcript, setTranscript] = useState<string | null>(null)
  const voiceToggleRef = useRef<() => void>(() => undefined)

  // Clique curto continua alternando a voz; arrastar move a janela.
  const drag = useAvatarDrag(() => voiceToggleRef.current())

  useOverlayRuntime({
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
  })

  // Sem o cartão na tela, devolve o clique ao desktop. Se o ponteiro estiver
  // sobre o avatar, a AvatarArea reativa no próximo `pointerenter`.
  useEffect(() => {
    if (configured === false && !firstRunDismissed) return
    setInteractive(false)
  }, [configured, firstRunDismissed])

  return (
    <div className="overlay-root" data-theme-preset={themePresetId} data-voice-state={voiceState}>
      {/* Clique curto no avatar = toggle da voz (task 06); segurar e arrastar
          move a janela. O main amostra o cursor real e acompanha em ~16 ms; os
          pontos do renderer são fallback. O pointerdown também mantém a janela
          interativa enquanto o mouse está sobre o avatar. A área de clique é a
          elipse central do frame (task 22, T1); o canto vazio continua
          atravessando para o desktop. */}
      <AvatarArea
        layout={layout}
        canvasRef={canvasRef}
        fallback={fallback}
        fallbackAvatar={<FallbackAvatar colors={avatarColors} />}
        ariaLabel="Avatar do Absolem"
        ariaPressed={voiceState !== 'off'}
        onPointerEnter={() => {
          if (drag.isHoverSuppressed()) return
          setInteractive(true)
        }}
        onPointerLeave={() => {
          if (drag.isDragging()) return
          drag.clearHoverSuppression()
          setInteractive(false)
        }}
        onPointerDown={drag.onPointerDown}
        onPointerMove={drag.onPointerMove}
        onPointerUp={drag.onPointerUp}
        onPointerCancel={drag.onPointerCancel}
        onLostPointerCapture={drag.onLostPointerCapture}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault()
            voiceToggleRef.current()
          }
        }}
      />
      <VoiceIndicator voiceState={voiceState} />
      <CaptureIndicator capture={captureIndicator} />
      <SearchIndicator search={searchIndicator} />
      <ConversationLayer voiceState={voiceState} transcript={transcript} />
      {configured === false && !firstRunDismissed ? (
        <FirstRunCard
          onPointerEnter={() => setInteractive(true)}
          onPointerLeave={() => setInteractive(false)}
          onConfigure={() => {
            void window.absolem.openSettings('key')
          }}
          onDismiss={() => {
            drag.suppressHover()
            setFirstRunDismissed(true)
            setInteractive(false)
          }}
        />
      ) : null}
      {debugLine ? <pre className="overlay-debug">{debugLine}</pre> : null}
    </div>
  )
}
