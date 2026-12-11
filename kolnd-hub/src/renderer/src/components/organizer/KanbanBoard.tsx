import { useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertTriangle,
  FilterX,
  ListChecks,
  Plus,
  RefreshCw,
  Search,
  Settings2
} from 'lucide-react'
import { Button, Card, Input, Modal, Select, Toast } from '../ui'
import {
  normalizeOrganizerState,
  type OrganizerFrente,
  type OrganizerFrenteInput,
  type OrganizerFrenteUpdateInput,
  type OrganizerListId,
  type OrganizerMilestone,
  type OrganizerMilestoneInput,
  type OrganizerMilestoneUpdateInput,
  type OrganizerPriority,
  type OrganizerState,
  type OrganizerTask,
  type OrganizerTaskCreateInput,
  type OrganizerTaskUpdateInput
} from '../../../../shared/organizador'
import { KanbanColumn } from './KanbanColumn'
import { KanbanManagePanel } from './KanbanManagePanel'
import { KanbanTaskModal } from './KanbanTaskModal'
import {
  EMPTY_KANBAN_FILTER,
  KANBAN_COLUMNS,
  PRIORITY_LABELS,
  filterOrganizerTasks,
  groupTasksByList,
  hasActiveFilter,
  moveTaskOptimistically,
  removeTaskFromState,
  upsertTask,
  type KanbanFilter
} from './kanban'

type ModalState =
  { modo: 'criar'; lista: OrganizerListId } | { modo: 'editar'; task: OrganizerTask } | null

interface Aviso {
  id: number
  texto: string
  kind: 'success' | 'error' | 'info'
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

/**
 * Revalida o snapshot vindo do main antes de usar. Uma resposta que não seja
 * o contrato do organizador vira erro honesto — nunca um board vazio fake.
 */
function readSnapshot(value: unknown): OrganizerState | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const raw = value as Record<string, unknown>
  if (!Array.isArray(raw.tarefas) || !Array.isArray(raw.frentes) || !Array.isArray(raw.marcos)) {
    return null
  }
  return normalizeOrganizerState(value)
}

/**
 * Quadro Kanban do Organizador com as quatro listas fixas.
 *
 * Todas as escritas passam pelo IPC da task 00 (que valida de novo); o board
 * aplica o move de forma otimista e recarrega o snapshot em caso de conflito.
 * O evento `organizador:changed` é a única fonte de atualização vinda do main.
 */
export function KanbanBoard(): JSX.Element {
  const [state, setState] = useState<OrganizerState | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [filter, setFilter] = useState<KanbanFilter>(EMPTY_KANBAN_FILTER)
  const [modal, setModal] = useState<ModalState>(null)
  const [deleteTask, setDeleteTask] = useState<OrganizerTask | null>(null)
  const [removendo, setRemovendo] = useState(false)
  const [manageOpen, setManageOpen] = useState(false)
  const [aviso, setAviso] = useState<Aviso | null>(null)
  const [anuncio, setAnuncio] = useState('')
  const stateRef = useRef<OrganizerState | null>(null)

  useEffect(() => {
    stateRef.current = state
  }, [state])

  const notify = (texto: string, kind: Aviso['kind'] = 'info', anunciar = false): void => {
    setAviso({ id: Date.now(), texto, kind })
    if (anunciar) setAnuncio(texto)
  }

  const refresh = async (): Promise<OrganizerState | null> => {
    try {
      const raw = await window.api.organizadorGet()
      const next = readSnapshot(raw)
      if (!next) throw new Error('O Organizador devolveu dados inválidos.')
      setState(next)
      stateRef.current = next
      setLoadError(null)
      return next
    } catch (err) {
      setLoadError(errorMessage(err))
      return null
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    let mounted = true

    const carregar = async (): Promise<void> => {
      try {
        const raw = await window.api.organizadorGet()
        const next = readSnapshot(raw)
        if (!next) throw new Error('O Organizador devolveu dados inválidos.')
        if (!mounted) return
        setState(next)
        stateRef.current = next
        setLoadError(null)
      } catch (err) {
        if (mounted) setLoadError(errorMessage(err))
      } finally {
        if (mounted) setLoading(false)
      }
    }

    void carregar()

    const subscribe = window.api.onOrganizadorChanged
    const unsubscribe =
      typeof subscribe === 'function'
        ? subscribe((snapshot) => {
            if (!mounted) return
            const next = readSnapshot(snapshot)
            // Evento malformado é ignorado; o snapshot anterior continua válido.
            if (!next) return
            setState(next)
            stateRef.current = next
            setLoadError(null)
            setLoading(false)
          })
        : (): void => undefined

    return (): void => {
      mounted = false
      unsubscribe()
    }
  }, [])

  const groups = useMemo(() => groupTasksByList(state?.tarefas ?? []), [state])
  const filteredTasks = useMemo(
    () => filterOrganizerTasks(state?.tarefas ?? [], filter),
    [state, filter]
  )
  const filteredGroups = useMemo(() => groupTasksByList(filteredTasks), [filteredTasks])
  const filtroAtivo = hasActiveFilter(filter)

  const listaLabel = (lista: OrganizerListId): string =>
    KANBAN_COLUMNS.find((coluna) => coluna.id === lista)?.titulo ?? lista

  const moverParaIndice = async (
    task: OrganizerTask,
    lista: OrganizerListId,
    indice: number
  ): Promise<void> => {
    const atual = stateRef.current
    if (!atual) return

    let otimista: OrganizerState
    try {
      otimista = moveTaskOptimistically(atual, task.id, lista, indice)
    } catch (err) {
      notify(errorMessage(err), 'error', true)
      return
    }
    setState(otimista)
    stateRef.current = otimista

    try {
      const movida = await window.api.organizadorMoveTask({
        id: task.id,
        lista,
        indice,
        versaoEsperada: task.versao
      })
      setState((prev) => {
        const next = prev ? upsertTask(prev, movida) : prev
        stateRef.current = next
        return next
      })

      const frente = atual.frentes.find((item) => item.id === task.frenteId)
      const limite = frente?.wipLimit ?? 1
      const emExecutando = atual.tarefas.filter(
        (item) => item.lista === 'executando' && item.frenteId === task.frenteId
      ).length
      const totalNoDestino =
        lista === 'executando' ? emExecutando + (task.lista === 'executando' ? 0 : 1) : 0
      const avisoWip =
        lista === 'executando' && totalNoDestino > limite
          ? ` Atenção: ${frente?.nome ?? 'a frente'} já tem ${totalNoDestino} tarefas em Executando.`
          : ''
      notify(
        `Tarefa "${task.titulo}" movida para ${listaLabel(lista)}.${avisoWip}`,
        avisoWip ? 'info' : 'success',
        true
      )
    } catch (err) {
      notify(`Não foi possível mover a tarefa: ${errorMessage(err)}`, 'error', true)
      await refresh()
    }
  }

  const handleMove = (
    task: OrganizerTask,
    lista: OrganizerListId,
    posicao: 'inicio' | 'fim'
  ): void => {
    const atual = stateRef.current
    if (!atual) return
    const quantidade = atual.tarefas.filter(
      (item) => item.lista === lista && item.id !== task.id
    ).length
    void moverParaIndice(task, lista, posicao === 'inicio' ? 0 : quantidade)
  }

  const handleDropTask = (taskId: string, lista: OrganizerListId, indice: number): void => {
    const task = stateRef.current?.tarefas.find((item) => item.id === taskId)
    if (!task) return
    void moverParaIndice(task, lista, indice)
  }

  const handleCreate = async (input: OrganizerTaskCreateInput): Promise<void> => {
    const criada = await window.api.organizadorCreateTask(input)
    setState((prev) => {
      const next = prev ? upsertTask(prev, criada) : prev
      stateRef.current = next
      return next
    })
    notify(`Tarefa "${criada.titulo}" criada em ${listaLabel(criada.lista)}.`, 'success', true)
  }

  const handleUpdate = async (
    task: OrganizerTask,
    patch: OrganizerTaskUpdateInput
  ): Promise<void> => {
    try {
      const atualizada = await window.api.organizadorUpdateTask({
        id: task.id,
        patch,
        versaoEsperada: task.versao
      })
      setState((prev) => {
        const next = prev ? upsertTask(prev, atualizada) : prev
        stateRef.current = next
        return next
      })
      notify(`Tarefa "${atualizada.titulo}" salva.`, 'success', true)
    } catch (err) {
      const mensagem = errorMessage(err)
      if (mensagem.includes('alterada por outra sessão')) {
        const atualizado = await refresh()
        const fresca = atualizado?.tarefas.find((item) => item.id === task.id)
        if (fresca) setModal({ modo: 'editar', task: fresca })
        notify('A tarefa mudou; revise antes de salvar.', 'error')
      }
      throw err
    }
  }

  const handleConfirmarRemocao = async (): Promise<void> => {
    if (!deleteTask) return
    setRemovendo(true)
    try {
      await window.api.organizadorRemoveTask({ id: deleteTask.id, confirmado: true })
      setState((prev) => {
        const next = prev ? removeTaskFromState(prev, deleteTask.id) : prev
        stateRef.current = next
        return next
      })
      notify(`Tarefa "${deleteTask.titulo}" excluída.`, 'success', true)
      setDeleteTask(null)
    } catch (err) {
      notify(`Não foi possível excluir a tarefa: ${errorMessage(err)}`, 'error')
    } finally {
      setRemovendo(false)
    }
  }

  const atualizarFrentes = (frentes: OrganizerFrente[]): void => {
    setState((prev) => {
      const next = prev ? normalizeOrganizerState({ ...prev, frentes }) : prev
      stateRef.current = next
      return next
    })
  }

  const atualizarMarcos = (marcos: OrganizerMilestone[]): void => {
    setState((prev) => {
      const next = prev ? normalizeOrganizerState({ ...prev, marcos }) : prev
      stateRef.current = next
      return next
    })
  }

  const handleCreateFrente = async (input: OrganizerFrenteInput): Promise<void> => {
    const criada = await window.api.organizadorCreateFrente(input)
    const atual = stateRef.current
    if (atual) atualizarFrentes([...atual.frentes, criada])
    notify(`Frente "${criada.nome}" criada.`, 'success')
  }

  const handleUpdateFrente = async (
    id: string,
    patch: OrganizerFrenteUpdateInput
  ): Promise<void> => {
    const atualizada = await window.api.organizadorUpdateFrente({ id, patch })
    const atual = stateRef.current
    if (atual) {
      atualizarFrentes(atual.frentes.map((frente) => (frente.id === id ? atualizada : frente)))
    }
    notify(`Frente "${atualizada.nome}" salva.`, 'success')
  }

  const handleRemoveFrente = async (frente: OrganizerFrente): Promise<void> => {
    await window.api.organizadorRemoveFrente({ id: frente.id, confirmado: true })
    const atual = stateRef.current
    if (atual) atualizarFrentes(atual.frentes.filter((item) => item.id !== frente.id))
    notify(`Frente "${frente.nome}" removida.`, 'success')
  }

  const handleCreateMilestone = async (input: OrganizerMilestoneInput): Promise<void> => {
    const criado = await window.api.organizadorCreateMilestone(input)
    const atual = stateRef.current
    if (atual) atualizarMarcos([...atual.marcos, criado])
    notify(`Marco "${criado.titulo}" criado.`, 'success')
  }

  const handleUpdateMilestone = async (
    marco: OrganizerMilestone,
    patch: OrganizerMilestoneUpdateInput
  ): Promise<void> => {
    const atualizado = await window.api.organizadorUpdateMilestone({
      id: marco.id,
      patch,
      confirmado: patch.status === 'congelado' ? true : undefined
    })
    const atual = stateRef.current
    if (atual) {
      atualizarMarcos(atual.marcos.map((item) => (item.id === marco.id ? atualizado : item)))
    }
    notify(`Marco "${atualizado.titulo}" salvo.`, 'success')
  }

  const handleRemoveMilestone = async (marco: OrganizerMilestone): Promise<void> => {
    await window.api.organizadorRemoveMilestone({ id: marco.id, confirmado: true })
    const atual = stateRef.current
    if (atual) atualizarMarcos(atual.marcos.filter((item) => item.id !== marco.id))
    notify(`Marco "${marco.titulo}" removido.`, 'success')
  }

  const limparFiltros = (): void => setFilter(EMPTY_KANBAN_FILTER)

  if (loading && !state) {
    return (
      <div role="status" className="flex items-center gap-3 text-sm text-ink-secondary">
        <RefreshCw
          size={16}
          aria-hidden="true"
          className="animate-spin motion-reduce:animate-none"
        />
        Carregando tarefas…
      </div>
    )
  }

  if (loadError && !state) {
    return (
      <Card className="flex flex-col items-start gap-3 p-6">
        <div className="flex items-center gap-2 text-danger">
          <AlertTriangle size={18} aria-hidden="true" />
          <h2 className="text-sm font-semibold">Não foi possível carregar o Organizador</h2>
        </div>
        <p className="text-xs leading-relaxed text-ink-secondary">{loadError}</p>
        <Button variant="secondary" onClick={() => void refresh()}>
          <RefreshCw size={14} aria-hidden="true" />
          Tentar novamente
        </Button>
      </Card>
    )
  }

  return (
    <div className="flex h-full min-h-0 flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-xl font-semibold tracking-tight text-ink-primary">
            <ListChecks size={20} aria-hidden="true" className="text-accent" />
            Organizador
          </h1>
          <p className="mt-1 text-xs text-ink-secondary">
            Quatro listas fixas: Backlog, Executando, Pronto e Finalizado. Arraste os cards ou use
            “Mover para…” no card.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="secondary" onClick={() => setManageOpen(true)}>
            <Settings2 size={14} aria-hidden="true" />
            Frentes e marcos
          </Button>
          <Button
            variant="primary"
            onClick={() => setModal({ modo: 'criar', lista: 'backlog' })}
            disabled={!state || state.frentes.length === 0}
          >
            <Plus size={14} aria-hidden="true" />
            Nova tarefa
          </Button>
        </div>
      </div>

      {state && state.frentes.length === 0 && (
        <Card className="flex flex-wrap items-center justify-between gap-2 border-warn-border bg-warn-bg p-3">
          <p className="text-xs text-warn">
            Cadastre uma frente para poder criar tarefas no Organizador.
          </p>
          <Button size="sm" variant="secondary" onClick={() => setManageOpen(true)}>
            Cadastrar frente
          </Button>
        </Card>
      )}

      <div className="flex flex-wrap items-end gap-2" role="search" aria-label="Filtros do quadro">
        <div className="min-w-[190px] flex-1">
          <label
            htmlFor="kanban-filtro-texto"
            className="mb-1 block text-[11px] font-semibold text-ink-secondary"
          >
            Buscar
          </label>
          <Input
            id="kanban-filtro-texto"
            icon={Search}
            value={filter.texto}
            onChange={(event) => setFilter((prev) => ({ ...prev, texto: event.target.value }))}
            placeholder="Título ou descrição"
          />
        </div>
        <div className="w-[190px]">
          <label
            htmlFor="kanban-filtro-frente"
            className="mb-1 block text-[11px] font-semibold text-ink-secondary"
          >
            Frente
          </label>
          <Select
            id="kanban-filtro-frente"
            value={filter.frenteId}
            onChange={(event) => setFilter((prev) => ({ ...prev, frenteId: event.target.value }))}
          >
            <option value="todas">Todas as frentes</option>
            {(state?.frentes ?? []).map((frente) => (
              <option key={frente.id} value={frente.id}>
                {frente.nome}
              </option>
            ))}
          </Select>
        </div>
        <div className="w-[150px]">
          <label
            htmlFor="kanban-filtro-prioridade"
            className="mb-1 block text-[11px] font-semibold text-ink-secondary"
          >
            Prioridade
          </label>
          <Select
            id="kanban-filtro-prioridade"
            value={filter.prioridade}
            onChange={(event) =>
              setFilter((prev) => ({
                ...prev,
                prioridade: event.target.value as OrganizerPriority | 'todas'
              }))
            }
          >
            <option value="todas">Todas</option>
            {(Object.keys(PRIORITY_LABELS) as OrganizerPriority[]).map((prioridade) => (
              <option key={prioridade} value={prioridade}>
                {PRIORITY_LABELS[prioridade]}
              </option>
            ))}
          </Select>
        </div>
        {filtroAtivo && (
          <Button variant="ghost" onClick={limparFiltros}>
            <FilterX size={14} aria-hidden="true" />
            Limpar filtros
          </Button>
        )}
      </div>

      <div
        role="region"
        aria-label="Quadro Kanban do Organizador"
        className="-mx-1 flex flex-1 items-stretch gap-3 overflow-x-auto px-1 pb-2"
      >
        {KANBAN_COLUMNS.map((coluna) => (
          <KanbanColumn
            key={coluna.id}
            coluna={coluna}
            tasks={filteredGroups[coluna.id]}
            allTasks={groups[coluna.id]}
            total={groups[coluna.id].length}
            hasFilter={filtroAtivo}
            frentes={state?.frentes ?? []}
            marcos={state?.marcos ?? []}
            onEdit={(task) => setModal({ modo: 'editar', task })}
            onRequestDelete={setDeleteTask}
            onMove={handleMove}
            onDropTask={handleDropTask}
            onCardDragStart={() => undefined}
            onCardDragEnd={() => undefined}
          />
        ))}
      </div>

      <div aria-live="polite" aria-atomic="true" className="sr-only">
        {anuncio}
      </div>
      {aviso && (
        <Toast
          key={aviso.id}
          kind={aviso.kind}
          message={aviso.texto}
          onClose={() => setAviso(null)}
        />
      )}

      {modal && state && (
        <KanbanTaskModal
          key={modal.modo === 'editar' ? `${modal.task.id}-${modal.task.versao}` : 'criar'}
          task={modal.modo === 'editar' ? modal.task : null}
          listaInicial={modal.modo === 'criar' ? modal.lista : modal.task.lista}
          frentes={state.frentes}
          marcos={state.marcos}
          onClose={() => setModal(null)}
          onCreate={handleCreate}
          onUpdate={handleUpdate}
        />
      )}

      {deleteTask && (
        <Modal
          title="Excluir tarefa?"
          onClose={() => (removendo ? undefined : setDeleteTask(null))}
          footer={
            <>
              <Button variant="ghost" onClick={() => setDeleteTask(null)} disabled={removendo}>
                Cancelar
              </Button>
              <Button
                variant="danger"
                onClick={() => void handleConfirmarRemocao()}
                disabled={removendo}
              >
                {removendo ? 'Excluindo…' : 'Sim, excluir'}
              </Button>
            </>
          }
        >
          <p className="text-sm leading-relaxed text-ink-secondary">
            A tarefa <strong className="text-ink-primary">{deleteTask.titulo}</strong> será removida
            do quadro. Esta ação não pode ser desfeita.
          </p>
        </Modal>
      )}

      {manageOpen && state && (
        <KanbanManagePanel
          frentes={state.frentes}
          marcos={state.marcos}
          onClose={() => setManageOpen(false)}
          onCreateFrente={handleCreateFrente}
          onUpdateFrente={handleUpdateFrente}
          onRemoveFrente={handleRemoveFrente}
          onCreateMilestone={handleCreateMilestone}
          onUpdateMilestone={handleUpdateMilestone}
          onRemoveMilestone={handleRemoveMilestone}
        />
      )}
    </div>
  )
}
