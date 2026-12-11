import { useId, useState } from 'react'
import type { FormEvent } from 'react'
import { Button, Input, Modal, Select } from '../ui'
import {
  ORGANIZER_LIMITS,
  ORGANIZER_LISTS,
  type OrganizerFrente,
  type OrganizerListId,
  type OrganizerMilestone,
  type OrganizerPriority,
  type OrganizerTask,
  type OrganizerTaskCreateInput,
  type OrganizerTaskUpdateInput
} from '../../../../shared/organizador'
import { KANBAN_COLUMNS, PRIORITY_LABELS, parseTags, serializeTags } from './kanban'

export interface KanbanTaskModalProps {
  /** Ausente = criar; presente = editar. */
  task?: OrganizerTask | null
  listaInicial: OrganizerListId
  frentes: OrganizerFrente[]
  marcos: OrganizerMilestone[]
  onClose: () => void
  onCreate: (input: OrganizerTaskCreateInput) => Promise<void>
  onUpdate: (task: OrganizerTask, patch: OrganizerTaskUpdateInput) => Promise<void>
}

/**
 * Cria/edita tarefa. Valida localmente os mesmos limites do contrato da task
 * 00; o main valida de novo. A lista só é escolhida na criação — depois disso
 * mover é ação explícita do card (arrastar ou "Mover para…").
 */
export function KanbanTaskModal({
  task,
  listaInicial,
  frentes,
  marcos,
  onClose,
  onCreate,
  onUpdate
}: KanbanTaskModalProps): JSX.Element {
  const prefix = useId()
  const editing = task != null
  const [titulo, setTitulo] = useState(task?.titulo ?? '')
  const [descricao, setDescricao] = useState(task?.descricao ?? '')
  const [frenteId, setFrenteId] = useState(task?.frenteId ?? frentes[0]?.id ?? '')
  const [prioridade, setPrioridade] = useState<OrganizerPriority>(task?.prioridade ?? 'media')
  const [lista, setLista] = useState<OrganizerListId>(task?.lista ?? listaInicial)
  const [prazoEm, setPrazoEm] = useState(task?.prazoEm ?? '')
  const [milestoneId, setMilestoneId] = useState(task?.milestoneId ?? '')
  const [tags, setTags] = useState(serializeTags(task?.tags ?? []))
  const [erro, setErro] = useState<string | null>(null)
  const [salvando, setSalvando] = useState(false)

  const marcosDaFrente = marcos.filter((marco) => marco.frenteId === frenteId)

  const validar = (): string | null => {
    const tituloLimpo = titulo.trim()
    if (!tituloLimpo) return 'Informe um título para a tarefa.'
    if (tituloLimpo.length > ORGANIZER_LIMITS.titulo) {
      return `O título deve ter até ${ORGANIZER_LIMITS.titulo} caracteres.`
    }
    if (descricao.length > ORGANIZER_LIMITS.descricao) {
      return `A descrição deve ter até ${ORGANIZER_LIMITS.descricao} caracteres.`
    }
    if (!frenteId) return 'Escolha uma frente.'
    if (prazoEm && !/^\d{4}-\d{2}-\d{2}$/.test(prazoEm)) return 'Prazo inválido.'
    if (milestoneId && !marcos.some((marco) => marco.id === milestoneId)) {
      return 'O marco escolhido não existe mais.'
    }
    return null
  }

  const handleSubmit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    const problema = validar()
    if (problema) {
      setErro(problema)
      return
    }

    setErro(null)
    setSalvando(true)
    try {
      if (editing) {
        await onUpdate(task, {
          titulo: titulo.trim(),
          descricao: descricao.trim(),
          frenteId,
          prioridade,
          prazoEm: prazoEm || null,
          milestoneId: milestoneId || null,
          tags: parseTags(tags)
        })
      } else {
        await onCreate({
          titulo: titulo.trim(),
          descricao: descricao.trim(),
          frenteId,
          prioridade,
          lista,
          prazoEm: prazoEm || null,
          milestoneId: milestoneId || null,
          tags: parseTags(tags),
          origem: 'manual'
        })
      }
      onClose()
    } catch (err) {
      setErro(err instanceof Error ? err.message : String(err))
    } finally {
      setSalvando(false)
    }
  }

  return (
    <Modal
      title={editing ? 'Editar tarefa' : 'Nova tarefa'}
      onClose={onClose}
      className="max-w-xl"
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={salvando}>
            Cancelar
          </Button>
          <Button variant="primary" type="submit" form={`${prefix}-form`} disabled={salvando}>
            {salvando ? 'Salvando…' : editing ? 'Salvar alterações' : 'Criar tarefa'}
          </Button>
        </>
      }
    >
      <form id={`${prefix}-form`} onSubmit={handleSubmit} className="space-y-4">
        <div>
          <label
            htmlFor={`${prefix}-titulo`}
            className="mb-1 block text-xs font-semibold text-ink-secondary"
          >
            Título <span className="text-danger">*</span>
          </label>
          <Input
            id={`${prefix}-titulo`}
            value={titulo}
            maxLength={ORGANIZER_LIMITS.titulo}
            onChange={(event) => setTitulo(event.target.value)}
            placeholder="O que precisa ser feito?"
          />
        </div>

        <div>
          <label
            htmlFor={`${prefix}-descricao`}
            className="mb-1 block text-xs font-semibold text-ink-secondary"
          >
            Descrição
          </label>
          <textarea
            id={`${prefix}-descricao`}
            value={descricao}
            maxLength={ORGANIZER_LIMITS.descricao}
            rows={3}
            onChange={(event) => setDescricao(event.target.value)}
            placeholder="Detalhes, contexto ou critério de conclusão"
            className="w-full rounded-control border border-[var(--border-subtle)] bg-surface-sunken px-4 py-2.5 text-sm text-ink-primary placeholder:text-ink-tertiary transition-colors duration-2 ease-standard focus:border-[var(--accent-border)] focus:outline-none"
          />
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label
              htmlFor={`${prefix}-frente`}
              className="mb-1 block text-xs font-semibold text-ink-secondary"
            >
              Frente <span className="text-danger">*</span>
            </label>
            <Select
              id={`${prefix}-frente`}
              value={frenteId}
              onChange={(event) => {
                setFrenteId(event.target.value)
                setMilestoneId('')
              }}
              disabled={frentes.length === 0}
            >
              {frentes.length === 0 && <option value="">Cadastre uma frente primeiro</option>}
              {frentes.map((frente) => (
                <option key={frente.id} value={frente.id}>
                  {frente.nome}
                </option>
              ))}
            </Select>
          </div>

          <div>
            <label
              htmlFor={`${prefix}-prioridade`}
              className="mb-1 block text-xs font-semibold text-ink-secondary"
            >
              Prioridade
            </label>
            <Select
              id={`${prefix}-prioridade`}
              value={prioridade}
              onChange={(event) => setPrioridade(event.target.value as OrganizerPriority)}
            >
              {(Object.keys(PRIORITY_LABELS) as OrganizerPriority[]).map((value) => (
                <option key={value} value={value}>
                  {PRIORITY_LABELS[value]}
                </option>
              ))}
            </Select>
          </div>

          {!editing && (
            <div>
              <label
                htmlFor={`${prefix}-lista`}
                className="mb-1 block text-xs font-semibold text-ink-secondary"
              >
                Lista inicial
              </label>
              <Select
                id={`${prefix}-lista`}
                value={lista}
                onChange={(event) => {
                  const value = event.target.value
                  if (ORGANIZER_LISTS.includes(value as OrganizerListId)) {
                    setLista(value as OrganizerListId)
                  }
                }}
              >
                {KANBAN_COLUMNS.map((coluna) => (
                  <option key={coluna.id} value={coluna.id}>
                    {coluna.titulo}
                  </option>
                ))}
              </Select>
            </div>
          )}

          <div>
            <label
              htmlFor={`${prefix}-prazo`}
              className="mb-1 block text-xs font-semibold text-ink-secondary"
            >
              Prazo
            </label>
            <Input
              id={`${prefix}-prazo`}
              type="date"
              value={prazoEm ?? ''}
              onChange={(event) => setPrazoEm(event.target.value)}
            />
          </div>

          <div>
            <label
              htmlFor={`${prefix}-marco`}
              className="mb-1 block text-xs font-semibold text-ink-secondary"
            >
              Marco
            </label>
            <Select
              id={`${prefix}-marco`}
              value={milestoneId ?? ''}
              onChange={(event) => setMilestoneId(event.target.value)}
            >
              <option value="">Sem marco</option>
              {marcosDaFrente.map((marco) => (
                <option key={marco.id} value={marco.id}>
                  {marco.titulo}
                </option>
              ))}
            </Select>
          </div>
        </div>

        <div>
          <label
            htmlFor={`${prefix}-tags`}
            className="mb-1 block text-xs font-semibold text-ink-secondary"
          >
            Etiquetas
          </label>
          <Input
            id={`${prefix}-tags`}
            value={tags}
            onChange={(event) => setTags(event.target.value)}
            placeholder="separadas por vírgula (máx. 8)"
          />
        </div>

        {erro && (
          <p
            role="alert"
            className="rounded-control border border-danger-border bg-danger-bg px-3 py-2 text-xs text-danger"
          >
            {erro}
          </p>
        )}
      </form>
    </Modal>
  )
}
