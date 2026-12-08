import { useCallback, useEffect, useRef, useState } from 'react'
import { Keyboard, Trash2 } from 'lucide-react'
import { Button } from './ui'
import { acceleratorFromKeyEvent, formatAcceleratorLabel } from '../../../shared/hud'

export interface ShortcutRecorderProps {
  /** Nome da ação exibido no card (ex.: "Abrir Big Picture"). */
  label: string
  /** Accelerator atual; `null` = desativado. */
  value: string | null
  /** `false` quando o main não conseguiu registrar o accelerator salvo. */
  registered: boolean
  /** Mensagem amigável devolvida pelo main (ex.: atalho já em uso). */
  error?: string
  onSave: (accelerator: string) => Promise<void> | void
  onDisable: () => Promise<void> | void
}

/**
 * Gravador acessível de um atalho global.
 *
 * A captura roda em capture para o atalho não vazar para a tela; Esc cancela e
 * o foco volta ao botão "Alterar". O parser (`acceleratorFromKeyEvent`) já
 * rejeita teclas modificadoras isoladas e combinações sem modificador — esta
 * camada não repete a validação.
 */
export function ShortcutRecorder({
  label,
  value,
  registered,
  error,
  onSave,
  onDisable
}: ShortcutRecorderProps): JSX.Element {
  const [recording, setRecording] = useState(false)
  const [busy, setBusy] = useState(false)
  const [feedback, setFeedback] = useState<string | null>(null)
  const recordRef = useRef<HTMLButtonElement | null>(null)

  const run = useCallback(async (action: () => Promise<void> | void): Promise<void> => {
    setBusy(true)
    try {
      await action()
    } finally {
      setBusy(false)
    }
  }, [])

  const save = useCallback(
    (accelerator: string): void => {
      setRecording(false)
      setFeedback(`Atalho ${formatAcceleratorLabel(accelerator)} salvo.`)
      recordRef.current?.focus()
      void run(() => onSave(accelerator))
    },
    [onSave, run]
  )

  const cancel = useCallback((): void => {
    setRecording(false)
    setFeedback('Gravação cancelada.')
    recordRef.current?.focus()
  }, [])

  const disable = useCallback((): void => {
    setFeedback('Atalho desativado.')
    void run(() => onDisable())
  }, [onDisable, run])

  useEffect(() => {
    if (!recording) return

    const onKeyDown = (event: KeyboardEvent): void => {
      event.preventDefault()
      event.stopPropagation()
      if (
        event.key === 'Escape' &&
        !event.ctrlKey &&
        !event.altKey &&
        !event.shiftKey &&
        !event.metaKey
      ) {
        cancel()
        return
      }
      const accelerator = acceleratorFromKeyEvent(event)
      if (!accelerator) return // tecla modificadora isolada: continua esperando
      save(accelerator)
    }

    window.addEventListener('keydown', onKeyDown, true)
    return (): void => window.removeEventListener('keydown', onKeyDown, true)
  }, [recording, cancel, save])

  const savedLabel = value ? formatAcceleratorLabel(value) : 'Desativado'
  const status = recording
    ? 'Gravando… pressione a combinação. Esc cancela.'
    : (error ?? (value && !registered ? 'Não registrado.' : feedback))

  return (
    <div className="flex flex-col gap-2 rounded-control border border-[var(--border-subtle)] bg-surface-sunken px-3 py-2.5 sm:flex-row sm:items-center sm:justify-between">
      <div className="min-w-0">
        <p className="text-xs font-semibold text-ink-primary">{label}</p>
        <p
          className="mt-1 font-mono text-[12px] text-ink-secondary"
          data-testid={`shortcut-value-${label}`}
        >
          {savedLabel}
        </p>
      </div>

      <div className="flex shrink-0 items-center gap-2">
        <Button
          ref={recordRef}
          variant={recording ? 'primary' : 'secondary'}
          size="sm"
          onClick={() => {
            setFeedback(null)
            setRecording((current) => !current)
          }}
          disabled={busy}
          aria-pressed={recording}
          aria-label={recording ? `Cancelar gravação de ${label}` : `Alterar atalho de ${label}`}
        >
          <Keyboard size={13} aria-hidden="true" />
          {recording ? 'Gravando…' : 'Alterar'}
        </Button>
        <Button
          variant="ghost"
          size="sm"
          onClick={disable}
          disabled={busy || !value}
          aria-label={`Desativar atalho de ${label}`}
        >
          <Trash2 size={13} aria-hidden="true" />
          Desativar
        </Button>
      </div>

      <p
        role="status"
        aria-live="polite"
        className={`text-[11px] leading-relaxed sm:basis-full ${
          error || (value && !registered) ? 'font-semibold text-danger' : 'text-ink-tertiary'
        }`}
      >
        {status ?? ''}
      </p>
    </div>
  )
}
