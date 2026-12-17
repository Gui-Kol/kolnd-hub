export type TelemetryAction = 'session_start' | 'session_end' | 'navigation' | 'action'
export type TelemetryErrorType = 'uncaught' | 'handled' | 'operation'
export type TelemetryFeedbackCategory = 'sugestao' | 'problema' | 'elogio' | 'outro'

export interface TelemetryEvent {
  eventId: string
  timestamp: string
  type: TelemetryAction
  area: string
  action: string
  version: string
}

export interface TelemetryError {
  eventId: string
  timestamp: string
  type: TelemetryErrorType
  screen: string
  message: string
  stack?: string
}

export interface TelemetryFeedback {
  timestamp: string
  category: TelemetryFeedbackCategory
  message: string
  version: string
}

export interface TelemetryPreferences {
  enabled: boolean
  endpoint: string
  apiKey: string
  installationId: string
}

export interface TelemetryQueuedEvent extends TelemetryEvent {
  attempts: number
  nextAttemptAt: number
}

export interface RemoteTelemetryConfig {
  betaEnabled: boolean
  message?: string
}

export type RemoteLicenseStatus = 'ATIVO' | 'SUSPENSO' | 'BLOQUEADO' | 'EXPIRADO' | 'NAO_REGISTRADA'

const AREA_ALLOWLIST = new Set([
  'dashboard',
  'biblioteca',
  'monitor',
  'saude',
  'configuracoes',
  'organizador',
  'chat',
  'outro'
])
const ACTION_ALLOWLIST = new Set([
  'open',
  'close',
  'start',
  'stop',
  'save',
  'cancel',
  'refresh',
  'export',
  'other'
])
const SECRET_OR_PATH =
  /(?:[a-z]:\\|\\\\|https?:\/\/|\b\d{1,3}(?:\.\d{1,3}){3}\b|\b(?:token|password|senha|api[_ -]?key)\s*[:=])/i
const SAFE_LABEL = /^[a-z][a-z0-9_-]{0,31}$/
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const ISO_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/
const SAFE_VERSION = /^\d{1,3}\.\d{1,3}\.\d{1,4}$/
const EMAIL_OR_NETWORK =
  /(?:\b[^\s@]+@[^\s@]+\.[^\s@]+\b|\b\d{1,3}(?:\.\d{1,3}){3}\b|\b(?:[0-9a-f]{1,4}:){2,}[0-9a-f:]*\b)/i
const LOCAL_PATH_OR_COMMAND =
  /(?:[a-z]:\\|\\\\|(?:^|\s)\/(?:home|users|var|etc|tmp|opt)\/|(?:^|\s)(?:--?[a-z][\w-]*=|(?:powershell|cmd|bash|sh)(?:\.exe)?\s))/i
const ERROR_MESSAGES = new Set([
  'operation_failed',
  'network_unavailable',
  'request_timeout',
  'invalid_response',
  'invalid_input',
  'unknown_error'
])

export function isTelemetryEventId(value: unknown): value is string {
  return typeof value === 'string' && UUID_V4.test(value)
}

export function isTelemetryInstallationId(value: unknown): value is string {
  return typeof value === 'string' && UUID_V4.test(value)
}

export function normalizeTelemetryApiKey(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const key = value.trim()
  return key.length >= 32 && key.length <= 256 && /^[A-Za-z0-9+/_=-]+$/.test(key) ? key : null
}

function hasOnlyKeys(raw: Record<string, unknown>, allowed: readonly string[]): boolean {
  return Object.keys(raw).every((key) => allowed.includes(key))
}

function normalizeIsoTimestamp(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 30 || !ISO_TIMESTAMP.test(value)) return null
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null
}

export function normalizeTelemetryEndpoint(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 500) return null
  try {
    const url = new URL(value.trim())
    if (url.protocol !== 'https:' || url.username || url.password || url.port || url.hash)
      return null
    if (url.hostname.toLowerCase() !== 'script.google.com') return null
    if (!/^\/macros\/s\/[A-Za-z0-9_-]{10,}\/exec$/.test(url.pathname)) return null
    return url.toString()
  } catch {
    return null
  }
}

export function normalizeTelemetryPreferences(value: unknown): TelemetryPreferences {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return { enabled: false, endpoint: '', apiKey: '', installationId: '' }
  }
  const raw = value as Record<string, unknown>
  const endpoint = normalizeTelemetryEndpoint(raw.endpoint) ?? ''
  const apiKey = normalizeTelemetryApiKey(raw.apiKey) ?? ''
  const installationId = isTelemetryInstallationId(raw.installationId)
    ? raw.installationId.toLowerCase()
    : ''
  return {
    enabled: raw.enabled === true && !!endpoint && !!apiKey && !!installationId,
    endpoint,
    apiKey,
    installationId
  }
}

/** Contrato público: a chave nunca atravessa main → preload → renderer. */
export function normalizePublicTelemetryPreferences(
  value: unknown
): Omit<TelemetryPreferences, 'apiKey'> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const raw = value as Record<string, unknown>
  if (
    typeof raw.enabled !== 'boolean' ||
    !hasOnlyKeys(raw, ['enabled', 'endpoint', 'installationId'])
  )
    return null
  const endpoint = raw.endpoint === '' ? '' : normalizeTelemetryEndpoint(raw.endpoint)
  const installationId =
    raw.installationId === ''
      ? ''
      : isTelemetryInstallationId(raw.installationId)
        ? raw.installationId.toLowerCase()
        : null
  if (
    endpoint === null ||
    installationId === null ||
    (raw.enabled && (!endpoint || !installationId))
  )
    return null
  return { enabled: raw.enabled, endpoint, installationId }
}

export function normalizeTelemetryOperationResult(
  value: unknown
): { success: boolean; error?: string } | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const raw = value as Record<string, unknown>
  if (typeof raw.success !== 'boolean' || !hasOnlyKeys(raw, ['success', 'error'])) return null
  if (raw.error !== undefined && (typeof raw.error !== 'string' || raw.error.length > 160))
    return null
  return {
    success: raw.success,
    ...(typeof raw.error === 'string' ? { error: raw.error } : {})
  }
}

function safeLabel(value: unknown, allow: Set<string>): string | null {
  if (typeof value !== 'string') return null
  const normalized = value.trim().toLowerCase()
  return SAFE_LABEL.test(normalized) && allow.has(normalized) ? normalized : null
}

export function normalizeTelemetryEvent(value: unknown): TelemetryEvent | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const raw = value as Record<string, unknown>
  if (!hasOnlyKeys(raw, ['eventId', 'timestamp', 'type', 'area', 'action', 'version'])) return null
  const eventId = isTelemetryEventId(raw.eventId) ? raw.eventId.toLowerCase() : ''
  const timestamp = normalizeIsoTimestamp(raw.timestamp) ?? ''
  const types: TelemetryAction[] = ['session_start', 'session_end', 'navigation', 'action']
  const area = safeLabel(raw.area, AREA_ALLOWLIST)
  const action = safeLabel(raw.action, ACTION_ALLOWLIST)
  const version =
    typeof raw.version === 'string' && SAFE_VERSION.test(raw.version) ? raw.version : ''
  if (
    !eventId ||
    !timestamp ||
    !types.includes(raw.type as TelemetryAction) ||
    !area ||
    !action ||
    !version
  )
    return null
  return { eventId, timestamp, type: raw.type as TelemetryAction, area, action, version }
}

export function normalizeTelemetryError(value: unknown): TelemetryError | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const raw = value as Record<string, unknown>
  if (!hasOnlyKeys(raw, ['eventId', 'timestamp', 'type', 'screen', 'message', 'stack'])) return null
  if (!isTelemetryEventId(raw.eventId)) return null
  const timestamp = normalizeIsoTimestamp(raw.timestamp)
  if (!timestamp || !['uncaught', 'handled', 'operation'].includes(String(raw.type))) return null
  const screen = safeLabel(raw.screen, AREA_ALLOWLIST)
  const message = typeof raw.message === 'string' ? raw.message.trim() : ''
  if (!screen || !ERROR_MESSAGES.has(message)) return null
  // Stack bruto costuma conter usuário, path e comando. O cliente atual nunca o
  // transmite; o backend mantém o campo apenas para compatibilidade sanitizada.
  return {
    eventId: raw.eventId.toLowerCase(),
    timestamp,
    type: raw.type as TelemetryErrorType,
    screen,
    message
  }
}

export function normalizeTelemetryFeedback(value: unknown): TelemetryFeedback | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const raw = value as Record<string, unknown>
  if (!hasOnlyKeys(raw, ['timestamp', 'category', 'message', 'version'])) return null
  const categories: TelemetryFeedbackCategory[] = ['sugestao', 'problema', 'elogio', 'outro']
  if (!categories.includes(raw.category as TelemetryFeedbackCategory)) return null
  const timestamp = normalizeIsoTimestamp(raw.timestamp)
  if (!timestamp) return null
  if (typeof raw.message !== 'string' || !raw.message.trim() || raw.message.length > 3000)
    return null
  const message = raw.message.replace(/[\r\n\t]/g, ' ').trim()
  if (
    !message ||
    SECRET_OR_PATH.test(message) ||
    EMAIL_OR_NETWORK.test(message) ||
    LOCAL_PATH_OR_COMMAND.test(message)
  )
    return null
  const version =
    typeof raw.version === 'string' && SAFE_VERSION.test(raw.version) ? raw.version : ''
  if (!version) return null
  return {
    timestamp,
    category: raw.category as TelemetryFeedbackCategory,
    message,
    version
  }
}

export function normalizeRemoteConfig(value: unknown): RemoteTelemetryConfig | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const raw = value as Record<string, unknown>
  if (typeof raw.betaEnabled !== 'boolean' || !hasOnlyKeys(raw, ['betaEnabled', 'message']))
    return null
  if (raw.message !== undefined && (typeof raw.message !== 'string' || raw.message.length > 160))
    return null
  const message = typeof raw.message === 'string' ? raw.message.trim() : undefined
  if (
    message &&
    (/[<>]/.test(message) || SECRET_OR_PATH.test(message) || EMAIL_OR_NETWORK.test(message))
  )
    return null
  return {
    betaEnabled: raw.betaEnabled,
    ...(message ? { message } : {})
  }
}

export function normalizeLicense(
  value: unknown
): { status: RemoteLicenseStatus; expiresAt: string | null } | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const raw = value as Record<string, unknown>
  const statuses: RemoteLicenseStatus[] = [
    'ATIVO',
    'SUSPENSO',
    'BLOQUEADO',
    'EXPIRADO',
    'NAO_REGISTRADA'
  ]
  if (
    !statuses.includes(raw.status as RemoteLicenseStatus) ||
    !hasOnlyKeys(raw, ['status', 'expiresAt'])
  )
    return null
  if (
    raw.expiresAt !== null &&
    raw.expiresAt !== undefined &&
    normalizeIsoTimestamp(raw.expiresAt) === null
  )
    return null
  const expiresAt = raw.expiresAt == null ? null : normalizeIsoTimestamp(raw.expiresAt)
  return { status: raw.status as RemoteLicenseStatus, expiresAt }
}
