// Regras puras do Organizador (paridade com `kolnd-hub/src/shared/organizador.ts`
// e `kolnd-hub/src/renderer/src/components/organizer/kanban.ts`).
//
// Sem DOM, sem Electron e sem dependências: os normalizadores são usados pelo
// controlador para revalidar tudo que chega do backend (o renderer nunca é
// fonte de confiança) e os helpers de Kanban ficam testáveis sem montar React.

export const ORGANIZER_LISTS = Object.freeze(['backlog', 'executando', 'pronto', 'finalizado'])

export const ORGANIZER_LIMITS = Object.freeze({
  tarefas: 2000,
  frentes: 100,
  marcos: 100,
  planos: 60,
  revisoesDiarias: 60,
  revisoesSemanais: 12,
  blocosPorPlano: 24,
  titulo: 160,
  descricao: 4000,
  nomeFrente: 120,
  id: 100,
  timestamp: 40,
  tags: 8,
  tag: 24,
  gargalos: 12,
  gargalo: 240,
  observacoes: 4000,
  revisaoPorFrente: 100,
  staleDias: 7
})

export const EMPTY_TIMESTAMP = '1970-01-01T00:00:00.000Z'
const STALE_MS = ORGANIZER_LIMITS.staleDias * 24 * 60 * 60 * 1000

const ORGANIZER_SOURCES = Object.freeze(['manual', 'absolem'])
const ORGANIZER_PRIORITIES = Object.freeze(['baixa', 'media', 'alta', 'critica'])
const FRENTE_KINDS = Object.freeze(['trabalho', 'projeto', 'pessoal', 'lazer'])
const MILESTONE_STATUSES = Object.freeze(['aberto', 'concluido', 'congelado'])
const TIME_BLOCK_KINDS = Object.freeze(['foco', 'compromisso', 'pessoal', 'respiro', 'lazer'])
const STALE_DECISIONS = Object.freeze(['executar', 'agendar', 'congelar'])

export const KANBAN_COLUMNS = Object.freeze([
  Object.freeze({
    id: 'backlog',
    titulo: 'Backlog',
    descricao: 'Ideias e tarefas ainda não iniciadas'
  }),
  Object.freeze({
    id: 'executando',
    titulo: 'Executando',
    descricao: 'O que está em andamento agora'
  }),
  Object.freeze({
    id: 'pronto',
    titulo: 'Pronto',
    descricao: 'Concluído, aguardando revisão'
  }),
  Object.freeze({
    id: 'finalizado',
    titulo: 'Finalizado',
    descricao: 'Encerrado de verdade'
  })
])

export const PRIORITY_LABELS = Object.freeze({
  baixa: 'Baixa',
  media: 'Média',
  alta: 'Alta',
  critica: 'Crítica'
})

export const PRIORITY_TONES = Object.freeze({
  baixa: 'neutral',
  media: 'accent',
  alta: 'warning',
  critica: 'danger'
})

export const FRENTE_KIND_LABELS = Object.freeze({
  trabalho: 'Trabalho',
  projeto: 'Projeto',
  pessoal: 'Pessoal',
  lazer: 'Lazer'
})

export const MILESTONE_STATUS_LABELS = Object.freeze({
  aberto: 'Aberto',
  concluido: 'Concluído',
  congelado: 'Congelado'
})

export const TIME_BLOCK_KIND_LABELS = Object.freeze({
  foco: 'Foco',
  compromisso: 'Compromisso',
  pessoal: 'Pessoal',
  respiro: 'Respiro',
  lazer: 'Lazer'
})

export const STALE_DECISION_LABELS = Object.freeze({
  executar: 'Executar',
  agendar: 'Agendar',
  congelar: 'Congelar'
})

export const EMPTY_KANBAN_FILTER = Object.freeze({
  texto: '',
  frenteId: 'todas',
  prioridade: 'todas'
})

// ── Utilitários de tipo ───────────────────────────────────────────────────

export function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function normalizeId(value) {
  if (typeof value !== 'string') return null
  const id = value.trim()
  return id && id.length <= ORGANIZER_LIMITS.id ? id : null
}

function normalizeRequiredText(value, maxLength) {
  if (typeof value !== 'string') return null
  const text = value.trim()
  return text && text.length <= maxLength ? text : null
}

function normalizeOptionalText(value, maxLength) {
  return typeof value === 'string' ? value.trim().slice(0, maxLength) : ''
}

function normalizeNullableId(value) {
  return value === null || value === undefined ? null : normalizeId(value)
}

function normalizeTimestamp(value) {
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
export function isOrganizerDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const [year, month, day] = value.split('-').map(Number)
  const date = new Date(Date.UTC(year, month - 1, day))
  return (
    date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
  )
}

function normalizeDate(value) {
  return isOrganizerDate(value) ? value : null
}

function normalizeCount(value, maximum = ORGANIZER_LIMITS.tarefas) {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= maximum
    ? value
    : null
}

function includesValue(values, value) {
  return typeof value === 'string' && values.includes(value)
}

export function isOrganizerList(value) {
  return includesValue(ORGANIZER_LISTS, value)
}

export function isOrganizerPriority(value) {
  return includesValue(ORGANIZER_PRIORITIES, value)
}

export function isOrganizerSource(value) {
  return includesValue(ORGANIZER_SOURCES, value)
}

export function isFrenteKind(value) {
  return includesValue(FRENTE_KINDS, value)
}

export function isMilestoneStatus(value) {
  return includesValue(MILESTONE_STATUSES, value)
}

export function isTimeBlockKind(value) {
  return includesValue(TIME_BLOCK_KINDS, value)
}

export function isStaleDecision(value) {
  return includesValue(STALE_DECISIONS, value)
}

function isHexColor(value) {
  return typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value.trim())
}

export { isHexColor }

// ── Estado padrão e normalizadores ────────────────────────────────────────

export function defaultOrganizerState() {
  return {
    tarefas: [],
    // Apenas sementes editáveis do primeiro uso, não um cadastro fixo.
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
      {
        id: 'frente-lazer',
        nome: 'Lazer',
        kind: 'lazer',
        ativa: true,
        wipLimit: null,
        cor: null
      }
    ],
    marcos: [],
    planos: [],
    revisoesDiarias: [],
    revisoesSemanais: []
  }
}

export function normalizeOrganizerFrente(input) {
  if (!isRecord(input)) return null
  const id = normalizeId(input.id)
  const nome = normalizeRequiredText(input.nome, ORGANIZER_LIMITS.nomeFrente)
  if (!id || !nome) return null
  const wipLimit =
    input.wipLimit === null || input.wipLimit === undefined
      ? null
      : typeof input.wipLimit === 'number' &&
          Number.isInteger(input.wipLimit) &&
          input.wipLimit > 0 &&
          input.wipLimit <= ORGANIZER_LIMITS.tarefas
        ? input.wipLimit
        : null
  const cor = isHexColor(input.cor) ? input.cor.trim() : null
  return {
    id,
    nome,
    kind: isFrenteKind(input.kind) ? input.kind : 'pessoal',
    ativa: input.ativa !== false,
    wipLimit,
    cor
  }
}

export function normalizeOrganizerFrentes(input) {
  if (!Array.isArray(input)) return []
  const seen = new Set()
  const output = []
  for (const item of input) {
    const frente = normalizeOrganizerFrente(item)
    if (!frente || seen.has(frente.id)) continue
    seen.add(frente.id)
    output.push(frente)
    if (output.length >= ORGANIZER_LIMITS.frentes) break
  }
  return output
}

export function normalizeOrganizerMilestone(input) {
  if (!isRecord(input)) return null
  const id = normalizeId(input.id)
  const frenteId = normalizeId(input.frenteId)
  const titulo = normalizeRequiredText(input.titulo, ORGANIZER_LIMITS.titulo)
  if (!id || !frenteId || !titulo) return null
  return {
    id,
    frenteId,
    titulo,
    status: isMilestoneStatus(input.status) ? input.status : 'aberto',
    alvoEm: normalizeDate(input.alvoEm),
    criadoEm: normalizeTimestamp(input.criadoEm),
    atualizadoEm: normalizeTimestamp(input.atualizadoEm)
  }
}

export function normalizeOrganizerMilestones(input) {
  if (!Array.isArray(input)) return []
  const seen = new Set()
  const output = []
  for (const item of input) {
    const milestone = normalizeOrganizerMilestone(item)
    if (!milestone || seen.has(milestone.id)) continue
    seen.add(milestone.id)
    output.push(milestone)
    if (output.length >= ORGANIZER_LIMITS.marcos) break
  }
  return output
}

export function normalizeTags(input) {
  if (!Array.isArray(input)) return []
  const seen = new Set()
  const output = []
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

export function normalizeOrganizerTask(input) {
  if (!isRecord(input)) return null
  const id = normalizeId(input.id)
  const titulo = normalizeRequiredText(input.titulo, ORGANIZER_LIMITS.titulo)
  const frenteId = normalizeId(input.frenteId)
  if (!id || !titulo || !frenteId) return null
  return {
    id,
    titulo,
    descricao: normalizeOptionalText(input.descricao, ORGANIZER_LIMITS.descricao),
    lista: isOrganizerList(input.lista) ? input.lista : 'backlog',
    ordem:
      typeof input.ordem === 'number' && Number.isFinite(input.ordem) && input.ordem >= 0
        ? Math.floor(input.ordem)
        : 0,
    frenteId,
    prioridade: isOrganizerPriority(input.prioridade) ? input.prioridade : 'media',
    milestoneId: normalizeNullableId(input.milestoneId),
    prazoEm: normalizeDate(input.prazoEm),
    tags: normalizeTags(input.tags),
    origem: isOrganizerSource(input.origem) ? input.origem : 'manual',
    versao:
      typeof input.versao === 'number' && Number.isInteger(input.versao) && input.versao > 0
        ? input.versao
        : 1,
    movidaEm: normalizeTimestamp(input.movidaEm),
    criadaEm: normalizeTimestamp(input.criadaEm),
    atualizadaEm: normalizeTimestamp(input.atualizadaEm)
  }
}

export function normalizeOrders(tasks, lista) {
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

export function normalizeAllOrders(tasks) {
  return ORGANIZER_LISTS.reduce((output, lista) => normalizeOrders(output, lista), tasks)
}

export function normalizeOrganizerTasks(input) {
  if (!Array.isArray(input)) return []
  const seen = new Set()
  const output = []
  for (const item of input) {
    const task = normalizeOrganizerTask(item)
    if (!task || seen.has(task.id)) continue
    seen.add(task.id)
    output.push(task)
    if (output.length >= ORGANIZER_LIMITS.tarefas) break
  }
  return normalizeAllOrders(output)
}

export function nextOrder(tasks, lista) {
  if (!isOrganizerList(lista)) throw new Error('Lista do Organizador inválida.')
  return tasks.reduce((count, task) => count + (task.lista === lista ? 1 : 0), 0)
}

export function moveTask(tasks, taskId, paraLista, paraIndice, versaoEsperada) {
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

  const moved = {
    ...current,
    lista: paraLista,
    versao: current.versao + 1
  }
  destination.splice(paraIndice, 0, moved)
  const repositioned = destination.map((task, ordem) => ({ ...task, ordem }))
  const withoutDestination = remaining.filter((task) => task.lista !== paraLista)
  return normalizeAllOrders([...withoutDestination, ...repositioned])
}

export function isStale(task, agora) {
  const movedAt = Date.parse(task.movidaEm)
  const now =
    agora instanceof Date ? agora.getTime() : typeof agora === 'string' ? Date.parse(agora) : agora
  return Number.isFinite(movedAt) && Number.isFinite(now) && now - movedAt > STALE_MS
}

export function completionRate(planejadas, concluidas) {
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

export function pickMit(tasks, frentes, marcos) {
  const activeFronts = new Set(frentes.filter((frente) => frente.ativa).map((frente) => frente.id))
  const openMilestones = new Set(
    marcos.filter((marco) => marco.status === 'aberto').map((marco) => marco.id)
  )
  const priorityWeight = { baixa: 0, media: 1, alta: 2, critica: 3 }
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

function normalizeTime(value) {
  if (typeof value !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) return null
  const [hours, minutes] = value.split(':').map(Number)
  return hours * 60 + minutes
}

function normalizeTimeBlock(input, data) {
  if (!isRecord(input)) return null
  const id = normalizeId(input.id)
  const titulo = normalizeRequiredText(input.titulo, ORGANIZER_LIMITS.titulo)
  const inicio = typeof input.inicio === 'string' ? input.inicio : ''
  const fim = typeof input.fim === 'string' ? input.fim : ''
  const start = normalizeTime(inicio)
  const end = normalizeTime(fim)
  if (
    !id ||
    !titulo ||
    input.data !== data ||
    start === null ||
    end === null ||
    start >= end ||
    !isTimeBlockKind(input.tipo)
  ) {
    return null
  }
  return {
    id,
    data,
    inicio,
    fim,
    tipo: input.tipo,
    titulo,
    taskId: normalizeNullableId(input.taskId),
    frenteId: normalizeNullableId(input.frenteId)
  }
}

export function normalizeOrganizerPlan(input) {
  if (!isRecord(input)) return null
  const data = normalizeDate(input.data)
  if (
    !data ||
    !Array.isArray(input.blocos) ||
    input.blocos.length > ORGANIZER_LIMITS.blocosPorPlano
  ) {
    return null
  }
  const blocos = []
  const ids = new Set()
  for (const item of input.blocos) {
    const block = normalizeTimeBlock(item, data)
    if (!block || ids.has(block.id)) return null
    ids.add(block.id)
    blocos.push(block)
  }
  blocos.sort((a, b) => a.inicio.localeCompare(b.inicio) || a.id.localeCompare(b.id))
  for (let index = 1; index < blocos.length; index += 1) {
    if (blocos[index].inicio < blocos[index - 1].fim) return null
  }
  return {
    data,
    blocos,
    mitTaskId: normalizeNullableId(input.mitTaskId),
    criadoEm: normalizeTimestamp(input.criadoEm),
    atualizadoEm: normalizeTimestamp(input.atualizadoEm)
  }
}

function normalizeGargalos(input) {
  if (!Array.isArray(input)) return []
  const output = []
  for (const value of input) {
    const text = normalizeRequiredText(value, ORGANIZER_LIMITS.gargalo)
    if (text) output.push(text)
    if (output.length >= ORGANIZER_LIMITS.gargalos) break
  }
  return output
}

export function normalizeOrganizerDailyReview(input) {
  if (!isRecord(input)) return null
  const data = normalizeDate(input.data)
  const planejadas = normalizeCount(input.planejadas)
  const concluidas = normalizeCount(input.concluidas)
  if (!data || planejadas === null || concluidas === null) return null
  return {
    data,
    planejadas,
    concluidas,
    taxaConclusao: completionRate(planejadas, concluidas),
    gargalos: normalizeGargalos(input.gargalos),
    mitProximoDiaTaskId: normalizeNullableId(input.mitProximoDiaTaskId),
    observacoes: normalizeOptionalText(input.observacoes, ORGANIZER_LIMITS.observacoes),
    criadoEm: normalizeTimestamp(input.criadoEm)
  }
}

export function normalizeOrganizerWeeklyReview(input) {
  if (!isRecord(input)) return null
  const semanaInicio = normalizeDate(input.semanaInicio)
  if (!semanaInicio || !Array.isArray(input.porFrente) || !Array.isArray(input.tarefasTravadas)) {
    return null
  }
  const porFrente = []
  const frontIds = new Set()
  for (const value of input.porFrente.slice(0, ORGANIZER_LIMITS.revisaoPorFrente)) {
    if (!isRecord(value)) continue
    const frenteId = normalizeId(value.frenteId)
    const concluidas = normalizeCount(value.concluidas)
    const abertas = normalizeCount(value.abertas)
    const marcosAbertos = normalizeCount(value.marcosAbertos, ORGANIZER_LIMITS.marcos)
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

  const tarefasTravadas = []
  const taskIds = new Set()
  for (const value of input.tarefasTravadas.slice(0, ORGANIZER_LIMITS.tarefas)) {
    if (!isRecord(value)) continue
    const taskId = normalizeId(value.taskId)
    const diasParada = normalizeCount(value.diasParada, 365000)
    if (!taskId || taskIds.has(taskId) || diasParada === null) continue
    if (value.decisao !== null && !isStaleDecision(value.decisao)) continue
    taskIds.add(taskId)
    tarefasTravadas.push({ taskId, diasParada, decisao: value.decisao })
  }
  return {
    semanaInicio,
    porFrente,
    tarefasTravadas,
    criadoEm: normalizeTimestamp(input.criadoEm)
  }
}

function newestByKey(items, key, limit) {
  const seen = new Set()
  const output = []
  for (const item of items) {
    const value = key(item)
    if (seen.has(value)) continue
    seen.add(value)
    output.push(item)
  }
  return output.sort((a, b) => key(b).localeCompare(key(a))).slice(0, limit)
}

export function normalizeOrganizerReviews(input) {
  const raw = isRecord(input) ? input : {}
  const diarias = Array.isArray(raw.revisoesDiarias)
    ? raw.revisoesDiarias.map(normalizeOrganizerDailyReview).filter((review) => review !== null)
    : []
  const semanais = Array.isArray(raw.revisoesSemanais)
    ? raw.revisoesSemanais.map(normalizeOrganizerWeeklyReview).filter((review) => review !== null)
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

export function normalizeOrganizerState(input) {
  const defaults = defaultOrganizerState()
  if (!isRecord(input)) return defaults

  const frentes =
    input.frentes === undefined ? defaults.frentes : normalizeOrganizerFrentes(input.frentes)
  const frontIds = new Set(frentes.map((frente) => frente.id))
  const marcos = normalizeOrganizerMilestones(input.marcos).filter((marco) =>
    frontIds.has(marco.frenteId)
  )
  const milestoneIds = new Set(marcos.map((marco) => marco.id))
  const tarefas = normalizeOrganizerTasks(input.tarefas)
    .filter((task) => frontIds.has(task.frenteId))
    .map((task) => ({
      ...task,
      milestoneId: task.milestoneId && milestoneIds.has(task.milestoneId) ? task.milestoneId : null
    }))
  const taskIds = new Set(tarefas.map((task) => task.id))

  const planos = (Array.isArray(input.planos) ? input.planos : [])
    .map(normalizeOrganizerPlan)
    .filter((plan) => plan !== null)
    .map((plan) => ({
      ...plan,
      mitTaskId: plan.mitTaskId && taskIds.has(plan.mitTaskId) ? plan.mitTaskId : null,
      blocos: plan.blocos.map((block) => ({
        ...block,
        taskId: block.taskId && taskIds.has(block.taskId) ? block.taskId : null,
        frenteId: block.frenteId && frontIds.has(block.frenteId) ? block.frenteId : null
      }))
    }))
  const reviews = normalizeOrganizerReviews(input)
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

/**
 * Revalida o snapshot vindo do main antes de usar. Uma resposta fora do
 * contrato vira erro honesto — nunca um board vazio fake.
 */
export function readOrganizerSnapshot(value) {
  if (!isRecord(value)) return null
  if (
    !Array.isArray(value.tarefas) ||
    !Array.isArray(value.frentes) ||
    !Array.isArray(value.marcos)
  ) {
    return null
  }
  return normalizeOrganizerState(value)
}

/** Extrai e revalida o snapshot de um evento `organizador:changed` do Tauri. */
export function readOrganizerEvent(event) {
  if (!isRecord(event)) return null
  const payload = 'payload' in event ? event.payload : event
  return readOrganizerSnapshot(payload)
}

// ── Helpers do Kanban ─────────────────────────────────────────────────────

export function hasActiveFilter(filter) {
  return (
    filter.texto.trim().length > 0 || filter.frenteId !== 'todas' || filter.prioridade !== 'todas'
  )
}

export function filterOrganizerTasks(tasks, filter) {
  const needle = filter.texto.trim().toLocaleLowerCase('pt-BR')
  return tasks.filter((task) => {
    if (filter.frenteId !== 'todas' && task.frenteId !== filter.frenteId) return false
    if (filter.prioridade !== 'todas' && task.prioridade !== filter.prioridade) return false
    if (!needle) return true
    return (
      task.titulo.toLocaleLowerCase('pt-BR').includes(needle) ||
      task.descricao.toLocaleLowerCase('pt-BR').includes(needle)
    )
  })
}

export function sortTasksForList(tasks) {
  return [...tasks].sort((a, b) => a.ordem - b.ordem || a.id.localeCompare(b.id))
}

export function groupTasksByList(tasks) {
  const groups = { backlog: [], executando: [], pronto: [], finalizado: [] }
  for (const task of tasks) {
    if (groups[task.lista]) groups[task.lista].push(task)
  }
  for (const coluna of KANBAN_COLUMNS) {
    groups[coluna.id] = sortTasksForList(groups[coluna.id])
  }
  return groups
}

export function clampDropIndex(index, length) {
  if (!Number.isFinite(index)) return length
  return Math.max(0, Math.min(length, Math.trunc(index)))
}

export function moveTaskOptimistically(state, taskId, lista, indice) {
  const task = state.tarefas.find((item) => item.id === taskId)
  if (!task) throw new Error('Tarefa não encontrada.')
  const targetLength = state.tarefas.filter(
    (item) => item.lista === lista && item.id !== taskId
  ).length
  return {
    ...state,
    tarefas: moveTask(
      state.tarefas,
      taskId,
      lista,
      clampDropIndex(indice, targetLength),
      task.versao
    )
  }
}

export function upsertTask(state, task) {
  const exists = state.tarefas.some((item) => item.id === task.id)
  const tarefas = exists
    ? state.tarefas.map((item) => (item.id === task.id ? task : item))
    : [...state.tarefas, task]
  return normalizeOrganizerState({ ...state, tarefas })
}

export function removeTaskFromState(state, taskId) {
  return normalizeOrganizerState({
    ...state,
    tarefas: state.tarefas.filter((task) => task.id !== taskId)
  })
}

/** Converte `YYYY-MM-DD` em `DD/MM/AAAA` sem criar `Date` (evita fuso). */
export function formatDateBr(value) {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return ''
  const [ano, mes, dia] = value.split('-')
  return `${dia}/${mes}/${ano}`
}

/** Tags digitadas como texto livre; respeita os mesmos limites do contrato. */
export function parseTags(input) {
  const seen = new Set()
  const tags = []
  for (const raw of String(input ?? '').split(',')) {
    const tag = raw.trim().slice(0, ORGANIZER_LIMITS.tag)
    if (!tag) continue
    const key = tag.toLocaleLowerCase('pt-BR')
    if (seen.has(key)) continue
    seen.add(key)
    tags.push(tag)
    if (tags.length >= ORGANIZER_LIMITS.tags) break
  }
  return tags
}

export function serializeTags(tags) {
  return Array.isArray(tags) ? tags.join(', ') : ''
}

export function parseGargalos(input) {
  const output = []
  for (const raw of String(input ?? '').split(/[,;\n]+/)) {
    const text = raw.trim().slice(0, ORGANIZER_LIMITS.gargalo)
    if (!text) continue
    output.push(text)
    if (output.length >= ORGANIZER_LIMITS.gargalos) break
  }
  return output
}

export function buildMoveTargets(listaAtual) {
  const output = []
  for (const coluna of KANBAN_COLUMNS) {
    for (const indice of ['inicio', 'fim']) {
      if (coluna.id === listaAtual && indice === 'inicio') continue
      output.push({
        value: `${coluna.id}:${indice}`,
        lista: coluna.id,
        indice,
        label: `${coluna.titulo} — ${indice === 'inicio' ? 'início' : 'fim'}`
      })
    }
  }
  return output
}

export function parseMoveTarget(value) {
  const [lista, indice] = String(value ?? '').split(':')
  if (!KANBAN_COLUMNS.some((coluna) => coluna.id === lista)) return null
  if (indice !== 'inicio' && indice !== 'fim') return null
  return { lista, indice }
}

/** `YYYY-MM-DD` no fuso local (sem `toISOString`, que viraria UTC). */
export function formatLocalDate(date) {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

export function todayLocalDate(now = new Date()) {
  return formatLocalDate(now)
}

/** Segunda-feira (ISO) da semana da data informada; cai em `null` se inválida. */
export function weekStartDate(value) {
  if (!isOrganizerDate(value)) return null
  const [year, month, day] = value.split('-').map(Number)
  const date = new Date(Date.UTC(year, month - 1, day))
  const weekday = date.getUTCDay() || 7
  date.setUTCDate(date.getUTCDate() - (weekday - 1))
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}-${String(
    date.getUTCDate()
  ).padStart(2, '0')}`
}

// ── Validação local (mesmos limites do contrato) ──────────────────────────

export function validateTaskForm(fields, frentes, marcos) {
  const titulo = String(fields?.titulo ?? '').trim()
  if (!titulo) return 'Informe um título para a tarefa.'
  if (titulo.length > ORGANIZER_LIMITS.titulo) {
    return `O título deve ter até ${ORGANIZER_LIMITS.titulo} caracteres.`
  }
  const descricao = String(fields?.descricao ?? '')
  if (descricao.length > ORGANIZER_LIMITS.descricao) {
    return `A descrição deve ter até ${ORGANIZER_LIMITS.descricao} caracteres.`
  }
  const frenteId = String(fields?.frenteId ?? '')
  if (!frenteId || !(frentes ?? []).some((frente) => frente.id === frenteId)) {
    return 'Escolha uma frente.'
  }
  const prazoEm = String(fields?.prazoEm ?? '')
  if (prazoEm && !isOrganizerDate(prazoEm)) return 'Prazo inválido.'
  const milestoneId = String(fields?.milestoneId ?? '')
  if (milestoneId && !(marcos ?? []).some((marco) => marco.id === milestoneId)) {
    return 'O marco escolhido não existe mais.'
  }
  return null
}

export function validateDailyReviewDraft(draft) {
  if (!draft || !isOrganizerDate(draft.data)) return 'Data da revisão inválida.'
  for (const key of ['planejadas', 'concluidas']) {
    const value = draft[key]
    if (
      typeof value !== 'number' ||
      !Number.isInteger(value) ||
      value < 0 ||
      value > ORGANIZER_LIMITS.tarefas
    ) {
      return 'Informe contagens inteiras e não negativas.'
    }
  }
  return null
}

export function validateWeeklyReviewDraft(draft) {
  if (!draft || !isOrganizerDate(draft.semanaInicio)) return 'Início da semana inválido.'
  if (!Array.isArray(draft.porFrente) || !Array.isArray(draft.tarefasTravadas)) {
    return 'Revisão semanal inválida.'
  }
  for (const item of draft.porFrente) {
    if (
      !item ||
      typeof item.frenteId !== 'string' ||
      !item.frenteId.trim() ||
      item.frenteId.trim().length > ORGANIZER_LIMITS.id
    ) {
      return 'Frente da revisão inválida.'
    }
    for (const key of ['concluidas', 'abertas']) {
      if (
        typeof item[key] !== 'number' ||
        !Number.isInteger(item[key]) ||
        item[key] < 0 ||
        item[key] > ORGANIZER_LIMITS.tarefas
      ) {
        return 'Informe contagens inteiras e não negativas.'
      }
    }
    if (
      typeof item.marcosAbertos !== 'number' ||
      !Number.isInteger(item.marcosAbertos) ||
      item.marcosAbertos < 0 ||
      item.marcosAbertos > ORGANIZER_LIMITS.marcos
    ) {
      return 'Informe contagens inteiras e não negativas.'
    }
  }
  for (const item of draft.tarefasTravadas) {
    if (
      !item ||
      typeof item.taskId !== 'string' ||
      !item.taskId.trim() ||
      item.taskId.trim().length > ORGANIZER_LIMITS.id
    ) {
      return 'Tarefa da revisão inválida.'
    }
    if (
      typeof item.diasParada !== 'number' ||
      !Number.isInteger(item.diasParada) ||
      item.diasParada < 0 ||
      item.diasParada > 365000
    ) {
      return 'Dias parados inválidos.'
    }
    if (item.decisao !== null && !isStaleDecision(item.decisao)) {
      return 'Decisão inválida para tarefa parada.'
    }
  }
  return null
}

/** Indica conflito de versão (concorrência otimista) pela mensagem do backend. */
export function isConflictError(error) {
  const message = typeof error === 'string' ? error : error?.message
  return typeof message === 'string' && message.includes('alterada por outra sessão')
}

/** `true` quando há dados suficientes para exibir o board (não um vazio falso). */
export function isOrganizerSnapshot(value) {
  return readOrganizerSnapshot(value) !== null
}

/** Sugestão inicial da revisão semanal por frente, derivada do quadro atual. */
export function buildWeeklySuggestions(snapshot) {
  const state = isRecord(snapshot) ? snapshot : defaultOrganizerState()
  const tarefas = Array.isArray(state.tarefas) ? state.tarefas : []
  const marcos = Array.isArray(state.marcos) ? state.marcos : []
  const frentes = Array.isArray(state.frentes) ? state.frentes : []
  return frentes.map((frente) => ({
    frenteId: frente.id,
    concluidas: tarefas.filter((task) => task.frenteId === frente.id && task.lista === 'finalizado')
      .length,
    abertas: tarefas.filter((task) => task.frenteId === frente.id && task.lista !== 'finalizado')
      .length,
    marcosAbertos: marcos.filter(
      (marco) => marco.frenteId === frente.id && marco.status === 'aberto'
    ).length
  }))
}

/** Tarefas paradas há mais de 7 dias (candidatas da revisão semanal). */
export function collectStaleTasks(snapshot, nowMs = Date.now()) {
  const state = isRecord(snapshot) ? snapshot : defaultOrganizerState()
  const tarefas = Array.isArray(state.tarefas) ? state.tarefas : []
  return tarefas
    .filter((task) => task.lista !== 'finalizado' && isStale(task, nowMs))
    .map((task) => {
      const movedAt = Date.parse(task.movidaEm)
      const diasParada = Number.isFinite(movedAt)
        ? Math.max(1, Math.floor((nowMs - movedAt) / (24 * 60 * 60 * 1000)))
        : 0
      return { taskId: task.id, titulo: task.titulo, diasParada }
    })
}
