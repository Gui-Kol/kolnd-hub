import { useState } from 'react'
import type { DragEvent } from 'react'
import { Inbox } from 'lucide-react'
import { isStale } from '../../../../shared/organizador'
import type {
  OrganizerFrente,
  OrganizerListId,
  OrganizerMilestone,
  OrganizerTask
} from '../../../../shared/organizador'
import { KanbanCard } from './KanbanCard'
import type { KanbanColumnDefinition } from './kanban'
import { dropIndexAtPointer } from './kanban'

export interface KanbanColumnProps {
  coluna: KanbanColumnDefinition
  tasks: OrganizerTask[]
  /** Lista completa (sem filtro) da coluna; o drop é traduzido para ela. */
  allTasks: OrganizerTask[]
  /** Total antes do filtro — permite mostrar "X de Y" quando há filtro ativo. */
  total: number
  hasFilter: boolean
  frentes: OrganizerFrente[]
  marcos: OrganizerMilestone[]
  onEdit: (task: OrganizerTask) => void
  onRequestDelete: (task: OrganizerTask) => void
  onMove: (task: OrganizerTask, lista: OrganizerListId, indice: 'inicio' | 'fim') => void
  onDropTask: (taskId: string, lista: OrganizerListId, indice: number) => void
  onCardDragStart: (task: OrganizerTask) => void
  onCardDragEnd: () => void
}

/**
 * Uma das quatro colunas fixas. A área inteira é alvo de drop; cada card
 * calcula se a inserção acontece antes ou depois dele pela metade do ponteiro.
 */
export function KanbanColumn({
  coluna,
  tasks,
  allTasks,
  total,
  hasFilter,
  frentes,
  marcos,
  onEdit,
  onRequestDelete,
  onMove,
  onDropTask,
  onCardDragStart,
  onCardDragEnd
}: KanbanColumnProps): JSX.Element {
  const [overIndex, setOverIndex] = useState<number | null>(null)
  const headingId = `kanban-coluna-${coluna.id}`

  const resetDrop = (): void => setOverIndex(null)

  const handleColumnDragOver = (event: DragEvent<HTMLElement>): void => {
    event.preventDefault()
    event.dataTransfer.dropEffect = 'move'
    // Fora de um card, soltar significa "no fim". Cards param a propagação e
    // calculam o índice pela metade do ponteiro (ver handleCardDragOver).
    const target = event.target
    const sobreCard = target instanceof Element && target.closest('[data-kanban-card]') != null
    if (!sobreCard) setOverIndex(tasks.length)
  }

  const handleCardDragOver = (event: DragEvent<HTMLDivElement>, index: number): void => {
    event.preventDefault()
    event.stopPropagation()
    event.dataTransfer.dropEffect = 'move'
    const rect = event.currentTarget.getBoundingClientRect()
    setOverIndex(dropIndexAtPointer(event.clientY, rect.top, rect.height, index))
  }

  const handleDrop = (event: DragEvent<HTMLElement>): void => {
    event.preventDefault()
    const taskId = event.dataTransfer.getData('text/plain')
    const filteredIndex = overIndex ?? tasks.length
    resetDrop()
    if (!taskId) return
    // O board envia o índice da lista COMPLETA. Com filtro ativo, ancora no
    // vizinho visível (antes do próximo card filtrado) em vez de usar o índice
    // filtrado cru, que apontaria para outra posição no main.
    const remaining = allTasks.filter((task) => task.id !== taskId)
    const next = tasks[filteredIndex]
    const previous = tasks[filteredIndex - 1]
    let index = remaining.length
    if (next) {
      const found = remaining.findIndex((task) => task.id === next.id)
      if (found >= 0) index = found
    } else if (previous) {
      const found = remaining.findIndex((task) => task.id === previous.id)
      if (found >= 0) index = found + 1
    }
    onDropTask(taskId, coluna.id, index)
  }

  const counter = hasFilter ? `${tasks.length} de ${total}` : String(total)

  return (
    <section
      aria-labelledby={headingId}
      className="flex w-[292px] shrink-0 flex-col rounded-card border border-[var(--border-subtle)] bg-surface-sunken"
      onDragOver={handleColumnDragOver}
      onDragLeave={(event) => {
        if (event.target === event.currentTarget) resetDrop()
      }}
      onDrop={handleDrop}
    >
      <header className="flex items-start justify-between gap-2 border-b border-[var(--border-subtle)] px-3 py-2.5">
        <div className="min-w-0">
          <h2 id={headingId} className="text-sm font-semibold text-ink-primary">
            {coluna.titulo}
          </h2>
          <p className="mt-0.5 text-[11px] leading-snug text-ink-tertiary">{coluna.descricao}</p>
        </div>
        <span
          data-testid={`kanban-count-${coluna.id}`}
          aria-label={`${counter} tarefa${counter === '1' ? '' : 's'}`}
          className="tnum mt-0.5 shrink-0 rounded-pill border border-[var(--border-subtle)] bg-surface-2 px-2 py-0.5 text-[11px] font-semibold text-ink-secondary"
        >
          {counter}
        </span>
      </header>

      <div
        role="list"
        aria-label={`Tarefas em ${coluna.titulo}`}
        className="flex min-h-[180px] flex-1 flex-col gap-2 p-2"
      >
        {tasks.length === 0 ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-1.5 rounded-control border border-dashed border-[var(--border-subtle)] px-3 py-8 text-center">
            <Inbox size={18} aria-hidden="true" className="text-ink-tertiary" />
            <p className="text-xs text-ink-tertiary">Nenhuma tarefa aqui</p>
            {hasFilter && total > 0 && (
              <p className="text-[10.5px] text-ink-tertiary">
                Ajuste os filtros para ver as demais.
              </p>
            )}
          </div>
        ) : (
          tasks.map((task, index) => {
            const frente = frentes.find((item) => item.id === task.frenteId)
            const marco = task.milestoneId
              ? marcos.find((item) => item.id === task.milestoneId)
              : undefined
            const insertionBefore = overIndex === index
            return (
              <div key={task.id}>
                {insertionBefore && (
                  <div
                    aria-hidden="true"
                    className="mb-1.5 h-0.5 rounded-pill bg-accent"
                    data-testid={`kanban-insert-${coluna.id}-${index}`}
                  />
                )}
                <div data-kanban-card onDragOver={(event) => handleCardDragOver(event, index)}>
                  <KanbanCard
                    task={task}
                    frente={frente}
                    marco={marco}
                    stale={isStale(task, new Date())}
                    onEdit={onEdit}
                    onRequestDelete={onRequestDelete}
                    onMove={onMove}
                    onDragStart={onCardDragStart}
                    onDragEnd={onCardDragEnd}
                  />
                </div>
              </div>
            )
          })
        )}
        {overIndex === tasks.length && tasks.length > 0 && (
          <div
            aria-hidden="true"
            className="h-0.5 rounded-pill bg-accent"
            data-testid={`kanban-insert-${coluna.id}-fim`}
          />
        )}
      </div>
    </section>
  )
}
