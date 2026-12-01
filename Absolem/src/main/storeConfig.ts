import Store from 'electron-store'
import {
  DEFAULT_SETTINGS_TAB,
  isSettingsTab,
  STORE_KEYS,
  type AbsolemConfig,
  type ChatConfig,
  type GeminiConfig,
  type MemoryConfig,
  type OverlayConfig,
  type PermissionsConfig,
  type PrivacyConfig,
  type Routine,
  type StoreKey,
  type ThemeConfig,
  type UiConfig,
  type UsageConfig,
  type VoiceConfig,
  type WebConfig
} from '../shared/config'
import { VOICE_DEFAULT_SHORTCUT } from '../shared/voice'
import { DEFAULT_GEMINI_LIVE_MODEL } from '../shared/gemini'
import { normalizeOverlayConfig } from '../shared/overlay'
import { normalizeTheme } from '../shared/theme'
import { normalizePrivacyScreenConfig } from '../shared/screen'
import { normalizePermissionsState } from '../shared/permissions'
import { normalizeRoutines } from '../shared/routines'
import { MEMORY_NOTE_MAX } from '../shared/memory'
import { clampCap } from './gemini/usage'
import { normalizeChatState } from './gemini/history'
import { normalizeUsageState } from './gemini/usage'
import { CONFIG_KEYS, CONFIG_SCHEMA } from '../shared/configSchema'

/**
 * Normalizadores, defaults e schema do store persistente do Absolem.
 *
 * - O schema só valida tipos básicos de propósito: enum/faixa no ajv fariam um
 *   valor editado à mão derrubar a criação do arquivo inteiro. A faixa real é
 *   aplicada pelos normalizadores na leitura e na escrita.
 * - `projectVersion` é a versão do schema (1.17.0), independente da versão do
 *   app, para que as migrações rodem mesmo durante a fundação.
 * - Nenhum segredo mora aqui: a chave Gemini usa `safeStorage` (secrets.ts).
 */

const MAX_DEVICE_ID_LENGTH = 200
const MAX_LANGUAGE_LENGTH = 20
const MAX_ACCELERATOR_LENGTH = 100

/**
 * Registro exaustivo das transformações por chave.
 *
 * A normalização continua manual e nomeada (é ela que aplica faixas, enums e
 * descartes), mas agora vive num único mapa tipado por `AbsolemConfig`: uma
 * chave nova sem normalizador falha em tempo de compilação.
 */
type ConfigNormalizers = {
  [K in keyof AbsolemConfig]: (input: unknown) => AbsolemConfig[K]
}

const NORMALIZERS: ConfigNormalizers = {
  overlay: normalizeOverlayConfig,
  theme: normalizeThemeConfig,
  voice: normalizeVoiceConfig,
  gemini: normalizeGeminiConfig,
  privacy: normalizePrivacyConfig,
  permissions: normalizePermissionsConfig,
  ui: normalizeUiConfig,
  usage: normalizeUsageState,
  chat: normalizeChatState,
  memory: normalizeMemoryConfig,
  web: normalizeWebConfig,
  routines: normalizeRoutinesConfig
}

type ConfigDefaults = { [K in keyof AbsolemConfig]: () => AbsolemConfig[K] }

/**
 * Default de cada chave DERIVADO do normalizador (`normalize(undefined)`).
 *
 * Assim o "valor ausente" e o "valor default" são sempre a mesma coisa: se um
 * fallback de normalização mudar, o default acompanha. Cada fábrica devolve um
 * objeto novo (os normalizadores nunca reutilizam referência).
 */
export const DEFAULT_FACTORIES = Object.fromEntries(
  CONFIG_KEYS.map((key) => [key, () => NORMALIZERS[key](undefined)])
) as ConfigDefaults

export function defaultOverlayConfig(): OverlayConfig {
  return DEFAULT_FACTORIES.overlay()
}

export function defaultThemeConfig(): ThemeConfig {
  return DEFAULT_FACTORIES.theme()
}

export function defaultVoiceConfig(): VoiceConfig {
  return DEFAULT_FACTORIES.voice()
}

export function defaultGeminiConfig(): GeminiConfig {
  return DEFAULT_FACTORIES.gemini()
}

export function defaultUsageConfig(): UsageConfig {
  return DEFAULT_FACTORIES.usage()
}

export function defaultChatConfig(): ChatConfig {
  return DEFAULT_FACTORIES.chat()
}

export function defaultPrivacyConfig(): PrivacyConfig {
  return DEFAULT_FACTORIES.privacy()
}

export function defaultPermissionsConfig(): PermissionsConfig {
  return DEFAULT_FACTORIES.permissions()
}

export function defaultRoutinesConfig(): Routine[] {
  return DEFAULT_FACTORIES.routines()
}

export function defaultUiConfig(): UiConfig {
  return DEFAULT_FACTORIES.ui()
}

export function defaultMemoryConfig(): MemoryConfig {
  return DEFAULT_FACTORIES.memory()
}

export function defaultWebConfig(): WebConfig {
  return DEFAULT_FACTORIES.web()
}

export function defaultAbsolemConfig(): AbsolemConfig {
  const config = {} as AbsolemConfig
  for (const key of CONFIG_KEYS) assignConfigValue(config, key, DEFAULT_FACTORIES[key]())
  return config
}

export function asRecord(input: unknown): Record<string, unknown> {
  return input && typeof input === 'object' && !Array.isArray(input)
    ? (input as Record<string, unknown>)
    : {}
}

/** Escrita de uma chave tipada durante a montagem genérica do snapshot. */
function assignConfigValue(config: AbsolemConfig, key: keyof AbsolemConfig, value: unknown): void {
  ;(config as unknown as Record<string, unknown>)[key] = value
}

function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  return Math.min(max, Math.max(min, value))
}

function normalizeOptionalId(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (!trimmed || trimmed.length > MAX_DEVICE_ID_LENGTH) return null
  return trimmed
}

export function normalizeThemeConfig(input: unknown): ThemeConfig {
  return normalizeTheme(input)
}

export function normalizeVoiceConfig(input: unknown): VoiceConfig {
  const raw = asRecord(input)
  return {
    enabled: raw.enabled === true,
    inputDeviceId: normalizeOptionalId(raw.inputDeviceId),
    outputDeviceId: normalizeOptionalId(raw.outputDeviceId),
    outputVolume: clampNumber(raw.outputVolume, 0, 1, 1),
    maxSessionMinutes: clampNumber(raw.maxSessionMinutes, 1, 120, 15),
    silenceTimeoutSeconds: clampNumber(raw.silenceTimeoutSeconds, 5, 600, 20),
    bargeIn: raw.bargeIn !== false,
    shortcut:
      typeof raw.shortcut === 'string' && raw.shortcut.trim()
        ? raw.shortcut.trim().slice(0, MAX_ACCELERATOR_LENGTH)
        : VOICE_DEFAULT_SHORTCUT
  }
}

export function normalizeGeminiConfig(input: unknown): GeminiConfig {
  const raw = asRecord(input)
  return {
    // Mantidos no snapshot para compatibilidade com IPC/configs antigas, mas
    // nenhuma entrada externa pode selecionar outro modelo em runtime.
    model: DEFAULT_GEMINI_LIVE_MODEL,
    liveModel: DEFAULT_GEMINI_LIVE_MODEL,
    temperature: clampNumber(raw.temperature, 0, 2, 0.7),
    monthlyTokenCap: clampCap(raw.monthlyTokenCap),
    unlimitedUsage: raw.unlimitedUsage === true
  }
}

export function normalizePrivacyConfig(input: unknown): PrivacyConfig {
  const raw = asRecord(input)
  // `screenCapture` booleano é o formato legado (até 1.5.0). Continua aceito na
  // leitura direta e é descartado pelo normalizador; a 1.6.0 persiste o formato
  // novo e a migração roda antes de qualquer leitura normal do snapshot.
  const legacyMode =
    raw.screen === undefined && typeof raw.screenCapture === 'boolean'
      ? raw.screenCapture
        ? 'on'
        : 'off'
      : undefined
  const screenInput =
    raw.screen === undefined && legacyMode !== undefined ? { mode: legacyMode } : raw.screen
  return {
    telemetry: raw.telemetry === true,
    screen: normalizePrivacyScreenConfig(screenInput)
  }
}

export function normalizePermissionsConfig(input: unknown): PermissionsConfig {
  return normalizePermissionsState(input)
}

export function normalizeUiConfig(input: unknown): UiConfig {
  const raw = asRecord(input)
  const language =
    typeof raw.language === 'string' && raw.language.trim()
      ? raw.language.trim().slice(0, MAX_LANGUAGE_LENGTH)
      : 'pt-BR'
  return {
    language,
    reducedMotion: raw.reducedMotion === true,
    startMinimized: raw.startMinimized === true,
    lastSettingsTab: isSettingsTab(raw.lastSettingsTab) ? raw.lastSettingsTab : DEFAULT_SETTINGS_TAB
  }
}

export function normalizeMemoryConfig(input: unknown): MemoryConfig {
  const raw = asRecord(input)
  const lastConsolidationAt =
    typeof raw.lastConsolidationAt === 'number' &&
    Number.isFinite(raw.lastConsolidationAt) &&
    raw.lastConsolidationAt > 0
      ? Math.floor(raw.lastConsolidationAt)
      : null
  return {
    enabled: raw.enabled !== false,
    autoExtract: raw.autoExtract !== false,
    lastConsolidationAt,
    note: typeof raw.note === 'string' ? raw.note.slice(0, MEMORY_NOTE_MAX) : ''
  }
}

export function normalizeWebConfig(input: unknown): WebConfig {
  const raw = asRecord(input)
  return { enabled: raw.enabled !== false }
}

export function normalizeRoutinesConfig(input: unknown): Routine[] {
  return normalizeRoutines(input)
}

/** Normaliza o snapshot completo, campo a campo, sem descartar valores válidos. */
export function normalizeAbsolemConfig(input: unknown): AbsolemConfig {
  const raw = asRecord(input)
  const config = {} as AbsolemConfig
  for (const key of CONFIG_KEYS) assignConfigValue(config, key, NORMALIZERS[key](raw[key]))
  return config
}

/** Chave conhecida do store (valida `unknown` vindo de IPC). */
export function isStoreKey(value: unknown): value is StoreKey {
  return typeof value === 'string' && STORE_KEYS.includes(value as StoreKey)
}

/** Normaliza o valor de uma chave específica. */
export function normalizeStoreValue(key: StoreKey, value: unknown): AbsolemConfig[StoreKey] {
  return NORMALIZERS[key](value)
}

/** Interface mínima usada pelos normalizadores de migração (testável sem Electron). */
export interface StoreLike {
  get<T>(key: string, defaultValue: T): T
  set(key: string, value: unknown): void
  delete(key: string): void
}

/**
 * Monta o schema do electron-store a partir do schema declarativo compartilhado.
 *
 * `shape` vem de `shared/configSchema.ts`; `default` é o normalizador aplicado
 * a `undefined`, então não existe uma terceira cópia dos defaults. O cast é
 * necessário porque o tipo do ajv (`json-schema-typed`) é mais amplo que o
 * subconjunto que declaramos.
 */
function buildStoreSchema(): Store.Schema<AbsolemConfig> {
  const built: Record<string, unknown> = {}
  for (const key of CONFIG_KEYS) {
    built[key] = { ...CONFIG_SCHEMA[key].shape, default: DEFAULT_FACTORIES[key]() }
  }
  return built as unknown as Store.Schema<AbsolemConfig>
}

export const schema = buildStoreSchema()
