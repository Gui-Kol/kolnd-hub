import { useState, lazy, Suspense } from 'react'
import { motion } from 'framer-motion'
import { entranceProps, useReducedMotion } from '../lib/motion'
import {
  Activity,
  Monitor,
  MonitorCog,
  Trash2,
  RefreshCw,
  Plus,
  Play,
  ArrowUpCircle,
  Trash,
  Gauge,
  MemoryStick,
  HeartPulse,
  Globe,
  Package
} from 'lucide-react'
import { PcCleanup } from './PcCleanup'
import { Badge, Button, Card, EmptyState, AppIcon, Switch, LoadingState, Modal } from './ui'
import {
  StartupItem,
  StartupToggleResult,
  ImportanceLevel,
  IMPORTANCE_LEVELS,
  IMPORTANCE_LABELS,
  STARTUP_ORIGIN_LABEL,
  STARTUP_SCOPE_LABEL,
  STARTUP_STATUS_LABEL
} from '../types'
import { AppConfig } from '../types'
import { classifyImportance } from '../lib/startup'

// Painéis pesados (Monitor, Benchmark, Atualizações, Vídeo e energia) só baixam
// ao abrir a aba correspondente. Fallback null: sem spinner/texto novo.
const PcUpdates = lazy(() => import('./PcUpdates').then((m) => ({ default: m.PcUpdates })))
const PcBenchmark = lazy(() => import('./PcBenchmark').then((m) => ({ default: m.PcBenchmark })))
const PcMonitor = lazy(() => import('./PcMonitor').then((m) => ({ default: m.PcMonitor })))
const PcDisplay = lazy(() => import('./PcDisplay').then((m) => ({ default: m.PcDisplay })))
const PcMemory = lazy(() => import('./PcMemory').then((m) => ({ default: m.PcMemory })))
const PcSaude = lazy(() => import('./PcSaude').then((m) => ({ default: m.PcSaude })))
const PcRedeDns = lazy(() => import('./PcRedeDns').then((m) => ({ default: m.PcRedeDns })))
const PcProgramas = lazy(() => import('./PcProgramas').then((m) => ({ default: m.PcProgramas })))

type PcTab =
  | 'inicializacao'
  | 'tela'
  | 'atualizacoes'
  | 'rede'
  | 'limpeza'
  | 'programas'
  | 'memoria'
  | 'benchmark'
  | 'monitor'
  | 'saude'

const PC_TABS: Array<{ id: PcTab; label: string; icon: typeof Monitor }> = [
  { id: 'inicializacao', label: 'Inicialização', icon: Monitor },
  { id: 'tela', label: 'Vídeo e energia', icon: MonitorCog },
  { id: 'atualizacoes', label: 'Atualizações', icon: ArrowUpCircle },
  { id: 'rede', label: 'Rede e DNS', icon: Globe },
  { id: 'limpeza', label: 'Limpeza', icon: Trash2 },
  { id: 'programas', label: 'Programas', icon: Package },
  { id: 'saude', label: 'Saúde', icon: HeartPulse },
  { id: 'memoria', label: 'Memória', icon: MemoryStick },
  { id: 'benchmark', label: 'Benchmark', icon: Gauge },
  { id: 'monitor', label: 'Monitor', icon: Activity }
]

const appImportance = (app: AppConfig): ImportanceLevel =>
  classifyImportance({ name: app.name, path: app.command })

// Matiz semântico preservado (13.14): crítico=vermelho→danger · recomendado=âmbar→
// warning · opcional=azul→accent · inútil=cinza→neutral. Sem cores novas.
const IMPORTANCE_BADGE_TONE: Record<ImportanceLevel, 'danger' | 'warning' | 'accent' | 'neutral'> =
  {
    critico: 'danger',
    recomendado: 'warning',
    opcional: 'accent',
    inutil: 'neutral'
  }

const IMPORTANCE_DOT_CLASS: Record<ImportanceLevel, string> = {
  critico: 'bg-danger',
  recomendado: 'bg-warn',
  opcional: 'bg-accent',
  inutil: 'bg-ink-tertiary'
}

interface InicializacaoProps {
  pcName: string
  items: StartupItem[]
  importance: Record<string, ImportanceLevel>
  labels: typeof IMPORTANCE_LABELS
  onRemove: (item: StartupItem) => void
  onRemoveBatch: (items: StartupItem[]) => void
  onAdd: (app: AppConfig) => void
  onAddBatch: (apps: AppConfig[]) => void
  onToggle: (item: StartupItem, enabled: boolean) => Promise<StartupToggleResult>
  onReload: () => Promise<void>
  appsNotInStartup: AppConfig[]
  loading: boolean
}

export function Inicializacao({
  pcName,
  items,
  importance,
  labels,
  onRemove,
  onRemoveBatch,
  onAdd,
  onAddBatch,
  onToggle,
  onReload,
  appsNotInStartup,
  loading
}: InicializacaoProps): JSX.Element {
  // Entradas decorativas (header, seções, itens de lista) viram fade curto com reduce.
  const reduced = useReducedMotion()
  const [refreshing, setRefreshing] = useState(false)
  const [selectedToRemove, setSelectedToRemove] = useState<Set<string>>(new Set())
  const [selectedToAdd, setSelectedToAdd] = useState<Set<string>>(new Set())
  // Toggle em andamento (switch bloqueado) e erro inline; o toast global do App
  // continua sendo o canal para falhas de IPC.
  const [pendingToggleId, setPendingToggleId] = useState<string | null>(null)
  const [toggleError, setToggleError] = useState<string | null>(null)
  const [confirmToggle, setConfirmToggle] = useState<{
    item: StartupItem
    enabled: boolean
  } | null>(null)

  const [activeTab, setActiveTab] = useState<PcTab>('inicializacao')
  // A aba Atualizações só é montada na primeira visita — e fica montada (oculta)
  // depois disso, para não desmontar a fila de atualizações em andamento.
  const [atualizacoesMounted, setAtualizacoesMounted] = useState(false)
  // Vídeo e energia: montar uma vez evita recompilar o C# do script a cada troca de aba.
  const [telaMounted, setTelaMounted] = useState(false)

  // UWP nunca entra em remoção em lote (somente leitura).
  const removableItems = items.filter((item) => item.origin !== 'uwp')

  const handleRefresh = async (): Promise<void> => {
    setRefreshing(true)
    await onReload()
    setRefreshing(false)
  }

  const handleRemove = async (item: StartupItem): Promise<void> => {
    await onRemove(item)
  }

  const handleRemoveBatch = async (): Promise<void> => {
    const selected = removableItems.filter((i) => selectedToRemove.has(i.id))
    if (selected.length === 0) return
    await onRemoveBatch(selected)
    setSelectedToRemove(new Set())
  }

  const applyToggle = async (item: StartupItem, enabled: boolean): Promise<void> => {
    setPendingToggleId(item.id)
    setToggleError(null)
    try {
      const result = await onToggle(item, enabled)
      if (!result.success) {
        setToggleError(
          result.error ??
            `Não foi possível ${enabled ? 'ativar' : 'desativar'} "${item.name}" na inicialização.`
        )
      }
    } finally {
      setPendingToggleId(null)
    }
  }

  // Desativar item de sistema ou classificado como crítico pede confirmação.
  const requestToggle = (item: StartupItem, enabled: boolean): void => {
    if (!item.editable || item.origin === 'uwp') return
    const level = importance[item.id] ?? 'opcional'
    if (!enabled && (item.scope === 'sistema' || level === 'critico')) {
      setConfirmToggle({ item, enabled })
      return
    }
    void applyToggle(item, enabled)
  }

  const confirmToggleAction = (): void => {
    const pending = confirmToggle
    setConfirmToggle(null)
    if (pending) void applyToggle(pending.item, pending.enabled)
  }

  const handleAdd = async (app: AppConfig): Promise<void> => {
    await onAdd(app)
  }

  const handleAddBatch = async (): Promise<void> => {
    const selected = appsNotInStartup.filter((a) => selectedToAdd.has(a.id))
    if (selected.length === 0) return
    await onAddBatch(selected)
    setSelectedToAdd(new Set())
  }

  const toggleSelectRemove = (id: string): void => {
    setSelectedToRemove((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const toggleSelectAdd = (id: string): void => {
    setSelectedToAdd((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const selectAllRemove = (): void => {
    setSelectedToRemove(new Set(removableItems.map((i) => i.id)))
  }

  const clearSelectRemove = (): void => {
    setSelectedToRemove(new Set())
  }

  const selectAllAdd = (): void => {
    setSelectedToAdd(new Set(appsNotInStartup.map((a) => a.id)))
  }

  const goToTab = (tab: PcTab): void => {
    setActiveTab(tab)
    if (tab === 'atualizacoes') setAtualizacoesMounted(true)
    if (tab === 'tela') setTelaMounted(true)
  }

  const clearSelectAdd = (): void => {
    setSelectedToAdd(new Set())
  }

  const isRemoveSelectedAll =
    removableItems.length > 0 && removableItems.every((i) => selectedToRemove.has(i.id))
  const isAddSelectedAll =
    appsNotInStartup.length > 0 && appsNotInStartup.every((a) => selectedToAdd.has(a.id))

  const categoryColor = (category: string): string =>
    category === 'ai' ? 'text-accent' : 'text-ink-tertiary'

  return (
    <div className="mx-auto max-w-7xl space-y-6">
      {/* ── Header ───────────────────────────────────── */}
      <motion.div
        {...entranceProps(reduced, { y: -10 })}
        className="flex flex-col justify-between gap-4 md:flex-row md:items-center"
      >
        <div className="space-y-1">
          <h2 className="flex items-center gap-3 text-[28px] font-bold leading-9 tracking-tight text-ink-primary md:text-[32px] md:leading-10">
            <Monitor size={24} className="shrink-0 text-accent" aria-hidden="true" />
            {pcName}
          </h2>
          <p className="text-[13px] text-ink-secondary">Manutenção e inicialização do seu PC</p>
        </div>

        {activeTab === 'inicializacao' && (
          <Button
            variant="primary"
            size="md"
            onClick={handleRefresh}
            disabled={refreshing}
            className="shadow-elevation-1"
          >
            <RefreshCw size={14} className={refreshing ? 'animate-spin' : ''} aria-hidden="true" />
            {refreshing ? 'Atualizando...' : 'Sincronizar'}
          </Button>
        )}
      </motion.div>

      {/* ── Abas do hub "Manutenção do PC" ─────────────── */}
      <div
        role="tablist"
        aria-label="Seções do PC"
        className="flex flex-col gap-1 rounded-card border border-[var(--border-subtle)] bg-surface-1 p-1.5 sm:flex-row sm:flex-wrap"
      >
        {PC_TABS.map(({ id, label, icon: Icon }) => {
          const active = activeTab === id
          return (
            <button
              key={id}
              role="tab"
              aria-selected={active}
              onClick={() => goToTab(id)}
              className={`flex flex-1 items-center justify-center gap-2.5 rounded-control border px-5 py-2.5 text-xs font-semibold uppercase tracking-wider transition-colors duration-2 ${
                active
                  ? 'border-accent-border bg-accent-muted text-accent'
                  : 'border-transparent text-ink-secondary hover:bg-surface-2 hover:text-ink-primary'
              }`}
            >
              <Icon size={16} className="shrink-0" aria-hidden="true" />
              {label}
            </button>
          )
        })}
      </div>

      {/* ── Aba: Inicialização (conteúdo original, intacto) ── */}
      {activeTab === 'inicializacao' && (
        <>
          {/* ── Seção: iniciam com o PC ──────────────────── */}
          <motion.section {...entranceProps(reduced, { y: 10 })} className="space-y-3">
            {/* Cabeçalho com controles de lote */}
            <Card
              className={`flex flex-col justify-between gap-4 p-5 md:flex-row md:items-center ${
                selectedToRemove.size > 0 ? 'border-danger-border bg-danger-bg' : ''
              }`}
            >
              <div className="flex items-center gap-3">
                <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-control border border-[var(--border-subtle)] bg-surface-2 text-accent">
                  <Monitor size={16} aria-hidden="true" />
                </div>
                <div>
                  <h3 className="text-sm font-semibold text-ink-primary">
                    Iniciam com o {pcName} ({items.length})
                  </h3>
                  {selectedToRemove.size > 0 && (
                    <Badge tone="danger" className="mt-1.5">
                      {selectedToRemove.size} selecionado{selectedToRemove.size > 1 ? 's' : ''}
                    </Badge>
                  )}
                </div>
              </div>

              <div className="flex w-full items-center gap-2 md:w-auto">
                {selectedToRemove.size > 0 ? (
                  <>
                    <Button variant="ghost" size="sm" onClick={clearSelectRemove}>
                      Limpar seleção
                    </Button>
                    <Button variant="danger" size="sm" onClick={handleRemoveBatch}>
                      <Trash size={14} aria-hidden="true" /> Remover selecionados (
                      {selectedToRemove.size})
                    </Button>
                  </>
                ) : (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={isRemoveSelectedAll ? clearSelectRemove : selectAllRemove}
                  >
                    {isRemoveSelectedAll ? 'Selecionar nada' : 'Selecionar tudo'}
                  </Button>
                )}
              </div>
            </Card>

            {toggleError && (
              <p
                role="alert"
                className="rounded-card border border-danger-border bg-danger-bg px-4 py-3 text-xs text-danger"
              >
                {toggleError}
              </p>
            )}

            {loading && items.length === 0 ? (
              <Card>
                <LoadingState
                  label="Carregando itens de inicialização…"
                  hint="Lendo o registro, as pastas e os apps da Store."
                />
              </Card>
            ) : items.length === 0 ? (
              <EmptyState
                icon={Monitor}
                tone="muted"
                title={`Nenhum título configurado para iniciar com o ${pcName}.`}
                className="border-dashed p-10"
              />
            ) : (
              <div className="space-y-3">
                {items.map((item) => {
                  const level = importance[item.id] ?? 'opcional'
                  const meta = labels[level]
                  const isSelected = selectedToRemove.has(item.id)
                  const isUwp = item.origin === 'uwp'
                  const isEnabled = item.status === 'enabled'
                  return (
                    <motion.div
                      key={item.id}
                      {...entranceProps(reduced, { y: 10 })}
                      className={`group flex flex-col justify-between gap-4 rounded-card border bg-surface-1 p-4 transition-colors duration-2 md:flex-row md:items-center ${
                        isSelected
                          ? 'border-danger-border bg-danger-bg'
                          : 'border-[var(--border-subtle)]'
                      } ${isEnabled ? '' : 'opacity-70'}`}
                    >
                      {/* Checkbox de seleção — UWP não pode ser removido. */}
                      <div className="flex shrink-0 items-center">
                        {!isUwp && (
                          <input
                            type="checkbox"
                            checked={isSelected}
                            onChange={() => toggleSelectRemove(item.id)}
                            aria-label={`Selecionar ${item.name}`}
                            className="h-5 w-5 shrink-0 accent-accent"
                          />
                        )}
                      </div>

                      {/* ── Nome / caminho / origem ─────────── */}
                      <div className="flex min-w-0 flex-1 flex-col gap-4 md:flex-row md:items-center">
                        <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-control border border-[var(--border-subtle)] bg-surface-2">
                          <Monitor size={20} className="text-ink-tertiary" aria-hidden="true" />
                        </div>
                        <div className="flex min-w-0 flex-col">
                          <div
                            className="truncate text-sm font-semibold text-ink-primary"
                            title={item.name}
                          >
                            {item.name}
                          </div>
                          <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[10px] text-ink-tertiary">
                            <span className="flex items-center gap-1">
                              {STARTUP_ORIGIN_LABEL[item.origin]}
                            </span>
                            <span
                              aria-hidden="true"
                              className="h-2 w-px bg-[var(--border-subtle)]"
                            />
                            <span>{STARTUP_SCOPE_LABEL[item.scope]}</span>
                          </div>
                          {item.path && (
                            <code
                              className="mt-2 block truncate font-mono text-[10px] leading-tight text-ink-tertiary"
                              title={item.path}
                            >
                              {item.path}
                            </code>
                          )}
                          {item.detail && (
                            <p className="mt-1.5 text-[10px] leading-snug text-ink-tertiary">
                              {item.detail}
                            </p>
                          )}
                        </div>
                      </div>

                      {/* ── Importância (somente leitura) ────────────────────── */}
                      <div className="flex w-full shrink-0 flex-col gap-3 md:w-auto md:flex-row md:items-center">
                        <span className="text-[10px] font-semibold uppercase tracking-wider text-ink-tertiary">
                          Importância
                        </span>
                        <Badge tone={IMPORTANCE_BADGE_TONE[level]}>
                          <span
                            aria-hidden="true"
                            className={`h-2 w-2 rounded-pill ${IMPORTANCE_DOT_CLASS[level]}`}
                          />
                          {meta.label}
                        </Badge>
                      </div>

                      {/* ── Status + interruptor ───────────── */}
                      <div className="flex shrink-0 items-center gap-3">
                        <Badge tone={isEnabled ? 'success' : 'neutral'}>
                          {STARTUP_STATUS_LABEL[item.status]}
                        </Badge>
                        <Switch
                          checked={isEnabled}
                          onCheckedChange={(next) => requestToggle(item, next)}
                          disabled={!item.editable || isUwp || pendingToggleId === item.id}
                          aria-label={
                            isUwp
                              ? `${item.name}: ative ou desative em Configurações > Apps > Inicialização`
                              : `${isEnabled ? 'Desativar' : 'Ativar'} ${item.name} na inicialização`
                          }
                          title={
                            isUwp
                              ? 'Ative/desative em Configurações > Apps > Inicialização'
                              : undefined
                          }
                        />
                      </div>

                      {/* ── Ação individual (UWP é somente leitura) ── */}
                      {!isUwp && (
                        <div className="flex shrink-0 items-center gap-2">
                          <Button
                            variant="subtle-danger"
                            size="sm"
                            onClick={() => handleRemove(item)}
                          >
                            <Trash2 size={14} aria-hidden="true" /> Remover
                          </Button>
                        </div>
                      )}
                    </motion.div>
                  )
                })}
              </div>
            )}
          </motion.section>

          {/* ── Seção: não iniciam com o PC ────────────────── */}
          <motion.section {...entranceProps(reduced, { y: 10 })} className="space-y-3">
            <Card
              className={`flex flex-col justify-between gap-4 p-5 md:flex-row md:items-center ${
                selectedToAdd.size > 0 ? 'border-success-border bg-success-bg' : ''
              }`}
            >
              <div className="flex items-center gap-3">
                <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-control border border-[var(--border-subtle)] bg-surface-2 text-success">
                  <Plus size={16} aria-hidden="true" />
                </div>
                <div>
                  <h3 className="text-sm font-semibold text-ink-primary">
                    Não iniciam com o {pcName} ({appsNotInStartup.length})
                  </h3>
                  {selectedToAdd.size > 0 && (
                    <Badge tone="success" className="mt-1.5">
                      {selectedToAdd.size} selecionado{selectedToAdd.size > 1 ? 's' : ''}
                    </Badge>
                  )}
                </div>
              </div>

              <div className="flex w-full items-center gap-2 md:w-auto">
                {selectedToAdd.size > 0 ? (
                  <>
                    <Button variant="ghost" size="sm" onClick={clearSelectAdd}>
                      Limpar seleção
                    </Button>
                    <Button variant="primary" size="sm" onClick={handleAddBatch}>
                      <Plus size={14} aria-hidden="true" /> Adicionar selecionados (
                      {selectedToAdd.size})
                    </Button>
                  </>
                ) : (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={isAddSelectedAll ? clearSelectAdd : selectAllAdd}
                  >
                    {isAddSelectedAll ? 'Selecionar nada' : 'Selecionar tudo'}
                  </Button>
                )}
              </div>
            </Card>

            {appsNotInStartup.length === 0 ? (
              <EmptyState
                icon={Play}
                tone="success"
                title={`Todos os títulos já iniciam com o ${pcName}! 🎮`}
                className="border-dashed border-success-border p-10"
              />
            ) : (
              <div className="space-y-3">
                {appsNotInStartup.map((app) => {
                  const isSelected = selectedToAdd.has(app.id)
                  const appLevel = appImportance(app)
                  return (
                    <motion.div
                      key={app.id}
                      {...entranceProps(reduced, { y: 10 })}
                      className={`group flex flex-col justify-between gap-4 rounded-card border bg-surface-1 p-4 transition-colors duration-2 md:flex-row md:items-center ${
                        isSelected
                          ? 'border-success-border bg-success-bg'
                          : 'border-[var(--border-subtle)]'
                      }`}
                    >
                      {/* Checkbox de seleção */}
                      <div className="flex shrink-0 items-center">
                        <input
                          type="checkbox"
                          checked={isSelected}
                          onChange={() => toggleSelectAdd(app.id)}
                          aria-label={`Selecionar ${app.name}`}
                          className="h-5 w-5 shrink-0 accent-accent"
                        />
                      </div>

                      <div className="flex min-w-0 flex-1 flex-col gap-4 md:flex-row md:items-center">
                        <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-control border border-[var(--border-subtle)] bg-surface-2 text-lg">
                          <AppIcon
                            icon={app.icon}
                            alt={`Ícone de ${app.name}`}
                            imgClassName="h-full w-full object-contain"
                          />
                        </div>
                        <div className="flex min-w-0 flex-col">
                          <div
                            className="truncate text-sm font-semibold text-ink-primary"
                            title={app.name}
                          >
                            {app.name}
                          </div>
                          <div className="mt-1.5 flex items-center gap-2 text-[10px] text-ink-tertiary">
                            <span className={`font-semibold ${categoryColor(app.category)}`}>
                              {app.category.toUpperCase()}
                            </span>
                            <span
                              aria-hidden="true"
                              className="h-2 w-px bg-[var(--border-subtle)]"
                            />
                            <span>Configurado no Hub</span>
                          </div>
                          <code
                            className="mt-2 block truncate font-mono text-[10px] leading-tight text-ink-tertiary"
                            title={app.command}
                          >
                            {app.command}
                          </code>
                        </div>
                      </div>

                      {/* ── Importância (ao adicionar) ────────────────────── */}
                      <div className="flex w-full shrink-0 flex-col gap-3 md:w-auto md:flex-row md:items-center">
                        <span className="text-[10px] font-semibold uppercase tracking-wider text-ink-tertiary">
                          Importância
                        </span>
                        <Badge tone={IMPORTANCE_BADGE_TONE[appLevel]}>
                          <span
                            aria-hidden="true"
                            className={`h-2 w-2 rounded-pill ${IMPORTANCE_DOT_CLASS[appLevel]}`}
                          />
                          {labels[appLevel].label}
                        </Badge>
                      </div>

                      {/* ── Ação individual ───────────────── */}
                      <div className="flex shrink-0 items-center gap-2">
                        <Button variant="primary" size="sm" onClick={() => handleAdd(app)}>
                          <Play size={14} aria-hidden="true" /> Adicionar
                        </Button>
                      </div>
                    </motion.div>
                  )
                })}
              </div>
            )}
          </motion.section>

          {/* ── Legenda de importância ───────────────────── */}
          <motion.div
            {...entranceProps(reduced)}
            className="flex flex-wrap items-center gap-3 rounded-card border border-[var(--border-subtle)] bg-surface-1 p-5"
          >
            <span aria-hidden="true" className="h-6 w-[3px] rounded-pill bg-accent" />
            <span className="mr-3 text-[10px] font-semibold uppercase tracking-widest text-ink-tertiary">
              Níveis de importância
            </span>
            {IMPORTANCE_LEVELS.map((l) => {
              const m = labels[l]
              return (
                <span key={l} className="flex items-center gap-2">
                  <span
                    aria-hidden="true"
                    className={`h-2 w-2 rounded-pill ${IMPORTANCE_DOT_CLASS[l]}`}
                  />
                  <span className="text-[11px] font-semibold text-ink-secondary">{m.label}</span>
                  <span className="text-[10px] text-ink-tertiary">{m.subtitle}</span>
                </span>
              )
            })}
          </motion.div>

          {/* Confirmação só para desativar item de sistema/crítico; a ação é
              reversível (o valor Run/atalho continua intacto). */}
          {confirmToggle && (
            <Modal
              title="Desativar item de inicialização"
              onClose={() => setConfirmToggle(null)}
              footer={
                <>
                  <Button variant="ghost" size="sm" onClick={() => setConfirmToggle(null)}>
                    Cancelar
                  </Button>
                  <Button variant="danger" size="sm" onClick={confirmToggleAction}>
                    Desativar
                  </Button>
                </>
              }
            >
              <p className="text-sm leading-relaxed text-ink-secondary">
                Desativar <strong className="text-ink-primary">{confirmToggle.item.name}</strong>{' '}
                pode afetar recursos do sistema ou do aplicativo. O item continua na lista e pode
                ser ativado de novo a qualquer momento — nada é removido do registro ou da pasta de
                inicialização.
              </p>
            </Modal>
          )}
        </>
      )}

      {/* ── Aba: Vídeo e energia (escala/resolução + desligamento) — 1ª visita ── */}
      {telaMounted && (
        <div className={activeTab === 'tela' ? '' : 'hidden'}>
          <Suspense fallback={null}>
            <PcDisplay />
          </Suspense>
        </div>
      )}

      {/* ── Aba: Atualizações (winget) — montada na 1ª visita e mantida montada ── */}
      {atualizacoesMounted && (
        <div className={activeTab === 'atualizacoes' ? '' : 'hidden'}>
          <Suspense fallback={null}>
            <PcUpdates />
          </Suspense>
        </div>
      )}

      {/* ── Aba: Limpeza (temporários do sistema) ────────── */}
      {activeTab === 'limpeza' && <PcCleanup />}

      {/* ── Aba: Programas (registro Uninstall + lote + resíduos) ── */}
      {activeTab === 'programas' && (
        <Suspense fallback={null}>
          <PcProgramas />
        </Suspense>
      )}

      {/* ── Aba: Rede e DNS (teste + melhor DNS com UAC) ── */}
      {activeTab === 'rede' && (
        <Suspense fallback={null}>
          <PcRedeDns />
        </Suspense>
      )}

      {/* ── Aba: Saúde (Visão geral + Discos + Integridade do Windows) ── */}
      {activeTab === 'saude' && (
        <Suspense fallback={null}>
          <PcSaude onNavigateTab={goToTab} />
        </Suspense>
      )}

      {/* ── Aba: Memória (uso e otimizações por clique) ──── */}
      {activeTab === 'memoria' && (
        <Suspense fallback={null}>
          <PcMemory />
        </Suspense>
      )}

      {/* ── Aba: Benchmark de CPU ────────────────────────── */}
      {activeTab === 'benchmark' && (
        <Suspense fallback={null}>
          <PcBenchmark />
        </Suspense>
      )}

      {/* ── Aba: Monitor de hardware ─────────────────────── */}
      {activeTab === 'monitor' && (
        <Suspense fallback={null}>
          <PcMonitor />
        </Suspense>
      )}
    </div>
  )
}
