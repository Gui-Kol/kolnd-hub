import { useCallback, useEffect, useRef, useState } from 'react'
import { motion } from 'framer-motion'
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Copy,
  FileText,
  Loader2,
  Play,
  ShieldCheck,
  XCircle
} from 'lucide-react'
import { entranceProps, useReducedMotion } from '../lib/motion'
import type { SaudeWindowsProgress, SaudeWindowsResultStatus, SaudeWindowsStage } from '../types'
import { Badge, Button, Card } from './ui'
import type { BadgeTone } from './ui'

const STAGE_LABELS: Record<SaudeWindowsStage, string> = {
  idle: 'Aguardando início',
  starting: 'Preparando (UAC)',
  'dism-checkhealth': 'DISM · verificação rápida',
  'dism-scanhealth': 'DISM · varredura da imagem',
  'dism-restorehealth': 'DISM · reparo da imagem',
  sfc: 'SFC · verificação de arquivos',
  done: 'Concluído'
}

const RESULT_META: Record<SaudeWindowsResultStatus, { label: string; tone: BadgeTone }> = {
  ok: { label: 'Tudo certo', tone: 'success' },
  repaired: { label: 'Reparado', tone: 'success' },
  'repair-needed': { label: 'Reparo pendente', tone: 'warning' },
  failed: { label: 'Não concluído', tone: 'danger' },
  cancelled: { label: 'Cancelado', tone: 'warning' }
}

/** Duração curta em pt-BR; null vira "—" (nunca inventar tempo). */
function formatElapsed(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms)) return '—'
  const totalSeconds = Math.max(0, Math.floor(ms / 1000))
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  if (minutes >= 60) {
    const hours = Math.floor(minutes / 60)
    return `${hours} h ${minutes % 60} min`
  }
  return `${minutes} min ${String(seconds).padStart(2, '0')} s`
}

function formatDateTime(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  return date.toLocaleString('pt-BR')
}

export function PcSaudeWindows(): JSX.Element {
  const reduced = useReducedMotion()
  const mountedRef = useRef(true)
  const [status, setStatus] = useState<SaudeWindowsProgress | null>(null)
  const [loading, setLoading] = useState(true)
  const [starting, setStarting] = useState(false)
  const [cancelling, setCancelling] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const copyTimer = useRef<number | null>(null)

  const refresh = useCallback(async (): Promise<void> => {
    try {
      const next = await window.api.saudeWindowsStatus()
      if (mountedRef.current) {
        setStatus(next)
        setError(null)
      }
    } catch {
      if (mountedRef.current) {
        setError('Não foi possível ler o estado da verificação agora.')
      }
    } finally {
      if (mountedRef.current) setLoading(false)
    }
  }, [])

  useEffect(() => {
    mountedRef.current = true
    const initial = window.setTimeout(() => {
      void refresh()
    }, 0)
    const unsubscribe = window.api.onSaudeWindowsProgress((progress) => {
      if (!mountedRef.current) return
      setStatus(progress)
      setStarting(false)
      setCancelling(false)
    })
    return () => {
      mountedRef.current = false
      window.clearTimeout(initial)
      unsubscribe()
    }
  }, [refresh])

  useEffect(
    () => () => {
      if (copyTimer.current) window.clearTimeout(copyTimer.current)
    },
    []
  )

  const handleStart = async (): Promise<void> => {
    if (starting || status?.running) return
    setStarting(true)
    setError(null)
    try {
      const result = await window.api.saudeWindowsStart()
      if (!result.ok) setError(result.error ?? 'Não foi possível iniciar a verificação.')
      await refresh()
    } catch {
      setError('Não foi possível iniciar a verificação agora.')
    } finally {
      if (mountedRef.current) setStarting(false)
    }
  }

  const handleCancel = async (): Promise<void> => {
    if (cancelling || !status?.running) return
    setCancelling(true)
    setError(null)
    try {
      const result = await window.api.saudeWindowsCancel()
      if (!result.ok) setError(result.error ?? 'Não foi possível pedir o cancelamento.')
      await refresh()
    } catch {
      setError('Não foi possível pedir o cancelamento agora.')
    } finally {
      if (mountedRef.current) setCancelling(false)
    }
  }

  const handleCopyPath = async (): Promise<void> => {
    if (!status?.logPath) return
    try {
      const result = await window.api.copyText(status.logPath)
      if (result.ok) {
        setCopied(true)
        if (copyTimer.current) window.clearTimeout(copyTimer.current)
        copyTimer.current = window.setTimeout(() => setCopied(false), 2200)
      }
    } catch {
      // Copiar é conveniência; falha não vira erro da tela.
    }
  }

  // Fora do Windows o painel não inicia nada — aviso honesto e fim.
  if (status && !status.supported) {
    return (
      <Card className="flex items-start gap-3 p-6">
        <AlertTriangle size={20} className="mt-0.5 shrink-0 text-warn" aria-hidden="true" />
        <div className="space-y-1">
          <h3 className="text-sm font-semibold text-ink-primary">Exclusivo do Windows</h3>
          <p className="text-[12px] leading-relaxed text-ink-secondary">
            A Saúde do Windows usa o DISM e o SFC, ferramentas que só existem no Windows. Nada foi
            alterado neste sistema.
          </p>
        </div>
      </Card>
    )
  }

  const running = status?.running === true
  const stage = status?.stage ?? 'idle'
  const percent = status?.percent ?? null
  const lastResult = status?.lastResult ?? null
  const resultMeta = lastResult ? RESULT_META[lastResult.status] : null
  const reading = loading && status === null

  return (
    <div data-testid="pc-saude-windows" className="space-y-4">
      {/* ── Estado atual / ação ─────────────────────────── */}
      <motion.div {...entranceProps(reduced, { y: 10 })}>
        <Card className="space-y-5 p-6">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="flex items-center gap-3">
              <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-control border border-accent-border bg-accent-muted">
                <ShieldCheck size={22} className="text-accent" aria-hidden="true" />
              </div>
              <div className="space-y-0.5">
                <h3 className="text-lg font-semibold tracking-tight text-ink-primary">
                  Saúde do Windows
                </h3>
                <p className="text-[12px] text-ink-secondary">
                  DISM e depois SFC, na ordem recomendada pela Microsoft.
                </p>
              </div>
            </div>
            <Badge tone={running ? 'accent' : stage === 'done' ? 'success' : 'neutral'}>
              {running ? <Loader2 size={11} className="animate-spin" aria-hidden="true" /> : null}
              {STAGE_LABELS[stage]}
            </Badge>
          </div>

          <div className="space-y-2">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <span className="text-[10px] font-semibold uppercase tracking-wider text-ink-tertiary">
                Progresso da etapa
              </span>
              <span className="font-mono text-[13px] font-semibold text-ink-primary">
                {percent === null ? 'indeterminado' : `${percent}%`}
                <span className="ml-3 font-normal text-ink-tertiary">
                  <Clock size={11} className="mr-1 inline" aria-hidden="true" />
                  {formatElapsed(status?.elapsedMs ?? null)}
                </span>
              </span>
            </div>
            <div
              role="progressbar"
              aria-label="Progresso da Saúde do Windows"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={percent ?? undefined}
              aria-valuetext={
                percent === null ? 'Etapa em andamento, percentual indisponível' : `${percent}%`
              }
              className="h-2 w-full overflow-hidden rounded-pill bg-surface-2"
            >
              {percent === null ? (
                <div
                  className={`h-full w-full rounded-pill bg-accent/30 ${
                    running ? 'animate-pulse' : ''
                  }`}
                />
              ) : (
                <div
                  className="h-full rounded-pill bg-accent transition-[width] duration-500"
                  style={{ width: `${percent}%` }}
                />
              )}
            </div>
            <p className="text-[11px] leading-relaxed text-ink-tertiary">
              {running
                ? status?.cancelRequested
                  ? 'Cancelamento pedido: o fluxo para ao terminar a etapa atual.'
                  : 'O Windows pode ficar mais lento durante a verificação. Duração típica: 15–45 min.'
                : reading
                  ? 'Lendo o estado atual…'
                  : 'Nada roda sozinho: a verificação só começa quando você clicar em Iniciar.'}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {running ? (
              <Button
                variant="danger"
                size="md"
                onClick={() => void handleCancel()}
                disabled={cancelling || status?.cancelRequested === true}
              >
                {cancelling ? (
                  <Loader2 size={14} className="animate-spin" aria-hidden="true" />
                ) : (
                  <XCircle size={14} aria-hidden="true" />
                )}
                {status?.cancelRequested ? 'Cancelamento pedido' : 'Cancelar após a etapa atual'}
              </Button>
            ) : (
              <Button
                variant="primary"
                size="md"
                onClick={() => void handleStart()}
                disabled={starting || reading}
              >
                {starting ? (
                  <Loader2 size={14} className="animate-spin" aria-hidden="true" />
                ) : (
                  <Play size={14} aria-hidden="true" />
                )}
                {starting ? 'Solicitando UAC…' : 'Iniciar verificação'}
              </Button>
            )}
            <span className="text-[10px] leading-relaxed text-ink-tertiary">
              Um único pedido de administrador (UAC) por execução.
            </span>
          </div>

          {error && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-control border border-danger-border bg-danger-bg px-3 py-2"
            >
              <AlertTriangle size={14} className="mt-0.5 shrink-0 text-danger" aria-hidden="true" />
              <p className="text-[11px] leading-relaxed text-ink-secondary">{error}</p>
            </div>
          )}

          {status?.cancelled && !running && (
            <div
              role="status"
              className="flex items-start gap-2 rounded-control border border-warn-border bg-warn-bg px-3 py-2"
            >
              <ShieldCheck size={14} className="mt-0.5 shrink-0 text-warn" aria-hidden="true" />
              <p className="text-[11px] leading-relaxed text-ink-secondary">
                {status.error ?? 'A permissão de administrador foi cancelada. Nada foi alterado.'}
              </p>
            </div>
          )}

          {status?.error && !running && !status.cancelled && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-control border border-danger-border bg-danger-bg px-3 py-2"
            >
              <AlertTriangle size={14} className="mt-0.5 shrink-0 text-danger" aria-hidden="true" />
              <p className="text-[11px] leading-relaxed text-ink-secondary">{status.error}</p>
            </div>
          )}
        </Card>
      </motion.div>

      {/* ── Aviso de UAC e escopo do que roda ───────────── */}
      <motion.div {...entranceProps(reduced, { y: 10 })}>
        <Card className="space-y-3 p-5">
          <div className="flex items-start gap-3">
            <ShieldCheck size={18} className="mt-0.5 shrink-0 text-warn" aria-hidden="true" />
            <div className="space-y-1.5">
              <h3 className="text-sm font-semibold text-ink-primary">
                O Windows vai pedir administrador
              </h3>
              <p className="text-[12px] leading-relaxed text-ink-secondary">
                A verificação abre uma janela do UAC uma única vez. Se você recusar, nada é
                alterado. Depois de confirmar, o DISM faz a checagem rápida e a varredura da imagem;
                só entra no reparo se a varredura indicar corrupção. Em seguida o SFC verifica os
                arquivos do sistema.
              </p>
              <p className="text-[11px] leading-relaxed text-ink-tertiary">
                Sem reinício automático, sem remoção de atualizações e sem <code>/ResetBase</code>.
                O cancelamento é aplicado entre as etapas — o SFC, quando iniciado, vai até o fim.
              </p>
            </div>
          </div>
        </Card>
      </motion.div>

      {/* ── Último resultado persistido ─────────────────── */}
      <motion.div {...entranceProps(reduced, { y: 10 })}>
        <Card className="space-y-3 p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-ink-primary">Último resultado</h3>
            {resultMeta && <Badge tone={resultMeta.tone}>{resultMeta.label}</Badge>}
          </div>
          {lastResult ? (
            <div className="space-y-2">
              <p className="text-[12px] leading-relaxed text-ink-secondary">{lastResult.summary}</p>
              <p className="text-[10px] text-ink-tertiary">
                {formatDateTime(lastResult.at)} · etapa final: {STAGE_LABELS[lastResult.stage]}
              </p>
            </div>
          ) : (
            <p className="text-[12px] text-ink-secondary">
              Nenhuma verificação foi concluída neste PC ainda.
            </p>
          )}
        </Card>
      </motion.div>

      {/* ── Log completo (apenas o caminho) ─────────────── */}
      <motion.div {...entranceProps(reduced, { y: 10 })}>
        <Card className="space-y-3 p-5">
          <div className="flex items-center gap-2">
            <FileText size={16} className="shrink-0 text-ink-tertiary" aria-hidden="true" />
            <h3 className="text-sm font-semibold text-ink-primary">Log completo</h3>
          </div>
          <p className="text-[11px] leading-relaxed text-ink-secondary">
            A saída detalhada do DISM/SFC fica em um arquivo do Windows. O Hub mostra apenas o
            caminho e um resumo redigido.
          </p>
          {status?.logPath ? (
            <div className="flex flex-wrap items-center gap-2">
              <code
                className="min-w-0 flex-1 truncate rounded-control border border-[var(--border-subtle)] bg-surface-2 px-3 py-2 font-mono text-[10px] text-ink-tertiary"
                title={status.logPath}
              >
                {status.logPath}
              </code>
              <Button variant="secondary" size="sm" onClick={() => void handleCopyPath()}>
                <Copy size={13} aria-hidden="true" />
                {copied ? 'Copiado' : 'Copiar caminho'}
              </Button>
            </div>
          ) : (
            <p className="text-[11px] text-ink-tertiary">
              O caminho aparece depois que o Windows concluir a primeira etapa.
            </p>
          )}
          {lastResult?.status === 'ok' && (
            <p className="flex items-center gap-1.5 text-[11px] text-success">
              <CheckCircle2 size={13} aria-hidden="true" />
              Nenhuma ação adicional é necessária.
            </p>
          )}
        </Card>
      </motion.div>
    </div>
  )
}
