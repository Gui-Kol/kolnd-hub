import { useEffect, useState } from 'react'
import { motion } from 'framer-motion'
import { Bot, ChevronRight, Circle, Grid, List, Play, Settings2, Square } from 'lucide-react'
import { Badge, Button, Card } from './ui'
import { useReducedMotion } from '../lib/motion'
import { KanbanBoard } from './organizer/KanbanBoard'
import type { AppState } from '../types'

interface AbsolemPageProps {
  /** Estado do processo Absolem (running/stopped/error). */
  appState: AppState
  /** Lança o Absolem. */
  onLaunch: () => void
  /** Para o Absolem. */
  onStop: () => void
  /** Pedido externo para focar uma aba específica (ex.: via `page.open: 'organizador'`). */
  openTabRequest?: { tab: AbsolemTab; seq: number } | null
  onOpenTabConsumed?: () => void
}

type AbsolemTab = 'overview' | 'tasks' // TODO: adicionar aba de Configurações

/**
 * Página dedicada do Absolem (task v1.4.5/04).
 *
 * Três abas planejadas:
 *  1. Visão — status do processo, botões Iniciar/Parar, resumo rápido.
 *  2. Tarefas — board Kanban completo (Organizador).
 *  3. Configurações — preferências do assistente (placeholder para expansão).
 *
 * O board Kanban usa o componente já existente (`KanbanBoard`) que consome
 * o IPC `organizadorGet` e `organizador:changed` internamente.
 */
export function AbsolemPage({
  appState,
  onLaunch,
  onStop,
  openTabRequest,
  onOpenTabConsumed
}: AbsolemPageProps): JSX.Element {
  const reduced = useReducedMotion()
  const [activeTab, setActiveTab] = useState<AbsolemTab>('overview')

  useEffect(() => {
    if (!openTabRequest) return
    // Adia a atualização de estado para fora da fase de renderização do efeito,
    // evitando o warning react-hooks/set-state-in-effect. O callback de consumo
    // é chamado imediatamente para não alterar o fluxo funcional.
    setTimeout(() => setActiveTab(openTabRequest.tab), 0)
    onOpenTabConsumed?.()
  }, [openTabRequest, onOpenTabConsumed])

  const isRunning = appState.status === 'running'
  const isStopping = appState.stopping === true
  const statusColor = isRunning ? 'success' : isStopping ? 'warning' : 'neutral'

  return (
    <div className="flex h-full w-full flex-col">
      {/* ── Header da página ────────────────────────────────── */}
      <header className="flex h-14 shrink-0 items-center justify-between gap-4 border-b border-[var(--border-subtle)] bg-surface-1 px-4 min-[980px]:px-5">
        <div className="flex items-center gap-3">
          <Bot className="h-6 w-6 text-accent" aria-hidden="true" />
          <h1 className="text-[15px] font-semibold text-ink-primary">Absolem</h1>
          <Badge tone={statusColor} className="tnum">
            <span
              className={`h-1.5 w-1.5 rounded-pill mr-1.5 ${
                isRunning ? 'bg-success' : isStopping ? 'bg-warning' : 'bg-ink-tertiary'
              }`}
              aria-hidden="true"
            />
            {isRunning
              ? 'Em execução'
              : isStopping
                ? 'Parando…'
                : appState.status === 'error'
                  ? 'Erro'
                  : 'Parado'}
          </Badge>
        </div>

        {/* Controles de execução (Visão) — só aparecem na aba Visão */}
        {activeTab === 'overview' && (
          <div className="flex items-center gap-2">
            {isRunning || isStopping ? (
              <Button
                variant="danger"
                size="sm"
                disabled={isStopping}
                onClick={onStop}
                aria-label={isStopping ? 'Parada em andamento' : 'Parar Absolem'}
              >
                <Square size={13} aria-hidden="true" className="mr-1.5" />
                Parar
              </Button>
            ) : (
              <Button variant="primary" size="sm" onClick={onLaunch} aria-label="Iniciar Absolem">
                <Play size={13} aria-hidden="true" className="mr-1.5" />
                Iniciar
              </Button>
            )}
            <Button
              variant="ghost"
              size="sm"
              disabled
              aria-label="Configurações do Absolem (em construção)"
            >
              <Settings2 size={13} aria-hidden="true" />
            </Button>
          </div>
        )}
      </header>

      {/* ── Barra de navegação por abas ── */}
      <nav className="flex items-center gap-1 rounded-control bg-surface-2 p-1 px-2 mb-4">
        <Button
          variant={activeTab === 'overview' ? 'primary' : 'ghost'}
          size="sm"
          onClick={() => setActiveTab('overview')}
          className="px-3"
        >
          <span className="font-medium">Visão</span>
        </Button>
        <Button
          variant={activeTab === 'tasks' ? 'primary' : 'ghost'}
          size="sm"
          onClick={() => setActiveTab('tasks')}
          className="px-3"
        >
          <span className="font-medium">Tarefas</span>
        </Button>
      </nav>

      {/* ── Conteúdo das abas ───────────────────────────────── */}
      <div className="flex-1 overflow-auto p-4 min-[980px]:p-5">
        {activeTab === 'overview' && (
          <OverviewTab appState={appState} onLaunch={onLaunch} onStop={onStop} />
        )}
        {activeTab === 'tasks' && (
          <motion.div
            initial={reduced ? { opacity: 0 } : { opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            transition={reduced ? { duration: 0.12 } : { duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
          >
            <KanbanBoard />
          </motion.div>
        )}
      </div>
    </div>
  )
}

/** Aba Visão — status, atalhos rápidos e resumo do Organizador. */
function OverviewTab({
  appState,
  onLaunch,
  onStop
}: {
  appState: AppState
  onLaunch: () => void
  onStop: () => void
}): JSX.Element {
  const isRunning = appState.status === 'running'
  const isStopping = appState.stopping === true
  const startedAt = appState.startedAt ? new Date(appState.startedAt) : null

  return (
    <div className="space-y-5 max-w-3xl">
      {/* Card principal de status */}
      <Card className="p-4">
        <div className="flex flex-col gap-4 min-[560px]:flex-row min-[560px]:items-center min-[560px]:justify-between">
          <div className="flex items-center gap-4">
            <div
              className={`flex h-12 w-12 shrink-0 items-center justify-center rounded-xl ${
                isRunning
                  ? 'bg-success/15 text-success'
                  : isStopping
                    ? 'bg-warning/15 text-warning'
                    : appState.status === 'error'
                      ? 'bg-danger/15 text-danger'
                      : 'bg-ink-tertiary/10 text-ink-tertiary'
              }`}
              aria-hidden="true"
            >
              <Bot size={22} />
            </div>
            <div>
              <h2 className="text-[15px] font-semibold text-ink-primary">Assistente de IA</h2>
              <p className="mt-0.5 text-[12.5px] text-ink-secondary">
                Avatar holográfico, voz em tempo real, memória local e Gemini.
              </p>
            </div>
          </div>

          <div className="flex flex-col items-end gap-2 min-[560px]:flex-row min-[560px]:items-center">
            <div className="flex items-center gap-2 text-right">
              <span className="text-[12.5px] text-ink-tertiary">Status:</span>
              <Badge
                tone={
                  isRunning
                    ? 'success'
                    : isStopping
                      ? 'warning'
                      : appState.status === 'error'
                        ? 'danger'
                        : 'neutral'
                }
              >
                {isRunning
                  ? 'Em execução'
                  : isStopping
                    ? 'Parando…'
                    : appState.status === 'error'
                      ? 'Erro'
                      : 'Parado'}
              </Badge>
            </div>
            <div className="flex gap-2">
              {isRunning || isStopping ? (
                <Button
                  variant="danger"
                  onClick={onStop}
                  disabled={isStopping}
                  aria-label={isStopping ? 'Parada em andamento' : 'Parar Absolem'}
                >
                  <Square size={13} aria-hidden="true" className="mr-1.5" />
                  Parar
                </Button>
              ) : (
                <Button variant="primary" onClick={onLaunch} aria-label="Iniciar Absolem">
                  <Play size={13} aria-hidden="true" className="mr-1.5" />
                  Iniciar
                </Button>
              )}
            </div>
          </div>
        </div>

        {/* Detalhes da execução */}
        {isRunning && startedAt && (
          <div className="mt-4 grid grid-cols-2 gap-3 text-[12.5px] text-ink-secondary">
            <div>
              <span className="font-medium text-ink-primary">Iniciado em:</span>{' '}
              {startedAt.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}
            </div>
            <div>
              <span className="font-medium text-ink-primary">Origem:</span>{' '}
              {appState.source === 'background' ? 'Inicialização automática' : 'Lançado pelo Hub'}
            </div>
          </div>
        )}

        {appState.status === 'error' && (
          <div className="mt-4 p-3 rounded-control bg-danger/10 border border-danger/20 text-[12.5px] text-danger">
            O Absolem encerrou inesperadamente. Verifique os logs em Configurações → Logs.
          </div>
        )}
      </Card>

      {/* Ações rápidas */}
      <Card className="p-4">
        <h3 className="mb-3 text-[13px] font-semibold text-ink-primary">Ações rápidas</h3>
        <div className="grid gap-3 min-[560px]:grid-cols-2">
          <Button variant="secondary" className="justify-start gap-3">
            <Grid size={16} aria-hidden="true" />
            <span>Abrir interface do avatar</span>
            <ChevronRight size={14} className="ml-auto text-ink-tertiary" aria-hidden="true" />
          </Button>
          <Button variant="secondary" className="justify-start gap-3">
            <List size={16} aria-hidden="true" />
            <span>Ver logs do processo</span>
            <ChevronRight size={14} className="ml-auto text-ink-tertiary" aria-hidden="true" />
          </Button>
          <Button variant="secondary" className="justify-start gap-3">
            <Bot size={16} aria-hidden="true" />
            <span>Definir tarefa do dia (MIT)</span>
            <ChevronRight size={14} className="ml-auto text-ink-tertiary" aria-hidden="true" />
          </Button>
          <Button variant="secondary" className="justify-start gap-3">
            <Circle size={16} aria-hidden="true" />
            <span>Nova conversa por voz</span>
            <ChevronRight size={14} className="ml-auto text-ink-tertiary" aria-hidden="true" />
          </Button>
        </div>
      </Card>
    </div>
  )
}
