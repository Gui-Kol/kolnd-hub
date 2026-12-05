import { useEffect, useRef, useState } from 'react'
import { AlertCircle, Check, Gamepad2, Gauge } from 'lucide-react'
import { Badge, Card, Switch } from './ui'
import { useGameSuspension } from '../hooks/useGameSuspension'
import type { GameSuspensionSession } from '../../../shared/gameSuspension'

/** Duração legível da última sessão (datas inválidas nunca quebram a UI). */
function formatSessionDuration(session: GameSuspensionSession): string {
  const start = Date.parse(session.startedAt)
  const end = Date.parse(session.endedAt)
  if (!Number.isFinite(start) || !Number.isFinite(end)) return 'duração indisponível'
  const minutes = Math.max(0, Math.round((end - start) / 60_000))
  if (minutes < 1) return 'menos de 1 min'
  if (minutes < 60) return `${minutes} min`
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  return rest > 0 ? `${hours} h ${rest} min` : `${hours} h`
}

function formatSince(since: string): string {
  const date = new Date(since)
  if (Number.isNaN(date.getTime())) return '--:--'
  return date.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })
}

function plural(value: number, singular: string, pluralForm: string): string {
  return `${value} ${value === 1 ? singular : pluralForm}`
}

/**
 * Card "Suspender tarefas do Hub durante o jogo" (Configurações → Desempenho).
 *
 * A preferência é opt-in e persiste no main; o status/contadores vêm do mesmo
 * hook que a topbar usa. O texto é honesto: só jogos da Biblioteca são
 * detectados e nada sai do PC.
 */
export function GameSuspensionSettingsCard(): JSX.Element {
  const { status, loading, error, setPrefs } = useGameSuspension()
  const [feedback, setFeedback] = useState<'saved' | 'error' | null>(null)
  const [busy, setBusy] = useState(false)
  const feedbackTimer = useRef<number | null>(null)

  useEffect(
    () => () => {
      if (feedbackTimer.current) window.clearTimeout(feedbackTimer.current)
    },
    []
  )

  const prefs = status?.prefs
  const enabled = prefs?.enabled === true
  const notifyOnEnter = prefs?.notifyOnEnter === true

  const showFeedback = (next: 'saved' | 'error'): void => {
    setFeedback(next)
    if (feedbackTimer.current) window.clearTimeout(feedbackTimer.current)
    feedbackTimer.current = window.setTimeout(() => setFeedback(null), 2500)
  }

  const save = async (nextEnabled: boolean, nextNotify: boolean): Promise<void> => {
    if (!prefs) return
    setBusy(true)
    setFeedback(null)
    try {
      const ok = await setPrefs({ enabled: nextEnabled, notifyOnEnter: nextNotify })
      showFeedback(ok ? 'saved' : 'error')
    } finally {
      setBusy(false)
    }
  }

  const statusText = loading
    ? 'Carregando…'
    : !status
      ? (error ?? 'Suspensão indisponível nesta versão.')
      : status.suspended
        ? `Suspenso agora desde ${formatSince(status.since ?? '')}`
        : status.prefs.enabled
          ? 'Ligado — aguardando um jogo'
          : 'Desligado'

  const session = status?.lastSession

  return (
    <Card className="p-6">
      <div className="flex items-start justify-between gap-6 flex-wrap">
        <div className="flex items-start gap-4 min-w-0">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-control bg-accent-muted text-accent">
            <Gauge size={20} aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <h3 className="text-sm font-bold text-ink-primary">
              Suspender tarefas do Hub durante o jogo
            </h3>
            <p className="mt-1 text-xs leading-relaxed text-ink-secondary">
              Enquanto um jogo da Biblioteca está aberto, o Hub pausa a limpeza automática de RAM, a
              coleta do histórico de saúde e adia a verificação automática de atualização desta
              abertura. FPS, HUD, sensores e o tempo de jogo continuam. Tudo retoma ao fechar o
              jogo.
            </p>
            {feedback === 'saved' && (
              <Badge tone="success" className="mt-2">
                <Check size={12} aria-hidden="true" /> Salvo
              </Badge>
            )}
            {feedback === 'error' && (
              <p className="mt-2 text-[11px] font-semibold text-danger">
                {error ?? 'Não foi possível salvar. Tente de novo.'}
              </p>
            )}
          </div>
        </div>

        <Switch
          aria-label="Suspender tarefas do Hub durante o jogo"
          checked={enabled}
          disabled={loading || !status || busy}
          onCheckedChange={(checked) => void save(checked, notifyOnEnter)}
          className="shrink-0"
        />
      </div>

      <div className="mt-4 flex items-center justify-between gap-4 border-t border-[var(--border-subtle)] pt-4">
        <div className="min-w-0">
          <p className="text-xs font-semibold text-ink-primary">
            Avisar com uma notificação quando a suspensão começar
          </p>
          <p className="mt-0.5 text-[11px] leading-relaxed text-ink-tertiary">
            Notificação silenciosa, no máximo uma vez por sessão. Só fica disponível com a suspensão
            ligada.
          </p>
        </div>
        <Switch
          aria-label="Avisar com uma notificação quando a suspensão começar"
          checked={notifyOnEnter}
          disabled={!enabled || loading || busy}
          onCheckedChange={(checked) => void save(enabled, checked)}
        />
      </div>

      <p
        role="status"
        aria-live="polite"
        className={`mt-3 flex items-center gap-1.5 text-[11px] ${
          status?.suspended ? 'font-semibold text-accent' : 'text-ink-tertiary'
        }`}
      >
        {status?.suspended && <Gamepad2 size={12} aria-hidden="true" />}
        {statusText}
      </p>

      <details className="mt-4 rounded-control border border-[var(--border-subtle)] bg-surface-sunken px-3 py-2">
        <summary className="cursor-pointer text-[11px] font-semibold text-ink-secondary">
          O que continua e o que pausa
        </summary>
        <div className="mt-2 space-y-2 text-[11px] leading-relaxed text-ink-secondary">
          <p>
            <strong className="text-ink-primary">Pausa:</strong> limpeza automática de RAM, coleta
            do histórico de saúde e a verificação automática de atualização feita na abertura.
          </p>
          <p>
            <strong className="text-ink-primary">Continua:</strong> FPS/PresentMon, HUD, sensores do
            Monitor, tempo de jogo, ações que você inicia (winget, Saúde, Limpeza, Benchmark,
            Rede/DNS) e qualquer desinstalação. A checagem manual de atualização também continua.
          </p>
          <p className="flex items-start gap-1.5 text-ink-tertiary">
            <AlertCircle size={12} aria-hidden="true" className="mt-0.5 shrink-0" />
            <span>
              Só jogos cadastrados na Biblioteca são detectados (latência de até 30 s). Nada sai
              deste PC.
            </span>
          </p>
        </div>
      </details>

      {session && (
        <div className="mt-3 text-[11px] leading-relaxed text-ink-tertiary">
          <p>
            Última sessão: {formatSessionDuration(session)} ·{' '}
            {plural(
              session.skipped['ram-auto'],
              'limpeza automática evitada',
              'limpezas automáticas evitadas'
            )}{' '}
            ·{' '}
            {plural(session.skipped.saude, 'amostra de saúde adiada', 'amostras de saúde adiadas')}
          </p>
        </div>
      )}
    </Card>
  )
}
