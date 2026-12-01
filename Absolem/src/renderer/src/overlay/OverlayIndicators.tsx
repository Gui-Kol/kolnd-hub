import type { VoiceState } from '../../../shared/voice'
import type { CaptureIndicatorPush } from '../../../shared/screen'
import type { SearchIndicatorPush } from '../../../shared/search'

/** Indicador de voz (ponto + ondas) sob o avatar. */
export function VoiceIndicator({ voiceState }: { voiceState: VoiceState }) {
  return (
    <div className="voice-indicator" data-voice-state={voiceState} aria-hidden="true">
      <span className="voice-indicator__dot" />
      <span className="voice-indicator__waves">
        <i />
        <i />
        <i />
      </span>
    </div>
  )
}

/** Olho discreto enquanto o main captura a tela. */
export function CaptureIndicator({ capture }: { capture: CaptureIndicatorPush | null }) {
  if (!capture?.active) return null
  return (
    <div
      className="capture-indicator"
      data-capture-kind={capture.kind ?? 'screen'}
      role="status"
      aria-live="polite"
      title="Absolem está vendo a tela"
    >
      <span className="capture-indicator__eye" aria-hidden="true" />
      <span className="capture-indicator__label">Vendo a tela</span>
    </div>
  )
}

/** Indicador de pesquisa/abertura de página do main. */
export function SearchIndicator({ search }: { search: SearchIndicatorPush | null }) {
  if (!search?.active) return null
  return (
    <div
      className="search-indicator"
      data-search-kind={search.kind ?? 'search'}
      role="status"
      aria-live="polite"
      title={search.kind === 'fetch' ? 'Abrindo página' : 'Pesquisando na internet'}
    >
      <span className="search-indicator__icon" aria-hidden="true" />
      <span className="search-indicator__label">
        {search.kind === 'fetch' ? 'Abrindo página' : 'Pesquisando'}
      </span>
    </div>
  )
}
