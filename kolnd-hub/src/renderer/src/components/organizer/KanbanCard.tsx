import { useId, useState } from 'react'
import type { DragEvent } from 'react'
import {
  CalendarDays,
  Flag,
  GripVertical,
  Pencil,
  Sparkles,
  Trash2,
  TriangleAlert
} from 'lucide-react'
import { Badge, Button, Select } from '../ui'
import type {
  OrganizerFrente,
  OrganizerListId,
  OrganizerMilestone,
  OrganizerTask
} from '../../../../shared/organizador'
import {
  PRIORITY_LABELS,
  PRIORITY_TONES,
  buildMoveTargets,
  formatDateBr,
  parseMoveTarget
} from './kanban'

export interface KanbanCardProps {
  task: OrganizerTask
  frente?: OrganizerFrente
  marco?: OrganizerMilestone
  /** Calculado no board; a tarefa parada há mais de 7 dias ganha um aviso. */
  stale?: boolean
  onEdit: (task: OrganizerTask) => void
  onRequestDelete: (task: OrganizerTask) => void
  onMove: (task: OrganizerTask, lista: OrganizerListId, indice: 'inicio' | 'fim') => void
  onDragStart: (task: OrganizerTask) => void
  onDragEnd: () => void
}

/**
 * Card de tarefa do board. Arrastar é opcional: o seletor "Mover para…" é a
 * alternativa completa por teclado (as quatro listas, no início ou no fim).
 */
export function KanbanCard({
  task,
  frente,
  marco,
  stale = false,
  onEdit,
  onRequestDelete,
  onMove,
  onDragStart,
  onDragEnd
}: KanbanCardProps): JSX.Element {
  const titleId = useId()
  const [moveValue, setMoveValue] = useState('')
  const descricao = task.descricao.trim()
  const prazo = formatDateBr(task.prazoEm)
  const moveTargets = buildMoveTargets(task.lista)

  const handleDragStart = (event: DragEvent<HTMLElement>): void => {
    const target = event.target
    // Controles internos continuam clicáveis; só o corpo do card inicia o arrasto.
    if (
      target instanceof Element &&
      target.closest('button, select, input, textarea, a, [data-kanban-control]')
    ) {
      event.preventDefault()
      return
    }
    event.dataTransfer.effectAllowed = 'move'
    event.dataTransfer.setData('text/plain', task.id)
    onDragStart(task)
  }

  const handleMove = (value: string): void => {
    const target = parseMoveTarget(value)
    setMoveValue('')
    if (target) onMove(task, target.lista, target.indice)
  }

  return (
    <div
      role="listitem"
      draggable
      aria-labelledby={titleId}
      aria-label={`${task.titulo} — ${PRIORITY_LABELS[task.prioridade]}${stale ? ' — parada há mais de 7 dias' : ''}`}
      onDragStart={handleDragStart}
      onDragEnd={onDragEnd}
      className="group rounded-card border border-[var(--border-subtle)] bg-surface-1 p-3 shadow-elevation-1 transition-colors duration-1 hover:border-[var(--accent-border)]"
    >
      <div className="flex items-start gap-2">
        <GripVertical
          size={14}
          aria-hidden="true"
          className="mt-0.5 shrink-0 cursor-grab text-ink-tertiary"
        />
        <div className="min-w-0 flex-1">
          <h3 id={titleId} className="break-words text-sm font-semibold leading-snug">
            {/* Título é botão: Tab alcança o card e Enter/Espaço abrem a edição
                (mouse e teclado usam o mesmo caminho). */}
            <button
              type="button"
              onClick={() => onEdit(task)}
              className="text-left font-semibold text-ink-primary transition-colors duration-1 hover:text-accent focus-visible:text-accent"
            >
              {task.titulo}
            </button>
          </h3>
          {descricao && (
            <p className="mt-1 line-clamp-2 whitespace-pre-wrap break-words text-xs leading-relaxed text-ink-secondary">
              {descricao}
            </p>
          )}
        </div>
      </div>

      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        {frente && (
          <Badge tone="neutral">
            {frente.cor && /^#[0-9a-fA-F]{6}$/.test(frente.cor) && (
              <span
                aria-hidden="true"
                className="h-1.5 w-1.5 rounded-pill"
                style={{ backgroundColor: frente.cor }}
              />
            )}
            {frente.nome}
          </Badge>
        )}
        <Badge tone={PRIORITY_TONES[task.prioridade]}>
          <Flag size={10} aria-hidden="true" />
          {PRIORITY_LABELS[task.prioridade]}
        </Badge>
        {prazo && (
          <Badge tone="neutral">
            <CalendarDays size={10} aria-hidden="true" />
            {prazo}
          </Badge>
        )}
        {task.origem === 'absolem' && (
          <Badge tone="accent">
            <Sparkles size={10} aria-hidden="true" />
            Absolem
          </Badge>
        )}
      </div>

      {marco && (
        <p className="mt-2 truncate text-[11px] text-ink-tertiary" title={marco.titulo}>
          Marco: {marco.titulo}
        </p>
      )}

      {stale && (
        <p className="mt-2 flex items-center gap-1 text-[11px] text-warn">
          <TriangleAlert size={12} aria-hidden="true" />
          Parada há mais de 7 dias
        </p>
      )}

      {task.tags.length > 0 && (
        <ul aria-label="Etiquetas" className="mt-2 flex flex-wrap gap-1">
          {task.tags.map((tag) => (
            <li
              key={tag}
              className="rounded-sm border border-[var(--border-subtle)] bg-surface-2 px-1.5 py-0.5 text-[10px] text-ink-tertiary"
            >
              {tag}
            </li>
          ))}
        </ul>
      )}

      <div data-kanban-control className="mt-3 flex flex-wrap items-center gap-1.5">
        <Button
          variant="ghost"
          size="sm"
          aria-label={`Editar tarefa ${task.titulo}`}
          onClick={() => onEdit(task)}
        >
          <Pencil size={12} aria-hidden="true" />
          Editar
        </Button>
        <Button
          variant="subtle-danger"
          size="sm"
          aria-label={`Excluir tarefa ${task.titulo}`}
          onClick={() => onRequestDelete(task)}
        >
          <Trash2 size={12} aria-hidden="true" />
          Excluir
        </Button>
        <Select
          aria-label={`Mover tarefa ${task.titulo} para`}
          value={moveValue}
          onChange={(event) => {
            setMoveValue(event.target.value)
            handleMove(event.target.value)
          }}
          className="h-8 max-w-[178px] py-1 text-[11px]"
        >
          <option value="">Mover para…</option>
          {moveTargets.map((target) => (
            <option key={target.value} value={target.value}>
              {target.label}
            </option>
          ))}
        </Select>
      </div>
    </div>
  )
}
