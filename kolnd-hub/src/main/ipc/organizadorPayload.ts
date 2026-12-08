import {
  ORGANIZER_LIMITS,
  isFrenteKind,
  isMilestoneStatus,
  isOrganizerDate,
  isOrganizerList,
  isOrganizerPriority,
  isOrganizerSource
} from '../../shared/organizador'

/**
 * Validação estrutural dos payloads do Organizador antes do domínio.
 *
 * O domínio também normaliza tudo, mas o IPC é a fronteira com um renderer que
 * pode estar comprometido: aqui garantimos tipo, tamanho, enums e chaves
 * permitidas sem tocar no store. Sem Electron para poder ser testado puro.
 */

type Payload = Record<string, unknown>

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

function readRecord(value: unknown, message: string): Payload {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(message)
  return value as Payload
}

function assertAllowedKeys(raw: Payload, allowed: readonly string[], message: string): void {
  for (const key of Object.keys(raw)) {
    if (!allowed.includes(key)) throw new Error(message)
  }
}

function readId(value: unknown, message: string): string {
  const id = typeof value === 'string' ? value.trim() : ''
  if (!id || id.length > ORGANIZER_LIMITS.id) throw new Error(message)
  return id
}

function readText(value: unknown, maxLength: number, message: string): string {
  const text = typeof value === 'string' ? value.trim() : ''
  if (!text || text.length > maxLength) throw new Error(message)
  return text
}

function readOptionalText(value: unknown, maxLength: number, message: string): void {
  if (value === undefined) return
  const text = typeof value === 'string' ? value.trim() : ''
  // Texto opcional vazio é válido (ex.: limpar a descrição), mas o tipo tem de ser string.
  if (typeof value !== 'string' || text.length > maxLength) throw new Error(message)
}

function readOptionalEnum<T extends string>(
  value: unknown,
  guard: (input: unknown) => input is T,
  message: string
): void {
  if (value !== undefined && !guard(value)) throw new Error(message)
}

function readOptionalNullableId(value: unknown, message: string): void {
  if (value === undefined || value === null) return
  readId(value, message)
}

function readOptionalNullableDate(value: unknown, message: string): void {
  if (value === undefined || value === null) return
  if (!isOrganizerDate(value)) throw new Error(message)
}

function readOptionalTags(value: unknown): void {
  if (value === undefined) return
  if (!Array.isArray(value) || value.length > ORGANIZER_LIMITS.tags) {
    throw new Error('Tags da tarefa inválidas.')
  }
  for (const tag of value) readText(tag, ORGANIZER_LIMITS.tag, 'Tags da tarefa inválidas.')
}

function readOptionalBoolean(value: unknown, message: string): void {
  if (value !== undefined && typeof value !== 'boolean') throw new Error(message)
}

function readOptionalWipLimit(value: unknown): void {
  if (value === undefined || value === null) return
  if (
    typeof value !== 'number' ||
    !Number.isInteger(value) ||
    value <= 0 ||
    value > ORGANIZER_LIMITS.tarefas
  ) {
    throw new Error('Limite WIP da frente inválido.')
  }
}

function readOptionalCor(value: unknown): void {
  if (value === undefined || value === null) return
  if (typeof value !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(value.trim())) {
    throw new Error('Cor da frente inválida.')
  }
}

function readVersion(value: unknown): void {
  if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) {
    throw new Error('Versão esperada inválida.')
  }
}

function readTaskPatch(patch: unknown): void {
  const raw = readRecord(patch, 'Alteração de tarefa inválida.')
  assertAllowedKeys(raw, TASK_UPDATE_KEYS, 'Alteração de tarefa inválida.')
  if (raw.titulo !== undefined) readText(raw.titulo, ORGANIZER_LIMITS.titulo, 'Título inválido.')
  readOptionalText(raw.descricao, ORGANIZER_LIMITS.descricao, 'Descrição inválida.')
  if (raw.frenteId !== undefined) readId(raw.frenteId, 'Frente da tarefa inválida.')
  readOptionalEnum(raw.prioridade, isOrganizerPriority, 'Prioridade da tarefa inválida.')
  readOptionalNullableId(raw.milestoneId, 'Marco da tarefa inválido.')
  readOptionalNullableDate(raw.prazoEm, 'Prazo da tarefa inválido.')
  readOptionalTags(raw.tags)
}

export function readTaskCreatePayload(value: unknown): Payload {
  const raw = readRecord(value, 'Tarefa inválida.')
  assertAllowedKeys(raw, TASK_CREATE_KEYS, 'Tarefa inválida.')
  readText(raw.titulo, ORGANIZER_LIMITS.titulo, 'Título da tarefa inválido.')
  readId(raw.frenteId, 'Frente da tarefa inválida.')
  readOptionalText(raw.descricao, ORGANIZER_LIMITS.descricao, 'Descrição da tarefa inválida.')
  readOptionalEnum(raw.lista, isOrganizerList, 'Lista do Organizador inválida.')
  readOptionalEnum(raw.prioridade, isOrganizerPriority, 'Prioridade da tarefa inválida.')
  readOptionalEnum(raw.origem, isOrganizerSource, 'Origem da tarefa inválida.')
  readOptionalNullableId(raw.milestoneId, 'Marco da tarefa inválido.')
  readOptionalNullableDate(raw.prazoEm, 'Prazo da tarefa inválido.')
  readOptionalTags(raw.tags)
  return raw
}

export function readTaskUpdatePayload(value: unknown): Payload {
  const raw = readRecord(value, 'Requisição inválida.')
  assertAllowedKeys(raw, ['id', 'patch', 'versaoEsperada'], 'Requisição inválida.')
  readId(raw.id, 'Tarefa inválida.')
  readVersion(raw.versaoEsperada)
  readTaskPatch(raw.patch)
  return raw
}

export function readTaskMovePayload(value: unknown): Payload {
  const raw = readRecord(value, 'Requisição inválida.')
  assertAllowedKeys(raw, ['id', 'lista', 'indice', 'versaoEsperada'], 'Requisição inválida.')
  readId(raw.id, 'Tarefa inválida.')
  if (!isOrganizerList(raw.lista)) throw new Error('Lista do Organizador inválida.')
  if (typeof raw.indice !== 'number' || !Number.isInteger(raw.indice) || raw.indice < 0) {
    throw new Error('Índice de destino inválido.')
  }
  readVersion(raw.versaoEsperada)
  return raw
}

export function readRemovePayload(value: unknown, message: string): Payload {
  const raw = readRecord(value, 'Requisição inválida.')
  assertAllowedKeys(raw, ['id', 'confirmado'], 'Requisição inválida.')
  readId(raw.id, message)
  if (raw.confirmado !== true) throw new Error('Confirmação explícita obrigatória.')
  return raw
}

export function readFrenteCreatePayload(value: unknown): Payload {
  const raw = readRecord(value, 'Frente inválida.')
  assertAllowedKeys(raw, FRENTE_KEYS, 'Frente inválida.')
  readText(raw.nome, ORGANIZER_LIMITS.nomeFrente, 'Nome da frente inválido.')
  readOptionalEnum(raw.kind, isFrenteKind, 'Tipo de frente inválido.')
  readOptionalBoolean(raw.ativa, 'Campo ativa da frente inválido.')
  readOptionalWipLimit(raw.wipLimit)
  readOptionalCor(raw.cor)
  return raw
}

export function readFrenteUpdatePayload(value: unknown): Payload {
  const raw = readRecord(value, 'Requisição inválida.')
  assertAllowedKeys(raw, ['id', 'patch'], 'Requisição inválida.')
  readId(raw.id, 'Frente inválida.')
  const patch = readRecord(raw.patch, 'Alteração de frente inválida.')
  assertAllowedKeys(patch, FRENTE_KEYS, 'Alteração de frente inválida.')
  if (patch.nome !== undefined) {
    readText(patch.nome, ORGANIZER_LIMITS.nomeFrente, 'Nome da frente inválido.')
  }
  readOptionalEnum(patch.kind, isFrenteKind, 'Tipo de frente inválido.')
  readOptionalBoolean(patch.ativa, 'Campo ativa da frente inválido.')
  readOptionalWipLimit(patch.wipLimit)
  readOptionalCor(patch.cor)
  return raw
}

export function readMilestoneCreatePayload(value: unknown): Payload {
  const raw = readRecord(value, 'Marco inválido.')
  assertAllowedKeys(raw, MILESTONE_CREATE_KEYS, 'Marco inválido.')
  readId(raw.frenteId, 'Frente do marco inválida.')
  readText(raw.titulo, ORGANIZER_LIMITS.titulo, 'Título do marco inválido.')
  readOptionalEnum(raw.status, isMilestoneStatus, 'Status do marco inválido.')
  readOptionalNullableDate(raw.alvoEm, 'Data-alvo do marco inválida.')
  return raw
}

export function readMilestoneUpdatePayload(value: unknown): Payload {
  const raw = readRecord(value, 'Requisição inválida.')
  assertAllowedKeys(raw, ['id', 'patch', 'confirmado'], 'Requisição inválida.')
  readId(raw.id, 'Marco inválido.')
  readOptionalBoolean(raw.confirmado, 'Confirmação do marco inválida.')
  const patch = readRecord(raw.patch, 'Alteração de marco inválida.')
  assertAllowedKeys(patch, MILESTONE_UPDATE_KEYS, 'Alteração de marco inválida.')
  if (patch.frenteId !== undefined) readId(patch.frenteId, 'Frente do marco inválida.')
  if (patch.titulo !== undefined) {
    readText(patch.titulo, ORGANIZER_LIMITS.titulo, 'Título do marco inválido.')
  }
  readOptionalEnum(patch.status, isMilestoneStatus, 'Status do marco inválido.')
  readOptionalNullableDate(patch.alvoEm, 'Data-alvo do marco inválida.')
  return raw
}

export function readPlanSavePayload(value: unknown): Payload {
  const raw = readRecord(value, 'Requisição inválida.')
  assertAllowedKeys(raw, ['plano'], 'Requisição inválida.')
  const plan = readRecord(raw.plano, 'Plano diário inválido.')
  if (!isOrganizerDate(plan.data)) throw new Error('Data do plano inválida.')
  if (!Array.isArray(plan.blocos) || plan.blocos.length > ORGANIZER_LIMITS.blocosPorPlano) {
    throw new Error('Blocos do plano inválidos.')
  }
  return raw.plano as Payload
}

export function readDailyReviewPayload(value: unknown): Payload {
  const raw = readRecord(value, 'Requisição inválida.')
  assertAllowedKeys(raw, ['revisao'], 'Requisição inválida.')
  const review = readRecord(raw.revisao, 'Revisão diária inválida.')
  if (!isOrganizerDate(review.data)) throw new Error('Data da revisão inválida.')
  for (const key of ['planejadas', 'concluidas'] as const) {
    const count = review[key]
    if (typeof count !== 'number' || !Number.isInteger(count) || count < 0) {
      throw new Error('Contagem da revisão inválida.')
    }
  }
  return raw.revisao as Payload
}

export function readWeeklyReviewPayload(value: unknown): Payload {
  const raw = readRecord(value, 'Requisição inválida.')
  assertAllowedKeys(raw, ['revisao'], 'Requisição inválida.')
  const review = readRecord(raw.revisao, 'Revisão semanal inválida.')
  if (!isOrganizerDate(review.semanaInicio)) throw new Error('Início da semana inválido.')
  if (!Array.isArray(review.porFrente) || !Array.isArray(review.tarefasTravadas)) {
    throw new Error('Revisão semanal inválida.')
  }
  return raw.revisao as Payload
}
