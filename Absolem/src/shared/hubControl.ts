/**
 * Contrato do controle local Kolnd Hub <-> Absolem (task v1.4.5/03).
 *
 * O arquivo é espelhado nos dois projetos (`kolnd-hub/src/shared/hubControl.ts`
 * e `Absolem/src/shared/hubControl.ts`): os builds são separados e não podem
 * importar um do outro. O teste de conformidade compara as duas cópias para
 * impedir drift de ações/versão.
 *
 * Regras do contrato:
 * - Nada aqui toca Electron, disco ou rede: só tipos, listas fechadas e guards.
 * - Token nunca é persistido; o nome do pipe e o token chegam por env do filho.
 * - O catálogo é fechado: ação fora de `HUB_CONTROL_ACTIONS` é recusada antes
 *   de qualquer efeito.
 * - Chat, desinstalação e execução arbitrária não existem no catálogo.
 */

export const HUB_CONTROL_PROTOCOL_VERSION = 1

/** Variáveis de ambiente injetadas apenas no processo filho do Absolem. */
export const HUB_CONTROL_ENV_KEYS = {
  hubPipe: 'KOLND_HUB_CONTROL_PIPE',
  hubToken: 'KOLND_HUB_CONTROL_TOKEN',
  absolemPipe: 'ABSOLEM_CONTROL_PIPE',
  absolemToken: 'ABSOLEM_CONTROL_TOKEN'
} as const

/** Prefixos dos named pipes do Windows. O sufixo é aleatório por sessão. */
export const HUB_CONTROL_PIPE_PREFIX = '\\\\.\\pipe\\kolnd-hub-control-'
export const ABSOLEM_CONTROL_PIPE_PREFIX = '\\\\.\\pipe\\absolem-control-'

/** Teto de uma mensagem JSON por linha, nos dois sentidos. */
export const HUB_CONTROL_MAX_MESSAGE_BYTES = 64 * 1024
export const HUB_CONTROL_DEFAULT_TIMEOUT_MS = 10_000
/** RAM/purge e atualizações podem passar de 10 s sem travar o cliente. */
export const HUB_CONTROL_LONG_TIMEOUT_MS = 30_000
/** Limite por ação destrutiva, em janela deslizante. */
export const HUB_CONTROL_DESTRUCTIVE_RATE_LIMIT = 20
export const HUB_CONTROL_RATE_WINDOW_MS = 60_000
/** Fila curta por conexão: acima disso a requisição é recusada com `busy`. */
export const HUB_CONTROL_MAX_PENDING_REQUESTS = 8

/** Bytes de entropia do token e do sufixo do pipe, gerados por `crypto`. */
export const HUB_CONTROL_TOKEN_BYTES = 32
export const HUB_CONTROL_SESSION_SUFFIX_BYTES = 16

/** Tentativas curtas do cliente enquanto o servidor ainda está subindo. */
export const HUB_CONTROL_CONNECT_TIMEOUT_MS = 2_000
export const HUB_CONTROL_CONNECT_ATTEMPTS = 3

/** Cliente do Hub conectando ao servidor de comandos UI do Absolem. */
export const ABSOLEM_CONTROL_CONNECT_TIMEOUT_MS = 2_000
export const ABSOLEM_CONTROL_CONNECT_ATTEMPTS = 3

/** Evento main -> renderer com um `HubUiCommand` já validado. */
export const HUB_UI_COMMAND_EVENT = 'hub:ui-command'
/** Renderer -> main: página atual, para o `hub.status` e para o catálogo. */
export const HUB_PAGE_REPORT_CHANNEL = 'hub:report-page'

/** Catálogo fechado de ações que o Absolem pode pedir ao Hub. */
export const HUB_CONTROL_ACTIONS = [
  'hub.status',
  'app.list',
  'app.launch',
  'app.stop',
  'page.open',
  'settings.open',
  'bigPicture.enter',
  'bigPicture.exit',
  'bigPicture.status',
  'hud.get',
  'hud.toggle',
  'hud.setVisible',
  'focus.get',
  'focus.set',
  'ram.info',
  'ram.optimize',
  'hwmon.get',
  'library.canRun',
  'games.list',
  'games.launch',
  'games.stop',
  'power.scheduleShutdown',
  'power.cancel',
  'power.shutdownNow',
  'updates.check',
  'updates.install',
  'display.get',
  'display.set',
  'organizer.get',
  'organizer.task.create',
  'organizer.task.update',
  'organizer.task.move',
  'organizer.task.remove',
  'organizer.frente.create',
  'organizer.frente.update',
  'organizer.frente.remove',
  'organizer.milestone.create',
  'organizer.milestone.update',
  'organizer.milestone.remove',
  'organizer.plan.save',
  'organizer.review.daily',
  'organizer.review.weekly'
] as const

export type ControlAction = (typeof HUB_CONTROL_ACTIONS)[number]

/**
 * Ações que alteram o PC de forma destrutiva/sensível. No Absolem elas vivem
 * na ferramenta `hub_control_destructive`, que sempre passa pela confirmação.
 */
export const DESTRUCTIVE_HUB_CONTROL_ACTIONS = [
  'app.stop',
  'ram.optimize',
  'games.stop',
  'power.scheduleShutdown',
  'power.cancel',
  'power.shutdownNow',
  'updates.install',
  'display.set',
  'organizer.task.remove',
  'organizer.frente.remove',
  'organizer.milestone.update',
  'organizer.milestone.remove'
] as const

export type DestructiveControlAction = (typeof DESTRUCTIVE_HUB_CONTROL_ACTIONS)[number]

/** Ações que não exigem confirmação (leitura/navegação/alternância reversível). */
export const NON_DESTRUCTIVE_HUB_CONTROL_ACTIONS: readonly ControlAction[] = Object.freeze(
  HUB_CONTROL_ACTIONS.filter(
    (action) => !(DESTRUCTIVE_HUB_CONTROL_ACTIONS as readonly string[]).includes(action)
  )
)

const LONG_TIMEOUT_ACTIONS: readonly ControlAction[] = [
  'ram.optimize',
  'updates.check',
  'updates.install'
]

export function isControlAction(value: unknown): value is ControlAction {
  return typeof value === 'string' && (HUB_CONTROL_ACTIONS as readonly string[]).includes(value)
}

export function isDestructiveControlAction(action: ControlAction): boolean {
  return (DESTRUCTIVE_HUB_CONTROL_ACTIONS as readonly string[]).includes(action)
}

export function controlActionTimeoutMs(action: ControlAction): number {
  return LONG_TIMEOUT_ACTIONS.includes(action)
    ? HUB_CONTROL_LONG_TIMEOUT_MS
    : HUB_CONTROL_DEFAULT_TIMEOUT_MS
}

/** Páginas que o Absolem pode abrir. `chat` é proibido por decisão de produto. */
export const CONTROL_PAGE_IDS = [
  'dashboard',
  'biblioteca',
  'inicializacao',
  'absolem',
  'organizador',
  'settings'
] as const

export type ControlPage = (typeof CONTROL_PAGE_IDS)[number]

export function isControlPage(value: unknown): value is ControlPage {
  return typeof value === 'string' && (CONTROL_PAGE_IDS as readonly string[]).includes(value)
}

/** Seções de Configurações que podem receber foco. */
export const SETTINGS_SECTION_IDS = [
  'abertura',
  'desempenho',
  'notificacoes',
  'acesso-remoto',
  'big-picture',
  'atalhos',
  'gerenciador',
  'diagnostico',
  'registro',
  'backup',
  'zona-de-perigo'
] as const

export type SettingsSectionId = (typeof SETTINGS_SECTION_IDS)[number]

export function isSettingsSectionId(value: unknown): value is SettingsSectionId {
  return typeof value === 'string' && (SETTINGS_SECTION_IDS as readonly string[]).includes(value)
}

/** Comando main -> renderer para navegação/foco controlados. */
export type HubUiCommand =
  | { kind: 'page.open'; page: ControlPage }
  | { kind: 'settings.open'; section: SettingsSectionId }
  | { kind: 'library.canRun' }

export function isHubUiCommand(value: unknown): value is HubUiCommand {
  if (!isRecord(value)) return false
  if (value.kind === 'page.open') return isControlPage(value.page)
  if (value.kind === 'settings.open') return isSettingsSectionId(value.section)
  return value.kind === 'library.canRun'
}

export const CONTROL_ERROR_CODES = [
  'invalid',
  'unauthorized',
  'unknown_action',
  'invalid_params',
  'denied',
  'rate_limited',
  'timeout',
  'busy',
  'unavailable',
  'failed'
] as const

export type ControlErrorCode = (typeof CONTROL_ERROR_CODES)[number]

export function isControlErrorCode(value: unknown): value is ControlErrorCode {
  return typeof value === 'string' && (CONTROL_ERROR_CODES as readonly string[]).includes(value)
}

/** Handshake: primeira (e única) linha antes das requisições. */
export interface ControlHandshake {
  v: typeof HUB_CONTROL_PROTOCOL_VERSION
  token: string
}

export type ControlHandshakeResponse =
  | {
      ok: true
      protocol: typeof HUB_CONTROL_PROTOCOL_VERSION
      version: string
      capabilities: readonly ControlAction[]
    }
  | { ok: false; code: ControlErrorCode; message: string }

export const CONTROL_REQUEST_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/

export interface ControlRequest {
  id: string
  action: ControlAction
  params?: Record<string, unknown>
}

export type ControlResponse =
  | { id: string; ok: true; result: unknown }
  | { id: string; ok: false; code: ControlErrorCode; message: string }

export function isControlHandshake(value: unknown): value is ControlHandshake {
  if (!isRecord(value)) return false
  return (
    value.v === HUB_CONTROL_PROTOCOL_VERSION &&
    typeof value.token === 'string' &&
    value.token.length > 0 &&
    value.token.length <= 256
  )
}

export function isControlHandshakeResponse(value: unknown): value is ControlHandshakeResponse {
  if (!isRecord(value)) return false
  if (value.ok === true) {
    return (
      value.protocol === HUB_CONTROL_PROTOCOL_VERSION &&
      typeof value.version === 'string' &&
      Array.isArray(value.capabilities) &&
      value.capabilities.every(isControlAction)
    )
  }
  if (value.ok !== false) return false
  return isControlErrorCode(value.code) && typeof value.message === 'string'
}

export function isControlRequest(value: unknown): value is ControlRequest {
  if (!isRecord(value)) return false
  if (typeof value.id !== 'string' || !CONTROL_REQUEST_ID_PATTERN.test(value.id)) return false
  if (!isControlAction(value.action)) return false
  return value.params === undefined || isRecord(value.params)
}

export function isControlResponse(value: unknown): value is ControlResponse {
  if (!isRecord(value)) return false
  if (typeof value.id !== 'string' || !CONTROL_REQUEST_ID_PATTERN.test(value.id)) return false
  if (value.ok === true) return 'result' in value
  if (value.ok !== false) return false
  return isControlErrorCode(value.code) && typeof value.message === 'string'
}

/** Resultado estável da ferramenta `hub_control`/`hub_control_destructive`. */
export interface HubControlToolResult {
  ok: boolean
  action: ControlAction
  message: string
  data?: unknown
  code?: ControlErrorCode
}

/**
 * Canal reverso (Absolem servidor -> Hub cliente, consumido na task 04).
 * `settings.get` devolve apenas as chaves seguras; o segredo nunca volta.
 */
export const ABSOLEM_CONTROL_PROTOCOL_VERSION = 1

export const ABSOLEM_SETTINGS_ACTIONS = [
  'settings.get',
  'settings.set',
  'settings.setGeminiKey'
] as const

export type AbsolemSettingsAction = (typeof ABSOLEM_SETTINGS_ACTIONS)[number]

export function isAbsolemSettingsAction(value: unknown): value is AbsolemSettingsAction {
  return (
    typeof value === 'string' && (ABSOLEM_SETTINGS_ACTIONS as readonly string[]).includes(value)
  )
}

/** Chaves que o Hub pode ler/alterar; `chat`, `usage` e `gemini` ficam fora. */
export const ABSOLEM_SETTINGS_KEYS = [
  'theme',
  'voice',
  'permissions',
  'memory',
  'ui',
  'routines'
] as const

export type AbsolemSettingsKey = (typeof ABSOLEM_SETTINGS_KEYS)[number]

export function isAbsolemSettingsKey(value: unknown): value is AbsolemSettingsKey {
  return typeof value === 'string' && (ABSOLEM_SETTINGS_KEYS as readonly string[]).includes(value)
}

export interface AbsolemSettingsRequest {
  id: string
  action: AbsolemSettingsAction
  params?: Record<string, unknown>
}

export type AbsolemSettingsResponse =
  | { id: string; ok: true; result: unknown }
  | { id: string; ok: false; code: ControlErrorCode; message: string }

export function isAbsolemSettingsRequest(value: unknown): value is AbsolemSettingsRequest {
  if (!isRecord(value)) return false
  if (typeof value.id !== 'string' || !CONTROL_REQUEST_ID_PATTERN.test(value.id)) return false
  if (!isAbsolemSettingsAction(value.action)) return false
  return value.params === undefined || isRecord(value.params)
}

export function isAbsolemSettingsResponse(value: unknown): value is AbsolemSettingsResponse {
  if (!isRecord(value)) return false
  if (typeof value.id !== 'string' || !CONTROL_REQUEST_ID_PATTERN.test(value.id)) return false
  if (value.ok === true) return 'result' in value
  if (value.ok !== false) return false
  return isControlErrorCode(value.code) && typeof value.message === 'string'
}

/** Handshake do canal reverso de configurações (Absolem servidor -> Hub). */
export type AbsolemSettingsHandshakeResponse =
  | {
      ok: true
      protocol: typeof ABSOLEM_CONTROL_PROTOCOL_VERSION
      settings: readonly AbsolemSettingsAction[]
    }
  | { ok: false; code: ControlErrorCode; message: string }

export function isAbsolemSettingsHandshakeResponse(
  value: unknown
): value is AbsolemSettingsHandshakeResponse {
  if (!isRecord(value)) return false
  if (value.ok === true) {
    return (
      value.protocol === ABSOLEM_CONTROL_PROTOCOL_VERSION &&
      Array.isArray(value.settings) &&
      value.settings.every(isAbsolemSettingsAction)
    )
  }
  if (value.ok !== false) return false
  return isControlErrorCode(value.code) && typeof value.message === 'string'
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}
