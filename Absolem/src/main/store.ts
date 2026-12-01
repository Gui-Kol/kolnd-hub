import Store from 'electron-store'
import { logger } from './logger'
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
import {
  normalizeOverlayConfig,
  OVERLAY_DEFAULT_POSITION,
  OVERLAY_DEFAULT_SHORTCUT,
  OVERLAY_HEIGHT_DEFAULT,
  OVERLAY_WIDTH_DEFAULT
} from '../shared/overlay'
import { defaultTheme, normalizeTheme } from '../shared/theme'
import { normalizePrivacyScreenConfig } from '../shared/screen'
import { defaultPermissionCategories, normalizePermissionsState } from '../shared/permissions'
import { normalizeRoutines } from '../shared/routines'
import { MEMORY_NOTE_MAX } from '../shared/memory'
import { DEFAULT_MONTHLY_TOKEN_CAP, clampCap } from './gemini/usage'
import { defaultChatState, normalizeChatState } from './gemini/history'
import { defaultUsageState, normalizeUsageState } from './gemini/usage'

export { normalizeOverlayConfig }

/**
 * Store persistente do Absolem (`%APPDATA%\absolem\config.json`).
 *
 * - O schema só valida tipos básicos de propósito: enum/faixa no ajv fariam um
 *   valor editado à mão derrubar a criação do arquivo inteiro. A faixa real é
 *   aplicada pelos normalizadores na leitura e na escrita.
 * - `projectVersion` é a versão do schema (1.14.0), independente da versão do
 *   app, para que as migrações rodem mesmo durante a fundação.
 * - Nenhum segredo mora aqui: a chave Gemini usa `safeStorage` (secrets.ts).
 */

export const STORE_SCHEMA_VERSION = '1.17.0'

const MAX_DEVICE_ID_LENGTH = 200
const MAX_LANGUAGE_LENGTH = 20
const MAX_ACCELERATOR_LENGTH = 100

export function defaultOverlayConfig(): OverlayConfig {
  return normalizeOverlayConfig({
    position: OVERLAY_DEFAULT_POSITION,
    visible: false,
    shortcut: OVERLAY_DEFAULT_SHORTCUT,
    // Task 29: o overlay nasce sempre visível e por cima, inclusive em tela
    // cheia. Auto-hide só quando o usuário ligar explicitamente.
    hideOnFullscreen: false
  })
}

export function defaultThemeConfig(): ThemeConfig {
  return defaultTheme()
}

export function defaultVoiceConfig(): VoiceConfig {
  return {
    enabled: false,
    inputDeviceId: null,
    outputDeviceId: null,
    outputVolume: 1,
    maxSessionMinutes: 15,
    silenceTimeoutSeconds: 20,
    bargeIn: true,
    shortcut: VOICE_DEFAULT_SHORTCUT
  }
}

export function defaultGeminiConfig(): GeminiConfig {
  return {
    model: DEFAULT_GEMINI_LIVE_MODEL,
    liveModel: DEFAULT_GEMINI_LIVE_MODEL,
    temperature: 0.7,
    monthlyTokenCap: DEFAULT_MONTHLY_TOKEN_CAP,
    unlimitedUsage: false
  }
}

export function defaultUsageConfig(): UsageConfig {
  return defaultUsageState()
}

export function defaultChatConfig(): ChatConfig {
  return defaultChatState()
}

export function defaultPrivacyConfig(): PrivacyConfig {
  return { telemetry: false, screen: normalizePrivacyScreenConfig(undefined) }
}

export function defaultPermissionsConfig(): PermissionsConfig {
  return {
    microphone: true,
    paused: false,
    categories: defaultPermissionCategories()
  }
}

export function defaultRoutinesConfig(): Routine[] {
  return []
}

export function normalizeRoutinesConfig(input: unknown): Routine[] {
  return normalizeRoutines(input)
}

export function defaultUiConfig(): UiConfig {
  return {
    language: 'pt-BR',
    reducedMotion: false,
    startMinimized: false,
    lastSettingsTab: DEFAULT_SETTINGS_TAB
  }
}

export function defaultMemoryConfig(): MemoryConfig {
  return { enabled: true, autoExtract: true, lastConsolidationAt: null, note: '' }
}

export function defaultWebConfig(): WebConfig {
  return { enabled: true }
}

export function normalizeWebConfig(input: unknown): WebConfig {
  const raw = asRecord(input)
  return { enabled: raw.enabled !== false }
}

export function defaultAbsolemConfig(): AbsolemConfig {
  return {
    overlay: defaultOverlayConfig(),
    theme: defaultThemeConfig(),
    voice: defaultVoiceConfig(),
    gemini: defaultGeminiConfig(),
    privacy: defaultPrivacyConfig(),
    permissions: defaultPermissionsConfig(),
    ui: defaultUiConfig(),
    usage: defaultUsageConfig(),
    chat: defaultChatConfig(),
    memory: defaultMemoryConfig(),
    web: defaultWebConfig(),
    routines: defaultRoutinesConfig()
  }
}

function asRecord(input: unknown): Record<string, unknown> {
  return input && typeof input === 'object' && !Array.isArray(input)
    ? (input as Record<string, unknown>)
    : {}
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

/** Normaliza o snapshot completo, campo a campo, sem descartar valores válidos. */
export function normalizeAbsolemConfig(input: unknown): AbsolemConfig {
  const raw = asRecord(input)
  return {
    overlay: normalizeOverlayConfig(raw.overlay),
    theme: normalizeThemeConfig(raw.theme),
    voice: normalizeVoiceConfig(raw.voice),
    gemini: normalizeGeminiConfig(raw.gemini),
    privacy: normalizePrivacyConfig(raw.privacy),
    permissions: normalizePermissionsConfig(raw.permissions),
    ui: normalizeUiConfig(raw.ui),
    usage: normalizeUsageState(raw.usage),
    chat: normalizeChatState(raw.chat),
    memory: normalizeMemoryConfig(raw.memory),
    web: normalizeWebConfig(raw.web),
    routines: normalizeRoutinesConfig(raw.routines)
  }
}

/** Chave conhecida do store (valida `unknown` vindo de IPC). */
export function isStoreKey(value: unknown): value is StoreKey {
  return typeof value === 'string' && STORE_KEYS.includes(value as StoreKey)
}

/** Normaliza o valor de uma chave específica. */
export function normalizeStoreValue(key: StoreKey, value: unknown): AbsolemConfig[StoreKey] {
  switch (key) {
    case 'overlay':
      return normalizeOverlayConfig(value)
    case 'theme':
      return normalizeThemeConfig(value)
    case 'voice':
      return normalizeVoiceConfig(value)
    case 'gemini':
      return normalizeGeminiConfig(value)
    case 'privacy':
      return normalizePrivacyConfig(value)
    case 'permissions':
      return normalizePermissionsConfig(value)
    case 'ui':
      return normalizeUiConfig(value)
    case 'usage':
      return normalizeUsageState(value)
    case 'chat':
      return normalizeChatState(value)
    case 'memory':
      return normalizeMemoryConfig(value)
    case 'web':
      return normalizeWebConfig(value)
  }
}

const schema: Store.Schema<AbsolemConfig> = {
  overlay: {
    type: 'object',
    default: defaultOverlayConfig(),
    properties: {
      visible: { type: 'boolean' },
      position: { type: 'string' },
      offsetX: { type: 'number' },
      offsetY: { type: 'number' },
      width: { type: 'number' },
      height: { type: 'number' },
      shortcut: { type: 'string' },
      hideOnFullscreen: { type: 'boolean' },
      // Formato legado da 1.1.0. Precisa continuar válido no schema porque o
      // electron-store valida o arquivo ANTES de rodar as migrações; a 1.2.0
      // converte e descarta estes dois campos.
      enabled: { type: 'boolean' },
      scale: { type: 'number' }
    },
    additionalProperties: false
  },
  theme: {
    type: 'object',
    default: defaultThemeConfig(),
    properties: {
      version: { type: 'number' },
      presetId: { type: 'string' },
      primaryColor: { type: 'string' },
      effectColor: { type: 'string' },
      // Campos do tema v2 (task 21). Opcionais de propósito: o electron-store
      // valida o arquivo ANTES de rodar as migrações, então um tema v1 salvo
      // precisa continuar válido; a 1.11.0 normaliza e preenche os ausentes.
      bellyColor: { type: 'string' },
      detailColor: { type: 'string' },
      look: { type: 'string' },
      outlineStrength: { type: 'number' },
      glowIntensity: { type: 'number' },
      style: { type: 'string' },
      outfit: { type: 'string' },
      accessories: { type: 'array', items: { type: 'string' } },
      particleDensity: { type: 'string' },
      scale: { type: 'number' },
      reducedMotion: { type: 'boolean' },
      // Formato legado da 1.2.0. Precisa continuar válido no schema porque o
      // electron-store valida o arquivo ANTES de rodar as migrações; a 1.3.0
      // converte `accent` em `primaryColor` e descarta `mode`.
      mode: { type: 'string' },
      accent: { type: 'string' }
    },
    additionalProperties: false
  },
  voice: {
    type: 'object',
    default: defaultVoiceConfig(),
    properties: {
      enabled: { type: 'boolean' },
      inputDeviceId: { type: ['string', 'null'] },
      outputDeviceId: { type: ['string', 'null'] },
      outputVolume: { type: 'number' },
      maxSessionMinutes: { type: 'number' },
      silenceTimeoutSeconds: { type: 'number' },
      bargeIn: { type: 'boolean' },
      shortcut: { type: 'string' }
    },
    additionalProperties: false
  },
  gemini: {
    type: 'object',
    default: defaultGeminiConfig(),
    properties: {
      model: { type: 'string' },
      liveModel: { type: 'string' },
      temperature: { type: 'number' },
      monthlyTokenCap: { type: 'number' },
      unlimitedUsage: { type: 'boolean' }
    },
    additionalProperties: false
  },
  privacy: {
    type: 'object',
    default: defaultPrivacyConfig(),
    properties: {
      telemetry: { type: 'boolean' },
      screen: {
        type: 'object',
        properties: {
          mode: { type: 'string' },
          blocklist: { type: 'array', items: { type: 'string' } },
          proactive: { type: 'boolean' }
        },
        additionalProperties: false
      },
      // Formato legado (1.5.0). Precisa continuar válido no schema porque o
      // electron-store valida o arquivo ANTES de rodar as migrações; a 1.6.0
      // converte `screenCapture` em `screen.mode` e descarta o campo.
      screenCapture: { type: 'boolean' }
    },
    additionalProperties: false
  },
  permissions: {
    type: 'object',
    default: defaultPermissionsConfig(),
    properties: {
      microphone: { type: 'boolean' },
      paused: { type: 'boolean' },
      categories: {
        type: 'object',
        properties: {
          'apps.launch': { type: 'string' },
          'apps.close': { type: 'string' },
          'files.read': { type: 'string' },
          'files.write': { type: 'string' },
          'system.power': { type: 'string' },
          'uia.control': { type: 'string' },
          'web.search': { type: 'string' },
          'memory.delete': { type: 'string' }
        },
        additionalProperties: false
      },
      // Formato legado (até 1.6.0). Continua válido no ajv porque o
      // electron-store valida o arquivo ANTES das migrações; a 1.7.0
      // normaliza as categorias novas e descarta estes campos.
      screenVision: { type: 'boolean' },
      computerControl: { type: 'boolean' },
      fileAccess: { type: 'boolean' }
    },
    additionalProperties: false
  },
  ui: {
    type: 'object',
    default: defaultUiConfig(),
    properties: {
      language: { type: 'string' },
      reducedMotion: { type: 'boolean' },
      startMinimized: { type: 'boolean' },
      lastSettingsTab: { type: 'string' }
    },
    additionalProperties: false
  },
  usage: {
    type: 'object',
    default: defaultUsageConfig(),
    properties: {
      days: {
        type: 'object',
        additionalProperties: {
          type: 'object',
          properties: {
            input: { type: 'number' },
            output: { type: 'number' },
            calls: { type: 'number' }
          },
          additionalProperties: false
        }
      },
      warnedMonths: { type: 'array', items: { type: 'string' } }
    },
    additionalProperties: false
  },
  chat: {
    type: 'object',
    default: defaultChatConfig(),
    properties: {
      turns: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            role: { type: 'string' },
            text: { type: 'string' },
            at: { type: 'number' },
            interrupted: { type: 'boolean' }
          },
          additionalProperties: false
        }
      }
    },
    additionalProperties: false
  },
  memory: {
    type: 'object',
    default: defaultMemoryConfig(),
    properties: {
      enabled: { type: 'boolean' },
      autoExtract: { type: 'boolean' },
      lastConsolidationAt: { type: ['number', 'null'] },
      note: { type: 'string' }
    },
    additionalProperties: false
  },
  web: {
    type: 'object',
    default: defaultWebConfig(),
    properties: {
      enabled: { type: 'boolean' }
    },
    additionalProperties: false
  },
  routines: {
    type: 'array',
    default: defaultRoutinesConfig(),
    items: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        name: { type: 'string' },
        enabled: { type: 'boolean' },
        when: {
          type: 'object',
          properties: {
            type: { type: 'string' },
            time: { type: 'string' },
            weekday: { type: 'number' }
          },
          additionalProperties: false
        },
        action: {
          type: 'object',
          properties: {
            tool: { type: 'string' },
            args: { type: 'object' }
          },
          additionalProperties: false
        }
      },
      additionalProperties: false
    }
  }
}

/** Interface mínima usada pelos normalizadores de migração (testável sem Electron). */
export interface StoreLike {
  get<T>(key: string, defaultValue: T): T
  set(key: string, value: unknown): void
  delete(key: string): void
}

/** Baseline: nada a fazer; os defaults já vêm do schema. */
export function migrate100(_store: StoreLike): void {
  // Intencionalmente vazio: 1.0.0 é a baseline do formato atual.
}

/** 1.1.0: garante as chaves da 1.1.0, preservando valores válidos da 1.0.0. */
export function migrate110(store: StoreLike): void {
  // `overlay` NÃO é tocada aqui: a 1.2.0 converte o formato legado
  // (`enabled`/`scale`) que já está no disco e descarta os campos antigos.
  // `theme` também fica intacta: a 1.3.0 lê o `accent` legado antes de
  // normalizar (normalizar aqui perderia a cor antes da migração certa).
  store.set('theme', store.get('theme', defaultThemeConfig()))
  store.set('voice', normalizeVoiceConfig(store.get('voice', defaultVoiceConfig())))
  store.set('gemini', normalizeGeminiConfig(store.get('gemini', defaultGeminiConfig())))
  store.set('privacy', normalizePrivacyConfig(store.get('privacy', defaultPrivacyConfig())))
  store.set(
    'permissions',
    normalizePermissionsConfig(store.get('permissions', defaultPermissionsConfig()))
  )
  store.set('ui', normalizeUiConfig(store.get('ui', defaultUiConfig())))
  store.set('usage', normalizeUsageState(store.get('usage', defaultUsageConfig())))
  store.set('chat', normalizeChatState(store.get('chat', defaultChatConfig())))
}

/**
 * 1.2.0: `{ enabled, position, scale }` -> `{ visible, position, offsetX,
 * offsetY, width, height, shortcut, hideOnFullscreen }`.
 *
 * `enabled` vira `visible`, `scale` é descartado (o tamanho passa a ser em
 * DIPs) e os campos novos recebem os defaults. É idempotente: rodar de novo
 * sobre o formato atual devolve o mesmo objeto normalizado.
 */
export function migrate120(store: StoreLike): void {
  const raw = asRecord(store.get('overlay', defaultOverlayConfig()))
  const visible = typeof raw.visible === 'boolean' ? raw.visible : raw.enabled === true
  store.set('overlay', normalizeOverlayConfig({ ...raw, visible }))
}

/**
 * 1.3.0: `{ mode, accent }` -> `ThemeConfig` completo.
 *
 * `accent` vira `primaryColor`, `mode` é descartado (a v1 não tem tema claro) e
 * os campos novos recebem os defaults. Idempotente: um tema já no formato atual
 * passa pelo normalizador e volta igual.
 */
export function migrate130(store: StoreLike): void {
  const raw = asRecord(store.get('theme', defaultThemeConfig()))
  const accent = typeof raw.accent === 'string' ? raw.accent : undefined
  const input: Record<string, unknown> = { ...raw }
  if (input.primaryColor === undefined && accent !== undefined) {
    input.primaryColor = accent
  }
  store.set('theme', normalizeTheme(input))
}

/**
 * 1.4.0: aditiva. Garante `gemini.monthlyTokenCap` (teto aprovado no gate de
 * custo), `usage` (consumo diário + avisos de 80%) e `chat` (histórico da
 * conversa). Nada do formato anterior é descartado; idempotente.
 */
export function migrate140(store: StoreLike): void {
  store.set('gemini', normalizeGeminiConfig(store.get('gemini', defaultGeminiConfig())))
  store.set('usage', normalizeUsageState(store.get('usage', defaultUsageConfig())))
  store.set('chat', normalizeChatState(store.get('chat', defaultChatConfig())))
}

/**
 * 1.5.0: aditiva. Preserva `voice.enabled`/`inputDeviceId`/`outputVolume` e
 * acrescenta `outputDeviceId`, `maxSessionMinutes` (15) e
 * `silenceTimeoutSeconds` (20). Idempotente.
 */
export function migrate150(store: StoreLike): void {
  store.set('voice', normalizeVoiceConfig(store.get('voice', defaultVoiceConfig())))
}

/**
 * 1.6.0: `privacy.screenCapture` (boolean) vira `privacy.screen`.
 *
 * `true` -> `{ mode:'on', proactive:false }`; `false` -> `{ mode:'off',
 * proactive:false }`. Uma configuração já no formato novo é apenas normalizada
 * (blocklist/default inclusos). `telemetry` fica intacto e o campo legado é
 * descartado. Idempotente.
 */
export function migrate160(store: StoreLike): void {
  const raw = asRecord(store.get('privacy', defaultPrivacyConfig()))
  const input: Record<string, unknown> = { telemetry: raw.telemetry === true }
  if (raw.screen && typeof raw.screen === 'object' && !Array.isArray(raw.screen)) {
    input.screen = raw.screen
  } else if (typeof raw.screenCapture === 'boolean') {
    input.screen = {
      mode: raw.screenCapture === true ? 'on' : 'off',
      proactive: false
    }
  }
  store.set('privacy', normalizePrivacyConfig(input))
}

/**
 * 1.7.0: permissões por categoria (task 08).
 *
 * `microphone` e `paused` são preservados; as categorias novas recebem os
 * defaults aprovados. Os booleanos legados `screenVision`, `computerControl` e
 * `fileAccess` são descartados de propósito: eles davam consentimento amplo e
 * não podem virar `allow` para energia/UIA. Idempotente.
 */
export function migrate170(store: StoreLike): void {
  store.set(
    'permissions',
    normalizePermissionsConfig(store.get('permissions', defaultPermissionsConfig()))
  )
  store.set('routines', normalizeRoutinesConfig(store.get('routines', defaultRoutinesConfig())))
}

/**
 * 1.8.0: aditiva. Acrescenta `memory` (task 09) com extração e recuperação
 * ligadas por padrão. Nada do formato anterior é descartado; idempotente.
 */
export function migrate180(store: StoreLike): void {
  store.set('memory', normalizeMemoryConfig(store.get('memory', defaultMemoryConfig())))
}

/**
 * 1.9.0: aditiva. Acrescenta `web` (task 10) com pesquisa ligada por padrão.
 * Nada do formato anterior é descartado; idempotente.
 */
export function migrate190(store: StoreLike): void {
  store.set('web', normalizeWebConfig(store.get('web', defaultWebConfig())))
}

/**
 * 1.10.0: aditiva. Acrescenta `ui.lastSettingsTab` (aba ativa do painel), os
 * campos de voz `bargeIn`/`shortcut` e a marca `interrupted` nos turnos do
 * histórico. Nada do formato anterior é descartado; idempotente.
 */
export function migrate1100(store: StoreLike): void {
  store.set('ui', normalizeUiConfig(store.get('ui', defaultUiConfig())))
  store.set('voice', normalizeVoiceConfig(store.get('voice', defaultVoiceConfig())))
  store.set('chat', normalizeChatState(store.get('chat', defaultChatConfig())))
}

/**
 * 1.11.0: aditiva (task 21). Normaliza `theme` no schema v2: preserva cores e
 * `presetId` do usuário e preenche `look`, `bellyColor`, `detailColor` e
 * `outlineStrength` só quando ausentes. Um tema v1 abre sem perda e sem aviso
 * de erro; a migração é idempotente.
 */
export function migrate1110(store: StoreLike): void {
  store.set('theme', normalizeTheme(store.get('theme', defaultThemeConfig())))
}

/**
 * 1.12.0+: normaliza configurações legadas de modelos para o único modelo Live.
 * O formato antigo continua aceito pelo schema para que a migração não quebre
 * instalações existentes, mas valores antigos nunca chegam ao runtime.
 */
export function migrate1120(store: StoreLike): void {
  store.set('gemini', normalizeGeminiConfig(store.get('gemini', defaultGeminiConfig())))
}

/**
 * 1.13.0: o overlay deixa de sumir em tela cheia (task 29). O valor existente
 * `hideOnFullscreen` é zerado; o auto-hide passa a ser opt-in explícito.
 * Idempotente: rodar de novo sobre o formato atual devolve o mesmo objeto.
 */
export function migrate1130(store: StoreLike): void {
  const raw = asRecord(store.get('overlay', defaultOverlayConfig()))
  store.set('overlay', normalizeOverlayConfig({ ...raw, hideOnFullscreen: false }))
}

/**
 * 1.14.0: memória em texto (task 30). Aditiva: preenche `note` vazio quando
 * ausente e preserva o restante da configuração. Idempotente.
 */
export function migrate1140(store: StoreLike): void {
  store.set('memory', normalizeMemoryConfig(store.get('memory', defaultMemoryConfig())))
}

/**
 * 1.16.0: aditiva. Acrescenta `gemini.unlimitedUsage` como controle explícito
 * do teto mensal interno; ausente ou inválido permanece desligado. O campo não
 * altera quotas, rate limits ou disponibilidade do provedor Google.
 */
export function migrate1160(store: StoreLike): void {
  store.set('gemini', normalizeGeminiConfig(store.get('gemini', defaultGeminiConfig())))
}

/**
 * 1.17.0: novo tamanho padrão do avatar. O frame passa a nascer em 120x120 e
 * esse valor vira o 100% do controle de tamanho. A migração aplica o novo
 * padrão uma única vez, preservando posição, atalho e visibilidade.
 */
export function migrate1170(store: StoreLike): void {
  const raw = asRecord(store.get('overlay', defaultOverlayConfig()))
  store.set(
    'overlay',
    normalizeOverlayConfig({
      ...raw,
      width: OVERLAY_WIDTH_DEFAULT,
      height: OVERLAY_HEIGHT_DEFAULT
    })
  )
}

/**
 * 1.15.0: defaults de consentimento solicitados pelo usuário. A normalização
 * preenche somente campos ausentes; decisões válidas já persistidas (inclusive
 * `off`, `deny`, `false` e `paused`) permanecem intactas.
 */
export function migrate1150(store: StoreLike): void {
  store.set('privacy', normalizePrivacyConfig(store.get('privacy', defaultPrivacyConfig())))
  store.set(
    'permissions',
    normalizePermissionsConfig(store.get('permissions', defaultPermissionsConfig()))
  )
}

export const STORE_MIGRATIONS: Record<string, (store: StoreLike) => void> = {
  '1.0.0': migrate100,
  '1.1.0': migrate110,
  '1.2.0': migrate120,
  '1.3.0': migrate130,
  '1.4.0': migrate140,
  '1.5.0': migrate150,
  '1.6.0': migrate160,
  '1.7.0': migrate170,
  '1.8.0': migrate180,
  '1.9.0': migrate190,
  '1.10.0': migrate1100,
  '1.11.0': migrate1110,
  '1.12.0': migrate1120,
  '1.13.0': migrate1130,
  '1.14.0': migrate1140,
  '1.15.0': migrate1150,
  '1.16.0': migrate1160,
  '1.17.0': migrate1170
}

/** Store em memória: fallback quando o config.json está corrompido/inacessível. */
export function createMemoryStore(): StoreLike {
  const data = new Map<string, unknown>()
  return {
    get<T>(key: string, defaultValue: T): T {
      return data.has(key) ? (data.get(key) as T) : defaultValue
    },
    set(key: string, value: unknown): void {
      data.set(key, value)
    },
    delete(key: string): void {
      data.delete(key)
    }
  }
}

export interface CreatedStore {
  store: StoreLike
  persistent: boolean
}

/**
 * electron-store 8 aceita `projectVersion` em runtime (index.js lê a opção),
 * mas a tipagem da v8 o remove de `Options` (o `conf` usa a versão do app).
 * A interseção mantém a versão do schema explícita sem `any`.
 */
type AbsolemStoreOptions = Store.Options<AbsolemConfig> & { projectVersion: string }

/**
 * Abre o config.json. Falha vira store em memória e log `store`; o app nunca
 * deixa de abrir por causa da configuração.
 */
export function createAbsolemStore(): CreatedStore {
  try {
    const options: AbsolemStoreOptions = {
      name: 'config',
      projectVersion: STORE_SCHEMA_VERSION,
      schema,
      migrations: STORE_MIGRATIONS as unknown as Store.Options<AbsolemConfig>['migrations']
    }
    const store = new Store<AbsolemConfig>(options)
    return { store, persistent: true }
  } catch (err) {
    logger.error(
      'store',
      'config.json inválido ou inacessível; usando store em memória (não persistente):',
      err
    )
    return { store: createMemoryStore(), persistent: false }
  }
}

const created = createAbsolemStore()
const store = created.store

/** `true` quando o config.json foi aberto; `false` no fallback em memória. */
export function isStoreAvailable(): boolean {
  return created.persistent
}

/**
 * Acesso `get`/`set` cru para módulos que persistem coleções próprias
 * (`usage`/`chat`). O snapshot normalizado continua sendo o caminho do IPC.
 */
export function getPersistentStore(): StoreLike {
  return store
}

/** Lê e normaliza todas as chaves. Nunca lança. */
export function getStoreSnapshot(): AbsolemConfig {
  try {
    return normalizeAbsolemConfig({
      overlay: store.get('overlay', defaultOverlayConfig()),
      theme: store.get('theme', defaultThemeConfig()),
      voice: store.get('voice', defaultVoiceConfig()),
      gemini: store.get('gemini', defaultGeminiConfig()),
      privacy: store.get('privacy', defaultPrivacyConfig()),
      permissions: store.get('permissions', defaultPermissionsConfig()),
      ui: store.get('ui', defaultUiConfig()),
      usage: store.get('usage', defaultUsageConfig()),
      chat: store.get('chat', defaultChatConfig()),
      memory: store.get('memory', defaultMemoryConfig()),
      web: store.get('web', defaultWebConfig()),
      routines: store.get('routines', defaultRoutinesConfig())
    })
  } catch (err) {
    logger.error('store', 'Falha ao ler config.json; usando defaults em memória:', err)
    return defaultAbsolemConfig()
  }
}

/** Lê uma chave já normalizada. */
export function getStoreValue(key: StoreKey): AbsolemConfig[StoreKey] {
  return getStoreSnapshot()[key]
}

/**
 * Persiste a lista de rotinas. `routines` é uma coleção própria e não passa
 * pelo IPC genérico do store (`STORE_KEYS`), então tem um setter dedicado que
 * normaliza ids/horários e descarta entradas inválidas antes de gravar.
 */
export function setRoutines(next: Routine[]): { success: boolean; error?: string } {
  try {
    store.set('routines', normalizeRoutinesConfig(next))
    return { success: true }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    logger.error('store', 'Falha ao salvar as rotinas:', message)
    return { success: false, error: message }
  }
}

/** Normaliza e persiste uma chave. Valor inválido nunca derruba o app. */
export function setStoreValue(key: StoreKey, value: unknown): { success: boolean; error?: string } {
  if (!isStoreKey(key)) {
    return { success: false, error: 'Chave de configuração desconhecida.' }
  }
  try {
    store.set(key, normalizeStoreValue(key, value))
    return { success: true }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    logger.error('store', `Falha ao salvar a chave ${key}:`, message)
    return { success: false, error: message }
  }
}
