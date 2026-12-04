import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { motion } from 'framer-motion'
import { entranceProps, useReducedMotion } from '../lib/motion'
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  FolderOpen,
  Loader2,
  Package,
  RefreshCw,
  ShieldAlert,
  Store,
  Trash2,
  X
} from 'lucide-react'
import {
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorState,
  LoadingState,
  Modal,
  SearchInput,
  Select
} from './ui'
import type {
  ProgramaItem,
  ProgramaProgress,
  ProgramaResidue,
  ProgramaUninstallResult,
  ProgramasListResult
} from '../types'

type StatusFilter = 'todos' | 'desinstalaveis' | 'sem-desinstalador' | 'nao-suportado'

type Summary = { text: string; tone: 'ok' | 'warn' | 'error' }

interface ResidueState {
  loading: boolean
  id: string
  name: string
  items: ProgramaResidue[]
  error?: string
}

const STATUS_LABEL: Record<ProgramaItem['status'], string> = {
  ok: 'Disponível',
  'no-uninstaller': 'Sem desinstalador',
  unsupported: 'Não suportado'
}

const STATUS_TONE: Record<ProgramaItem['status'], 'success' | 'neutral' | 'warning'> = {
  ok: 'success',
  'no-uninstaller': 'neutral',
  unsupported: 'warning'
}

const SCOPE_LABEL: Record<ProgramaItem['scope'], string> = {
  machine: 'Máquina',
  user: 'Usuário',
  both: 'Máquina e usuário'
}

function formatBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes) || bytes <= 0) return '—'
  const gb = 1024 ** 3
  const mb = 1024 ** 2
  const kb = 1024
  if (bytes >= gb) return `${(bytes / gb).toFixed(2)} GB`
  if (bytes >= mb) return `${(bytes / mb).toFixed(1)} MB`
  return `${Math.max(1, Math.round(bytes / kb))} KB`
}

function resultName(result: ProgramaUninstallResult, items: ProgramaItem[]): string {
  if (result.name) return result.name
  return items.find((item) => item.id === result.id)?.name ?? 'Programa'
}

/** Checkbox nativo com acento (componente local; não há primitivo Checkbox). */
function SelectBox({
  checked,
  disabled,
  onToggle,
  label,
  indeterminate = false
}: {
  checked: boolean
  disabled?: boolean
  onToggle: () => void
  label: string
  indeterminate?: boolean
}): JSX.Element {
  const ref = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = indeterminate
  }, [indeterminate])
  return (
    <input
      ref={ref}
      type="checkbox"
      checked={checked}
      disabled={disabled}
      onChange={onToggle}
      aria-label={label}
      className="h-5 w-5 shrink-0 accent-accent disabled:cursor-not-allowed disabled:opacity-40"
    />
  )
}

/** Selo compacto do resultado de um item (desinstalação ou resíduos). */
function OutcomeBadge({ result }: { result: ProgramaUninstallResult }): JSX.Element {
  if (result.needsAdmin) {
    return (
      <Badge tone="warning" title={result.error}>
        <ShieldAlert size={11} aria-hidden="true" /> Precisa de administrador
      </Badge>
    )
  }
  if (result.ok) {
    return (
      <Badge tone="success">
        <CheckCircle2 size={11} aria-hidden="true" /> Concluído
        {result.needsReboot ? ' (reinicie)' : ''}
      </Badge>
    )
  }
  return (
    <Badge tone="danger" title={result.error}>
      <AlertTriangle size={11} aria-hidden="true" /> Erro
    </Badge>
  )
}

export function PcProgramas(): JSX.Element {
  const reduced = useReducedMotion()
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [items, setItems] = useState<ProgramaItem[]>([])

  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<StatusFilter>('todos')
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [confirm, setConfirm] = useState<ProgramaItem[] | null>(null)

  const [running, setRunning] = useState(false)
  const [queueIds, setQueueIds] = useState<string[]>([])
  const [progressById, setProgressById] = useState<Record<string, ProgramaProgress>>({})
  const [outcomes, setOutcomes] = useState<Record<string, ProgramaUninstallResult>>({})
  const [results, setResults] = useState<ProgramaUninstallResult[]>([])
  const [summary, setSummary] = useState<Summary | null>(null)
  const [adminBusyId, setAdminBusyId] = useState<string | null>(null)

  const [residueState, setResidueState] = useState<ResidueState | null>(null)
  const [residueSelected, setResidueSelected] = useState<Set<string>>(new Set())
  const [confirmResidues, setConfirmResidues] = useState<ProgramaResidue[] | null>(null)
  const [deletingResidues, setDeletingResidues] = useState(false)
  const [residueMessage, setResidueMessage] = useState<string | null>(null)

  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const applyListResult = useCallback((result: ProgramasListResult): void => {
    if (!result.ok) {
      setError(result.error)
      setItems([])
      return
    }
    setItems(result.items)
    setError(null)
    setSelected((previous) => {
      const next = new Set<string>()
      for (const id of previous) {
        const item = result.items.find((candidate) => candidate.id === id)
        if (item && item.status === 'ok') next.add(id)
      }
      return next
    })
  }, [])

  const load = useCallback(async (): Promise<void> => {
    try {
      const result = await window.api.programasList()
      if (!mountedRef.current) return
      applyListResult(result)
    } catch (err) {
      if (!mountedRef.current) return
      setError(
        err instanceof Error
          ? `Não foi possível listar os programas: ${err.message}`
          : 'Não foi possível listar os programas instalados.'
      )
    } finally {
      if (mountedRef.current) setLoading(false)
    }
  }, [applyListResult])

  // Busca inicial: setState acontece só nos callbacks da promise (não no corpo
  // síncrono do efeito), então a aba abre sem cascata de renders.
  useEffect(() => {
    let cancelled = false
    void window.api
      .programasList()
      .then((result) => {
        if (cancelled || !mountedRef.current) return
        applyListResult(result)
      })
      .catch((err: unknown) => {
        if (cancelled || !mountedRef.current) return
        setError(
          err instanceof Error
            ? `Não foi possível listar os programas: ${err.message}`
            : 'Não foi possível listar os programas instalados.'
        )
      })
      .finally(() => {
        if (!cancelled && mountedRef.current) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [applyListResult])

  useEffect(() => {
    return window.api.onProgramasProgress((progress) => {
      setProgressById((previous) => ({ ...previous, [progress.id]: progress }))
    })
  }, [])

  const filtered = useMemo(() => {
    const normalizedQuery = query.trim().toLowerCase()
    return items.filter((item) => {
      if (normalizedQuery) {
        const haystack = `${item.name} ${item.publisher ?? ''}`.toLowerCase()
        if (!haystack.includes(normalizedQuery)) return false
      }
      if (filter === 'desinstalaveis') return item.status === 'ok'
      if (filter === 'sem-desinstalador') return item.status === 'no-uninstaller'
      if (filter === 'nao-suportado') return item.status === 'unsupported'
      return true
    })
  }, [items, query, filter])

  const selectableVisible = filtered.filter((item) => item.status === 'ok')
  const selectedVisibleCount = selectableVisible.filter((item) => selected.has(item.id)).length
  const allVisibleSelected =
    selectableVisible.length > 0 && selectedVisibleCount === selectableVisible.length
  const someVisibleSelected = selectedVisibleCount > 0 && !allVisibleSelected

  const queueProgress = useMemo(() => {
    if (queueIds.length === 0) return null
    let done = 0
    for (const id of queueIds) {
      const progress = progressById[id]
      if (progress && progress.phase !== 'running') done += 1
    }
    return { done, total: queueIds.length }
  }, [queueIds, progressById])

  const currentItem = useMemo(
    () => items.find((item) => progressById[item.id]?.phase === 'running'),
    [items, progressById]
  )

  const toggleOne = (id: string): void => {
    if (running) return
    setSelected((previous) => {
      const next = new Set(previous)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const toggleAllVisible = (): void => {
    if (running) return
    setSelected((previous) => {
      const next = new Set(previous)
      if (allVisibleSelected) {
        for (const item of selectableVisible) next.delete(item.id)
      } else {
        for (const item of selectableVisible) next.add(item.id)
      }
      return next
    })
  }

  const selectedItems = items.filter((item) => selected.has(item.id) && item.status === 'ok')

  const runBatch = async (chosen: ProgramaItem[]): Promise<void> => {
    if (running || chosen.length === 0) return
    setConfirm(null)
    setRunning(true)
    setSummary(null)
    setResults([])
    setOutcomes({})
    setProgressById({})
    const ids = chosen.map((item) => item.id)
    setQueueIds(ids)

    try {
      const result = await window.api.programasUninstall({ ids })
      if (!mountedRef.current) return

      if (result.error && result.results.length === 0) {
        setSummary({ text: result.error, tone: 'error' })
        return
      }

      setResults(result.results)
      setOutcomes(Object.fromEntries(result.results.map((item) => [item.id, item])))

      const okCount = result.results.filter((item) => item.ok).length
      const adminCount = result.results.filter((item) => item.needsAdmin).length
      const errorCount = result.results.length - okCount - adminCount
      const parts = [`${okCount} desinstalado(s)`]
      if (adminCount > 0) parts.push(`${adminCount} aguardando administrador`)
      if (errorCount > 0) parts.push(`${errorCount} com erro`)
      setSummary({
        text: parts.join(', '),
        tone: adminCount > 0 || errorCount > 0 ? (okCount > 0 ? 'warn' : 'error') : 'ok'
      })
      setSelected(new Set())
    } catch (err) {
      if (!mountedRef.current) return
      setSummary({
        text:
          err instanceof Error
            ? `Não foi possível desinstalar: ${err.message}`
            : 'Não foi possível desinstalar os programas selecionados.',
        tone: 'error'
      })
    } finally {
      if (mountedRef.current) {
        setRunning(false)
        setQueueIds([])
        await load()
      }
    }
  }

  const runElevated = async (item: ProgramaItem): Promise<void> => {
    if (running || adminBusyId) return
    setAdminBusyId(item.id)
    setSummary(null)
    try {
      const result = await window.api.programasUninstallOne({ id: item.id, elevated: true })
      if (!mountedRef.current) return
      setOutcomes((previous) => ({ ...previous, [item.id]: result }))
      setResults((previous) => [result, ...previous.filter((entry) => entry.id !== item.id)])
      if (result.ok) {
        setSummary({ text: `${item.name} foi desinstalado.`, tone: 'ok' })
      } else {
        setSummary({
          text: result.error ?? `Não foi possível desinstalar ${item.name}.`,
          tone: 'error'
        })
      }
      await load()
    } catch (err) {
      if (!mountedRef.current) return
      setSummary({
        text:
          err instanceof Error
            ? `Não foi possível executar como administrador: ${err.message}`
            : 'Não foi possível executar como administrador.',
        tone: 'error'
      })
    } finally {
      if (mountedRef.current) setAdminBusyId(null)
    }
  }

  const openResiduesById = async (id: string, name: string): Promise<void> => {
    setResidueState({ loading: true, id, name, items: [] })
    setResidueSelected(new Set())
    setResidueMessage(null)
    try {
      const result = await window.api.programasResidues({ id })
      if (!mountedRef.current) return
      if (!result.ok) {
        setResidueState({
          loading: false,
          id,
          name,
          items: [],
          error: result.error
        })
        return
      }
      setResidueState({
        loading: false,
        id: result.id,
        name: result.name,
        items: result.residues
      })
    } catch (err) {
      if (!mountedRef.current) return
      setResidueState({
        loading: false,
        id,
        name,
        items: [],
        error:
          err instanceof Error
            ? `Não foi possível procurar resíduos: ${err.message}`
            : 'Não foi possível procurar resíduos.'
      })
    }
  }

  const openResidues = (item: ProgramaItem): void => {
    void openResiduesById(item.id, item.name)
  }

  const toggleResidue = (path: string): void => {
    if (deletingResidues) return
    setResidueSelected((previous) => {
      const next = new Set(previous)
      if (next.has(path)) next.delete(path)
      else next.add(path)
      return next
    })
  }

  const allResiduesSelected =
    residueState !== null &&
    residueState.items.length > 0 &&
    residueState.items.every((residue) => residueSelected.has(residue.path))
  const someResiduesSelected =
    residueState !== null &&
    residueState.items.some((residue) => residueSelected.has(residue.path)) &&
    !allResiduesSelected

  const toggleAllResidues = (): void => {
    if (!residueState || deletingResidues) return
    setResidueSelected(
      allResiduesSelected ? new Set() : new Set(residueState.items.map((item) => item.path))
    )
  }

  const runDeleteResidues = async (chosen: ProgramaResidue[]): Promise<void> => {
    if (deletingResidues || chosen.length === 0) return
    setConfirmResidues(null)
    setDeletingResidues(true)
    setResidueMessage(null)
    try {
      const result = await window.api.programasDeleteResidues({
        paths: chosen.map((item) => item.path)
      })
      if (!mountedRef.current) return

      if (result.deleted.length > 0) {
        const deleted = new Set(result.deleted.map((path) => path.toLowerCase()))
        setResidueState((previous) =>
          previous
            ? {
                ...previous,
                items: previous.items.filter((item) => !deleted.has(item.path.toLowerCase()))
              }
            : previous
        )
      }
      setResidueSelected(new Set())

      if (result.error && result.deleted.length === 0 && result.errors.length === 0) {
        setResidueMessage(result.error)
      } else if (result.errors.length > 0) {
        setResidueMessage(
          `${result.deleted.length} pasta(s) excluída(s); ${result.errors.length} falha(s). ${result.errors
            .map((item) => `${item.path}: ${item.error}`)
            .join(' · ')}`
        )
      } else {
        setResidueMessage(`${result.deleted.length} pasta(s) excluída(s).`)
      }
    } catch (err) {
      if (!mountedRef.current) return
      setResidueMessage(
        err instanceof Error
          ? `Não foi possível excluir os resíduos: ${err.message}`
          : 'Não foi possível excluir os resíduos.'
      )
    } finally {
      if (mountedRef.current) setDeletingResidues(false)
    }
  }

  const summaryStyles: Record<Summary['tone'], string> = {
    ok: 'border-success-border bg-success-bg text-success',
    warn: 'border-warn-border bg-warn-bg text-warn',
    error: 'border-danger-border bg-danger-bg text-danger'
  }

  let body: JSX.Element
  if (loading && items.length === 0) {
    body = (
      <Card className="p-12">
        <LoadingState
          label="Lendo os programas instalados…"
          hint="A lista vem do registro Uninstall do Windows."
          className="py-0"
        />
      </Card>
    )
  } else if (error && items.length === 0) {
    body = (
      <ErrorState
        title="Não foi possível listar os programas"
        message={error}
        onRetry={() => {
          setLoading(true)
          setError(null)
          void load()
        }}
        retryLabel="Tentar novamente"
      />
    )
  } else if (items.length === 0) {
    body = (
      <EmptyState
        icon={Package}
        tone="muted"
        title="Nenhum programa encontrado no registro"
        hint="Só entram apps desktop com entrada em Uninstall. Apps da Microsoft Store ficam de fora."
      />
    )
  } else if (filtered.length === 0) {
    body = (
      <EmptyState
        icon={Package}
        tone="muted"
        title="Nenhum programa corresponde ao filtro"
        hint="Limpe a busca ou troque o filtro para ver a lista completa."
      />
    )
  } else {
    body = (
      <div className="max-h-[520px] space-y-3 overflow-y-auto pr-1">
        {filtered.map((item) => {
          const outcome = outcomes[item.id]
          const progress = progressById[item.id]
          const isSelected = selected.has(item.id)
          const missingAdmin = outcome?.needsAdmin === true
          return (
            <motion.div
              key={item.id}
              {...entranceProps(reduced, { y: 10 })}
              className={`rounded-card border bg-surface-1 p-4 transition-colors duration-2 ${
                isSelected
                  ? 'border-accent-border bg-accent-muted'
                  : item.status === 'unsupported'
                    ? 'border-warn-border'
                    : 'border-[var(--border-subtle)]'
              }`}
            >
              <div className="flex flex-col gap-4 md:flex-row md:items-center">
                <div className="flex min-w-0 flex-1 items-center gap-4">
                  <SelectBox
                    checked={isSelected}
                    disabled={item.status !== 'ok' || running || adminBusyId !== null}
                    onToggle={() => toggleOne(item.id)}
                    label={`Selecionar ${item.name}`}
                  />
                  <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-control border border-[var(--border-subtle)] bg-surface-2">
                    <Package size={20} className="text-accent" aria-hidden="true" />
                  </div>
                  <div className="flex min-w-0 flex-col">
                    <div
                      className="truncate text-sm font-semibold text-ink-primary"
                      title={item.name}
                    >
                      {item.name}
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[10px] text-ink-tertiary">
                      <span>{item.publisher || 'Editor desconhecido'}</span>
                      {item.version && (
                        <>
                          <span aria-hidden="true" className="h-2 w-px bg-[var(--border-subtle)]" />
                          <span className="font-mono">{item.version}</span>
                        </>
                      )}
                      <span aria-hidden="true" className="h-2 w-px bg-[var(--border-subtle)]" />
                      <span>{formatBytes(item.estimatedSizeBytes)}</span>
                      <span aria-hidden="true" className="h-2 w-px bg-[var(--border-subtle)]" />
                      <span>{SCOPE_LABEL[item.scope]}</span>
                    </div>
                    {item.reason && item.status !== 'ok' && (
                      <p className="mt-1 text-[10px] leading-relaxed text-ink-tertiary">
                        {item.reason}
                      </p>
                    )}
                    {progress?.phase === 'running' && (
                      <p className="mt-1 flex items-center gap-1.5 text-[10px] font-semibold text-accent">
                        <Loader2 size={11} className="animate-spin" aria-hidden="true" />
                        Desinstalando…
                      </p>
                    )}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2 pl-10 md:justify-end md:pl-0">
                  <Badge tone={STATUS_TONE[item.status]} title={item.reason}>
                    {STATUS_LABEL[item.status]}
                  </Badge>
                  {outcome && <OutcomeBadge result={outcome} />}
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => openResidues(item)}
                    disabled={running || deletingResidues}
                  >
                    <FolderOpen size={13} aria-hidden="true" /> Resíduos
                  </Button>
                  {missingAdmin && (
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => void runElevated(item)}
                      disabled={running || adminBusyId !== null}
                    >
                      {adminBusyId === item.id ? (
                        <Loader2 size={13} className="animate-spin" aria-hidden="true" />
                      ) : (
                        <ShieldAlert size={13} aria-hidden="true" />
                      )}
                      Executar como administrador
                    </Button>
                  )}
                </div>
              </div>
            </motion.div>
          )
        })}
      </div>
    )
  }

  return (
    <div className="space-y-4">
      {summary && (
        <div
          role="status"
          className={`flex items-center justify-between gap-3 rounded-card border px-4 py-3 ${summaryStyles[summary.tone]}`}
        >
          <div className="flex min-w-0 items-center gap-2">
            {summary.tone === 'ok' ? (
              <CheckCircle2 size={16} className="shrink-0" aria-hidden="true" />
            ) : (
              <AlertTriangle size={16} className="shrink-0" aria-hidden="true" />
            )}
            <p className="text-[12px] font-semibold">{summary.text}</p>
          </div>
          <button
            type="button"
            onClick={() => setSummary(null)}
            className="shrink-0 rounded-sm p-0.5 opacity-70 transition-opacity duration-2 hover:opacity-100"
            aria-label="Fechar aviso"
          >
            <X size={14} aria-hidden="true" />
          </button>
        </div>
      )}

      <Card className="space-y-4 p-5">
        <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
          <div className="flex items-center gap-3">
            <Package size={18} className="shrink-0 text-accent" aria-hidden="true" />
            <div>
              <h3 className="text-sm font-semibold text-ink-primary">
                {items.length} programa{items.length === 1 ? '' : 's'} no registro
              </h3>
              <p className="mt-0.5 text-[10px] text-ink-tertiary">
                Desinstalação sequencial, um item por vez — com resultado individual.
              </p>
            </div>
          </div>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => {
              setLoading(true)
              setError(null)
              void load()
            }}
            disabled={loading || running}
          >
            <RefreshCw size={14} className={loading ? 'animate-spin' : ''} aria-hidden="true" />
            {loading ? 'Atualizando…' : 'Atualizar lista'}
          </Button>
        </div>

        <div className="flex flex-col gap-3 border-t border-[var(--border-subtle)] pt-4 sm:flex-row sm:items-end">
          <div className="flex-1">
            <SearchInput
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Buscar por nome ou editor…"
              aria-label="Buscar programas"
              disabled={running}
            />
          </div>
          <div className="w-full sm:w-56">
            <Select
              value={filter}
              onChange={(event) => setFilter(event.target.value as StatusFilter)}
              aria-label="Filtrar programas"
              disabled={running}
            >
              <option value="todos">Todos os programas</option>
              <option value="desinstalaveis">Com desinstalador</option>
              <option value="sem-desinstalador">Sem desinstalador</option>
              <option value="nao-suportado">Não suportados</option>
            </Select>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border-subtle)] pt-4">
          <div className="flex items-center gap-2">
            <SelectBox
              checked={allVisibleSelected}
              indeterminate={someVisibleSelected}
              disabled={running || selectableVisible.length === 0}
              onToggle={toggleAllVisible}
              label="Selecionar todos os programas disponíveis"
            />
            <button
              type="button"
              onClick={toggleAllVisible}
              disabled={running || selectableVisible.length === 0}
              className="text-[11px] font-semibold text-ink-secondary transition-colors duration-2 hover:text-ink-primary disabled:cursor-not-allowed disabled:opacity-50"
              aria-pressed={allVisibleSelected}
            >
              Selecionar todos
            </button>
          </div>

          {running && queueProgress ? (
            <div className="flex min-w-[220px] max-w-md flex-1 flex-col gap-1.5">
              <div className="flex items-center gap-3">
                <div
                  className="h-2 flex-1 overflow-hidden rounded-pill bg-surface-2"
                  role="progressbar"
                  aria-valuemin={0}
                  aria-valuemax={queueProgress.total}
                  aria-valuenow={queueProgress.done}
                  aria-valuetext={`${queueProgress.done} de ${queueProgress.total} concluídos`}
                  aria-label="Progresso das desinstalações"
                >
                  <div
                    className="h-full bg-accent transition-all duration-3"
                    style={{ width: `${(queueProgress.done / queueProgress.total) * 100}%` }}
                  />
                </div>
                <span className="tnum whitespace-nowrap text-[10px] font-semibold text-ink-secondary">
                  {queueProgress.done}/{queueProgress.total}
                </span>
              </div>
              <span className="truncate text-[10px] text-ink-tertiary" title={currentItem?.name}>
                {currentItem ? `Desinstalando: ${currentItem.name}` : 'Preparando a fila…'}
              </span>
            </div>
          ) : (
            <Button
              variant="danger"
              size="sm"
              onClick={() => setConfirm(selectedItems)}
              disabled={selectedItems.length === 0 || running}
            >
              <Trash2 size={14} aria-hidden="true" /> Desinstalar selecionados (
              {selectedItems.length})
            </Button>
          )}
        </div>
      </Card>

      {selectedItems.length > 0 && !running && (
        <p className="flex items-center gap-2 px-1 text-[10px] text-ink-tertiary">
          <ShieldAlert size={12} className="shrink-0" aria-hidden="true" />
          {selectedItems.length} programa{selectedItems.length > 1 ? 's' : ''} selecionado
          {selectedItems.length > 1 ? 's' : ''}. A desinstalação é definitiva e pedirá confirmação.
        </p>
      )}

      {body}

      {results.length > 0 && (
        <Card className="space-y-3 p-5">
          <div className="flex items-center justify-between gap-3">
            <h3 className="text-sm font-semibold text-ink-primary">Resultado por item</h3>
            <button
              type="button"
              onClick={() => setResults([])}
              className="rounded-sm p-0.5 text-ink-tertiary transition-colors duration-2 hover:text-ink-primary"
              aria-label="Limpar resultados"
            >
              <X size={14} aria-hidden="true" />
            </button>
          </div>
          <div className="space-y-2">
            {results.map((result) => {
              const item = items.find((candidate) => candidate.id === result.id)
              const name = resultName(result, items)
              return (
                <div
                  key={result.id}
                  className="rounded-control border border-[var(--border-subtle)] bg-surface-2/40 px-3 py-2.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="min-w-0 truncate text-[12px] font-semibold text-ink-primary">
                      {name}
                    </span>
                    <div className="flex items-center gap-2">
                      <OutcomeBadge result={result} />
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => void openResiduesById(result.id, name)}
                        disabled={running || deletingResidues}
                      >
                        <FolderOpen size={12} aria-hidden="true" /> Resíduos
                      </Button>
                      {result.needsAdmin && item && (
                        <Button
                          variant="secondary"
                          size="sm"
                          onClick={() => void runElevated(item)}
                          disabled={running || adminBusyId !== null}
                        >
                          {adminBusyId === item.id ? (
                            <Loader2 size={12} className="animate-spin" aria-hidden="true" />
                          ) : (
                            <ShieldAlert size={12} aria-hidden="true" />
                          )}
                          Executar como administrador
                        </Button>
                      )}
                    </div>
                  </div>
                  {result.error && (
                    <p className="mt-1.5 text-[10px] leading-relaxed text-ink-secondary">
                      {result.error}
                    </p>
                  )}
                  {result.detail && result.error && (
                    <details className="mt-1.5">
                      <summary className="cursor-pointer text-[10px] font-semibold uppercase tracking-wider text-ink-tertiary">
                        Detalhes
                      </summary>
                      <pre className="mt-1.5 max-h-32 overflow-auto whitespace-pre-wrap break-all rounded-control border border-[var(--border-subtle)] bg-surface-sunken p-2 font-mono text-[10px] leading-relaxed text-ink-secondary">
                        {result.detail}
                      </pre>
                    </details>
                  )}
                </div>
              )
            })}
          </div>
        </Card>
      )}

      {residueState && (
        <Card className="space-y-4 p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <FolderOpen size={18} className="shrink-0 text-accent" aria-hidden="true" />
              <div>
                <h3 className="text-sm font-semibold text-ink-primary">
                  Resíduos de {residueState.name}
                </h3>
                <p className="mt-0.5 text-[10px] text-ink-tertiary">
                  Pastas de cache/configuração encontradas. Chaves de registro, serviços e tarefas
                  não são alterados.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                setResidueState(null)
                setResidueSelected(new Set())
                setResidueMessage(null)
              }}
              className="rounded-sm p-0.5 text-ink-tertiary transition-colors duration-2 hover:text-ink-primary"
              aria-label="Fechar resíduos"
            >
              <X size={14} aria-hidden="true" />
            </button>
          </div>

          {residueState.loading && (
            <LoadingState label="Procurando resíduos…" className="py-4" size={24} />
          )}

          {!residueState.loading && residueState.error && (
            <p role="alert" className="text-[11px] text-danger">
              {residueState.error}
            </p>
          )}

          {!residueState.loading && !residueState.error && residueState.items.length === 0 && (
            <p className="text-[11px] text-ink-secondary">
              Nenhuma pasta de resíduo encontrada nas raízes permitidas.
            </p>
          )}

          {!residueState.loading && residueState.items.length > 0 && (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-3">
                <div className="flex items-center gap-2">
                  <SelectBox
                    checked={allResiduesSelected}
                    indeterminate={someResiduesSelected}
                    disabled={deletingResidues}
                    onToggle={toggleAllResidues}
                    label="Selecionar todos os resíduos"
                  />
                  <span className="text-[10px] text-ink-tertiary">
                    {residueState.items.length} pasta(s) encontrada(s)
                  </span>
                </div>
                <Button
                  variant="danger"
                  size="sm"
                  onClick={() =>
                    setConfirmResidues(
                      residueState.items.filter((item) => residueSelected.has(item.path))
                    )
                  }
                  disabled={residueSelected.size === 0 || deletingResidues}
                >
                  {deletingResidues ? (
                    <Loader2 size={13} className="animate-spin" aria-hidden="true" />
                  ) : (
                    <Trash2 size={13} aria-hidden="true" />
                  )}
                  Excluir selecionados ({residueSelected.size})
                </Button>
              </div>

              <div className="space-y-2">
                {residueState.items.map((residue) => {
                  const checked = residueSelected.has(residue.path)
                  return (
                    <div
                      key={residue.path}
                      className={`flex items-start gap-3 rounded-control border px-3 py-2.5 ${
                        checked
                          ? 'border-danger-border bg-danger-bg'
                          : 'border-[var(--border-subtle)] bg-surface-2/40'
                      }`}
                    >
                      <SelectBox
                        checked={checked}
                        disabled={deletingResidues}
                        onToggle={() => toggleResidue(residue.path)}
                        label={`Selecionar resíduo ${residue.path}`}
                      />
                      <div className="min-w-0 flex-1">
                        <code
                          className="block truncate font-mono text-[10px] text-ink-secondary"
                          title={residue.path}
                        >
                          {residue.path}
                        </code>
                        <p className="mt-1 text-[10px] text-ink-tertiary">
                          {formatBytes(residue.sizeBytes)}
                          {residue.truncated ? ' (medição parcial)' : ''}
                        </p>
                      </div>
                    </div>
                  )
                })}
              </div>
            </>
          )}

          {residueMessage && (
            <p
              role="status"
              className="rounded-control border border-[var(--border-subtle)] bg-surface-2 px-3 py-2 text-[11px] text-ink-secondary"
            >
              {residueMessage}
            </p>
          )}
        </Card>
      )}

      <Card className="flex items-start gap-3 p-4">
        <Store size={16} className="mt-0.5 shrink-0 text-ink-tertiary" aria-hidden="true" />
        <p className="text-[11px] leading-relaxed text-ink-tertiary">
          Apps da Microsoft Store não aparecem nesta lista: para removê-los, use a{' '}
          <span className="font-semibold text-ink-secondary">Microsoft Store</span>.
        </p>
      </Card>

      {confirm && (
        <Modal
          title="Desinstalar programas?"
          onClose={() => setConfirm(null)}
          footer={
            <>
              <Button variant="ghost" onClick={() => setConfirm(null)}>
                Cancelar
              </Button>
              <Button variant="danger" onClick={() => void runBatch(confirm)}>
                <Trash2 size={14} aria-hidden="true" /> Desinstalar {confirm.length}
              </Button>
            </>
          }
        >
          <div className="space-y-3">
            <p className="text-[12px] leading-relaxed text-ink-secondary">
              Esta ação é definitiva. O Windows vai desinstalar os programas abaixo, um por vez.
              Feche os programas antes de continuar.
            </p>
            <ul className="max-h-56 space-y-1.5 overflow-y-auto rounded-control border border-[var(--border-subtle)] bg-surface-sunken p-3">
              {confirm.map((item) => (
                <li key={item.id} className="flex items-start gap-2 text-[12px] text-ink-primary">
                  <ChevronRight
                    size={12}
                    className="mt-1 shrink-0 text-danger"
                    aria-hidden="true"
                  />
                  <span className="min-w-0">
                    <span className="font-semibold">{item.name}</span>
                    {item.publisher && (
                      <span className="text-ink-tertiary"> · {item.publisher}</span>
                    )}
                  </span>
                </li>
              ))}
            </ul>
            <p className="text-[10px] text-ink-tertiary">
              Desinstaladores MSI (e alguns EXE) pedem permissão de administrador individualmente.
            </p>
          </div>
        </Modal>
      )}

      {confirmResidues && (
        <Modal
          title="Excluir pastas de resíduos?"
          onClose={() => setConfirmResidues(null)}
          footer={
            <>
              <Button variant="ghost" onClick={() => setConfirmResidues(null)}>
                Cancelar
              </Button>
              <Button variant="danger" onClick={() => void runDeleteResidues(confirmResidues)}>
                <Trash2 size={14} aria-hidden="true" /> Excluir {confirmResidues.length}
              </Button>
            </>
          }
        >
          <div className="space-y-3">
            <p className="text-[12px] leading-relaxed text-ink-secondary">
              As pastas abaixo serão apagadas do disco. Essa ação não pode ser desfeita.
            </p>
            <ul className="max-h-56 space-y-1.5 overflow-y-auto rounded-control border border-[var(--border-subtle)] bg-surface-sunken p-3">
              {confirmResidues.map((residue) => (
                <li key={residue.path} className="flex items-start gap-2">
                  <ChevronDown
                    size={12}
                    className="mt-0.5 shrink-0 text-danger"
                    aria-hidden="true"
                  />
                  <span className="min-w-0">
                    <code className="block break-all font-mono text-[10px] text-ink-primary">
                      {residue.path}
                    </code>
                    <span className="text-[10px] text-ink-tertiary">
                      {formatBytes(residue.sizeBytes)}
                      {residue.truncated ? ' (medição parcial)' : ''}
                    </span>
                  </span>
                </li>
              ))}
            </ul>
          </div>
        </Modal>
      )}
    </div>
  )
}
