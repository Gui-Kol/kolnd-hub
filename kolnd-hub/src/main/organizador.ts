import { randomUUID } from 'node:crypto'
import { logger } from './logger'
import {
  ORGANIZER_LIMITS,
  ORGANIZER_LISTS,
  isFrenteKind,
  isMilestoneStatus,
  isOrganizerDate,
  isOrganizerList,
  isOrganizerPriority,
  isOrganizerSource,
  moveTask as moveTaskPure,
  nextOrder,
  normalizeOrders,
  normalizeOrganizerDailyReview,
  normalizeOrganizerFrente,
  normalizeOrganizerMilestone,
  normalizeOrganizerPlan,
  normalizeOrganizerState,
  normalizeOrganizerTask,
  normalizeOrganizerWeeklyReview,
  type OrganizerDailyPlan,
  type OrganizerDailyReview,
  type OrganizerFrente,
  type OrganizerMilestone,
  type OrganizerState,
  type OrganizerTask,
  type OrganizerWeeklyReview
} from '../shared/organizador'

/**
 * Domínio do Organizador no main.
 *
 * Não importa Electron: recebe leitura/escrita do store, relógio, geração de
 * ids e o publicador do evento por injeção. Assim as regras de concorrência
 * otimista (`versao`), limites e cascatas de remoção são testáveis sem o app,
 * e a camada IPC decide quando emitir `organizador:changed`.
 */

export interface OrganizadorStore {
  get: () => OrganizerState
  set: (input: unknown) => { success: boolean; error?: string }
}

export interface OrganizadorDomainDeps {
  store: OrganizadorStore
  /** Injetável para testes determinísticos de timestamps. */
  now?: () => string
  /** Injetável para ids opacos estáveis nos testes. */
  newId?: () => string
  /** Chamado após toda escrita bem-sucedida com o snapshot normalizado. */
  notify?: (state: OrganizerState) => void
}

export interface OrganizadorDomain {
  getState: () => OrganizerState
  listTasks: () => OrganizerTask[]
  createTask: (input: unknown) => OrganizerTask
  updateTask: (id: unknown, patch: unknown, versaoEsperada: unknown) => OrganizerTask
  moveTask: (id: unknown, lista: unknown, indice: unknown, versaoEsperada: unknown) => OrganizerTask
  removeTask: (id: unknown, confirmado: unknown) => { ok: true }
  createFrente: (input: unknown) => OrganizerFrente
  updateFrente: (id: unknown, patch: unknown) => OrganizerFrente
  removeFrente: (id: unknown, confirmado: unknown) => { ok: true }
  createMilestone: (input: unknown) => OrganizerMilestone
  updateMilestone: (id: unknown, patch: unknown, confirmado?: unknown) => OrganizerMilestone
  removeMilestone: (id: unknown, confirmado: unknown) => { ok: true }
  savePlan: (input: unknown) => OrganizerDailyPlan
  saveDailyReview: (input: unknown) => OrganizerDailyReview
  saveWeeklyReview: (input: unknown) => OrganizerWeeklyReview
}

const TASK_CREATE_KEYS = [
  'titulo',
  'descricao',
  'lista',
  'frenteId',
  'prioridade',
  'milestoneId',
  'prazoEm',
  'tags',
  'origem'
] as const
const TASK_UPDATE_KEYS = [
  'titulo',
  'descricao',
  'frenteId',
  'prioridade',
  'milestoneId',
  'prazoEm',
  'tags'
] as const
const FRENTE_KEYS = ['nome', 'kind', 'ativa', 'wipLimit', 'cor'] as const
const MILESTONE_CREATE_KEYS = ['frenteId', 'titulo', 'status', 'alvoEm'] as const
const MILESTONE_UPDATE_KEYS = ['frenteId', 'titulo', 'status', 'alvoEm'] as const

function asRecord(input: unknown, message: string): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error(message)
  return input as Record<string, unknown>
}

function assertAllowedKeys(
  raw: Record<string, unknown>,
  allowed: readonly string[],
  message: string
): void {
  for (const key of Object.keys(raw)) {
    if (!allowed.includes(key)) throw new Error(message)
  }
}

function readId(value: unknown, message: string): string {
  const id = typeof value === 'string' ? value.trim() : ''
  if (!id || id.length > ORGANIZER_LIMITS.id) throw new Error(message)
  return id
}

function readVersion(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) {
    throw new Error('Versão esperada inválida.')
  }
  return value
}

function readIndex(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw new Error('Índice de destino inválido.')
  }
  return value
}

function readList(value: unknown): OrganizerState['tarefas'][number]['lista'] {
  if (!isOrganizerList(value)) throw new Error('Lista do Organizador inválida.')
  return value
}

function requireConfirmacao(value: unknown, message: string): void {
  if (value !== true) throw new Error(message)
}

function findFrente(state: OrganizerState, frenteId: string): OrganizerFrente | null {
  return state.frentes.find((frente) => frente.id === frenteId) ?? null
}

function findMilestone(state: OrganizerState, milestoneId: string): OrganizerMilestone | null {
  return state.marcos.find((marco) => marco.id === milestoneId) ?? null
}

/** Reaplica a densidade de `ordem` em todas as listas após uma remoção. */
function densifyAll(tasks: OrganizerTask[]): OrganizerTask[] {
  return ORGANIZER_LISTS.reduce((output, lista) => normalizeOrders(output, lista), tasks)
}

export function createOrganizadorDomain(deps: OrganizadorDomainDeps): OrganizadorDomain {
  const now = deps.now ?? (() => new Date().toISOString())
  const newId = deps.newId ?? (() => randomUUID())

  const getState = (): OrganizerState => normalizeOrganizerState(deps.store.get())

  function persist(next: OrganizerState): OrganizerState {
    const normalized = normalizeOrganizerState(next)
    const result = deps.store.set(normalized)
    if (!result.success) {
      throw new Error(result.error ?? 'Não foi possível salvar o Organizador.')
    }
    if (deps.notify) {
      try {
        deps.notify(normalized)
      } catch (err) {
        // Falha de janela/renderer não pode desfazer uma escrita já persistida.
        logger.warn('organizador', 'Falha ao emitir organizador:changed:', err)
      }
    }
    return normalized
  }

  function createTask(input: unknown): OrganizerTask {
    const raw = asRecord(input, 'Tarefa inválida.')
    assertAllowedKeys(raw, TASK_CREATE_KEYS, 'Tarefa inválida.')
    const state = getState()
    if (state.tarefas.length >= ORGANIZER_LIMITS.tarefas) {
      throw new Error('Limite de tarefas atingido.')
    }

    const frenteId = readId(raw.frenteId, 'Frente da tarefa inválida.')
    if (!findFrente(state, frenteId)) throw new Error('Frente da tarefa não encontrada.')
    if (raw.lista !== undefined && !isOrganizerList(raw.lista)) {
      throw new Error('Lista do Organizador inválida.')
    }
    if (raw.prioridade !== undefined && !isOrganizerPriority(raw.prioridade)) {
      throw new Error('Prioridade da tarefa inválida.')
    }
    if (raw.origem !== undefined && !isOrganizerSource(raw.origem)) {
      throw new Error('Origem da tarefa inválida.')
    }
    if (
      raw.milestoneId !== undefined &&
      raw.milestoneId !== null &&
      !findMilestone(state, readId(raw.milestoneId, 'Marco da tarefa inválido.'))
    ) {
      throw new Error('Marco da tarefa não encontrado.')
    }
    if (raw.prazoEm !== undefined && raw.prazoEm !== null && !isOrganizerDate(raw.prazoEm)) {
      throw new Error('Prazo da tarefa inválido.')
    }

    const timestamp = now()
    const lista = raw.lista === undefined ? 'backlog' : readList(raw.lista)
    const task = normalizeOrganizerTask({
      id: newId(),
      titulo: raw.titulo,
      descricao: raw.descricao ?? '',
      lista,
      ordem: nextOrder(state.tarefas, lista),
      frenteId,
      prioridade: raw.prioridade ?? 'media',
      milestoneId: raw.milestoneId ?? null,
      prazoEm: raw.prazoEm ?? null,
      tags: raw.tags ?? [],
      origem: raw.origem ?? 'manual',
      versao: 1,
      movidaEm: timestamp,
      criadaEm: timestamp,
      atualizadaEm: timestamp
    })
    if (!task) throw new Error('Tarefa inválida.')

    persist({ ...state, tarefas: [...state.tarefas, task] })
    logger.info('organizador', 'tarefa criada')
    return task
  }

  function updateTask(id: unknown, patch: unknown, versaoEsperada: unknown): OrganizerTask {
    const taskId = readId(id, 'Tarefa inválida.')
    const expected = readVersion(versaoEsperada)
    const rawPatch = asRecord(patch, 'Alteração de tarefa inválida.')
    assertAllowedKeys(rawPatch, TASK_UPDATE_KEYS, 'Alteração de tarefa inválida.')

    const state = getState()
    const current = state.tarefas.find((task) => task.id === taskId)
    if (!current) throw new Error('Tarefa não encontrada.')
    if (current.versao !== expected) {
      throw new Error('A tarefa foi alterada por outra sessão. Recarregue e tente novamente.')
    }

    if (rawPatch.frenteId !== undefined) {
      const frenteId = readId(rawPatch.frenteId, 'Frente da tarefa inválida.')
      if (!findFrente(state, frenteId)) throw new Error('Frente da tarefa não encontrada.')
    }
    if (rawPatch.prioridade !== undefined && !isOrganizerPriority(rawPatch.prioridade)) {
      throw new Error('Prioridade da tarefa inválida.')
    }
    if (
      rawPatch.milestoneId !== undefined &&
      rawPatch.milestoneId !== null &&
      !findMilestone(state, readId(rawPatch.milestoneId, 'Marco da tarefa inválido.'))
    ) {
      throw new Error('Marco da tarefa não encontrado.')
    }
    if (
      rawPatch.prazoEm !== undefined &&
      rawPatch.prazoEm !== null &&
      !isOrganizerDate(rawPatch.prazoEm)
    ) {
      throw new Error('Prazo da tarefa inválido.')
    }

    const updated = normalizeOrganizerTask({
      ...current,
      ...rawPatch,
      id: current.id,
      versao: current.versao + 1,
      atualizadaEm: now()
    })
    if (!updated) throw new Error('Tarefa inválida.')

    persist({
      ...state,
      tarefas: state.tarefas.map((task) => (task.id === taskId ? updated : task))
    })
    logger.info('organizador', 'tarefa atualizada')
    return updated
  }

  function moveTask(
    id: unknown,
    lista: unknown,
    indice: unknown,
    versaoEsperada: unknown
  ): OrganizerTask {
    const taskId = readId(id, 'Tarefa inválida.')
    const target = readList(lista)
    const position = readIndex(indice)
    const expected = readVersion(versaoEsperada)

    const state = getState()
    const current = state.tarefas.find((task) => task.id === taskId)
    if (!current) throw new Error('Tarefa não encontrada.')
    if (current.versao !== expected) {
      throw new Error('A tarefa foi alterada por outra sessão. Recarregue e tente novamente.')
    }

    const timestamp = now()
    const moved = moveTaskPure(state.tarefas, taskId, target, position, expected).map((task) =>
      task.id === taskId ? { ...task, movidaEm: timestamp, atualizadaEm: timestamp } : task
    )
    persist({ ...state, tarefas: moved })
    const updated = moved.find((task) => task.id === taskId)
    if (!updated) throw new Error('Tarefa não encontrada.')
    logger.info('organizador', 'tarefa movida')
    return updated
  }

  function removeTask(id: unknown, confirmado: unknown): { ok: true } {
    const taskId = readId(id, 'Tarefa inválida.')
    requireConfirmacao(confirmado, 'Remover tarefa exige confirmação explícita.')
    const state = getState()
    if (!state.tarefas.some((task) => task.id === taskId)) {
      throw new Error('Tarefa não encontrada.')
    }
    // As referências em planos/revisões são limpas pelo normalizador do estado.
    const tarefas = densifyAll(state.tarefas.filter((task) => task.id !== taskId))
    persist({ ...state, tarefas })
    logger.info('organizador', 'tarefa removida')
    return { ok: true }
  }

  function createFrente(input: unknown): OrganizerFrente {
    const raw = asRecord(input, 'Frente inválida.')
    assertAllowedKeys(raw, FRENTE_KEYS, 'Frente inválida.')
    const state = getState()
    if (state.frentes.length >= ORGANIZER_LIMITS.frentes) {
      throw new Error('Limite de frentes atingido.')
    }
    if (raw.kind !== undefined && !isFrenteKind(raw.kind)) {
      throw new Error('Tipo de frente inválido.')
    }
    const frente = normalizeOrganizerFrente({
      id: newId(),
      nome: raw.nome,
      kind: raw.kind ?? 'pessoal',
      ativa: raw.ativa ?? true,
      wipLimit: raw.wipLimit ?? null,
      cor: raw.cor ?? null
    })
    if (!frente) throw new Error('Frente inválida.')

    persist({ ...state, frentes: [...state.frentes, frente] })
    logger.info('organizador', 'frente criada')
    return frente
  }

  function updateFrente(id: unknown, patch: unknown): OrganizerFrente {
    const frenteId = readId(id, 'Frente inválida.')
    const rawPatch = asRecord(patch, 'Alteração de frente inválida.')
    assertAllowedKeys(rawPatch, FRENTE_KEYS, 'Alteração de frente inválida.')
    if (rawPatch.kind !== undefined && !isFrenteKind(rawPatch.kind)) {
      throw new Error('Tipo de frente inválido.')
    }

    const state = getState()
    const current = findFrente(state, frenteId)
    if (!current) throw new Error('Frente não encontrada.')
    const updated = normalizeOrganizerFrente({ ...current, ...rawPatch, id: current.id })
    if (!updated) throw new Error('Frente inválida.')

    persist({
      ...state,
      frentes: state.frentes.map((frente) => (frente.id === frenteId ? updated : frente))
    })
    logger.info('organizador', 'frente atualizada')
    return updated
  }

  function removeFrente(id: unknown, confirmado: unknown): { ok: true } {
    const frenteId = readId(id, 'Frente inválida.')
    requireConfirmacao(confirmado, 'Remover frente exige confirmação explícita.')
    const state = getState()
    if (!findFrente(state, frenteId)) throw new Error('Frente não encontrada.')
    // Nunca apaga em cascata: tarefas/marcos órfãos seriam perdidos em silêncio.
    if (state.tarefas.some((task) => task.frenteId === frenteId)) {
      throw new Error('A frente ainda tem tarefas; mova-as antes de remover.')
    }
    if (state.marcos.some((marco) => marco.frenteId === frenteId)) {
      throw new Error('A frente ainda tem marcos; remova-os antes de remover.')
    }
    persist({ ...state, frentes: state.frentes.filter((frente) => frente.id !== frenteId) })
    logger.info('organizador', 'frente removida')
    return { ok: true }
  }

  function createMilestone(input: unknown): OrganizerMilestone {
    const raw = asRecord(input, 'Marco inválido.')
    assertAllowedKeys(raw, MILESTONE_CREATE_KEYS, 'Marco inválido.')
    const state = getState()
    if (state.marcos.length >= ORGANIZER_LIMITS.marcos) {
      throw new Error('Limite de marcos atingido.')
    }
    const frenteId = readId(raw.frenteId, 'Frente do marco inválida.')
    if (!findFrente(state, frenteId)) throw new Error('Frente do marco não encontrada.')
    if (raw.status !== undefined && !isMilestoneStatus(raw.status)) {
      throw new Error('Status do marco inválido.')
    }
    if (raw.alvoEm !== undefined && raw.alvoEm !== null && !isOrganizerDate(raw.alvoEm)) {
      throw new Error('Data-alvo do marco inválida.')
    }
    const timestamp = now()
    const marco = normalizeOrganizerMilestone({
      id: newId(),
      frenteId,
      titulo: raw.titulo,
      status: raw.status ?? 'aberto',
      alvoEm: raw.alvoEm ?? null,
      criadoEm: timestamp,
      atualizadoEm: timestamp
    })
    if (!marco) throw new Error('Marco inválido.')

    persist({ ...state, marcos: [...state.marcos, marco] })
    logger.info('organizador', 'marco criado')
    return marco
  }

  function updateMilestone(id: unknown, patch: unknown, confirmado?: unknown): OrganizerMilestone {
    const milestoneId = readId(id, 'Marco inválido.')
    const rawPatch = asRecord(patch, 'Alteração de marco inválida.')
    assertAllowedKeys(rawPatch, MILESTONE_UPDATE_KEYS, 'Alteração de marco inválida.')

    const state = getState()
    const current = findMilestone(state, milestoneId)
    if (!current) throw new Error('Marco não encontrado.')
    if (rawPatch.frenteId !== undefined) {
      const frenteId = readId(rawPatch.frenteId, 'Frente do marco inválida.')
      if (!findFrente(state, frenteId)) throw new Error('Frente do marco não encontrada.')
    }
    if (rawPatch.status !== undefined && !isMilestoneStatus(rawPatch.status)) {
      throw new Error('Status do marco inválido.')
    }
    if (
      rawPatch.alvoEm !== undefined &&
      rawPatch.alvoEm !== null &&
      !isOrganizerDate(rawPatch.alvoEm)
    ) {
      throw new Error('Data-alvo do marco inválida.')
    }
    // Congelar é destrutivo para o fluxo (sai da seleção de MIT): só com intenção.
    if (rawPatch.status === 'congelado' && current.status !== 'congelado') {
      requireConfirmacao(confirmado, 'Congelar marco exige confirmação explícita.')
    }

    const updated = normalizeOrganizerMilestone({
      ...current,
      ...rawPatch,
      id: current.id,
      atualizadoEm: now()
    })
    if (!updated) throw new Error('Marco inválido.')

    persist({
      ...state,
      marcos: state.marcos.map((marco) => (marco.id === milestoneId ? updated : marco))
    })
    logger.info('organizador', 'marco atualizado')
    return updated
  }

  function removeMilestone(id: unknown, confirmado: unknown): { ok: true } {
    const milestoneId = readId(id, 'Marco inválido.')
    requireConfirmacao(confirmado, 'Remover marco exige confirmação explícita.')
    const state = getState()
    if (!findMilestone(state, milestoneId)) throw new Error('Marco não encontrado.')
    const tarefas = state.tarefas.map((task) =>
      task.milestoneId === milestoneId ? { ...task, milestoneId: null } : task
    )
    const marcos = state.marcos.filter((marco) => marco.id !== milestoneId)
    persist({ ...state, tarefas, marcos })
    logger.info('organizador', 'marco removido')
    return { ok: true }
  }

  function savePlan(input: unknown): OrganizerDailyPlan {
    const plan = normalizeOrganizerPlan(input)
    if (!plan) throw new Error('Plano diário inválido.')
    const state = getState()
    const existing = state.planos.find((item) => item.data === plan.data)
    const timestamp = now()
    const saved: OrganizerDailyPlan = {
      ...plan,
      criadoEm: existing?.criadoEm ?? timestamp,
      atualizadoEm: timestamp
    }
    const next = persist({
      ...state,
      planos: [...state.planos.filter((item) => item.data !== plan.data), saved]
    })
    logger.info('organizador', 'plano diário salvo')
    return next.planos.find((item) => item.data === saved.data) ?? saved
  }

  function saveDailyReview(input: unknown): OrganizerDailyReview {
    const review = normalizeOrganizerDailyReview(input)
    if (!review) throw new Error('Revisão diária inválida.')
    const state = getState()
    const existing = state.revisoesDiarias.find((item) => item.data === review.data)
    const saved: OrganizerDailyReview = {
      ...review,
      criadoEm: existing?.criadoEm ?? now()
    }
    const next = persist({
      ...state,
      revisoesDiarias: [...state.revisoesDiarias.filter((item) => item.data !== review.data), saved]
    })
    logger.info('organizador', 'revisão diária salva')
    return next.revisoesDiarias.find((item) => item.data === saved.data) ?? saved
  }

  function saveWeeklyReview(input: unknown): OrganizerWeeklyReview {
    const review = normalizeOrganizerWeeklyReview(input)
    if (!review) throw new Error('Revisão semanal inválida.')
    const state = getState()
    const existing = state.revisoesSemanais.find(
      (item) => item.semanaInicio === review.semanaInicio
    )
    const saved: OrganizerWeeklyReview = {
      ...review,
      criadoEm: existing?.criadoEm ?? now()
    }
    const next = persist({
      ...state,
      revisoesSemanais: [
        ...state.revisoesSemanais.filter((item) => item.semanaInicio !== review.semanaInicio),
        saved
      ]
    })
    logger.info('organizador', 'revisão semanal salva')
    return next.revisoesSemanais.find((item) => item.semanaInicio === saved.semanaInicio) ?? saved
  }

  return {
    getState,
    listTasks: () => getState().tarefas,
    createTask,
    updateTask,
    moveTask,
    removeTask,
    createFrente,
    updateFrente,
    removeFrente,
    createMilestone,
    updateMilestone,
    removeMilestone,
    savePlan,
    saveDailyReview,
    saveWeeklyReview
  }
}
