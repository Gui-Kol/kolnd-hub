/**
 * Tipos e regras puras dos itens de inicialização do Windows.
 *
 * Fonte única para main, preload e renderer: a lista inclui o que o Gerenciador
 * de Tarefas mostra (Run 64/32 bits, pastas de Inicialização e tarefas da Store)
 * e o status vem da chave `StartupApproved` — nunca da remoção do valor Run.
 */

export type StartupLocation = 'registro' | 'pasta-inicializacao'
export type StartupScope = 'usuario' | 'sistema'
export type StartupStatus = 'enabled' | 'disabled'
export type StartupOrigin = 'run' | 'run32' | 'startup-folder' | 'uwp'
export type StartupArch = '32' | '64' | null

export interface StartupItem {
  id: string
  name: string
  path: string
  location: StartupLocation
  scope: StartupScope
  status: StartupStatus
  origin: StartupOrigin
  arch: StartupArch
  /** Só itens de Run/pasta aceitam toggle; tarefas da Store são somente leitura. */
  editable: boolean
  /** Texto de apoio (ex.: orientação para apps da Store). */
  detail?: string
  /**
   * Nome do valor na chave `StartupApproved` correspondente. Para itens de
   * pasta é o nome do arquivo COM extensão (o Run usa o próprio nome do valor).
   */
  approvedName?: string
}

/** Valor lido de `StartupApproved`: nome + binário convertido em base64. */
export interface StartupApprovedEntry {
  origin: Exclude<StartupOrigin, 'uwp'>
  scope: StartupScope
  name: string
  value: string
}

export interface StartupToggleRequest {
  id: string
  enabled: boolean
}

export interface StartupToggleResult {
  success: boolean
  status?: StartupStatus
  error?: string
}

export const STARTUP_ID_MAX_LENGTH = 200

/** Bytes gravados em `StartupApproved` (12 bytes; 0x02 liga, 0x03 desliga). */
export const STARTUP_APPROVED_BYTES = 12

export interface StartupItemsSplit {
  /** Aceitam toggle/remoção (Run e pasta com `editable: true`). */
  gerenciaveis: StartupItem[]
  /** Apps da Store/UWP ou itens marcados como não editáveis. */
  somenteLeitura: StartupItem[]
}

/**
 * Separa os itens gerenciáveis dos somente leitura. Preserva a ordem original
 * dentro de cada grupo — a UI mostra os gerenciáveis por padrão e só revela os
 * somente leitura ao ligar o toggle, sem reorganizar o restante da lista.
 */
export function splitStartupItems(items: StartupItem[]): StartupItemsSplit {
  const gerenciaveis: StartupItem[] = []
  const somenteLeitura: StartupItem[] = []

  for (const item of items) {
    if (item.origin === 'uwp' || !item.editable) {
      somenteLeitura.push(item)
    } else {
      gerenciaveis.push(item)
    }
  }

  return { gerenciaveis, somenteLeitura }
}

export function parseApprovedStatus(value: string | null | undefined): StartupStatus {
  // Ausente/inválido = habilitado (mesmo default do Windows para um item sem
  // entrada em StartupApproved).
  if (!value) return 'enabled'
  try {
    const binary = atob(value)
    if (!binary.length) return 'enabled'
    const first = binary.charCodeAt(0)
    // 0x02/0x06 (par) = habilitado; 0x03/0x07 (ímpar) = desabilitado.
    return first % 2 === 0 ? 'enabled' : 'disabled'
  } catch {
    return 'enabled'
  }
}

/** Constrói os 12 bytes do valor `StartupApproved` para o toggle. */
export function buildApprovedBytes(enabled: boolean): Uint8Array {
  const bytes = new Uint8Array(STARTUP_APPROVED_BYTES)
  bytes[0] = enabled ? 0x02 : 0x03
  return bytes
}

/** `StartupTaskState`: 0/1/3 desabilitado; 2/4 habilitado; desconhecido = desabilitado. */
export function parseUwpState(state: unknown): StartupStatus {
  const numeric = typeof state === 'number' ? state : Number(state)
  return numeric === 2 || numeric === 4 ? 'enabled' : 'disabled'
}

/**
 * Aplica o status lido de `StartupApproved` aos itens de Run/pasta.
 * Itens sem entrada (ou UWP, cujo status vem do `State`) ficam como estão.
 */
export function mergeStartupApproved(
  items: StartupItem[],
  entries: StartupApprovedEntry[]
): StartupItem[] {
  const approved = new Map<string, string>()
  for (const entry of entries) {
    approved.set(`${entry.origin}:${entry.scope}:${entry.name}`, entry.value)
  }

  return items.map((item) => {
    if (item.origin === 'uwp') return item
    const key = `${item.origin}:${item.scope}:${item.approvedName ?? item.name}`
    return { ...item, status: parseApprovedStatus(approved.get(key)) }
  })
}

/** Escapa um valor como literal single-quoted do PowerShell (apóstrofo dobrado). */
export function psSingleQuote(value: string): string {
  return `'${value.replace(/'/g, "''")}'`
}

export type StartupToggleValidation =
  { ok: true; value: StartupToggleRequest } | { ok: false; error: string }

const STARTUP_ID_PREFIXES = ['registro:', 'registro32:', 'pasta:', 'uwp:']

/**
 * Valida o payload de `startup:toggle`: exatamente `id` (string ≤ 200) e
 * `enabled` (boolean), sem chaves extras. Tarefas da Store são recusadas.
 */
export function validateStartupToggle(payload: unknown): StartupToggleValidation {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
    return { ok: false, error: 'Payload de alternância inválido.' }
  }

  const record = payload as Record<string, unknown>
  const keys = Object.keys(record)
  if (keys.length !== 2 || !keys.includes('id') || !keys.includes('enabled')) {
    return { ok: false, error: 'Payload de alternância inválido.' }
  }

  const { id, enabled } = record
  if (
    typeof id !== 'string' ||
    id.length === 0 ||
    id.length > STARTUP_ID_MAX_LENGTH ||
    id.trim().length === 0
  ) {
    return { ok: false, error: 'Identificador de inicialização inválido.' }
  }
  if (typeof enabled !== 'boolean') {
    return { ok: false, error: 'Estado de ativação inválido.' }
  }
  if (id.startsWith('uwp:')) {
    return {
      ok: false,
      error:
        'Apps da Store são somente leitura. Ative/desative em Configurações > Apps > Inicialização.'
    }
  }
  if (!STARTUP_ID_PREFIXES.some((prefix) => id.startsWith(prefix))) {
    return { ok: false, error: 'Identificador de inicialização inválido.' }
  }

  return { ok: true, value: { id, enabled } }
}
