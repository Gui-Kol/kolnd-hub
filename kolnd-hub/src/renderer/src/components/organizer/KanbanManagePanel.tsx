import { useId, useState } from 'react'
import type { FormEvent } from 'react'
import { Pencil, Plus, Trash2 } from 'lucide-react'
import { Badge, Button, Input, Modal, Select } from '../ui'
import type {
  FrenteKind,
  MilestoneStatus,
  OrganizerFrente,
  OrganizerFrenteInput,
  OrganizerFrenteUpdateInput,
  OrganizerMilestone,
  OrganizerMilestoneInput,
  OrganizerMilestoneUpdateInput
} from '../../../../shared/organizador'
import { FRENTE_KIND_LABELS, MILESTONE_STATUS_LABELS, formatDateBr } from './kanban'

export interface KanbanManagePanelProps {
  frentes: OrganizerFrente[]
  marcos: OrganizerMilestone[]
  onClose: () => void
  onCreateFrente: (input: OrganizerFrenteInput) => Promise<void>
  onUpdateFrente: (id: string, patch: OrganizerFrenteUpdateInput) => Promise<void>
  onRemoveFrente: (frente: OrganizerFrente) => Promise<void>
  onCreateMilestone: (input: OrganizerMilestoneInput) => Promise<void>
  onUpdateMilestone: (
    marco: OrganizerMilestone,
    patch: OrganizerMilestoneUpdateInput
  ) => Promise<void>
  onRemoveMilestone: (marco: OrganizerMilestone) => Promise<void>
}

/**
 * CRUD básico de frentes e marcos. Remoções pedem confirmação inline (uma
 * linha por item), evitando um segundo modal empilhado sobre o painel.
 */
export function KanbanManagePanel({
  frentes,
  marcos,
  onClose,
  onCreateFrente,
  onUpdateFrente,
  onRemoveFrente,
  onCreateMilestone,
  onUpdateMilestone,
  onRemoveMilestone
}: KanbanManagePanelProps): JSX.Element {
  const prefix = useId()
  const [erro, setErro] = useState<string | null>(null)
  const [salvando, setSalvando] = useState(false)

  const [novaFrenteNome, setNovaFrenteNome] = useState('')
  const [novaFrenteKind, setNovaFrenteKind] = useState<FrenteKind>('trabalho')
  const [editandoFrenteId, setEditandoFrenteId] = useState<string | null>(null)
  const [edicaoFrenteNome, setEdicaoFrenteNome] = useState('')
  const [edicaoFrenteKind, setEdicaoFrenteKind] = useState<FrenteKind>('trabalho')
  const [confirmandoFrenteId, setConfirmandoFrenteId] = useState<string | null>(null)

  const [novoMarcoFrenteId, setNovoMarcoFrenteId] = useState(frentes[0]?.id ?? '')
  const [novoMarcoTitulo, setNovoMarcoTitulo] = useState('')
  const [novoMarcoAlvoEm, setNovoMarcoAlvoEm] = useState('')
  const [editandoMarcoId, setEditandoMarcoId] = useState<string | null>(null)
  const [edicaoMarcoTitulo, setEdicaoMarcoTitulo] = useState('')
  const [edicaoMarcoStatus, setEdicaoMarcoStatus] = useState<MilestoneStatus>('aberto')
  const [edicaoMarcoAlvoEm, setEdicaoMarcoAlvoEm] = useState('')
  const [confirmandoMarcoId, setConfirmandoMarcoId] = useState<string | null>(null)

  const executar = async (acao: () => Promise<void>): Promise<void> => {
    setErro(null)
    setSalvando(true)
    try {
      await acao()
    } catch (err) {
      setErro(err instanceof Error ? err.message : String(err))
    } finally {
      setSalvando(false)
    }
  }

  const criarFrente = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault()
    const nome = novaFrenteNome.trim()
    if (!nome) {
      setErro('Informe o nome da frente.')
      return
    }
    void executar(async () => {
      await onCreateFrente({ nome, kind: novaFrenteKind, ativa: true })
      setNovaFrenteNome('')
    })
  }

  const salvarFrente = (frente: OrganizerFrente): void => {
    const nome = edicaoFrenteNome.trim()
    if (!nome) {
      setErro('Informe o nome da frente.')
      return
    }
    void executar(async () => {
      await onUpdateFrente(frente.id, { nome, kind: edicaoFrenteKind })
      setEditandoFrenteId(null)
    })
  }

  const criarMarco = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault()
    const titulo = novoMarcoTitulo.trim()
    if (!titulo) {
      setErro('Informe o título do marco.')
      return
    }
    if (!novoMarcoFrenteId) {
      setErro('Escolha uma frente para o marco.')
      return
    }
    void executar(async () => {
      await onCreateMilestone({
        frenteId: novoMarcoFrenteId,
        titulo,
        alvoEm: novoMarcoAlvoEm || null
      })
      setNovoMarcoTitulo('')
      setNovoMarcoAlvoEm('')
    })
  }

  const salvarMarco = (marco: OrganizerMilestone): void => {
    const titulo = edicaoMarcoTitulo.trim()
    if (!titulo) {
      setErro('Informe o título do marco.')
      return
    }
    void executar(async () => {
      await onUpdateMilestone(marco, {
        titulo,
        status: edicaoMarcoStatus,
        alvoEm: edicaoMarcoAlvoEm || null
      })
      setEditandoMarcoId(null)
    })
  }

  return (
    <Modal
      title="Frentes e marcos"
      onClose={onClose}
      className="max-w-2xl"
      footer={
        <Button variant="secondary" onClick={onClose}>
          Fechar
        </Button>
      }
    >
      <div className="space-y-6">
        <p className="text-xs leading-relaxed text-ink-secondary">
          Frentes agrupam tarefas e marcos no Organizador. Remover uma frente só é permitido quando
          ela não tem tarefas ou marcos.
        </p>

        {erro && (
          <p
            role="alert"
            className="rounded-control border border-danger-border bg-danger-bg px-3 py-2 text-xs text-danger"
          >
            {erro}
          </p>
        )}

        <section aria-labelledby={`${prefix}-frentes`} className="space-y-2">
          <h3 id={`${prefix}-frentes`} className="text-sm font-semibold text-ink-primary">
            Frentes
          </h3>
          <ul className="space-y-1.5">
            {frentes.map((frente) => {
              const editando = editandoFrenteId === frente.id
              return (
                <li
                  key={frente.id}
                  className="rounded-control border border-[var(--border-subtle)] bg-surface-2 px-2.5 py-2"
                >
                  {editando ? (
                    <div className="flex flex-wrap items-center gap-2">
                      <Input
                        aria-label={`Nome da frente ${frente.nome}`}
                        value={edicaoFrenteNome}
                        maxLength={120}
                        onChange={(event) => setEdicaoFrenteNome(event.target.value)}
                        className="min-w-[140px] flex-1"
                      />
                      <Select
                        aria-label={`Tipo da frente ${frente.nome}`}
                        value={edicaoFrenteKind}
                        onChange={(event) => setEdicaoFrenteKind(event.target.value as FrenteKind)}
                        className="w-auto min-w-[130px]"
                      >
                        {(Object.keys(FRENTE_KIND_LABELS) as FrenteKind[]).map((kind) => (
                          <option key={kind} value={kind}>
                            {FRENTE_KIND_LABELS[kind]}
                          </option>
                        ))}
                      </Select>
                      <Button size="sm" variant="primary" onClick={() => salvarFrente(frente)}>
                        Salvar
                      </Button>
                      <Button size="sm" variant="ghost" onClick={() => setEditandoFrenteId(null)}>
                        Cancelar
                      </Button>
                    </div>
                  ) : (
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2">
                        <span className="truncate text-xs font-medium text-ink-primary">
                          {frente.nome}
                        </span>
                        <Badge tone="neutral">{FRENTE_KIND_LABELS[frente.kind]}</Badge>
                        {!frente.ativa && <Badge tone="warning">Inativa</Badge>}
                      </div>
                      <div className="flex items-center gap-1">
                        <Button
                          size="sm"
                          variant="ghost"
                          aria-label={`Editar frente ${frente.nome}`}
                          onClick={() => {
                            setEditandoFrenteId(frente.id)
                            setEdicaoFrenteNome(frente.nome)
                            setEdicaoFrenteKind(frente.kind)
                          }}
                        >
                          <Pencil size={12} aria-hidden="true" />
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() =>
                            void executar(() => onUpdateFrente(frente.id, { ativa: !frente.ativa }))
                          }
                        >
                          {frente.ativa ? 'Desativar' : 'Ativar'}
                        </Button>
                        {confirmandoFrenteId === frente.id ? (
                          <>
                            <Button
                              size="sm"
                              variant="danger"
                              disabled={salvando}
                              onClick={() =>
                                void executar(async () => {
                                  await onRemoveFrente(frente)
                                  setConfirmandoFrenteId(null)
                                })
                              }
                            >
                              Confirmar
                            </Button>
                            <Button
                              size="sm"
                              variant="ghost"
                              onClick={() => setConfirmandoFrenteId(null)}
                            >
                              Cancelar
                            </Button>
                          </>
                        ) : (
                          <Button
                            size="sm"
                            variant="subtle-danger"
                            aria-label={`Remover frente ${frente.nome}`}
                            onClick={() => setConfirmandoFrenteId(frente.id)}
                          >
                            <Trash2 size={12} aria-hidden="true" />
                          </Button>
                        )}
                      </div>
                    </div>
                  )}
                </li>
              )
            })}
          </ul>

          <form onSubmit={criarFrente} className="flex flex-wrap items-end gap-2">
            <div className="min-w-[150px] flex-1">
              <label
                htmlFor={`${prefix}-nova-frente`}
                className="mb-1 block text-[11px] font-semibold text-ink-secondary"
              >
                Nova frente
              </label>
              <Input
                id={`${prefix}-nova-frente`}
                value={novaFrenteNome}
                maxLength={120}
                onChange={(event) => setNovaFrenteNome(event.target.value)}
                placeholder="Nome da frente"
              />
            </div>
            <div className="w-[145px]">
              <label
                htmlFor={`${prefix}-nova-frente-kind`}
                className="mb-1 block text-[11px] font-semibold text-ink-secondary"
              >
                Tipo
              </label>
              <Select
                id={`${prefix}-nova-frente-kind`}
                value={novaFrenteKind}
                onChange={(event) => setNovaFrenteKind(event.target.value as FrenteKind)}
              >
                {(Object.keys(FRENTE_KIND_LABELS) as FrenteKind[]).map((kind) => (
                  <option key={kind} value={kind}>
                    {FRENTE_KIND_LABELS[kind]}
                  </option>
                ))}
              </Select>
            </div>
            <Button type="submit" size="sm" variant="secondary" disabled={salvando}>
              <Plus size={13} aria-hidden="true" />
              Adicionar
            </Button>
          </form>
        </section>

        <section aria-labelledby={`${prefix}-marcos`} className="space-y-2">
          <h3 id={`${prefix}-marcos`} className="text-sm font-semibold text-ink-primary">
            Marcos
          </h3>
          {marcos.length === 0 ? (
            <p className="text-xs text-ink-tertiary">Nenhum marco cadastrado.</p>
          ) : (
            <ul className="space-y-1.5">
              {marcos.map((marco) => {
                const frente = frentes.find((item) => item.id === marco.frenteId)
                const editando = editandoMarcoId === marco.id
                return (
                  <li
                    key={marco.id}
                    className="rounded-control border border-[var(--border-subtle)] bg-surface-2 px-2.5 py-2"
                  >
                    {editando ? (
                      <div className="flex flex-wrap items-center gap-2">
                        <Input
                          aria-label={`Título do marco ${marco.titulo}`}
                          value={edicaoMarcoTitulo}
                          maxLength={160}
                          onChange={(event) => setEdicaoMarcoTitulo(event.target.value)}
                          className="min-w-[140px] flex-1"
                        />
                        <Select
                          aria-label={`Status do marco ${marco.titulo}`}
                          value={edicaoMarcoStatus}
                          onChange={(event) =>
                            setEdicaoMarcoStatus(event.target.value as MilestoneStatus)
                          }
                          className="w-auto min-w-[125px]"
                        >
                          {(Object.keys(MILESTONE_STATUS_LABELS) as MilestoneStatus[]).map(
                            (status) => (
                              <option key={status} value={status}>
                                {MILESTONE_STATUS_LABELS[status]}
                              </option>
                            )
                          )}
                        </Select>
                        <Input
                          aria-label={`Data-alvo do marco ${marco.titulo}`}
                          type="date"
                          value={edicaoMarcoAlvoEm}
                          onChange={(event) => setEdicaoMarcoAlvoEm(event.target.value)}
                          className="w-auto"
                        />
                        <Button size="sm" variant="primary" onClick={() => salvarMarco(marco)}>
                          Salvar
                        </Button>
                        <Button size="sm" variant="ghost" onClick={() => setEditandoMarcoId(null)}>
                          Cancelar
                        </Button>
                      </div>
                    ) : (
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex min-w-0 flex-wrap items-center gap-2">
                          <span className="truncate text-xs font-medium text-ink-primary">
                            {marco.titulo}
                          </span>
                          <Badge tone="neutral">{frente?.nome ?? 'Frente removida'}</Badge>
                          <Badge tone={marco.status === 'concluido' ? 'success' : 'neutral'}>
                            {MILESTONE_STATUS_LABELS[marco.status]}
                          </Badge>
                          {marco.alvoEm && (
                            <span className="text-[10.5px] text-ink-tertiary">
                              {formatDateBr(marco.alvoEm)}
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-1">
                          <Button
                            size="sm"
                            variant="ghost"
                            aria-label={`Editar marco ${marco.titulo}`}
                            onClick={() => {
                              setEditandoMarcoId(marco.id)
                              setEdicaoMarcoTitulo(marco.titulo)
                              setEdicaoMarcoStatus(marco.status)
                              setEdicaoMarcoAlvoEm(marco.alvoEm ?? '')
                            }}
                          >
                            <Pencil size={12} aria-hidden="true" />
                          </Button>
                          {confirmandoMarcoId === marco.id ? (
                            <>
                              <Button
                                size="sm"
                                variant="danger"
                                disabled={salvando}
                                onClick={() =>
                                  void executar(async () => {
                                    await onRemoveMilestone(marco)
                                    setConfirmandoMarcoId(null)
                                  })
                                }
                              >
                                Confirmar
                              </Button>
                              <Button
                                size="sm"
                                variant="ghost"
                                onClick={() => setConfirmandoMarcoId(null)}
                              >
                                Cancelar
                              </Button>
                            </>
                          ) : (
                            <Button
                              size="sm"
                              variant="subtle-danger"
                              aria-label={`Remover marco ${marco.titulo}`}
                              onClick={() => setConfirmandoMarcoId(marco.id)}
                            >
                              <Trash2 size={12} aria-hidden="true" />
                            </Button>
                          )}
                        </div>
                      </div>
                    )}
                  </li>
                )
              })}
            </ul>
          )}

          <form onSubmit={criarMarco} className="flex flex-wrap items-end gap-2">
            <div className="w-[145px]">
              <label
                htmlFor={`${prefix}-novo-marco-frente`}
                className="mb-1 block text-[11px] font-semibold text-ink-secondary"
              >
                Frente
              </label>
              <Select
                id={`${prefix}-novo-marco-frente`}
                value={novoMarcoFrenteId}
                onChange={(event) => setNovoMarcoFrenteId(event.target.value)}
              >
                {frentes.map((frente) => (
                  <option key={frente.id} value={frente.id}>
                    {frente.nome}
                  </option>
                ))}
              </Select>
            </div>
            <div className="min-w-[150px] flex-1">
              <label
                htmlFor={`${prefix}-novo-marco`}
                className="mb-1 block text-[11px] font-semibold text-ink-secondary"
              >
                Novo marco
              </label>
              <Input
                id={`${prefix}-novo-marco`}
                value={novoMarcoTitulo}
                maxLength={160}
                onChange={(event) => setNovoMarcoTitulo(event.target.value)}
                placeholder="Título do marco"
              />
            </div>
            <div className="w-[145px]">
              <label
                htmlFor={`${prefix}-novo-marco-alvo`}
                className="mb-1 block text-[11px] font-semibold text-ink-secondary"
              >
                Data-alvo
              </label>
              <Input
                id={`${prefix}-novo-marco-alvo`}
                type="date"
                value={novoMarcoAlvoEm}
                onChange={(event) => setNovoMarcoAlvoEm(event.target.value)}
              />
            </div>
            <Button
              type="submit"
              size="sm"
              variant="secondary"
              disabled={salvando || frentes.length === 0}
            >
              <Plus size={13} aria-hidden="true" />
              Adicionar
            </Button>
          </form>
        </section>
      </div>
    </Modal>
  )
}
