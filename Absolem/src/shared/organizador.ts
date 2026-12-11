// Contrato único do Organizador, compartilhado por main, preload e renderer.
// Este módulo é deliberadamente puro: persistência, Electron e geração de ids
// ficam no main para que as mesmas regras possam ser testadas sem o app.

export const ORGANIZER_LISTS = ['backlog', 'executando', 'pronto', 'finalizado'] as const
export type OrganizerListId = (typeof ORGANIZER_LISTS)[number]

export type OrganizerSource = 'manual' | 'absolem'
export type OrganizerPriority = 'baixa' | 'media' | 'alta' | 'critica'
export type FrenteKind = 'trabalho' | 'projeto' | 'pessoal' | 'lazer'
export type MilestoneStatus = 'aberto' | 'concluido' | 'congelado'
export type TimeBlockKind = 'foco' | 'compromisso' | 'pessoal' | 'respiro' | 'lazer'
export type StaleDecision = 'executar' | 'agendar' | 'congelar'

export interface OrganizerFrente {
  id: string
  nome: string
  kind: FrenteKind
  ativa: boolean
  /** Limite de tarefas em `executando` para esta frente; null = usa o global. */
  wipLimit?: number | null
  cor?: string | null
}

export interface OrganizerMilestone {
  id: string
  frenteId: string
  titulo: string
  status: MilestoneStatus
  alvoEm?: string | null
  criadoEm: string
  atualizadoEm: string
}

export interface OrganizerTask {
  id: string
  titulo: string
  descricao: string
  lista: OrganizerListId
  /** Posição dentro da lista; recalculada de forma densa (0..n-1) a cada move. */
  ordem: number
  frenteId: string
  prioridade: OrganizerPriority
  milestoneId?: string | null
  /** Prazo opcional (`YYYY-MM-DD`). */
  prazoEm?: string | null
  tags: string[]
  origem: OrganizerSource
  /** Incrementa a cada escrita; usado para concorrência otimista (UI × Absolem). */
  versao: number
  /** Mantido para detectar tarefa travada há mais de 7 dias na revisão semanal. */
  movidaEm: string
  criadaEm: string
  atualizadaEm: string
}

export interface TimeBlock {
  id: string
  data: string
  inicio: string
  fim: string
  tipo: TimeBlockKind
  titulo: string
  taskId?: string | null
  frenteId?: string | null
}

export interface OrganizerDailyPlan {
  data: string
  blocos: TimeBlock[]
  /** Única Prioridade Máxima do dia. */
  mitTaskId: string | null
  criadoEm: string
  atualizadoEm: string
}

export interface OrganizerDailyReview {
  data: string
  planejadas: number
  concluidas: number
  taxaConclusao: number
  gargalos: string[]
  mitProximoDiaTaskId: string | null
  observacoes: string
  criadoEm: string
}

export interface OrganizerWeeklyReviewFront {
  frenteId: string
  concluidas: number
  abertas: number
  marcosAbertos: number
}

export interface OrganizerWeeklyStaleTask {
  taskId: string
  diasParada: number
  decisao: StaleDecision | null
}

export interface OrganizerWeeklyReview {
  semanaInicio: string
  porFrente: OrganizerWeeklyReviewFront[]
  tarefasTravadas: OrganizerWeeklyStaleTask[]
  criadoEm: string
}

export interface OrganizerReviews {
  revisoesDiarias: OrganizerDailyReview[]
  revisoesSemanais: OrganizerWeeklyReview[]
}

export interface OrganizerState extends OrganizerReviews {
  tarefas: OrganizerTask[]
  frentes: OrganizerFrente[]
  marcos: OrganizerMilestone[]
  planos: OrganizerDailyPlan[]
}

// Contratos de entrada do IPC/domínio. Ficam no shared para preload e renderer
// tiparem a mesma chamada; a validação real continua no main.
export interface OrganizerTaskCreateInput {
  titulo: string
  frenteId: string
  descricao?: string
  lista?: OrganizerListId
  prioridade?: OrganizerPriority
  milestoneId?: string | null
  prazoEm?: string | null
  tags?: string[]
  origem?: OrganizerSource
}

export interface OrganizerTaskUpdateInput {
  titulo?: string
  descricao?: string
  frenteId?: string
  prioridade?: OrganizerPriority
  milestoneId?: string | null
  prazoEm?: string | null
  tags?: string[]
}

export interface OrganizerFrenteInput {
  nome: string
  kind?: FrenteKind
  ativa?: boolean
  wipLimit?: number | null
  cor?: string | null
}

export type OrganizerFrenteUpdateInput = Partial<OrganizerFrenteInput>

export interface OrganizerMilestoneInput {
  frenteId: string
  titulo: string
  status?: MilestoneStatus
  alvoEm?: string | null
}

export type OrganizerMilestoneUpdateInput = Partial<OrganizerMilestoneInput>

export interface OrganizerTaskUpdatePayload {
  id: string
  patch: OrganizerTaskUpdateInput
  versaoEsperada: number
}

export interface OrganizerTaskMovePayload {
  id: string
  lista: OrganizerListId
  indice: number
  versaoEsperada: number
}

export interface OrganizerRemovePayload {
  id: string
  confirmado: true
}

export const ORGANIZER_LIMITS = {
  tarefas: 2_000,
  frentes: 100,
  marcos: 100,
  planos: 60,
  revisoesDiarias: 60,
  revisoesSemanais: 12,
  blocosPorPlano: 24,
  titulo: 160,
  descricao: 4_000,
  nomeFrente: 120,
  id: 100,
  timestamp: 40,
  tags: 8,
  tag: 24,
  gargalos: 12,
  gargalo: 240,
  observacoes: 4_000,
  revisaoPorFrente: 100,
  staleDias: 7
} as const

const ORGANIZER_SOURCES: readonly OrganizerSource[] = ['manual', 'absolem']
const ORGANIZER_PRIORITIES: readonly OrganizerPriority[] = ['baixa', 'media', 'alta', 'critica']
const FRENTE_KINDS: readonly FrenteKind[] = ['trabalho', 'projeto', 'pessoal', 'lazer']
const MILESTONE_STATUSES: readonly MilestoneStatus[] = ['aberto', 'concluido', 'congelado']
const TIME_BLOCK_KINDS: readonly TimeBlockKind[] = [
  'foco',
  'compromisso',
  'pessoal',
  'respiro',
  'lazer'
]
const STALE_DECISIONS: readonly StaleDecision[] = ['executar', 'agendar', 'congelar']
const EMPTY_TIMESTAMP = '1970-01-01T00:00:00.000Z'
const STALE_MS = ORGANIZER_LIMITS.staleDias * 24 * 60 * 60 * 1_000

function asRecord(input: unknown): Record<string, unknown> | null {
  return input && typeof input === 'object' && !Array.isArray(input)
    ? (input as Record<string, unknown>)
    : null
}

function normalizeId(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const id = value.trim()
  return id && id.length <= ORGANIZER_LIMITS.id ? id : null
}

function normalizeRequiredText(value: unknown, maxLength: number): string | null {
  if (typeof value !== 'string') return null
  const text = value.trim()
  return text && text.length <= maxLength ? text : null
}

function normalizeOptionalText(value: unknown, maxLength: number): string {
  return typeof value === 'string' ? value.trim().slice(0, maxLength) : ''
}

function normalizeNullableId(value: unknown): string | null {
  return value === null || value === undefined ? null : normalizeId(value)
}

function normalizeTimestamp(value: unknown): string {
  if (typeof value !== 'string') return EMPTY_TIMESTAMP
  const timestamp = value.trim()
  if (
    !timestamp ||
    timestamp.length > ORGANIZER_LIMITS.timestamp ||
    !Number.isFinite(Date.parse(timestamp))
  ) {
    return EMPTY_TIMESTAMP
  }
  return timestamp
}

/** Só aceita datas civis reais, evitando que o Date faça rollover de 31/02. */
export function isOrganizerDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const parts = value.split('-')
  const year = Number(parts[0])
  const month = Number(parts[1])
  const day = Number(parts[2])
  const date = new Date(Date.UTC(year, month - 1, day))
  return (
    date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
  )
}

function normalizeDate(value: unknown): string | null {
  return isOrganizerDate(value) ? value : null
}

function normalizeCount(value: unknown, maximum: number = ORGANIZER_LIMITS.tarefas): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= maximum
    ? value
    : null
}

function includesValue<T extends string>(values: readonly T[], value: unknown): value is T {
  return typeof value === 'string' && values.includes(value as T)
}

export function isOrganizerList(value: unknown): value is OrganizerListId {
  return includesValue(ORGANIZER_LISTS, value)
}

export function isOrganizerPriority(value: unknown): value is OrganizerPriority {
  return includesValue(ORGANIZER_PRIORITIES, value)
}

export function isOrganizerSource(value: unknown): value is OrganizerSource {
  return includesValue(ORGANIZER_SOURCES, value)
}

export function isFrenteKind(value: unknown): value is FrenteKind {
  return includesValue(FRENTE_KINDS, value)
}

export function isMilestoneStatus(value: unknown): value is MilestoneStatus {
  return includesValue(MILESTONE_STATUSES, value)
}

export function isStaleDecision(value: unknown): value is StaleDecision {
  return includesValue(STALE_DECISIONS, value)
}

export function defaultOrganizerState(): OrganizerState {
  return {
    tarefas: [],
    // São apenas sementes editáveis do primeiro uso, não um cadastro fixo do usuário.
    frentes: [
      {
        id: 'frente-trabalho',
        nome: 'NTT DATA',
        kind: 'trabalho',
        ativa: true,
        wipLimit: null,
        cor: null
      },
      {
        id: 'frente-projetos',
        nome: 'Projetos paralelos',
        kind: 'projeto',
        ativa: true,
        wipLimit: null,
        cor: null
      },
      {
        id: 'frente-pessoal',
        nome: 'Pessoal',
        kind: 'pessoal',
        ativa: true,
        wipLimit: null,
        cor: null
      },
      { id: 'frente-lazer', nome: 'Lazer', kind: 'lazer', ativa: true, wipLimit: null, cor: null }
    ],
    marcos: [],
    planos: [],
    revisoesDiarias: [],
    revisoesSemanais: []
  }
}

export function normalizeOrganizerFrente(input: unknown): OrganizerFrente | null {
  const raw = asRecord(input)
  if (!raw) return null
  const id = normalizeId(raw.id)
  const nome = normalizeRequiredText(raw.nome, ORGANIZER_LIMITS.nomeFrente)
  if (!id || !nome) return null

  const wipLimit =
    raw.wipLimit === null || raw.wipLimit === undefined
      ? null
      : typeof raw.wipLimit === 'number' &&
          Number.isInteger(raw.wipLimit) &&
          raw.wipLimit > 0 &&
          raw.wipLimit <= ORGANIZER_LIMITS.tarefas
        ? raw.wipLimit
        : null
  const cor =
    typeof raw.cor === 'string' && /^#[0-9a-fA-F]{6}$/.test(raw.cor.trim()) ? raw.cor.trim() : null

  return {
    id,
    nome,
    kind: isFrenteKind(raw.kind) ? raw.kind : 'pessoal',
    ativa: raw.ativa !== false,
    wipLimit,
    cor
  }
}

export function normalizeOrganizerFrentes(input: unknown): OrganizerFrente[] {
  if (!Array.isArray(input)) return []
  const seen = new Set<string>()
  const output: OrganizerFrente[] = []
  for (const item of input) {
    const frente = normalizeOrganizerFrente(item)
    if (!frente || seen.has(frente.id)) continue
    seen.add(frente.id)
    output.push(frente)
    if (output.length >= ORGANIZER_LIMITS.frentes) break
  }
  return output
}

export function normalizeOrganizerMilestone(input: unknown): OrganizerMilestone | null {
  const raw = asRecord(input)
  if (!raw) return null
  const id = normalizeId(raw.id)
  const frenteId = normalizeId(raw.frenteId)
  const titulo = normalizeRequiredText(raw.titulo, ORGANIZER_LIMITS.titulo)
  if (!id || !frenteId || !titulo) return null
  return {
    id,
    frenteId,
    titulo,
    status: isMilestoneStatus(raw.status) ? raw.status : 'aberto',
    alvoEm: normalizeDate(raw.alvoEm),
    criadoEm: normalizeTimestamp(raw.criadoEm),
    atualizadoEm: normalizeTimestamp(raw.atualizadoEm)
  }
}

export function normalizeOrganizerMilestones(input: unknown): OrganizerMilestone[] {
  if (!Array.isArray(input)) return []
  const seen = new Set<string>()
  const output: OrganizerMilestone[] = []
  for (const item of input) {
    const milestone = normalizeOrganizerMilestone(item)
    if (!milestone || seen.has(milestone.id)) continue
    seen.add(milestone.id)
    output.push(milestone)
    if (output.length >= ORGANIZER_LIMITS.marcos) break
  }
  return output
}

function normalizeTags(input: unknown): string[] {
  if (!Array.isArray(input)) return []
  const seen = new Set<string>()
  const output: string[] = []
  for (const value of input) {
    const tag = normalizeRequiredText(value, ORGANIZER_LIMITS.tag)
    if (!tag) continue
    const key = tag.toLocaleLowerCase('pt-BR')
    if (seen.has(key)) continue
    seen.add(key)
    output.push(tag)
    if (output.length >= ORGANIZER_LIMITS.tags) break
  }
  return output
}

export function normalizeOrganizerTask(input: unknown): OrganizerTask | null {
  const raw = asRecord(input)
  if (!raw) return null
  const id = normalizeId(raw.id)
  const titulo = normalizeRequiredText(raw.titulo, ORGANIZER_LIMITS.titulo)
  const frenteId = normalizeId(raw.frenteId)
  if (!id || !titulo || !frenteId) return null

  return {
    id,
    titulo,
    descricao: normalizeOptionalText(raw.descricao, ORGANIZER_LIMITS.descricao),
    // Uma lista apagada/renomeada por edição manual volta ao backlog, sem perder a tarefa.
    lista: isOrganizerList(raw.lista) ? raw.lista : 'backlog',
    ordem:
      typeof raw.ordem === 'number' && Number.isFinite(raw.ordem) && raw.ordem >= 0
        ? Math.floor(raw.ordem)
        : 0,
    frenteId,
    prioridade: isOrganizerPriority(raw.prioridade) ? raw.prioridade : 'media',
    milestoneId: normalizeNullableId(raw.milestoneId),
    prazoEm: normalizeDate(raw.prazoEm),
    tags: normalizeTags(raw.tags),
    origem: isOrganizerSource(raw.origem) ? raw.origem : 'manual',
    versao:
      typeof raw.versao === 'number' && Number.isInteger(raw.versao) && raw.versao > 0
        ? raw.versao
        : 1,
    movidaEm: normalizeTimestamp(raw.movidaEm),
    criadaEm: normalizeTimestamp(raw.criadaEm),
    atualizadaEm: normalizeTimestamp(raw.atualizadaEm)
  }
}

export function normalizeOrganizerTasks(input: unknown): OrganizerTask[] {
  if (!Array.isArray(input)) return []
  const seen = new Set<string>()
  const output: OrganizerTask[] = []
  for (const item of input) {
    const task = normalizeOrganizerTask(item)
    if (!task || seen.has(task.id)) continue
    seen.add(task.id)
    output.push(task)
    if (output.length >= ORGANIZER_LIMITS.tarefas) break
  }
  return normalizeAllOrders(output)
}

/**
 * Renumera uma lista sem mutar a entrada. A posição original desempata ordens
 * duplicadas, tornando a recuperação de um config editado à mão determinística.
 */
export function normalizeOrders(tasks: OrganizerTask[], lista: OrganizerListId): OrganizerTask[] {
  if (!isOrganizerList(lista)) throw new Error('Lista do Organizador inválida.')
  const indexed = tasks
    .map((task, index) => ({ task, index }))
    .filter(({ task }) => task.lista === lista)
    .sort((a, b) => a.task.ordem - b.task.ordem || a.index - b.index)
  const orders = new Map(indexed.map(({ task }, ordem) => [task.id, ordem]))
  return tasks.map((task) => {
    const ordem = orders.get(task.id)
    return task.lista === lista && ordem !== undefined ? { ...task, ordem } : task
  })
}

function normalizeAllOrders(tasks: OrganizerTask[]): OrganizerTask[] {
  return ORGANIZER_LISTS.reduce((output, lista) => normalizeOrders(output, lista), tasks)
}

export function nextOrder(tasks: OrganizerTask[], lista: OrganizerListId): number {
  if (!isOrganizerList(lista)) throw new Error('Lista do Organizador inválida.')
  return tasks.reduce((count, task) => count + (task.lista === lista ? 1 : 0), 0)
}

/**
 * Move com concorrência otimista e devolve um novo array. Timestamps são
 * aplicados pelo domínio, que possui o relógio; assim este helper continua puro.
 */
export function moveTask(
  tasks: OrganizerTask[],
  taskId: string,
  paraLista: OrganizerListId,
  paraIndice: number,
  versaoEsperada: number
): OrganizerTask[] {
  if (!isOrganizerList(paraLista)) throw new Error('Lista do Organizador inválida.')
  if (!Number.isInteger(paraIndice) || paraIndice < 0) {
    throw new Error('Índice de destino inválido.')
  }
  if (!Number.isInteger(versaoEsperada) || versaoEsperada <= 0) {
    throw new Error('Versão esperada inválida.')
  }

  const normalized = normalizeAllOrders(tasks)
  const current = normalized.find((task) => task.id === taskId)
  if (!current) throw new Error('Tarefa não encontrada.')
  if (current.versao !== versaoEsperada) {
    throw new Error('A tarefa foi alterada por outra sessão. Recarregue e tente novamente.')
  }

  const remaining = normalized.filter((task) => task.id !== taskId)
  const destination = remaining
    .filter((task) => task.lista === paraLista)
    .sort((a, b) => a.ordem - b.ordem)
  if (paraIndice > destination.length) throw new Error('Índice de destino inválido.')

  const moved: OrganizerTask = {
    ...current,
    lista: paraLista,
    versao: current.versao + 1
  }
  destination.splice(paraIndice, 0, moved)
  // O item movido carrega a `ordem` da lista de origem; sem renumerar aqui, o
  // `normalizeOrders` ordenaria pelo valor antigo e ignoraria o índice pedido
  // (um move dentro da mesma lista voltaria para a posição original).
  const repositioned = destination.map((task, ordem) => ({ ...task, ordem }))
  const withoutDestination = remaining.filter((task) => task.lista !== paraLista)
  return normalizeAllOrders([...withoutDestination, ...repositioned])
}

export function isStale(task: OrganizerTask, agora: string | number | Date): boolean {
  const movedAt = Date.parse(task.movidaEm)
  const now =
    agora instanceof Date ? agora.getTime() : typeof agora === 'string' ? Date.parse(agora) : agora
  return Number.isFinite(movedAt) && Number.isFinite(now) && now - movedAt > STALE_MS
}

export function completionRate(planejadas: number, concluidas: number): number {
  if (
    !Number.isFinite(planejadas) ||
    !Number.isFinite(concluidas) ||
    planejadas <= 0 ||
    concluidas <= 0
  ) {
    return 0
  }
  return Math.min(1, concluidas / planejadas)
}

/** Escolhe o MIT sem depender da ordem de entrada nem de relógio/aleatoriedade. */
export function pickMit(
  tasks: OrganizerTask[],
  frentes: OrganizerFrente[],
  marcos: OrganizerMilestone[]
): OrganizerTask | null {
  const activeFronts = new Set(frentes.filter((frente) => frente.ativa).map((frente) => frente.id))
  const openMilestones = new Set(
    marcos.filter((marco) => marco.status === 'aberto').map((marco) => marco.id)
  )
  const priorityWeight: Record<OrganizerPriority, number> = {
    baixa: 0,
    media: 1,
    alta: 2,
    critica: 3
  }
  const candidates = tasks.filter(
    (task) => task.lista !== 'finalizado' && activeFronts.has(task.frenteId)
  )
  candidates.sort((a, b) => {
    const priority = priorityWeight[b.prioridade] - priorityWeight[a.prioridade]
    if (priority !== 0) return priority
    const milestone =
      Number(Boolean(b.milestoneId && openMilestones.has(b.milestoneId))) -
      Number(Boolean(a.milestoneId && openMilestones.has(a.milestoneId)))
    if (milestone !== 0) return milestone
    const aDeadline = a.prazoEm ?? '9999-12-31'
    const bDeadline = b.prazoEm ?? '9999-12-31'
    return aDeadline.localeCompare(bDeadline) || a.id.localeCompare(b.id)
  })
  return candidates[0] ?? null
}

function normalizeTime(value: unknown): number | null {
  if (typeof value !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) return null
  const parts = value.split(':')
  const hours = Number(parts[0])
  const minutes = parts[1] ? Number(parts[1]) : 0
  if (!Number.isFinite(hours) || !Number.isFinite(minutes)) return null
  return hours * 60 + minutes
}

function normalizeTimeBlock(input: unknown, data: string): TimeBlock | null {
  const raw = asRecord(input)
  if (!raw) return null
  const id = normalizeId(raw.id)
  const titulo = normalizeRequiredText(raw.titulo, ORGANIZER_LIMITS.titulo)
  const inicio = typeof raw.inicio === 'string' ? raw.inicio : ''
  const fim = typeof raw.fim === 'string' ? raw.fim : ''
  const start = normalizeTime(inicio)
  const end = normalizeTime(fim)
  if (
    !id ||
    !titulo ||
    raw.data !== data ||
    start === null ||
    end === null ||
    start >= end ||
    !includesValue(TIME_BLOCK_KINDS, raw.tipo)
  ) {
    return null
  }
  return {
    id,
    data,
    inicio,
    fim,
    tipo: raw.tipo,
    titulo,
    taskId: normalizeNullableId(raw.taskId),
    frenteId: normalizeNullableId(raw.frenteId)
  }
}

export function normalizeOrganizerPlan(input: unknown): OrganizerDailyPlan | null {
  const raw = asRecord(input)
  if (!raw) return null
  const data = normalizeDate(raw.data)
  if (!data || !Array.isArray(raw.blocos) || raw.blocos.length > ORGANIZER_LIMITS.blocosPorPlano) {
    return null
  }
  const blocos: TimeBlock[] = []
  const ids = new Set<string>()
  for (const item of raw.blocos) {
    const block = normalizeTimeBlock(item, data)
    if (!block || ids.has(block.id)) return null
    ids.add(block.id)
    blocos.push(block)
  }
  blocos.sort((a, b) => a.inicio.localeCompare(b.inicio) || a.id.localeCompare(b.id))
  for (let index = 1; index < blocos.length; index += 1) {
    const prev = blocos[index - 1]
    const curr = blocos[index]
    if (prev && curr && curr.inicio < prev.fim) return null
  }
  return {
    data,
    blocos,
    mitTaskId: normalizeNullableId(raw.mitTaskId),
    criadoEm: normalizeTimestamp(raw.criadoEm),
    atualizadoEm: normalizeTimestamp(raw.atualizadoEm)
  }
}

function normalizeGargalos(input: unknown): string[] {
  if (!Array.isArray(input)) return []
  const output: string[] = []
  for (const value of input) {
    const text = normalizeRequiredText(value, ORGANIZER_LIMITS.gargalo)
    if (text) output.push(text)
    if (output.length >= ORGANIZER_LIMITS.gargalos) break
  }
  return output
}

export function normalizeOrganizerDailyReview(input: unknown): OrganizerDailyReview | null {
  const raw = asRecord(input)
  if (!raw) return null
  const data = normalizeDate(raw.data)
  const planejadas = normalizeCount(raw.planejadas)
  const concluidas = normalizeCount(raw.concluidas)
  if (!data || planejadas === null || concluidas === null) return null
  return {
    data,
    planejadas,
    concluidas,
    // A taxa é derivada, nunca confiada ao payload, para manter o intervalo 0..1.
    taxaConclusao: completionRate(planejadas, concluidas),
    gargalos: normalizeGargalos(raw.gargalos),
    mitProximoDiaTaskId: normalizeNullableId(raw.mitProximoDiaTaskId),
    observacoes: normalizeOptionalText(raw.observacoes, ORGANIZER_LIMITS.observacoes),
    criadoEm: normalizeTimestamp(raw.criadoEm)
  }
}

export function normalizeOrganizerWeeklyReview(input: unknown): OrganizerWeeklyReview | null {
  const raw = asRecord(input)
  if (!raw) return null
  const semanaInicio = normalizeDate(raw.semanaInicio)
  if (!semanaInicio || !Array.isArray(raw.porFrente) || !Array.isArray(raw.tarefasTravadas)) {
    return null
  }

  const porFrente: OrganizerWeeklyReviewFront[] = []
  const frontIds = new Set<string>()
  for (const value of raw.porFrente.slice(0, ORGANIZER_LIMITS.revisaoPorFrente)) {
    const item = asRecord(value)
    if (!item) continue
    const frenteId = normalizeId(item.frenteId)
    const concluidas = normalizeCount(item.concluidas)
    const abertas = normalizeCount(item.abertas)
    const marcosAbertos = normalizeCount(item.marcosAbertos, ORGANIZER_LIMITS.marcos)
    if (
      !frenteId ||
      frontIds.has(frenteId) ||
      concluidas === null ||
      abertas === null ||
      marcosAbertos === null
    ) {
      continue
    }
    frontIds.add(frenteId)
    porFrente.push({ frenteId, concluidas, abertas, marcosAbertos })
  }

  const tarefasTravadas: OrganizerWeeklyStaleTask[] = []
  const taskIds = new Set<string>()
  for (const value of raw.tarefasTravadas.slice(0, ORGANIZER_LIMITS.tarefas)) {
    const item = asRecord(value)
    if (!item) continue
    const taskId = normalizeId(item.taskId)
    const diasParada = normalizeCount(item.diasParada, 365_000)
    if (!taskId || taskIds.has(taskId) || diasParada === null) continue
    if (item.decisao !== null && !isStaleDecision(item.decisao)) continue
    taskIds.add(taskId)
    tarefasTravadas.push({ taskId, diasParada, decisao: item.decisao })
  }

  return { semanaInicio, porFrente, tarefasTravadas, criadoEm: normalizeTimestamp(raw.criadoEm) }
}

function newestByKey<T>(items: T[], key: (item: T) => string, limit: number): T[] {
  const seen = new Set<string>()
  const output: T[] = []
  for (const item of items) {
    const value = key(item)
    if (seen.has(value)) continue
    seen.add(value)
    output.push(item)
  }
  return output.sort((a, b) => key(b).localeCompare(key(a))).slice(0, limit)
}

export function normalizeOrganizerReviews(input: unknown): OrganizerReviews {
  const raw = asRecord(input) ?? {}
  const diarias = Array.isArray(raw.revisoesDiarias)
    ? raw.revisoesDiarias
        .map(normalizeOrganizerDailyReview)
        .filter((review): review is OrganizerDailyReview => review !== null)
    : []
  const semanais = Array.isArray(raw.revisoesSemanais)
    ? raw.revisoesSemanais
        .map(normalizeOrganizerWeeklyReview)
        .filter((review): review is OrganizerWeeklyReview => review !== null)
    : []
  return {
    revisoesDiarias: newestByKey(
      diarias,
      (review) => review.data,
      ORGANIZER_LIMITS.revisoesDiarias
    ),
    revisoesSemanais: newestByKey(
      semanais,
      (review) => review.semanaInicio,
      ORGANIZER_LIMITS.revisoesSemanais
    )
  }
}

/**
 * Normaliza o snapshot inteiro e também suas referências. Um config editado à
 * mão pode perder um item inválido, mas nunca deixa ids pendurados no board.
 */
export function normalizeOrganizerState(input: unknown): OrganizerState {
  const raw = asRecord(input)
  const defaults = defaultOrganizerState()
  if (!raw) return defaults

  const frentes =
    raw.frentes === undefined ? defaults.frentes : normalizeOrganizerFrentes(raw.frentes)
  const frontIds = new Set(frentes.map((frente) => frente.id))
  const marcos = normalizeOrganizerMilestones(raw.marcos).filter((marco) =>
    frontIds.has(marco.frenteId)
  )
  const milestoneIds = new Set(marcos.map((marco) => marco.id))
  const tarefas = normalizeOrganizerTasks(raw.tarefas)
    .filter((task) => frontIds.has(task.frenteId))
    .map((task) => ({
      ...task,
      milestoneId: task.milestoneId && milestoneIds.has(task.milestoneId) ? task.milestoneId : null
    }))
  const taskIds = new Set(tarefas.map((task) => task.id))

  const planos = (Array.isArray(raw.planos) ? raw.planos : [])
    .map(normalizeOrganizerPlan)
    .filter((plan): plan is OrganizerDailyPlan => plan !== null)
    .map((plan) => ({
      ...plan,
      mitTaskId: plan.mitTaskId && taskIds.has(plan.mitTaskId) ? plan.mitTaskId : null,
      blocos: plan.blocos.map((block) => ({
        ...block,
        taskId: block.taskId && taskIds.has(block.taskId) ? block.taskId : null,
        frenteId: block.frenteId && frontIds.has(block.frenteId) ? block.frenteId : null
      }))
    }))
  const reviews = normalizeOrganizerReviews(raw)
  const revisoesDiarias = reviews.revisoesDiarias.map((review) => ({
    ...review,
    mitProximoDiaTaskId:
      review.mitProximoDiaTaskId && taskIds.has(review.mitProximoDiaTaskId)
        ? review.mitProximoDiaTaskId
        : null
  }))
  const revisoesSemanais = reviews.revisoesSemanais.map((review) => ({
    ...review,
    porFrente: review.porFrente.filter((item) => frontIds.has(item.frenteId)),
    tarefasTravadas: review.tarefasTravadas.filter((item) => taskIds.has(item.taskId))
  }))

  return {
    tarefas,
    frentes,
    marcos,
    planos: newestByKey(planos, (plan) => plan.data, ORGANIZER_LIMITS.planos),
    revisoesDiarias,
    revisoesSemanais
  }
}
