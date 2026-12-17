import Store from 'electron-store'
import { ipcMain } from 'electron'
import { isIP } from 'net'
import { isAbsolute } from 'path'
import { logger } from './logger'
// Legado do modo Big Picture (removido): tipos/consts mantidos APENAS para a
// migração 1.4.0 já lançada — migrações não podem ser reescritas. A 1.14.0
// apaga as chaves `gamepad`/`bigPicture`; nada novo deve importar este módulo.
import {
  GAMEPAD_ACTIONS,
  GAMEPAD_PROFILES,
  type GamepadProfile,
  type GamepadButtonMapping,
  type GamepadConfig
} from './legacyGamepadConfig'
import {
  HUD_DEFAULT_BACKGROUND_OPACITY,
  HUD_DEFAULT_ITEMS,
  HUD_DEFAULT_SCALE,
  HUD_DEFAULT_SHORTCUT,
  HUD_DEFAULT_WIDTH,
  isHudItemId,
  isHudScale,
  normalizeAccelerator,
  normalizeHudBackgroundOpacity,
  normalizeHudItems,
  normalizeHudScale,
  normalizeHudWidth,
  type HudConfig,
  type HudItemId,
  type HudItemVisibility,
  type HudScale,
  type HudSize
} from '../shared/hud'
import {
  BIG_PICTURE_DEFAULT_HUD_BUTTON,
  BIG_PICTURE_DEFAULT_PREFS,
  normalizeBigPictureConfig,
  type BigPicturePrefs as BigPictureConfig,
  type BigPicturePrefsResult
} from '../shared/bigPicture'
import {
  DEFAULT_FOCUS_MODE,
  DEFAULT_SHORTCUT_PREFS,
  normalizeFocusModeConfig,
  normalizeShortcutPrefs,
  parseShortcutInput,
  type FocusModeConfig,
  type ShortcutPrefKey,
  type ShortcutPrefs
} from '../shared/shortcuts'
import { HWMON_INTERVAL_DEFAULT_MS, normalizeHwmonIntervalMs } from '../shared/hwmon'
import { defaultUsageLogPrefs, isUsageRetentionDays, type UsageLogPrefs } from '../shared/usage'
import { normalizeChatLastPath, normalizeWhatsAppPrefs, type WhatsAppPrefs } from '../shared/chat'
import { parseAdBlockToggle } from '../shared/chatAdBlock'
import {
  defaultRedeDnsPrefs,
  normalizeRedeDnsBackup,
  normalizeRedeDnsPrefs,
  type RedeDnsBackup,
  type RedeDnsPrefs
} from '../shared/redeDns'
import {
  normalizeSaudeWindowsLastResult,
  type SaudeWindowsLastResult
} from '../shared/saude-windows'
import {
  defaultOrganizerState,
  normalizeOrganizerState,
  type OrganizerState
} from '../shared/organizador'
import {
  appendSaudeAmostra,
  defaultSaudeAlertasPrefs,
  normalizeSaudeAlertas,
  normalizeSaudeAmostra,
  normalizeSaudeHistory,
  SAUDE_ALERTA_TIPOS,
  type SaudeAlertasPrefs,
  type SaudeAmostra,
  type SaudeAlertaEstado
} from '../shared/saudeTendencia'
import {
  RAM_CLEANUP_HISTORY_LIMIT,
  defaultRamAutoPrefs,
  normalizeRamAutoIntervalMinutes,
  type RamAutoPrefs,
  type RamCleanupEntry
} from '../shared/ram'
import {
  defaultGameSuspensionPrefs,
  normalizeGameSuspensionPrefs,
  type GameSuspensionPrefs
} from '../shared/gameSuspension'
import type { GpuBenchmarkResult } from '../shared/benchmarkGpu'
import {
  isBenchmarkProfileId,
  normalizeBenchmarkProfiles,
  type BenchmarkProfileId,
  type BenchmarkProfiles
} from '../shared/benchmarkProfiles'
// Tabelas personalizadas da página Ferramentas: validação única no shared.
import { isCustomSectionId, normalizeAppSections, type AppSection } from '../shared/sections'
import { normalizeTelemetryPreferences, type TelemetryPreferences } from '../shared/telemetry'
export type { HudConfig } from '../shared/hud'
export { isCustomSectionId, normalizeAppSections }
export type { AppSection }

/**
 * Configuração persistente do Kolnd Hub em `%APPDATA%/<app>/config.json`.
 *
 * Antes ela vivia no localStorage do renderer, sem schema e sem migração —
 * sumia ao limpar os dados do app e qualquer entrada corrompida derrubava a
 * leitura inteira. Agora o electron-store valida o conteúdo com um schema
 * (ajv) e executa migrações versionadas no arquivo (`__internal__.migrations`,
 * baseadas em `projectVersion` = `app.getVersion()`).
 *
 * A migração dos dados antigos (localStorage) acontece via IPC: o renderer
 * envia o que tinha salvo e o main normaliza e grava aqui. Veja
 * `config:migrate` e `src/renderer/src/lib/appsConfig.ts`.
 */

export type ImportanceLevelName = 'critico' | 'recomendado' | 'opcional' | 'inutil'

export type GameOrigin = 'steam' | 'epic' | 'minecraft' | 'custom'

/** Jogo persistido na Biblioteca (electron-store, chave `games`). */
export interface StoredGame {
  id: string
  name: string
  exePath: string
  /** Caminho absoluto do ícone cacheado em `%APPDATA%/kolnd-hub/game-icons/`; null = sem ícone (fallback na UI). */
  iconPath: string | null
  /** SHA-256 do ícone no cofre (`icon-vault/<sha><ext>`); ausente = ainda não migrado. */
  iconSha?: string
  /** Extensão do blob no cofre (`.png` | `.jpg` | `.jpeg` | `.webp` | `.svg`). */
  iconExt?: string
  /** Procedência do ícone: manual nunca é sobrescrito por refresh/reparo. */
  iconOrigin?: 'manual' | 'derived' | 'legacy' | 'online' | 'generated'
  origin: GameOrigin
  /** Presente apenas em jogos importados da Steam. */
  steamAppId?: number
  /** ISO timestamp de quando o jogo entrou na biblioteca. */
  addedAt: string
  /** Marcado como favorito na Biblioteca. */
  favorite?: boolean
  /** Nomes das coleções do jogo (máx. 8, 1–24 chars cada, únicos sem diferenciar caixa). */
  collections?: string[]
  /** Total acumulado de tempo de jogo, em segundos (inteiro ≥ 0). */
  playtimeSeconds?: number
  /** Segundos por dia local (`YYYY-MM-DD`); só os 60 dias mais recentes são mantidos. */
  playtimeDays?: Record<string, number>
  /** ISO da última vez que o jogo foi aberto pelo Hub. */
  lastPlayedAt?: string
  /** Caminho absoluto da capa escolhida em `%APPDATA%/kolnd-hub/game-covers/`; null = sem capa. */
  coverPath?: string | null
}

export interface StoredAppConfig {
  id: string
  name: string
  description: string
  icon: string
  color: string
  gradient: string
  command: string
  cwd: string
  /** Grupo fixo (`ai|gaming|streaming|dev`) ou id de uma tabela personalizada. */
  category: string
  tags: string[]
  url?: string
  useShell?: boolean
  /**
   * Reinício automático OPT-IN (06-6.4): se o processo morre sozinho (exit ≠ 0,
   * sem `stop()` pedido), o Hub relança com backoff 2s/5s/10s, até 3 tentativas
   * a cada 10 minutos. Ausente/false = comportamento idêntico ao atual.
   * Preservado pela normalização (round-trip leitura→gravação garantido).
   */
  autoRestart?: boolean
  /**
   * Log persistente OPT-IN (05-5.7): grava stdout/stderr do processo em
   * `%APPDATA%\kolnd-hub\logs\<appId>.log` (rotação 1 MB → `<appId>.log.1`,
   * máx. 2 arquivos por app). Ausente/false = nada muda (ring buffer em RAM).
   * Preservado pela normalização (round-trip leitura→gravação garantido).
   */
  persistLogs?: boolean
}

/**
 * Valor bruto de `bigPicture` aceito pelo schema. Inclui o formato antigo
 * `{ sounds }` SÓ para a migração 1.4.0 (imutável) continuar compilando — toda
 * leitura/escrita passa por `normalizeBigPictureConfig`, que devolve o formato
 * atual completo.
 */
type StoredBigPicturePrefs = BigPictureConfig | { sounds: boolean }

export interface HubStoreSchema {
  apps: StoredAppConfig[]
  /** Tabelas personalizadas da página Ferramentas (ordem de exibição). */
  sections: AppSection[]
  startupImportance: Record<string, ImportanceLevelName>
  games: StoredGame[]
  /** Coleções de jogos da Biblioteca (máx. 30, nomes 1–24 chars, únicos). */
  gameCollections: string[]
  /** Preferência: iniciar o Kloud Games junto com o Hub (default false). */
  launchKloudOnStart: boolean
  /** Preferência: notificar quando um programa gerenciado morrer inesperadamente (default true, opt-out). */
  notifyOnCrash: boolean
  /** Últimas execuções do benchmark de CPU (mais recente primeiro, cap 20). */
  benchmarkHistory: BenchmarkEntry[]
  /** Últimas limpezas de RAM, automáticas e manuais (mais recente primeiro, cap 5). */
  ramCleanupHistory: RamCleanupEntry[]
  /** Sobreposição (HUD): atalho global e visibilidade persistida. */
  hud: HudConfig
  /**
   * Atalhos auxiliares (Big Picture e modo foco). Chave nova só pelo default
   * do schema + normalizador — sem migração. O HUD continua em `hud.shortcut`.
   */
  atalhos: ShortcutPrefs
  /** Modo foco: ativo (sobrevive ao reinício) + auto-saída no fim do jogo. */
  modoFoco: FocusModeConfig
  /**
   * Big Picture: monitor, botão do HUD e sons. Chave nova entra só pelo default
   * do schema (sem migração) — ver comentário no `schema` abaixo.
   */
  bigPicture: StoredBigPicturePrefs
  /** Acesso remoto: último IP público consultado (só por ação explícita). */
  remoteAccess: RemoteAccessPrefs
  /**
   * Versão do pipeline de extração de ícones já aplicada aos arquivos de
   * `game-icons/` (ver `games/icons.ts`). Serve para o reparo automático rodar
   * uma única vez por versão do pipeline.
   */
  gameIconsVersion: number
  /**
   * Intervalo do polling do monitor de hardware (aba Monitor + HUD), em ms.
   * Sempre lido/gravado normalizado por `normalizeHwmonIntervalMs`.
   */
  hwmonIntervalMs: number
  /**
   * Registro de uso local: liga/desliga e retenção em dias (7/30/90).
   * Conteúdo sempre revalidado por `normalizeUsageLogPrefs`.
   */
  usageLog: UsageLogPrefs
  /**
   * Otimização automática de RAM (somente trim, sem UAC): liga/desliga e
   * intervalo em minutos (1–60). Conteúdo sempre revalidado por
   * `normalizeRamAutoPrefs`.
   */
  ramAuto: RamAutoPrefs
  /**
   * Suspensão de tarefas automáticas durante o jogo (opt-in). Chave nova só
   * pelo default do schema + normalizador — sem migração.
   */
  gameSuspension: GameSuspensionPrefs
  /**
   * Chat (Go Live): caminho da última sala usada. Guarda SÓ o pathname, sem
   * query/hash; sempre revalidado por `normalizeChatLastPath` na leitura/escrita.
   */
  chatPrefs: ChatPrefs
  /**
   * Desligamento programado pelo Hub: deadline (epoch ms) do `shutdown.exe`.
   * Conteúdo sempre revalidado por `normalizePowerPrefs`.
   */
  power: PowerPrefs
  /**
   * Última versão cujas notas de release já foram mostradas no modal
   * "Novidades". `null` = nunca registrada (primeira execução ou instalação
   * anterior à existência da chave).
   */
  whatsNewSeenVersion: string | null
  /**
   * Último resultado da verificação DISM + SFC (aba Saúde do Windows).
   * Chave nova só pelo default do schema + normalizador — sem migração.
   */
  saudeWindows: SaudeWindowsLastResult | null
  /**
   * Histórico local de saúde (série temporal agregada, sem dado pessoal).
   * Chave nova só pelo default do schema + normalizador — SEM migração.
   */
  saudeHistory: SaudeAmostra[]
  /**
   * Alertas de saúde: opt-in + estado persistido de dedupe/histerese.
   * Chave nova só pelo default do schema + normalizador — SEM migração.
   */
  saudeAlertas: SaudeAlertasPrefs
  /**
   * Rede e DNS: backup local da configuração anterior do adaptador. Chave
   * nova com default no schema (sem migração); conteúdo sempre revalidado por
   * `normalizeRedeDnsPrefs`. Nada de domínio consultado é persistido.
   */
  redeDns: RedeDnsPrefs
  /**
   * Organizador: tarefas, frentes, marcos, planos e revisões. Chave nova só
   * pelo default do schema + normalizador na leitura/escrita — SEM migração.
   */
  organizador: OrganizerState
  /** Consentimento e destino de telemetria remota (desligado por padrão). */
  telemetry: TelemetryPreferences
}

// ── Legado: controle (gamepad) / Big Picture ─────────────
// O modo Big Picture foi removido. O normalizador e o tipo abaixo existem só
// porque a migração 1.4.0 (já lançada, imutável) os referencia. A 1.14.0 apaga
// as chaves antigas do config.json.

/** Preferências do modo Big Picture (chave `bigPicture`, legado). */
interface BigPicturePrefs {
  sounds: boolean
}

/**
 * Preferências do acesso remoto (chave `remoteAccess`).
 *
 * Guarda apenas o RESULTADO da última consulta de IP público — credenciais do
 * ZeroTier nunca passam pelo Hub (ficam no serviço/app do ZeroTier).
 */
export interface RemoteAccessPrefs {
  /** "Modo remoto" ligado pelo card do Kloud Games (só com ZeroTier conectado). */
  mode: boolean
  lastPublicIp: string | null
  /** ISO da última consulta bem-sucedida. */
  lastPublicIpCheckedAt: string | null
}

export function defaultRemoteAccessPrefs(): RemoteAccessPrefs {
  return { mode: false, lastPublicIp: null, lastPublicIpCheckedAt: null }
}

/** IP válido (v4/v6) e limitado; qualquer outra coisa vira `null`. */
function normalizePublicIp(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const ip = value.trim()
  if (!ip || ip.length > 64 || isIP(ip) === 0) return null
  return ip
}

/** Normaliza o objeto persistido; campos inválidos são descartados isoladamente. */
export function normalizeRemoteAccessPrefs(input: unknown): RemoteAccessPrefs {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return defaultRemoteAccessPrefs()
  }
  const raw = input as Record<string, unknown>
  const mode = raw.mode === true
  const lastPublicIp = normalizePublicIp(raw.lastPublicIp)
  const rawCheckedAt = raw.lastPublicIpCheckedAt
  const lastPublicIpCheckedAt =
    typeof rawCheckedAt === 'string' && rawCheckedAt.trim() && rawCheckedAt.length <= 40
      ? rawCheckedAt.trim()
      : null

  // Sem IP válido o timestamp perde o sentido — mas o modo é independente.
  if (!lastPublicIp) return { mode, lastPublicIp: null, lastPublicIpCheckedAt: null }
  return { mode, lastPublicIp, lastPublicIpCheckedAt }
}

/**
 * Normaliza as preferências do registro de uso.
 *
 * `enabled` inválido volta ao padrão (ligado) e a retenção fora de
 * `{7, 30, 90}` também — uma leitura de config editado à mão nunca impede o
 * app de abrir. Um `enabled: false` explícito é preservado.
 */
export function normalizeUsageLogPrefs(input: unknown): UsageLogPrefs {
  const defaults = defaultUsageLogPrefs()
  if (!input || typeof input !== 'object' || Array.isArray(input)) return defaults
  const raw = input as Record<string, unknown>
  return {
    enabled: typeof raw.enabled === 'boolean' ? raw.enabled : defaults.enabled,
    retentionDays: isUsageRetentionDays(raw.retentionDays)
      ? raw.retentionDays
      : defaults.retentionDays
  }
}

/**
 * Normaliza as preferências da otimização automática de RAM.
 *
 * `enabled` só conta como ligado quando é exatamente `true`; o intervalo é
 * arredondado e preso a 1–60. Entrada inválida nunca impede o app de abrir.
 */
export function normalizeRamAutoPrefs(input: unknown): RamAutoPrefs {
  const defaults = defaultRamAutoPrefs()
  if (!input || typeof input !== 'object' || Array.isArray(input)) return defaults
  const raw = input as Record<string, unknown>
  return {
    enabled: raw.enabled === true,
    intervalMinutes: normalizeRamAutoIntervalMinutes(raw.intervalMinutes)
  }
}

/** Preferência do desligamento programado (chave `power`). */
export interface PowerPrefs {
  /** Epoch ms do desligamento agendado; null = nenhum. */
  shutdownAt: number | null
}

/** Preferências do Chat (Go Live + WhatsApp Web) persistidas localmente. */
export interface ChatPrefs {
  /** Só o pathname da última sala, sem query/hash; `''` = nenhum. */
  lastPath: string
  /** Bloqueador de anúncios só na sessão do Chat; ligado por padrão. */
  adBlock: boolean
  /** Preferências do guest do WhatsApp Web (default + normalizador). */
  whatsapp: WhatsAppPrefs
}

/**
 * Normaliza a chave `power` lida do disco ou vinda do IPC.
 *
 * Só um inteiro positivo e finito conta como deadline; qualquer outra coisa
 * (texto, fração, negativo, Infinity, objeto ausente) vira `null`. Um valor
 * editado à mão nunca pode derrubar a leitura do config.json — no pior caso a
 * UI mostra "inativo" e o usuário agenda de novo.
 */
export function normalizePowerPrefs(input: unknown): PowerPrefs {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { shutdownAt: null }
  }
  const raw = input as Record<string, unknown>
  const shutdownAt =
    typeof raw.shutdownAt === 'number' &&
    Number.isFinite(raw.shutdownAt) &&
    Number.isInteger(raw.shutdownAt) &&
    raw.shutdownAt > 0
      ? raw.shutdownAt
      : null
  return { shutdownAt }
}

/** Nota de um teste individual do benchmark (MOps/s em cada fase). */
export interface BenchmarkTestScore {
  id: string
  label: string
  single: number
  multi: number
}

/** Execução concluída do benchmark persistida em `benchmarkHistory`. */
export interface BenchmarkEntry {
  id: string
  at: string
  single: number
  multi: number
  ratio: number
  cores: number
  model: string
  tests: BenchmarkTestScore[]
  /** Nota de GPU (separada da CPU); ausente nas execuções antigas ou sem GPU. */
  gpu?: GpuBenchmarkResult
  /** Perfis Games/IA/Geral derivados da execução; ausente nas antigas. */
  profiles?: BenchmarkProfiles
  /** Perfil exibido quando a execução foi salva; ausente nas antigas. */
  profile?: BenchmarkProfileId
}

const APP_CATEGORIES = ['ai', 'gaming', 'streaming', 'dev'] as const
const IMPORTANCE_LEVELS: ImportanceLevelName[] = ['critico', 'recomendado', 'opcional', 'inutil']
const GAME_ORIGINS: GameOrigin[] = ['steam', 'epic', 'minecraft', 'custom']

/** Extensões de ícone aceitas no cofre. */
const GAME_ICON_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.svg'])

/** SHA-256 em hexadecimal minúsculo (formato do `iconSha`). */
const GAME_ICON_SHA_PATTERN = /^[a-f0-9]{64}$/

/** Origem do ícone persistida no store. */
type StoredIconOrigin = NonNullable<StoredGame['iconOrigin']>

const GAME_ICON_ORIGINS: StoredIconOrigin[] = ['manual', 'derived', 'legacy', 'online', 'generated']

/** Valida/normaliza uma entrada de app vinda do renderer ou do localStorage. */
export function normalizeAppConfig(input: unknown): StoredAppConfig | null {
  if (!input || typeof input !== 'object') return null
  const raw = input as Record<string, unknown>

  const id = typeof raw.id === 'string' ? raw.id.trim() : ''
  const command = typeof raw.command === 'string' ? raw.command : ''
  const cwd = typeof raw.cwd === 'string' ? raw.cwd : ''
  if (!id || !command) return null

  // Categoria desconhecida não pode virar texto livre (app invisível na UI):
  // só grupos fixos e ids `custom-…` são preservados; o resto cai em `dev`.
  const rawCategory = typeof raw.category === 'string' ? raw.category : ''
  const category = APP_CATEGORIES.includes(rawCategory as (typeof APP_CATEGORIES)[number])
    ? rawCategory
    : isCustomSectionId(rawCategory)
      ? rawCategory
      : 'dev'

  const tags = Array.isArray(raw.tags)
    ? raw.tags.filter((t): t is string => typeof t === 'string')
    : []

  const normalized: StoredAppConfig = {
    id,
    name: typeof raw.name === 'string' && raw.name.trim() ? raw.name : id,
    description: typeof raw.description === 'string' ? raw.description : '',
    icon: typeof raw.icon === 'string' ? raw.icon : '📦',
    color: typeof raw.color === 'string' ? raw.color : '#8B5CF6',
    gradient: typeof raw.gradient === 'string' ? raw.gradient : 'from-violet-500 to-fuchsia-500',
    command,
    cwd,
    category,
    tags
  }

  if (typeof raw.url === 'string' && raw.url) normalized.url = raw.url
  if (typeof raw.useShell === 'boolean') normalized.useShell = raw.useShell
  if (typeof raw.autoRestart === 'boolean') normalized.autoRestart = raw.autoRestart
  if (typeof raw.persistLogs === 'boolean') normalized.persistLogs = raw.persistLogs
  return normalized
}

export function normalizeAppConfigs(input: unknown): StoredAppConfig[] {
  if (!Array.isArray(input)) return []
  const seen = new Set<string>()
  const out: StoredAppConfig[] = []
  for (const item of input) {
    const app = normalizeAppConfig(item)
    if (app && !seen.has(app.id)) {
      seen.add(app.id)
      out.push(app)
    }
  }
  return out
}

export function normalizeStartupImportance(input: unknown): Record<string, ImportanceLevelName> {
  if (!input || typeof input !== 'object') return {}
  const out: Record<string, ImportanceLevelName> = {}
  for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
    if (typeof value === 'string' && IMPORTANCE_LEVELS.includes(value as ImportanceLevelName)) {
      out[key] = value as ImportanceLevelName
    }
  }
  return out
}

/** Limites das coleções de jogos (chave `gameCollections` e campo `collections`). */
export const MAX_GAME_COLLECTIONS = 30
export const MAX_GAME_COLLECTION_TAGS = 8
export const MAX_COLLECTION_NAME_LENGTH = 24
/** Quantos dias de tempo de jogo são preservados em `playtimeDays`. */
export const MAX_PLAYTIME_DAYS = 60

/** Nome de coleção válido (trim, 1–24 chars) ou null. */
function normalizeCollectionName(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const name = value.trim()
  if (!name || name.length > MAX_COLLECTION_NAME_LENGTH) return null
  return name
}

/**
 * Normaliza uma lista de nomes de coleção: descarta inválidos, faz trim,
 * deduplica sem diferenciar caixa (preserva a grafia da primeira ocorrência)
 * e aplica o cap pedido. Default = cap da chave `gameCollections`.
 */
export function normalizeGameCollections(
  input: unknown,
  limit: number = MAX_GAME_COLLECTIONS
): string[] {
  if (!Array.isArray(input)) return []
  const max =
    Number.isInteger(limit) && limit > 0
      ? Math.min(limit, MAX_GAME_COLLECTIONS)
      : MAX_GAME_COLLECTIONS
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of input) {
    const name = normalizeCollectionName(item)
    if (!name) continue
    const key = name.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(name)
    if (out.length >= max) break
  }
  return out
}

/** Segundos de tempo de jogo válidos (inteiro ≥ 0) ou null. */
function normalizePlaytimeSeconds(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null
  return Math.floor(value)
}

/**
 * Normaliza o mapa de tempo por dia local. Só chaves `YYYY-MM-DD` com valores
 * positivos entram; os 60 dias mais recentes são preservados.
 */
export function normalizePlaytimeDays(input: unknown): Record<string, number> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return {}
  const entries: Array<[string, number]> = []
  for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(key)) continue
    const seconds = normalizePlaytimeSeconds(value)
    if (seconds === null || seconds <= 0) continue
    entries.push([key, seconds])
  }
  entries.sort((a, b) => (a[0] < b[0] ? 1 : a[0] > b[0] ? -1 : 0))
  const out: Record<string, number> = {}
  for (const [key, seconds] of entries.slice(0, MAX_PLAYTIME_DAYS)) out[key] = seconds
  return out
}

/** ISO timestamp válido (string não vazia, ≤ 40 chars, parseável) ou null. */
function normalizeIsoTimestamp(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (!trimmed || trimmed.length > 40) return null
  return Number.isNaN(Date.parse(trimmed)) ? null : trimmed
}

/**
 * Valida/normaliza uma entrada de jogo vinda do renderer/devtools ou do disco.
 * Descarta entradas sem id/name/exePath; entradas inválidas nunca derrubam a lista.
 */
export function normalizeGame(input: unknown): StoredGame | null {
  if (!input || typeof input !== 'object') return null
  const raw = input as Record<string, unknown>

  const id = typeof raw.id === 'string' ? raw.id.trim() : ''
  const name = typeof raw.name === 'string' ? raw.name.trim() : ''
  const exePath = typeof raw.exePath === 'string' ? raw.exePath.trim() : ''
  if (!id || !name || !exePath) return null

  const origin = GAME_ORIGINS.includes(raw.origin as GameOrigin)
    ? (raw.origin as GameOrigin)
    : 'custom'

  const iconPath =
    typeof raw.iconPath === 'string' && raw.iconPath.trim() ? raw.iconPath.trim() : null

  let steamAppId: number | undefined
  if (
    typeof raw.steamAppId === 'number' &&
    Number.isInteger(raw.steamAppId) &&
    raw.steamAppId >= 0
  ) {
    steamAppId = raw.steamAppId
  }

  const addedAt =
    typeof raw.addedAt === 'string' && raw.addedAt.trim()
      ? raw.addedAt.trim()
      : new Date().toISOString()

  const game: StoredGame = { id, name, exePath, iconPath, origin, addedAt }
  if (steamAppId !== undefined) game.steamAppId = steamAppId
  if (typeof raw.favorite === 'boolean') game.favorite = raw.favorite

  const collections = normalizeGameCollections(raw.collections, MAX_GAME_COLLECTION_TAGS)
  if (collections.length > 0) game.collections = collections

  const playtimeSeconds = normalizePlaytimeSeconds(raw.playtimeSeconds)
  if (playtimeSeconds !== null) game.playtimeSeconds = playtimeSeconds

  const playtimeDays = normalizePlaytimeDays(raw.playtimeDays)
  if (Object.keys(playtimeDays).length > 0) game.playtimeDays = playtimeDays

  const lastPlayedAt = normalizeIsoTimestamp(raw.lastPlayedAt)
  if (lastPlayedAt) game.lastPlayedAt = lastPlayedAt

  const coverPath =
    typeof raw.coverPath === 'string' && raw.coverPath.trim() ? raw.coverPath.trim() : null
  if (coverPath) game.coverPath = coverPath

  // Identidade do ícone no cofre: sha e extensão só valem juntos (um sem o outro
  // não permite rematerializar). A origem é preservada isoladamente.
  const iconSha =
    typeof raw.iconSha === 'string' && GAME_ICON_SHA_PATTERN.test(raw.iconSha.trim())
      ? raw.iconSha.trim()
      : null
  const rawIconExt = typeof raw.iconExt === 'string' ? raw.iconExt.trim().toLowerCase() : ''
  const iconExt = GAME_ICON_EXTENSIONS.has(rawIconExt) ? rawIconExt : null
  if (iconSha && iconExt) {
    game.iconSha = iconSha
    game.iconExt = iconExt
  }
  if (GAME_ICON_ORIGINS.includes(raw.iconOrigin as StoredIconOrigin)) {
    game.iconOrigin = raw.iconOrigin as StoredIconOrigin
  }
  return game
}

/**
 * Normaliza a lista de jogos: descarta inválidos e deduplica por `id`,
 * por `steamAppId` e por `exePath` (comparação case-insensitive — Windows).
 * São dezenas de jogos no máximo; sem preocupação de performance.
 */
export function normalizeGames(input: unknown): StoredGame[] {
  if (!Array.isArray(input)) return []
  const seenIds = new Set<string>()
  const seenSteamIds = new Set<number>()
  const seenExePaths = new Set<string>()
  const out: StoredGame[] = []
  for (const item of input) {
    const game = normalizeGame(item)
    if (!game) continue
    const exeKey = game.exePath.toLowerCase()
    if (seenIds.has(game.id)) continue
    if (game.steamAppId !== undefined && seenSteamIds.has(game.steamAppId)) continue
    if (seenExePaths.has(exeKey)) continue
    seenIds.add(game.id)
    if (game.steamAppId !== undefined) seenSteamIds.add(game.steamAppId)
    seenExePaths.add(exeKey)
    out.push(game)
  }
  return out
}

/** Coage um índice de botão para inteiro no intervalo 0–15 (16 = Guide/Home, proibido). */
function normalizeButtonIndex(value: unknown): number | null {
  const n =
    typeof value === 'number'
      ? value
      : typeof value === 'string' && value.trim() !== ''
        ? Number(value)
        : NaN
  if (!Number.isFinite(n)) return null
  const truncated = Math.trunc(n)
  if (truncated < 0 || truncated > 15) return null
  return truncated
}

/**
 * Valida/normaliza a configuração de controle do Big Picture (legado).
 * Usado apenas pela migração 1.4.0 — a 1.14.0 apaga a chave.
 */
function normalizeGamepadConfig(input: unknown): GamepadConfig | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null
  const raw = input as Record<string, unknown>

  const profile = GAMEPAD_PROFILES.includes(raw.profile as GamepadProfile)
    ? (raw.profile as GamepadProfile)
    : null
  if (!profile) return null

  const controllerId = typeof raw.controllerId === 'string' ? raw.controllerId.trim() : ''
  const controllerName = typeof raw.controllerName === 'string' ? raw.controllerName.trim() : ''
  const configuredAt = typeof raw.configuredAt === 'string' ? raw.configuredAt.trim() : ''
  if (!controllerId || !controllerName || !configuredAt) return null
  if (typeof raw.autoMapped !== 'boolean') return null

  if (!raw.mapping || typeof raw.mapping !== 'object' || Array.isArray(raw.mapping)) return null
  const rawMapping = raw.mapping as Record<string, unknown>
  const mapping = {} as GamepadButtonMapping
  for (const action of GAMEPAD_ACTIONS) {
    const rawValue = rawMapping[action]
    if (rawValue === undefined) return null // ação ausente = config incompleta (rejeita)
    // `null` explícito = "sem botão" (fluxo de conflito do ajuste manual) — permitido.
    if (rawValue === null) {
      mapping[action] = null
      continue
    }
    const index = normalizeButtonIndex(rawValue)
    if (index === null) return null
    mapping[action] = index
  }

  const config: GamepadConfig = {
    profile,
    controllerId,
    controllerName,
    mapping,
    autoMapped: raw.autoMapped,
    configuredAt
  }

  if (typeof raw.vendorId === 'string' && raw.vendorId.trim()) config.vendorId = raw.vendorId.trim()
  if (typeof raw.productId === 'string' && raw.productId.trim())
    config.productId = raw.productId.trim()

  return config
}

/**
 * Normaliza as preferências do Big Picture (legado); qualquer inconsistência
 * cai no default `{ sounds: true }`. Usado apenas pela migração 1.4.0.
 */
function normalizeBigPicturePrefs(input: unknown): BigPicturePrefs {
  if (input && typeof input === 'object' && !Array.isArray(input)) {
    const sounds = (input as Record<string, unknown>).sounds
    if (typeof sounds === 'boolean') return { sounds }
  }
  return { sounds: true }
}

/**
 * Normaliza a configuração da sobreposição (HUD).
 *
 * Atalho inválido (string vazia, formato desconhecido, sem modificador) volta
 * ao default — o app nunca arranca com um accelerator que o Electron
 * rejeitaria no registro. `visible` só é `true` quando booleano verdadeiro;
 * largura/escala inválidas caem no padrão (300 px / `normal`).
 */
export function normalizeHudConfig(input: unknown): HudConfig {
  const raw =
    input && typeof input === 'object' && !Array.isArray(input)
      ? (input as Record<string, unknown>)
      : {}
  return {
    // `null` é uma escolha explícita (atalho desativado); `undefined`/lixo
    // continuam caindo no default histórico.
    shortcut:
      raw.shortcut === null ? null : (normalizeAccelerator(raw.shortcut) ?? HUD_DEFAULT_SHORTCUT),
    visible: raw.visible === true,
    width: normalizeHudWidth(raw.width),
    scale: normalizeHudScale(raw.scale),
    backgroundOpacity: normalizeHudBackgroundOpacity(raw.backgroundOpacity),
    items: normalizeHudItems(raw.items)
  }
}

/** Teto do histórico local: 20 execuções bastam para comparar tendências. */
const MAX_BENCHMARK_HISTORY = 20
const MAX_BENCHMARK_TEXT = 200
const MAX_BENCHMARK_ID = 64
/** Limites do resultado de GPU persistido (defesa contra config editado à mão). */
const MAX_GPU_TEXT = 120
const MAX_GPU_SCORE = 10_000
const MAX_GPU_SAMPLES = 10
const MAX_GPU_DURATION_MS = 120_000

/** Número finito e não negativo; qualquer outro valor → null (entrada inválida). */
function readBenchmarkNumber(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null
  return value
}

/**
 * Valida/normaliza a nota de uma carga. Entrada inválida → null (é descartada
 * da lista de testes, nunca derruba o histórico inteiro).
 */
export function normalizeBenchmarkTestScore(input: unknown): BenchmarkTestScore | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null
  const raw = input as Record<string, unknown>
  const id = typeof raw.id === 'string' ? raw.id.trim().slice(0, MAX_BENCHMARK_ID) : ''
  const label = typeof raw.label === 'string' ? raw.label.trim().slice(0, MAX_BENCHMARK_TEXT) : ''
  if (!id || !label) return null
  const single = readBenchmarkNumber(raw.single)
  const multi = readBenchmarkNumber(raw.multi)
  if (single === null || multi === null) return null
  return { id, label, single, multi }
}

/** Métrica persistida: número finito e ≥ 0; qualquer outro valor → null. */
function readGpuMetric(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null
  return value
}

/**
 * Valida/normaliza o resultado de GPU de uma execução do histórico.
 *
 * Inválido → `null` — e o chamador descarta **só o gpu**, mantendo a execução
 * de CPU. É o que preserva históricos antigos (sem gpu) e um config.json
 * editado à mão sem perder a medição de CPU já válida.
 */
export function normalizeBenchmarkGpuResult(input: unknown): GpuBenchmarkResult | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null
  const raw = input as Record<string, unknown>
  if (typeof raw.supported !== 'boolean') return null
  if (typeof raw.renderer !== 'string' || typeof raw.vendor !== 'string') return null
  if (raw.reason !== undefined && raw.reason !== null && typeof raw.reason !== 'string') return null

  const renderer = raw.renderer.trim().slice(0, MAX_GPU_TEXT)
  const vendor = raw.vendor.trim().slice(0, MAX_GPU_TEXT)
  const reason = typeof raw.reason === 'string' ? raw.reason.trim().slice(0, MAX_GPU_TEXT) : ''

  if (!raw.metrics || typeof raw.metrics !== 'object' || Array.isArray(raw.metrics)) return null
  const metricsRaw = raw.metrics as Record<string, unknown>
  const fillPixelsPerMs = readGpuMetric(metricsRaw.fillPixelsPerMs)
  const texelsPerMs = readGpuMetric(metricsRaw.texelsPerMs)
  const trianglesPerMs = readGpuMetric(metricsRaw.trianglesPerMs)
  const drawCallsPerMs = readGpuMetric(metricsRaw.drawCallsPerMs)
  if (
    fillPixelsPerMs === null ||
    texelsPerMs === null ||
    trianglesPerMs === null ||
    drawCallsPerMs === null
  ) {
    return null
  }

  const score = readGpuMetric(raw.score)
  const samples = readGpuMetric(raw.samples)
  const durationMs = readGpuMetric(raw.durationMs)
  if (score === null || score > MAX_GPU_SCORE) return null
  if (samples === null || samples > MAX_GPU_SAMPLES) return null
  if (durationMs === null || durationMs > MAX_GPU_DURATION_MS) return null

  const result: GpuBenchmarkResult = {
    supported: raw.supported,
    renderer,
    vendor,
    metrics: { fillPixelsPerMs, texelsPerMs, trianglesPerMs, drawCallsPerMs },
    score: Math.round(score),
    samples: Math.trunc(samples),
    durationMs: Math.round(durationMs)
  }
  if (reason) result.reason = reason
  return result
}

/**
 * Valida/normaliza uma execução do histórico vinda do disco ou do IPC.
 * `tests` inválido vira `[]`; números não finitos/negativos descartam a
 * entrada; strings longas são cortadas para não inflar o config.json.
 */
export function normalizeBenchmarkEntry(input: unknown): BenchmarkEntry | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null
  const raw = input as Record<string, unknown>

  const id = typeof raw.id === 'string' ? raw.id.trim().slice(0, MAX_BENCHMARK_ID) : ''
  const at = typeof raw.at === 'string' ? raw.at.trim().slice(0, MAX_BENCHMARK_TEXT) : ''
  const model = typeof raw.model === 'string' ? raw.model.trim().slice(0, MAX_BENCHMARK_TEXT) : ''
  if (!id || !at || !model) return null

  const single = readBenchmarkNumber(raw.single)
  const multi = readBenchmarkNumber(raw.multi)
  const ratio = readBenchmarkNumber(raw.ratio)
  const cores = readBenchmarkNumber(raw.cores)
  if (single === null || multi === null || ratio === null || cores === null) return null

  const tests = Array.isArray(raw.tests)
    ? raw.tests
        .map(normalizeBenchmarkTestScore)
        .filter((test): test is BenchmarkTestScore => test !== null)
    : []

  // GPU inválida é descartada sozinha: a execução de CPU continua válida.
  const gpu = raw.gpu === undefined ? null : normalizeBenchmarkGpuResult(raw.gpu)
  const entry: BenchmarkEntry = {
    id,
    at,
    single,
    multi,
    ratio,
    cores: Math.trunc(cores),
    model,
    tests
  }
  if (gpu) entry.gpu = gpu
  // Perfis/perfil inválidos também caem sozinhos; a medição de CPU não muda.
  const profiles = raw.profiles === undefined ? null : normalizeBenchmarkProfiles(raw.profiles)
  if (profiles) entry.profiles = profiles
  const profile = isBenchmarkProfileId(raw.profile) ? raw.profile : undefined
  if (profile) entry.profile = profile
  return entry
}

/** Normaliza a lista do histórico, deduplicando por id e aplicando o cap de 20. */
export function normalizeBenchmarkHistory(input: unknown): BenchmarkEntry[] {
  if (!Array.isArray(input)) return []
  const seen = new Set<string>()
  const out: BenchmarkEntry[] = []
  for (const item of input) {
    const entry = normalizeBenchmarkEntry(item)
    if (!entry || seen.has(entry.id)) continue
    seen.add(entry.id)
    out.push(entry)
    if (out.length >= MAX_BENCHMARK_HISTORY) break
  }
  return out
}

/** Limites do histórico de limpezas de RAM (defesa contra config editado à mão). */
const MAX_RAM_CLEANUP_TEXT = 120
const MAX_RAM_CLEANUP_TRIGGER = 80
const MAX_RAM_CLEANUP_ID = 64
const MAX_RAM_CLEANUP_AT = 40

/** Número finito e não negativo; qualquer outro valor → null. */
function readRamCleanupNumber(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null
  return value
}

/**
 * Número opcional finito/≥ 0. `null`/`undefined` viram `null`; um valor de
 * outro tipo ou inválido vira `NaN` para o chamador descartar a entrada.
 */
function readRamCleanupNullableNumber(value: unknown): number | null {
  if (value === null || value === undefined) return null
  return readRamCleanupNumber(value) ?? Number.NaN
}

/**
 * Valida/normaliza uma limpeza de RAM vinda do disco ou do IPC.
 *
 * Entrada inválida → `null` (é descartada da lista, nunca derruba o store).
 * Só métricas agregadas: qualquer texto livre é cortado e o erro fica ≤ 120.
 */
export function normalizeRamCleanupEntry(input: unknown): RamCleanupEntry | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null
  const raw = input as Record<string, unknown>

  const id = typeof raw.id === 'string' ? raw.id.trim().slice(0, MAX_RAM_CLEANUP_ID) : ''
  const at = typeof raw.at === 'string' ? raw.at.trim().slice(0, MAX_RAM_CLEANUP_AT) : ''
  const trigger =
    typeof raw.trigger === 'string' ? raw.trigger.trim().slice(0, MAX_RAM_CLEANUP_TRIGGER) : ''
  if (!id || !at || !trigger) return null
  if (raw.origin !== 'auto' && raw.origin !== 'manual') return null
  if (raw.mode !== 'trim' && raw.mode !== 'purge') return null
  if (typeof raw.ok !== 'boolean') return null

  const freedBytes = readRamCleanupNumber(raw.freedBytes)
  const beforeAvailableBytes = readRamCleanupNullableNumber(raw.beforeAvailableBytes)
  const afterAvailableBytes = readRamCleanupNullableNumber(raw.afterAvailableBytes)
  const freedPercent = readRamCleanupNullableNumber(raw.freedPercent)
  if (
    freedBytes === null ||
    Number.isNaN(beforeAvailableBytes) ||
    Number.isNaN(afterAvailableBytes) ||
    Number.isNaN(freedPercent)
  ) {
    return null
  }

  const entry: RamCleanupEntry = {
    id,
    at,
    origin: raw.origin,
    mode: raw.mode,
    trigger,
    ok: raw.ok,
    freedBytes,
    beforeAvailableBytes,
    afterAvailableBytes,
    freedPercent
  }

  if (raw.cancelled === true) entry.cancelled = true
  if (typeof raw.error === 'string') {
    const error = raw.error.trim().slice(0, MAX_RAM_CLEANUP_TEXT)
    if (error) entry.error = error
  }
  return entry
}

/**
 * Normaliza a lista do histórico de limpezas: descarta inválidas, deduplica
 * por id, ordena da mais recente para a mais antiga e aplica o cap de 5.
 */
export function normalizeRamCleanupHistory(input: unknown): RamCleanupEntry[] {
  if (!Array.isArray(input)) return []
  const seen = new Set<string>()
  const out: RamCleanupEntry[] = []
  for (const item of input) {
    const entry = normalizeRamCleanupEntry(item)
    if (!entry || seen.has(entry.id)) continue
    seen.add(entry.id)
    out.push(entry)
  }
  out.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0))
  return out.slice(0, RAM_CLEANUP_HISTORY_LIMIT)
}

const schema: Store.Schema<HubStoreSchema> = {
  apps: {
    type: 'array',
    default: [],
    items: {
      type: 'object',
      required: ['id', 'command', 'cwd', 'category'],
      additionalProperties: true,
      properties: {
        id: { type: 'string', minLength: 1 },
        name: { type: 'string' },
        description: { type: 'string' },
        icon: { type: 'string' },
        color: { type: 'string' },
        gradient: { type: 'string' },
        command: { type: 'string', minLength: 1 },
        cwd: { type: 'string' },
        // Grupo fixo ou id de tabela personalizada (`custom-…`): sem `enum`
        // de propósito — a normalização é feita em normalizeAppConfig().
        category: { type: 'string', minLength: 1, maxLength: 40 },
        tags: { type: 'array', items: { type: 'string' } },
        url: { type: 'string' },
        useShell: { type: 'boolean' },
        autoRestart: { type: 'boolean' },
        persistLogs: { type: 'boolean' }
      }
    }
  },
  // Tabelas personalizadas (Ferramentas). Sem `enum` no ícone: um valor antigo
  // desconhecido cai em `layers` na normalização, sem derrubar a leitura.
  sections: {
    type: 'array',
    default: [],
    items: {
      type: 'object',
      required: ['id', 'name', 'icon'],
      additionalProperties: true,
      properties: {
        id: { type: 'string', minLength: 1 },
        name: { type: 'string', minLength: 1 },
        icon: { type: 'string' }
      }
    }
  },
  startupImportance: {
    type: 'object',
    default: {},
    additionalProperties: { type: 'string', enum: [...IMPORTANCE_LEVELS] }
  },
  games: {
    type: 'array',
    default: [],
    items: {
      type: 'object',
      required: ['id', 'name', 'exePath', 'origin', 'addedAt'],
      additionalProperties: true,
      properties: {
        id: { type: 'string', minLength: 1 },
        name: { type: 'string', minLength: 1 },
        exePath: { type: 'string', minLength: 1 },
        iconPath: { type: ['string', 'null'] },
        iconSha: { type: 'string' },
        iconExt: { type: 'string' },
        iconOrigin: {
          type: 'string',
          enum: ['manual', 'derived', 'legacy', 'online', 'generated']
        },
        origin: { enum: ['steam', 'epic', 'minecraft', 'custom'] },
        steamAppId: { type: 'number' },
        addedAt: { type: 'string' },
        favorite: { type: 'boolean' },
        collections: { type: 'array', items: { type: 'string' } },
        playtimeSeconds: { type: 'number' },
        playtimeDays: { type: 'object', additionalProperties: { type: 'number' } },
        lastPlayedAt: { type: 'string' },
        coverPath: { type: ['string', 'null'] }
      }
    }
  },
  // Coleções da Biblioteca. Sem migração: chave nova com default [] (o ajv
  // preenche nas instalações antigas); o conteúdo é revalidado por
  // normalizeGameCollections() na leitura/escrita.
  gameCollections: {
    type: 'array',
    default: [],
    items: { type: 'string' }
  },
  launchKloudOnStart: {
    type: 'boolean',
    default: false
  },
  // Default true (opt-out, 07-7.2): chaves novas com default no schema não
  // exigem migração — o ajv preenche o valor nas instalações antigas.
  notifyOnCrash: {
    type: 'boolean',
    default: true
  },
  // Histórico local do benchmark (fonte de verdade da comparação "melhor
  // resultado nesta máquina"). O conteúdo é normalizado no getter/setter.
  benchmarkHistory: {
    type: 'array',
    default: [],
    items: {
      type: 'object',
      required: ['id', 'at', 'single', 'multi', 'ratio', 'cores', 'model'],
      additionalProperties: true,
      properties: {
        id: { type: 'string', minLength: 1 },
        at: { type: 'string' },
        single: { type: 'number' },
        multi: { type: 'number' },
        ratio: { type: 'number' },
        cores: { type: 'number' },
        model: { type: 'string' },
        tests: { type: 'array' }
      }
    }
  },
  // Histórico das últimas limpezas de RAM (automáticas e manuais). Chave nova
  // com default [] — sem migração; o conteúdo é revalidado por
  // normalizeRamCleanupHistory() na leitura/escrita. Sem `enum` de propósito:
  // um config.json editado à mão nunca pode derrubar a criação do arquivo.
  ramCleanupHistory: {
    type: 'array',
    default: [],
    items: {
      type: 'object',
      required: ['id', 'at', 'origin', 'mode', 'trigger', 'ok', 'freedBytes'],
      additionalProperties: true,
      properties: {
        id: { type: 'string', minLength: 1 },
        at: { type: 'string' },
        origin: { type: 'string' },
        mode: { type: 'string' },
        trigger: { type: 'string' },
        ok: { type: 'boolean' },
        cancelled: { type: 'boolean' },
        freedBytes: { type: 'number' },
        beforeAvailableBytes: { type: ['number', 'null'] },
        afterAvailableBytes: { type: ['number', 'null'] },
        freedPercent: { type: ['number', 'null'] },
        error: { type: 'string' }
      }
    }
  },
  // Sobreposição (HUD). O accelerator é revalidado por normalizeHudConfig() na
  // leitura/migração; o schema só garante os tipos básicos. A altura não é
  // persistida: é medida pelo overlay a cada exibição.
  hud: {
    type: 'object',
    default: {
      shortcut: HUD_DEFAULT_SHORTCUT,
      visible: false,
      width: HUD_DEFAULT_WIDTH,
      scale: HUD_DEFAULT_SCALE,
      backgroundOpacity: HUD_DEFAULT_BACKGROUND_OPACITY,
      items: { ...HUD_DEFAULT_ITEMS }
    },
    properties: {
      shortcut: { type: ['string', 'null'] },
      visible: { type: 'boolean' },
      width: { type: 'number' },
      scale: { type: 'string' },
      backgroundOpacity: { type: 'number' },
      items: {
        type: 'object',
        additionalProperties: { type: 'boolean' }
      }
    },
    additionalProperties: false
  },
  // Atalhos auxiliares (Big Picture e modo foco). O atalho do HUD continua em
  // `hud.shortcut` — não duplicamos a mesma verdade em duas chaves. Chave nova
  // com default no schema, sem migração (o app 1.3.x ignora migrações acima da
  // própria versão); o conteúdo é revalidado por normalizeShortcutPrefs().
  atalhos: {
    type: 'object',
    default: { ...DEFAULT_SHORTCUT_PREFS },
    properties: {
      bigPicture: { type: ['string', 'null'] },
      modoFoco: { type: ['string', 'null'] }
    },
    additionalProperties: false
  },
  // Modo foco: estado persistido (sobrevive ao reinício) + auto-saída no fim do
  // jogo. Default no schema, normalizador na leitura/escrita — SEM migração.
  modoFoco: {
    type: 'object',
    default: { ...DEFAULT_FOCUS_MODE },
    properties: {
      ativo: { type: 'boolean' },
      sairNoFimDoJogo: { type: 'boolean' }
    },
    additionalProperties: false
  },
  // Big Picture: chave nova com default no schema — SEM migração. O
  // projectVersion é a versão do app (1.3.x) e o electron-store ignora
  // migrações com chave > projectVersion, então uma `1.16.0` nunca rodaria
  // nesta versão (README do plano, decisão 3). O conteúdo é revalidado por
  // normalizeBigPictureConfig() na leitura e na escrita; `additionalProperties`
  // fica `true` para não invalidar um config.json editado à mão.
  bigPicture: {
    type: 'object',
    default: {
      monitorId: null,
      hudButton: BIG_PICTURE_DEFAULT_HUD_BUTTON,
      sounds: true
    },
    additionalProperties: true,
    properties: {
      monitorId: { type: ['string', 'null'] },
      hudButton: { type: ['number', 'null'] },
      sounds: { type: 'boolean' }
    }
  },
  // Acesso remoto: só o último IP público consultado (ação explícita). O
  // conteúdo é revalidado por normalizeRemoteAccessPrefs() na leitura/escrita.
  remoteAccess: {
    type: 'object',
    default: { mode: false, lastPublicIp: null, lastPublicIpCheckedAt: null },
    properties: {
      mode: { type: 'boolean' },
      lastPublicIp: { type: ['string', 'null'] },
      lastPublicIpCheckedAt: { type: ['string', 'null'] }
    },
    additionalProperties: false
  },
  // Chat (Go Live): chave nova `chatPrefs` com default no schema — NÃO criar
  // migração para o app 1.3.2 (migrações acima da versão são ignoradas; ver
  // README da pasta de melhorias). O nome evita colisão com a chave `chat` de
  // outros apps que usam o fallback default do electron-store. O caminho é
  // revalidado por normalizeChatLastPath() na leitura/escrita; sem maxLength no
  // schema para um valor editado à mão nunca derrubar a criação do config.json.
  chatPrefs: {
    type: 'object',
    default: {
      lastPath: '',
      adBlock: true,
      whatsapp: { enabled: false, sound: true, muted: false }
    },
    properties: {
      lastPath: { type: 'string' },
      adBlock: { type: 'boolean' },
      // Preferências do WhatsApp Web. Default no schema (sem migração) e sem
      // enum/min: valor editado à mão é corrigido por normalizeWhatsAppPrefs.
      whatsapp: {
        type: 'object',
        default: { enabled: false, sound: true, muted: false },
        properties: {
          enabled: { type: 'boolean' },
          sound: { type: 'boolean' },
          muted: { type: 'boolean' }
        },
        additionalProperties: false
      }
    },
    additionalProperties: false
  },
  // Chave nova com default: o ajv preenche nas instalações antigas (não exige
  // migração). Ver GAME_ICON_PIPELINE_VERSION em games/icons.ts.
  gameIconsVersion: {
    type: 'number',
    default: 0,
    minimum: 0
  },
  // Intervalo do polling do monitor (padrão 0,5 s). Sem `minimum`/`maximum` de
  // propósito: o ajv valida na criação do store e um valor editado à mão fora
  // da faixa derrubaria a criação do arquivo inteiro. A faixa é aplicada por
  // normalizeHwmonIntervalMs() na leitura e na escrita.
  hwmonIntervalMs: {
    type: 'number',
    default: HWMON_INTERVAL_DEFAULT_MS
  },
  // Registro de uso local. Sem `enum` no schema de propósito: um valor editado
  // à mão fora da faixa não pode derrubar a criação do config.json inteiro —
  // normalizeUsageLogPrefs() corrige na leitura e na escrita.
  usageLog: {
    type: 'object',
    default: { enabled: true, retentionDays: 30 },
    properties: {
      enabled: { type: 'boolean' },
      retentionDays: { type: 'number' }
    },
    additionalProperties: false
  },
  // Otimização automática de RAM (padrão desligado, 10 min). Sem
  // `minimum`/`maximum` de propósito: um valor editado à mão fora da faixa não
  // pode derrubar a criação do config.json inteiro — normalizeRamAutoPrefs()
  // corrige na leitura, na escrita e na migração.
  ramAuto: {
    type: 'object',
    default: { enabled: false, intervalMinutes: 10 },
    properties: {
      enabled: { type: 'boolean' },
      intervalMinutes: { type: 'number' }
    },
    additionalProperties: false
  },
  // Suspensão de tarefas durante o jogo (default desligado). Sem
  // `required`/`additionalProperties` de propósito: um config.json editado à
  // mão não invalida o arquivo inteiro — normalizeGameSuspensionPrefs()
  // corrige na leitura e na escrita. Sem migração (só default do schema).
  gameSuspension: {
    type: 'object',
    default: { enabled: false, notifyOnEnter: false },
    properties: {
      enabled: { type: 'boolean' },
      notifyOnEnter: { type: 'boolean' }
    }
  },
  // Desligamento programado. Sem migração: chave nova com default null (o ajv
  // preenche nas instalações antigas) e o conteúdo é revalidado por
  // normalizePowerPrefs() na leitura e na escrita.
  power: {
    type: 'object',
    default: { shutdownAt: null },
    properties: {
      shutdownAt: { type: ['number', 'null'] }
    },
    additionalProperties: false
  },
  // Modal "Novidades" depois de uma atualização. O valor é revalidado por
  // getWhatsNewSeenVersion()/setWhatsNewSeenVersion() e pela migração 1.15.0.
  whatsNewSeenVersion: {
    type: ['string', 'null'],
    default: null
  },
  // Saúde do Windows (DISM + SFC): chave nova com default null (o ajv preenche
  // nas instalações antigas) e SEM migração. O conteúdo é revalidado por
  // normalizeSaudeWindowsLastResult() na leitura e na escrita; sem `enum` para
  // um config.json editado à mão nunca derrubar a criação do arquivo inteiro.
  saudeWindows: {
    type: ['object', 'null'],
    default: null,
    additionalProperties: true,
    properties: {
      status: { type: 'string' },
      stage: { type: 'string' },
      at: { type: 'string' },
      summary: { type: 'string' }
    }
  },
  // Tendência de saúde: histórico local + preferências de alerta. Chaves novas
  // com default no schema — SEM migração (o app 1.3.x ignora migrações acima da
  // própria versão). Schema DE PROPÓSITO frouxo (sem `items`/`properties`
  // internas): um config.json editado à mão nunca invalida a criação do arquivo;
  // normalizeSaudeHistory()/normalizeSaudeAlertas() descartam o que for inválido.
  saudeHistory: {
    type: 'array',
    default: []
  },
  saudeAlertas: {
    type: 'object',
    default: { habilitado: false, estados: {} },
    additionalProperties: true
  },
  // Rede e DNS: chave nova com default `{ backup: null }` (o ajv preenche nas
  // instalações antigas) e SEM migração. O conteúdo é revalidado por
  // normalizeRedeDnsPrefs() na leitura/escrita; `additionalProperties` fica
  // `true` no backup para um config.json editado à mão nunca derrubar o app.
  redeDns: {
    type: 'object',
    default: { backup: null },
    additionalProperties: false,
    properties: {
      backup: { type: ['object', 'null'] }
    }
  },
  // Organizador: default + normalização na leitura/escrita, SEM migração nova.
  // O app está em 1.4.x e a migração mais recente (1.15.0) já fica acima da
  // projectVersion; uma 1.16.0 também não rodaria. O schema interno é frouxo
  // de propósito: normalizeOrganizerState() aplica enums, limites, caps e poda
  // sem que um config.json editado à mão derrube a criação do arquivo inteiro.
  organizador: {
    type: 'object',
    default: defaultOrganizerState(),
    additionalProperties: true
  },
  telemetry: {
    type: 'object',
    default: { enabled: false, endpoint: '', apiKey: '', installationId: '' },
    additionalProperties: false,
    properties: {
      enabled: { type: 'boolean' },
      endpoint: { type: 'string' },
      apiKey: { type: 'string' },
      installationId: { type: 'string' }
    }
  }
}

// Wrapper tipado para o resto do main process não precisar conhecer o ajv.
// Se a construção falhar (arquivo corrompido/sem permissão), degrade para
// `null`: todo GET retorna "vazio" e todo SET reporta erro, e o renderer
// cai de volta no fallback localStorage — o app nunca quebra por causa disso.

/** Diretório do store no E2E (`KOLDND_HUB_TEST_USERDATA` absoluto). */
function testStoreDir(): string | undefined {
  const dir = process.env.KOLDND_HUB_TEST_USERDATA
  return dir && isAbsolute(dir) ? dir : undefined
}

function createStore(): Store<HubStoreSchema> | null {
  try {
    return new Store<HubStoreSchema>({
      name: 'config',
      // E2E: `KOLDND_HUB_TEST_USERDATA` isola o config.json no diretório do
      // teste. O store é criado na avaliação dos imports — ANTES do
      // `app.setPath('userData')` do index — então o caminho precisa ser
      // passado explicitamente aqui; sem a env var nada muda.
      cwd: testStoreDir(),
      schema,
      // Migração versionada formal: o conf guarda `__internal__.migrations.version`
      // no próprio arquivo e roda, em ordem, as chaves ≤ projectVersion que ainda
      // não foram aplicadas. 1.0.0 é a baseline; 1.1.0 normaliza apps antigos
      // (campos faltantes, useShell) no arquivo; 1.2.0 garante a chave `games`;
      // 1.3.0 garante o default da chave `launchKloudOnStart`;
      // 1.4.0 garante os defaults de `gamepad` (null) e `bigPicture` ({ sounds: true });
      // 1.5.0 garante a chave `benchmarkHistory` (lista normalizada, cap 20);
      // 1.6.0 garante a chave `hud` (atalho padrão e visibilidade desligada).
      // 1.7.0 acrescenta as preferências de tamanho do HUD (`width`/`scale`).
      // 1.8.0 garante a chave `remoteAccess` (último IP público consultado).
      // 1.9.0 acrescenta `mode` ao `remoteAccess` (modo remoto do Kloud Games).
      // 1.10.0 existiu para as chaves do OpenOffice, recurso removido.
      // 1.11.0 garante a chave `usageLog` (registro de uso local, ligado, 30 dias).
      // 1.12.0 garante a chave `ramAuto` (otimização automática de RAM desligada).
      // 1.13.0 garante a chave `sections` (tabelas personalizadas da página Ferramentas).
      // 1.14.0 remove as chaves `gamepad`/`bigPicture` (modo Big Picture removido).
      // 1.15.0 garante a chave `whatsNewSeenVersion` (modal de novidades após atualizar).
      // `notifyOnCrash` (07-7.2) entra só pelo default do schema — sem migração.
      migrations: {
        '1.0.0': (): void => {
          // Baseline — nada a fazer; as chaves já têm defaults pelo schema.
        },
        '1.1.0': (s): void => {
          try {
            s.set('apps', normalizeAppConfigs(s.get('apps')))
            s.set('startupImportance', normalizeStartupImportance(s.get('startupImportance')))
          } catch {
            // Arquivo inconsistente — o schema cuida dos defaults na leitura/escrita.
          }
        },
        '1.2.0': (s): void => {
          try {
            s.set('games', normalizeGames(s.get('games')))
          } catch {
            // Arquivo inconsistente — o schema cuida dos defaults na leitura/escrita.
          }
        },
        '1.3.0': (s): void => {
          try {
            s.set('launchKloudOnStart', s.get('launchKloudOnStart', false) === true)
          } catch {
            // Arquivo inconsistente — o schema cuida dos defaults na leitura/escrita.
          }
        },
        '1.4.0': (s): void => {
          try {
            // Garante a chave `gamepad` (null = não configurado). Um valor
            // presente mas inválido volta a null — nunca derruba a leitura.
            s.set('gamepad', normalizeGamepadConfig(s.get('gamepad', null)))
            // Garante a chave `bigPicture` com `{ sounds: true }` como default.
            s.set('bigPicture', normalizeBigPicturePrefs(s.get('bigPicture', { sounds: true })))
          } catch {
            // Arquivo inconsistente — o schema cuida dos defaults na leitura/escrita.
          }
        },
        '1.5.0': (s): void => {
          try {
            // Garante a chave `benchmarkHistory` (lista normalizada, cap 20).
            s.set('benchmarkHistory', normalizeBenchmarkHistory(s.get('benchmarkHistory', [])))
          } catch {
            // Arquivo inconsistente — o schema cuida dos defaults na leitura/escrita.
          }
        },
        '1.6.0': (s): void => {
          try {
            // Garante a chave `hud` (atalho inválido → default; visible boolean).
            s.set('hud', normalizeHudConfig(s.get('hud', defaultHudConfig())))
          } catch {
            // Arquivo inconsistente — o schema cuida dos defaults na leitura/escrita.
          }
        },
        '1.7.0': (s): void => {
          try {
            // Largura (180–560, passo 10) e escala (`compacta|normal|grande`).
            // Atalho/visibilidade existentes são preservados pela normalização.
            s.set('hud', normalizeHudConfig(s.get('hud', defaultHudConfig())))
          } catch {
            // Arquivo inconsistente — o schema cuida dos defaults na leitura/escrita.
          }
        },
        '1.8.0': (s): void => {
          try {
            // Chave nova do acesso remoto (null/`{...}`); não toca no resto.
            s.set(
              'remoteAccess',
              normalizeRemoteAccessPrefs(s.get('remoteAccess', defaultRemoteAccessPrefs()))
            )
          } catch {
            // Arquivo inconsistente — o schema cuida dos defaults na leitura/escrita.
          }
        },
        '1.9.0': (s): void => {
          try {
            // `mode` novo (default false) sem perder o último IP consultado.
            s.set(
              'remoteAccess',
              normalizeRemoteAccessPrefs(s.get('remoteAccess', defaultRemoteAccessPrefs()))
            )
          } catch {
            // Arquivo inconsistente — o schema cuida dos defaults na leitura/escrita.
          }
        },
        '1.10.0': (): void => {
          // No-op: a migração original só normalizava as chaves do OpenOffice,
          // recurso removido do Hub. Mantida para não abrir buraco na cadeia.
        },
        '1.11.0': (s): void => {
          try {
            // Chave nova do registro de uso; valores válidos são preservados.
            s.set('usageLog', normalizeUsageLogPrefs(s.get('usageLog', defaultUsageLogPrefs())))
          } catch {
            // Arquivo inconsistente — o schema cuida dos defaults na leitura/escrita.
          }
        },
        '1.12.0': (s): void => {
          try {
            // Chave nova da otimização automática (desligada, 10 min); o
            // intervalo é normalizado e um `enabled` inválido vira false.
            s.set('ramAuto', normalizeRamAutoPrefs(s.get('ramAuto', defaultRamAutoPrefs())))
          } catch {
            // Arquivo inconsistente — o schema cuida dos defaults na leitura/escrita.
          }
        },
        '1.13.0': (s): void => {
          try {
            // Tabelas personalizadas: descarta ids/nomes inválidos, deduplica
            // e aplica o cap. A lista vazia é o estado normal de quem nunca criou.
            s.set('sections', normalizeAppSections(s.get('sections', [])))
          } catch {
            // Arquivo inconsistente — o schema cuida dos defaults na leitura/escrita.
          }
        },
        '1.14.0': (s): void => {
          try {
            // Modo Big Picture removido: as chaves não existem mais no schema.
            // Apagá-las evita carregar lixo permanente no config.json. O cast
            // é necessário porque o tipo do store só aceita chaves do schema.
            s.delete('gamepad' as never)
            s.delete('bigPicture' as never)
          } catch {
            // Arquivo inconsistente — as chaves ficam inativas no máximo.
          }
        },
        '1.15.0': (s): void => {
          try {
            // Modal de novidades: valor inválido/ausente volta a null (nunca
            // bloqueia a próxima atualização com uma comparação quebrada).
            const value = s.get('whatsNewSeenVersion', null)
            s.set(
              'whatsNewSeenVersion',
              typeof value === 'string' && value.trim() ? value.trim().slice(0, 64) : null
            )
          } catch {
            // Arquivo inconsistente — o schema cuida do default na leitura/escrita.
          }
        },
        '1.16.0': (s): void => {
          try {
            // Instalação sem consentimento explícito nunca começa a transmitir.
            s.set(
              'telemetry',
              normalizeTelemetryPreferences(
                s.get('telemetry', {
                  enabled: false,
                  endpoint: '',
                  apiKey: '',
                  installationId: ''
                })
              )
            )
          } catch {
            // Entrada inválida fica desativada; telemetria nunca é requisito do boot.
            s.set('telemetry', { enabled: false, endpoint: '', apiKey: '', installationId: '' })
          }
        }
      }
    })
  } catch (err) {
    logger.error(
      'store',
      'config.json inválido ou inacessível — modo fallback (localStorage):',
      err
    )
    return null
  }
}

const store = createStore()

/**
 * `true` quando o electron-store foi aberto (config.json legível).
 * IPC de importação usa isto para abortar antes de qualquer escrita
 * quando o app está no modo fallback (localStorage).
 */
export function isStoreAvailable(): boolean {
  return store !== null
}

export interface HubConfigSnapshot {
  apps: StoredAppConfig[] | null
  startupImportance: Record<string, ImportanceLevelName> | null
  sections: AppSection[]
}

/** Lê a config persistida. Retorna null nas chaves ausentes/vazias. */
export function getConfigSnapshot(): HubConfigSnapshot {
  if (!store) return { apps: null, startupImportance: null, sections: [] }
  try {
    const apps = store.get('apps', [])
    const importance = store.get('startupImportance', {})
    return {
      // Lista vazia = nunca migrado/salvo — o renderer deve cair no fallback localStorage.
      apps: apps.length > 0 ? apps : null,
      startupImportance: Object.keys(importance).length > 0 ? importance : null,
      // Tabelas personalizadas nunca têm fallback: vazio é o estado inicial.
      sections: normalizeAppSections(store.get('sections', []))
    }
  } catch (err) {
    logger.error('store', 'Falha ao ler config.json:', err)
    return { apps: null, startupImportance: null, sections: [] }
  }
}

/** Lê as tabelas personalizadas persistidas (sempre normalizadas). */
export function getAppSections(): AppSection[] {
  if (!store) return []
  try {
    return normalizeAppSections(store.get('sections', []))
  } catch (err) {
    logger.error('store', 'Falha ao ler sections:', err)
    return []
  }
}

/** Normaliza e persiste as tabelas personalizadas (valida id, nome e ícone). */
export function setAppSections(input: unknown): { success: boolean; error?: string } {
  const normalized = normalizeAppSections(input)
  if (!store) return { success: false, error: 'Store persistente indisponível' }
  try {
    store.set('sections', normalized)
    logger.info('store', `${normalized.length} tabela(s) personalizada(s) salvas em config.json`)
    return { success: true }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    logger.error('store', 'Falha ao salvar sections:', message)
    return { success: false, error: message }
  }
}

export function setApps(apps: unknown): { success: boolean; error?: string } {
  const normalized = normalizeAppConfigs(apps)
  if (!store) return { success: false, error: 'Store persistente indisponível' }
  try {
    store.set('apps', normalized)
    logger.info('store', `${normalized.length} app(s) salvos em config.json`)
    return { success: true }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    logger.error('store', 'Falha ao salvar apps:', message)
    return { success: false, error: message }
  }
}

export function setStartupImportance(importance: unknown): { success: boolean; error?: string } {
  if (!store) return { success: false, error: 'Store persistente indisponível' }
  try {
    store.set('startupImportance', normalizeStartupImportance(importance))
    return { success: true }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    logger.error('store', 'Falha ao salvar startupImportance:', message)
    return { success: false, error: message }
  }
}

/**
 * Migração via IPC do legado localStorage → electron-store.
 * Só grava chaves enviadas pelo renderer (o que existia no localStorage);
 * chaves ausentes ficam como estão no store.
 */
export function migrateFromLegacy(input: { apps?: unknown; startupImportance?: unknown }): {
  success: boolean
  error?: string
} {
  if (!store) return { success: false, error: 'Store persistente indisponível' }
  try {
    if (input.apps !== undefined) {
      store.set('apps', normalizeAppConfigs(input.apps))
    }
    if (input.startupImportance !== undefined) {
      store.set('startupImportance', normalizeStartupImportance(input.startupImportance))
    }
    logger.info(
      'store',
      `Migração localStorage→electron-store concluída ` +
        `(apps: ${input.apps !== undefined ? 'sim' : 'não'}, ` +
        `importance: ${input.startupImportance !== undefined ? 'sim' : 'não'})`
    )
    return { success: true }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    logger.error('store', 'Migração falhou:', message)
    return { success: false, error: message }
  }
}

/** Lê a lista de jogos persistida (sempre normalizada; [] quando indisponível). */
export function getStoredGames(): StoredGame[] {
  if (!store) return []
  try {
    return normalizeGames(store.get('games', []))
  } catch (err) {
    logger.error('store', 'Falha ao ler games:', err)
    return []
  }
}

/** Normaliza e persiste a lista de jogos. */
export function setStoredGames(games: unknown): { success: boolean; error?: string } {
  const normalized = normalizeGames(games)
  if (!store) return { success: false, error: 'Store persistente indisponível' }
  try {
    store.set('games', normalized)
    return { success: true }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    logger.error('store', 'Falha ao salvar games:', message)
    return { success: false, error: message }
  }
}

/** Lê as coleções de jogos persistidas (sempre normalizadas; [] quando indisponível). */
export function getGameCollections(): string[] {
  if (!store) return []
  try {
    return normalizeGameCollections(store.get('gameCollections', []))
  } catch (err) {
    logger.error('store', 'Falha ao ler gameCollections:', err)
    return []
  }
}

/** Normaliza e persiste a lista de coleções da Biblioteca (cap 30). */
export function setGameCollections(input: unknown): { success: boolean; error?: string } {
  const normalized = normalizeGameCollections(input)
  if (!store) return { success: false, error: 'Store persistente indisponível' }
  try {
    store.set('gameCollections', normalized)
    return { success: true }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    logger.error('store', 'Falha ao salvar gameCollections:', message)
    return { success: false, error: message }
  }
}

/**
 * Versão do pipeline de extração de ícones já aplicada aos arquivos em
 * `game-icons/` (0 = nunca reparado). Ver `games/icons.ts`.
 */
export function getGameIconsVersion(): number {
  if (!store) return 0
  try {
    const value = store.get('gameIconsVersion', 0)
    return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : 0
  } catch (err) {
    logger.error('store', 'Falha ao ler gameIconsVersion:', err)
    return 0
  }
}

/** Persiste a versão do pipeline de ícones já aplicada. */
export function setGameIconsVersion(value: unknown): { success: boolean; error?: string } {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    return { success: false, error: 'Versão de ícones inválida.' }
  }
  if (!store) return { success: false, error: 'Store persistente indisponível' }
  try {
    store.set('gameIconsVersion', value)
    return { success: true }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    logger.error('store', 'Falha ao salvar gameIconsVersion:', message)
    return { success: false, error: message }
  }
}

/** Lê a preferência "iniciar o Kloud Games junto com o Hub" (default false). */
export function getLaunchKloudOnStart(): boolean {
  if (!store) return false
  try {
    return store.get('launchKloudOnStart', false) === true
  } catch (err) {
    logger.error('store', 'Falha ao ler launchKloudOnStart:', err)
    return false
  }
}

/** Persiste a preferência "iniciar o Kloud Games junto com o Hub". */
export function setLaunchKloudOnStart(value: unknown): { success: boolean; error?: string } {
  if (typeof value !== 'boolean') {
    return { success: false, error: 'Valor inválido para a preferência.' }
  }
  if (!store) return { success: false, error: 'Store persistente indisponível' }
  try {
    store.set('launchKloudOnStart', value)
    return { success: true }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    logger.error('store', 'Falha ao salvar launchKloudOnStart:', message)
    return { success: false, error: message }
  }
}

/** Lê a preferência "notificar quando um programa parar inesperadamente" (default true, opt-out). */
export function getNotifyOnCrash(): boolean {
  if (!store) return true
  try {
    const value = store.get('notifyOnCrash', true)
    return typeof value === 'boolean' ? value : true
  } catch (err) {
    logger.error('store', 'Falha ao ler notifyOnCrash:', err)
    return true
  }
}

/** Persiste a preferência "notificar quando um programa parar inesperadamente". */
export function setNotifyOnCrash(value: unknown): { success: boolean; error?: string } {
  if (typeof value !== 'boolean') {
    return { success: false, error: 'Valor inválido para a preferência.' }
  }
  if (!store) return { success: false, error: 'Store persistente indisponível' }
  try {
    store.set('notifyOnCrash', value)
    return { success: true }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    logger.error('store', 'Falha ao salvar notifyOnCrash:', message)
    return { success: false, error: message }
  }
}

/**
 * Preferências do Chat (Go Live). `lastPath` é sempre normalizado na leitura:
 * só o pathname do site, sem query/hash nem fluxos de login/OAuth; `''` quando
 * o valor salvo é inválido/ausente. `adBlock` é ligado por padrão: instalações
 * antigas (sem a chave) e valores corrompidos continuam protegidas. O caminho
 * nunca é logado (pode identificar uma sala privada).
 */
export function getChatPrefs(): ChatPrefs {
  const fallback: ChatPrefs = {
    lastPath: '',
    adBlock: true,
    whatsapp: normalizeWhatsAppPrefs(undefined)
  }
  if (!store) return fallback
  try {
    const raw: unknown = store.get('chatPrefs', fallback)
    const record =
      raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}
    return {
      lastPath: normalizeChatLastPath(record.lastPath),
      adBlock: parseAdBlockToggle(record.adBlock),
      whatsapp: normalizeWhatsAppPrefs(record.whatsapp)
    }
  } catch (err) {
    logger.error('store', 'Falha ao ler chatPrefs:', err)
    return fallback
  }
}

/**
 * Persiste o caminho da última sala do Chat. Sempre normaliza antes de gravar:
 * entrada inválida (host errado, login/OAuth, query/hash) vira `''` — o store
 * nunca guarda um fluxo sensível nem caminho acima de 300 caracteres. As
 * preferências atuais de `adBlock` e `whatsapp` são preservadas.
 */
export function setChatLastPath(raw: unknown): { success: boolean; error?: string } {
  if (!store) return { success: false, error: 'Store persistente indisponível' }
  try {
    const lastPath = normalizeChatLastPath(raw)
    const { adBlock, whatsapp } = getChatPrefs()
    store.set('chatPrefs', { lastPath, adBlock, whatsapp })
    logger.info('chat', lastPath ? 'última sala do Chat salva' : 'última sala do Chat limpa')
    return { success: true }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    logger.error('store', 'Falha ao salvar chatPrefs:', message)
    return { success: false, error: message }
  }
}

/**
 * Persiste o toggle do bloqueador de anúncios do Chat. Só booleano é aceito;
 * o caminho da última sala e as preferências do WhatsApp são preservados. Não
 * persiste URL/domínio nenhum — apenas a preferência ligado/desligado.
 */
export function setChatAdBlock(enabled: unknown): { success: boolean; error?: string } {
  if (typeof enabled !== 'boolean') {
    return { success: false, error: 'Valor inválido para o bloqueador de anúncios.' }
  }
  if (!store) return { success: false, error: 'Store persistente indisponível' }
  try {
    const { lastPath, whatsapp } = getChatPrefs()
    store.set('chatPrefs', { lastPath, adBlock: enabled, whatsapp })
    logger.info('chat', `bloqueador de anúncios ${enabled ? 'ligado' : 'desligado'}`)
    return { success: true }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    logger.error('store', 'Falha ao salvar o bloqueador de anúncios:', message)
    return { success: false, error: message }
  }
}

/**
 * Persiste um patch parcial de `chatPrefs.whatsapp`. Aceita só subconjunto de
 * `enabled`/`sound`/`muted` (todos booleanos) e exige ao menos uma chave; chave
 * desconhecida ou tipo errado rejeita sem gravar. O restante das preferências
 * do Chat é preservado. Nunca guarda título/mensagem/contato.
 */
export function setChatWhatsAppPrefs(patch: unknown): { success: boolean; error?: string } {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    return { success: false, error: 'Preferências do WhatsApp inválidas.' }
  }
  const record = patch as Record<string, unknown>
  const keys = Object.keys(record)
  if (keys.length === 0) {
    return { success: false, error: 'Preferências do WhatsApp inválidas.' }
  }
  const allowed = new Set(['enabled', 'sound', 'muted'])
  for (const key of keys) {
    if (!allowed.has(key) || typeof record[key] !== 'boolean') {
      return { success: false, error: 'Preferências do WhatsApp inválidas.' }
    }
  }
  if (!store) return { success: false, error: 'Store persistente indisponível' }
  try {
    const current = getChatPrefs()
    const whatsapp = normalizeWhatsAppPrefs({ ...current.whatsapp, ...record })
    store.set('chatPrefs', {
      lastPath: current.lastPath,
      adBlock: current.adBlock,
      whatsapp
    })
    logger.info('chat', 'preferências do WhatsApp atualizadas')
    return { success: true }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    logger.error('store', 'Falha ao salvar as preferências do WhatsApp:', message)
    return { success: false, error: message }
  }
}

/**
 * Versão cujas notas de release já foram exibidas no modal "Novidades".
 * `null` quando nunca registrada (primeira execução/instalação antiga) ou
 * quando o store está indisponível.
 */
export function getWhatsNewSeenVersion(): string | null {
  if (!store) return null
  try {
    const value = store.get('whatsNewSeenVersion', null)
    return typeof value === 'string' && value.trim() ? value.trim().slice(0, 64) : null
  } catch (err) {
    logger.error('store', 'Falha ao ler whatsNewSeenVersion:', err)
    return null
  }
}

/** Registra a versão cujas notas de release já foram exibidas. */
export function setWhatsNewSeenVersion(value: unknown): { success: boolean; error?: string } {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > 64) {
    return { success: false, error: 'Versão inválida para as novidades.' }
  }
  if (!store) return { success: false, error: 'Store persistente indisponível' }
  try {
    store.set('whatsNewSeenVersion', value.trim())
    return { success: true }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    logger.error('store', 'Falha ao salvar whatsNewSeenVersion:', message)
    return { success: false, error: message }
  }
}

/**
 * Último resultado da verificação DISM + SFC (chave `saudeWindows`).
 *
 * Lido sempre normalizado: um config.json editado à mão ou de uma versão
 * anterior (chave ausente) devolve `null` em vez de derrubar a leitura.
 */
export function getSaudeWindowsLastResult(): SaudeWindowsLastResult | null {
  if (!store) return null
  try {
    return normalizeSaudeWindowsLastResult(store.get('saudeWindows', null))
  } catch (err) {
    logger.error('store', 'Falha ao ler saudeWindows:', err)
    return null
  }
}

/**
 * Persiste o último resultado da verificação. Só entra um objeto completo e
 * normalizado — o resumo é curto e nunca contém a saída bruta do sistema.
 */
export function setSaudeWindowsLastResult(input: unknown): {
  success: boolean
  error?: string
} {
  const normalized = normalizeSaudeWindowsLastResult(input)
  if (!normalized) return { success: false, error: 'Resultado da verificação inválido.' }
  if (!store) return { success: false, error: 'Store persistente indisponível' }
  try {
    store.set('saudeWindows', normalized)
    return { success: true }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    logger.error('store', 'Falha ao salvar saudeWindows:', message)
    return { success: false, error: message }
  }
}

/**
 * Backup local da configuração de DNS anterior (chave `redeDns`). Sempre
 * normalizado: um config.json editado à mão ou de versão anterior devolve
 * `null` em vez de derrubar a leitura.
 */
export function getRedeDnsBackup(): RedeDnsBackup | null {
  if (!store) return null
  try {
    return normalizeRedeDnsPrefs(store.get('redeDns', defaultRedeDnsPrefs())).backup
  } catch (err) {
    logger.error('store', 'Falha ao ler redeDns:', err)
    return null
  }
}

/**
 * Persiste (ou limpa, com `null`) o backup do DNS anterior. Entrada inválida
 * não grava nada — o chamador recebe o erro e nunca fica sem saber o estado.
 */
export function setRedeDnsBackup(input: unknown): { success: boolean; error?: string } {
  let backup: RedeDnsBackup | null = null
  if (input !== null && input !== undefined) {
    backup = normalizeRedeDnsBackup(input)
    if (!backup) return { success: false, error: 'Backup de DNS inválido.' }
  }
  if (!store) return { success: false, error: 'Store persistente indisponível' }
  try {
    store.set('redeDns', { backup })
    return { success: true }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    logger.error('store', 'Falha ao salvar redeDns:', message)
    return { success: false, error: message }
  }
}

/** Lê as preferências de telemetria; qualquer falha mantém o envio desativado. */
export function getTelemetryPreferences(): TelemetryPreferences {
  const disabled: TelemetryPreferences = {
    enabled: false,
    endpoint: '',
    apiKey: '',
    installationId: ''
  }
  if (!store) return disabled
  try {
    return normalizeTelemetryPreferences(store.get('telemetry', disabled))
  } catch (err) {
    logger.error('telemetry', 'Falha ao ler preferências locais de telemetria:', err)
    return disabled
  }
}

export function setTelemetryPreferences(value: unknown): { success: boolean; error?: string } {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    return { success: false, error: 'Preferências inválidas.' }
  const raw = value as Record<string, unknown>
  const keys = Object.keys(raw)
  if (
    keys.length !== 4 ||
    !['enabled', 'endpoint', 'apiKey', 'installationId'].every((key) => key in raw) ||
    typeof raw.enabled !== 'boolean' ||
    typeof raw.endpoint !== 'string' ||
    typeof raw.apiKey !== 'string' ||
    typeof raw.installationId !== 'string'
  )
    return { success: false, error: 'Preferências inválidas.' }
  const normalized = normalizeTelemetryPreferences(raw)
  if (
    (raw.endpoint && !normalized.endpoint) ||
    (raw.apiKey && !normalized.apiKey) ||
    (raw.installationId && !normalized.installationId) ||
    (raw.enabled && !normalized.enabled)
  ) {
    return { success: false, error: 'Dados de configuração inválidos ou incompletos.' }
  }
  if (!store) return { success: false, error: 'Store persistente indisponível' }
  try {
    store.set('telemetry', normalized)
    return { success: true }
  } catch (err) {
    logger.error('telemetry', 'Falha ao salvar preferências locais de telemetria:', err)
    return { success: false, error: 'Não foi possível salvar as preferências.' }
  }
}

/** Lê as preferências do registro de uso local (default ligado, 30 dias). */
export function getUsageLogPrefs(): UsageLogPrefs {
  if (!store) return defaultUsageLogPrefs()
  try {
    return normalizeUsageLogPrefs(store.get('usageLog', defaultUsageLogPrefs()))
  } catch (err) {
    logger.error('store', 'Falha ao ler usageLog:', err)
    return defaultUsageLogPrefs()
  }
}

/**
 * Persiste as preferências do registro de uso.
 * Exige `{ enabled: boolean, retentionDays: 7|30|90 }` — inválido não grava.
 */
export function setUsageLogPrefs(value: unknown): { success: boolean; error?: string } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return { success: false, error: 'Preferências do registro de uso inválidas.' }
  }
  const raw = value as Record<string, unknown>
  if (typeof raw.enabled !== 'boolean') {
    return {
      success: false,
      error: 'Preferências do registro de uso inválidas: `enabled` deve ser booleano.'
    }
  }
  if (!isUsageRetentionDays(raw.retentionDays)) {
    return { success: false, error: 'Retenção inválida: use 7, 30 ou 90 dias.' }
  }
  if (!store) return { success: false, error: 'Store persistente indisponível' }
  try {
    store.set('usageLog', { enabled: raw.enabled, retentionDays: raw.retentionDays })
    return { success: true }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    logger.error('store', 'Falha ao salvar usageLog:', message)
    return { success: false, error: message }
  }
}

/**
 * Persiste as preferências da otimização automática de RAM.
 * Exige um objeto com `enabled` booleano; o intervalo é sempre normalizado.
 */
export function setRamAutoPrefs(value: unknown): { success: boolean; error?: string } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return { success: false, error: 'Preferências da otimização automática inválidas.' }
  }
  const raw = value as Record<string, unknown>
  if (typeof raw.enabled !== 'boolean') {
    return {
      success: false,
      error: 'Preferências da otimização automática inválidas: `enabled` deve ser booleano.'
    }
  }
  if (!store) return { success: false, error: 'Store persistente indisponível' }
  try {
    store.set('ramAuto', {
      enabled: raw.enabled,
      intervalMinutes: normalizeRamAutoIntervalMinutes(raw.intervalMinutes)
    })
    return { success: true }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    logger.error('store', 'Falha ao salvar ramAuto:', message)
    return { success: false, error: message }
  }
}

/** Lê as preferências da otimização automática (default desligado, 10 min). */
export function getRamAutoPrefs(): RamAutoPrefs {
  if (!store) return defaultRamAutoPrefs()
  try {
    return normalizeRamAutoPrefs(store.get('ramAuto', defaultRamAutoPrefs()))
  } catch (err) {
    logger.error('store', 'Falha ao ler ramAuto:', err)
    return defaultRamAutoPrefs()
  }
}

/**
 * Persiste as preferências da suspensão durante o jogo.
 * Exige um objeto com `enabled` E `notifyOnEnter` booleanos; grava normalizado.
 */
export function setGameSuspensionPrefs(value: unknown): { success: boolean; error?: string } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return { success: false, error: 'Preferências da suspensão inválidas.' }
  }
  const raw = value as Record<string, unknown>
  if (typeof raw.enabled !== 'boolean' || typeof raw.notifyOnEnter !== 'boolean') {
    return {
      success: false,
      error: 'Preferências da suspensão inválidas: use `enabled` e `notifyOnEnter` booleanos.'
    }
  }
  if (!store) return { success: false, error: 'Store persistente indisponível' }
  try {
    store.set(
      'gameSuspension',
      normalizeGameSuspensionPrefs({ enabled: raw.enabled, notifyOnEnter: raw.notifyOnEnter })
    )
    return { success: true }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    logger.error('store', 'Falha ao salvar gameSuspension:', message)
    return { success: false, error: message }
  }
}

/** Lê as preferências da suspensão (default desligado). */
export function getGameSuspensionPrefs(): GameSuspensionPrefs {
  if (!store) return defaultGameSuspensionPrefs()
  try {
    return normalizeGameSuspensionPrefs(store.get('gameSuspension', defaultGameSuspensionPrefs()))
  } catch (err) {
    logger.error('store', 'Falha ao ler gameSuspension:', err)
    return defaultGameSuspensionPrefs()
  }
}

/** Deadline do desligamento programado (epoch ms); null = nenhum/inválido. */
export function getPowerShutdownAt(): number | null {
  if (!store) return null
  try {
    return normalizePowerPrefs(store.get('power', { shutdownAt: null })).shutdownAt
  } catch (err) {
    logger.error('store', 'Falha ao ler power:', err)
    return null
  }
}

/**
 * Persiste (ou limpa, com `null`) a deadline do desligamento programado.
 *
 * Sempre normaliza antes de gravar: entrada inválida grava `null` e devolve
 * `success: false` — assim um estado corrompido nunca fica preso na UI e o
 * chamador sabe que o valor não foi aceito. `null` explícito limpa.
 */
export function setPowerShutdownAt(input: unknown): { success: boolean; error?: string } {
  if (!store) return { success: false, error: 'Store persistente indisponível' }
  const shutdownAt = normalizePowerPrefs({ shutdownAt: input }).shutdownAt
  const valid = input === null || shutdownAt !== null
  try {
    store.set('power', { shutdownAt })
    if (!valid) return { success: false, error: 'Horário de desligamento inválido.' }
    return { success: true }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    logger.error('store', 'Falha ao salvar power:', message)
    return { success: false, error: message }
  }
}

/** Lê o histórico do benchmark (sempre normalizado; [] quando indisponível). */
export function getBenchmarkHistory(): BenchmarkEntry[] {
  if (!store) return []
  try {
    return normalizeBenchmarkHistory(store.get('benchmarkHistory', []))
  } catch (err) {
    logger.error('store', 'Falha ao ler benchmarkHistory:', err)
    return []
  }
}

/**
 * Adiciona uma execução ao histórico (mais recente primeiro, cap 20).
 * Entrada inválida é ignorada sem quebrar — devolve `false` nesse caso.
 */
export function addBenchmarkEntry(input: unknown): boolean {
  const entry = normalizeBenchmarkEntry(input)
  if (!entry) return false
  if (!store) return false
  try {
    const current = getBenchmarkHistory()
    const next = [entry, ...current.filter((item) => item.id !== entry.id)].slice(
      0,
      MAX_BENCHMARK_HISTORY
    )
    store.set('benchmarkHistory', next)
    return true
  } catch (err) {
    logger.error('store', 'Falha ao salvar benchmarkHistory:', err)
    return false
  }
}

/** Apaga o histórico do benchmark (mantém a preferência de comparação vazia). */
export function clearBenchmarkHistory(): boolean {
  if (!store) return false
  try {
    store.set('benchmarkHistory', [])
    logger.info('store', 'histórico do benchmark apagado')
    return true
  } catch (err) {
    logger.error('store', 'Falha ao apagar benchmarkHistory:', err)
    return false
  }
}

/** Lê o histórico de limpezas de RAM (sempre normalizado; [] se indisponível). */
export function getRamCleanupHistory(): RamCleanupEntry[] {
  if (!store) return []
  try {
    return normalizeRamCleanupHistory(store.get('ramCleanupHistory', []))
  } catch (err) {
    logger.error('store', 'Falha ao ler ramCleanupHistory:', err)
    return []
  }
}

/**
 * Persiste o histórico de limpezas já normalizado (cap 5, mais recente
 * primeiro). Entradas inválidas são descartadas sem derrubar o store.
 */
export function setRamCleanupHistory(input: unknown): boolean {
  if (!store) return false
  try {
    store.set('ramCleanupHistory', normalizeRamCleanupHistory(input))
    return true
  } catch (err) {
    logger.error('store', 'Falha ao salvar ramCleanupHistory:', err)
    return false
  }
}

/** Lê o histórico de saúde (sempre normalizado/podado; [] quando indisponível). */
export function getSaudeHistory(now: number = Date.now()): SaudeAmostra[] {
  if (!store) return []
  try {
    return normalizeSaudeHistory(store.get('saudeHistory', []), now)
  } catch (err) {
    logger.error('store', 'Falha ao ler saudeHistory:', err)
    return []
  }
}

/**
 * Insere uma amostra no histórico de saúde (mais recente primeiro, cap 500 e
 * poda de 30 dias aplicados na escrita). Entrada inválida é ignorada → false.
 */
export function appendSaudeHistorySample(input: unknown, now: number = Date.now()): boolean {
  const amostra = normalizeSaudeAmostra(input)
  if (!amostra) return false
  if (!store) return false
  try {
    store.set('saudeHistory', appendSaudeAmostra(getSaudeHistory(now), amostra, now))
    return true
  } catch (err) {
    logger.error('store', 'Falha ao salvar saudeHistory:', err)
    return false
  }
}

/** Apaga o histórico de saúde local (não mexe nas preferências de alerta). */
export function clearSaudeHistory(): boolean {
  if (!store) return false
  try {
    store.set('saudeHistory', [])
    logger.info('store', 'histórico de saúde apagado')
    return true
  } catch (err) {
    logger.error('store', 'Falha ao apagar saudeHistory:', err)
    return false
  }
}

/** Lê as preferências de alerta de saúde (default desligado; sempre normalizadas). */
export function getSaudeAlertas(): SaudeAlertasPrefs {
  if (!store) return defaultSaudeAlertasPrefs()
  try {
    return normalizeSaudeAlertas(store.get('saudeAlertas', defaultSaudeAlertasPrefs()))
  } catch (err) {
    logger.error('store', 'Falha ao ler saudeAlertas:', err)
    return defaultSaudeAlertasPrefs()
  }
}

/**
 * Persiste o estado dos alertas (uso interno do main após a avaliação).
 * Entrada inválida é normalizada para o default; nunca lança.
 */
export function setSaudeAlertasPrefs(input: unknown): boolean {
  if (!store) return false
  try {
    store.set('saudeAlertas', normalizeSaudeAlertas(input))
    return true
  } catch (err) {
    logger.error('store', 'Falha ao salvar saudeAlertas:', err)
    return false
  }
}

/**
 * Liga/desliga as notificações de saúde.
 *
 * Ao LIGAR, cada estado tem `ativo` zerado (preservando `ultimoEnvio`): uma
 * condição já ruim avisa uma vez, mas não duplica no mesmo dia. Desligar mantém
 * o estado para a próxima ativação.
 */
export function setSaudeAlertasHabilitado(value: unknown): {
  success: boolean
  error?: string
} {
  if (typeof value !== 'boolean') {
    return { success: false, error: 'Valor inválido para os alertas de saúde.' }
  }
  if (!store) return { success: false, error: 'Store persistente indisponível' }
  try {
    const current = getSaudeAlertas()
    const estados: SaudeAlertasPrefs['estados'] = {}
    for (const tipo of SAUDE_ALERTA_TIPOS) {
      const estado = current.estados[tipo]
      if (!estado) continue
      const proximo: SaudeAlertaEstado = {
        ativo: value ? false : estado.ativo,
        ultimoEnvio: estado.ultimoEnvio
      }
      estados[tipo] = proximo
    }
    store.set('saudeAlertas', { habilitado: value, estados })
    return { success: true }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    logger.error('store', 'Falha ao salvar saudeAlertas.habilitado:', message)
    return { success: false, error: message }
  }
}

/** Configuração padrão do HUD quando o store não está disponível. */
function defaultHudConfig(): HudConfig {
  return {
    shortcut: HUD_DEFAULT_SHORTCUT,
    visible: false,
    width: HUD_DEFAULT_WIDTH,
    scale: HUD_DEFAULT_SCALE,
    backgroundOpacity: HUD_DEFAULT_BACKGROUND_OPACITY,
    items: { ...HUD_DEFAULT_ITEMS }
  }
}

/** Lê a configuração da sobreposição (sempre normalizada; defaults seguros). */
export function getHudConfig(): HudConfig {
  if (!store) return defaultHudConfig()
  try {
    return normalizeHudConfig(store.get('hud', defaultHudConfig()))
  } catch (err) {
    logger.error('store', 'Falha ao ler hud:', err)
    return defaultHudConfig()
  }
}

/**
 * Persiste o atalho da sobreposição.
 *
 * Diferente de `normalizeHudConfig`, aqui um atalho inválido é ERRO (não cai em
 * default): quem chama pelo IPC precisa saber que nada foi salvo.
 */
export function setHudShortcut(input: unknown): { success: boolean; error?: string } {
  // `null`/'' desativam de propósito; qualquer outro formato inválido é erro
  // (quem chamou precisa saber que nada foi salvo).
  const parsed = parseShortcutInput(input)
  if (!parsed.ok) {
    return { success: false, error: 'Atalho inválido. Use combinações como Ctrl+Alt+K.' }
  }
  const shortcut = parsed.value
  if (!store) return { success: false, error: 'Store persistente indisponível' }
  try {
    const current = getHudConfig()
    store.set('hud', { ...current, shortcut })
    logger.info(
      'store',
      shortcut === null
        ? 'atalho da sobreposição desativado'
        : `atalho da sobreposição salvo: ${shortcut}`
    )
    return { success: true }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    logger.error('store', 'Falha ao salvar hud.shortcut:', message)
    return { success: false, error: message }
  }
}

/** Persiste se a sobreposição deve aparecer (reaberta ao iniciar o Hub). */
export function setHudVisible(value: unknown): { success: boolean; error?: string } {
  if (typeof value !== 'boolean') {
    return { success: false, error: 'Valor inválido para a visibilidade da sobreposição.' }
  }
  if (!store) return { success: false, error: 'Store persistente indisponível' }
  try {
    const current = getHudConfig()
    store.set('hud', { ...current, visible: value })
    return { success: true }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    logger.error('store', 'Falha ao salvar hud.visible:', message)
    return { success: false, error: message }
  }
}

function defaultShortcutPrefs(): ShortcutPrefs {
  return { ...DEFAULT_SHORTCUT_PREFS }
}

/** Lê os atalhos auxiliares (sempre normalizados; defaults seguros). */
export function getShortcutPrefs(): ShortcutPrefs {
  if (!store) return defaultShortcutPrefs()
  try {
    return normalizeShortcutPrefs(store.get('atalhos', defaultShortcutPrefs()))
  } catch (err) {
    logger.error('store', 'Falha ao ler atalhos:', err)
    return defaultShortcutPrefs()
  }
}

/**
 * Persiste o atalho de uma ação auxiliar preservando a chave irmã.
 *
 * `null`/'' desativam de propósito e não são erro; formato inválido é erro e
 * nada é gravado. O atalho do HUD não passa por aqui (fonte única `hud`).
 */
export function setShortcutBinding(
  action: ShortcutPrefKey,
  input: unknown
): { success: boolean; error?: string } {
  const parsed = parseShortcutInput(input)
  if (!parsed.ok) {
    return { success: false, error: 'Atalho inválido. Use combinações como Ctrl+Alt+K.' }
  }
  if (!store) return { success: false, error: 'Store persistente indisponível' }
  try {
    const current = getShortcutPrefs()
    store.set('atalhos', { ...current, [action]: parsed.value })
    logger.info(
      'store',
      parsed.value === null
        ? `atalho ${action} desativado`
        : `atalho ${action} salvo: ${parsed.value}`
    )
    return { success: true }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    logger.error('store', `Falha ao salvar atalho ${action}:`, message)
    return { success: false, error: message }
  }
}

function defaultFocusModeConfig(): FocusModeConfig {
  return { ...DEFAULT_FOCUS_MODE }
}

/** Lê o estado do modo foco (sempre normalizado; default desligado). */
export function getFocusModeConfig(): FocusModeConfig {
  if (!store) return defaultFocusModeConfig()
  try {
    return normalizeFocusModeConfig(store.get('modoFoco', defaultFocusModeConfig()))
  } catch (err) {
    logger.error('store', 'Falha ao ler modoFoco:', err)
    return defaultFocusModeConfig()
  }
}

/** Persiste o modo foco ativo preservando a preferência de auto-saída. */
export function setFocusModeActive(value: unknown): { success: boolean; error?: string } {
  if (typeof value !== 'boolean') {
    return { success: false, error: 'Requisição inválida.' }
  }
  if (!store) return { success: false, error: 'Store persistente indisponível' }
  try {
    const current = getFocusModeConfig()
    store.set('modoFoco', { ...current, ativo: value })
    return { success: true }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    logger.error('store', 'Falha ao salvar modoFoco.ativo:', message)
    return { success: false, error: message }
  }
}

/** Persiste a auto-saída no fim do jogo preservando o estado ativo. */
export function setFocusAutoExit(value: unknown): { success: boolean; error?: string } {
  if (typeof value !== 'boolean') {
    return { success: false, error: 'Requisição inválida.' }
  }
  if (!store) return { success: false, error: 'Store persistente indisponível' }
  try {
    const current = getFocusModeConfig()
    store.set('modoFoco', { ...current, sairNoFimDoJogo: value })
    return { success: true }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    logger.error('store', 'Falha ao salvar modoFoco.sairNoFimDoJogo:', message)
    return { success: false, error: message }
  }
}

/**
 * Persiste largura e/ou escala do HUD. A largura é normalizada (múltiplo de 10
 * entre 180 e 560); tipo errado é ERRO, porque quem chamou pelo IPC precisa
 * saber que nada foi salvo. Atalho/visibilidade atuais nunca são perdidos.
 */
export function setHudSize(input: unknown): {
  success: boolean
  size?: HudSize
  error?: string
} {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { success: false, error: 'Requisição inválida.' }
  }
  const raw = input as Record<string, unknown>
  const hasWidth = raw.width !== undefined
  const hasScale = raw.scale !== undefined
  if (!hasWidth && !hasScale) {
    return { success: false, error: 'Informe a largura e/ou a escala do HUD.' }
  }
  if (hasWidth && (typeof raw.width !== 'number' || !Number.isFinite(raw.width))) {
    return { success: false, error: 'Largura inválida para a sobreposição.' }
  }
  if (hasScale && !isHudScale(raw.scale)) {
    return { success: false, error: 'Escala inválida para a sobreposição.' }
  }
  if (!store) return { success: false, error: 'Store persistente indisponível' }

  const current = getHudConfig()
  const width = hasWidth ? normalizeHudWidth(raw.width) : current.width
  const scale: HudScale = hasScale ? normalizeHudScale(raw.scale) : current.scale
  try {
    store.set('hud', { ...current, width, scale })
    logger.info('store', `tamanho da sobreposição salvo: ${width}px · ${scale}`)
    return { success: true, size: { width, scale } }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    logger.error('store', 'Falha ao salvar hud.width/scale:', message)
    return { success: false, error: message }
  }
}

/**
 * Persiste a opacidade do fundo do HUD (0–100, passo de 5).
 *
 * Tipo errado é ERRO (nada é gravado): quem chamou pelo IPC precisa saber que
 * a alteração não entrou. Número válido é normalizado; os demais campos
 * (atalho/visibilidade/largura/escala/itens) são preservados.
 */
export function setHudBackground(input: unknown): {
  success: boolean
  opacity?: number
  error?: string
} {
  if (typeof input !== 'number' || !Number.isFinite(input)) {
    return { success: false, error: 'Opacidade do fundo inválida. Use um valor de 0 a 100.' }
  }
  if (!store) return { success: false, error: 'Store persistente indisponível' }

  const opacity = normalizeHudBackgroundOpacity(input)
  try {
    const current = getHudConfig()
    store.set('hud', { ...current, backgroundOpacity: opacity })
    logger.info('store', `opacidade do fundo da sobreposição salva: ${opacity}%`)
    return { success: true, opacity }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    logger.error('store', 'Falha ao salvar hud.backgroundOpacity:', message)
    return { success: false, error: message }
  }
}

/**
 * Persiste a visibilidade de um ou mais itens do HUD.
 *
 * Patch parcial mesclado sobre o que já está salvo. Chave desconhecida, valor
 * não-booleano ou payload vazio são ERRO (nada é gravado): quem chamou pelo IPC
 * precisa saber que a alteração não entrou. Atalho/visibilidade/largura/escala
 * nunca são perdidos.
 */
export function setHudItems(input: unknown): {
  success: boolean
  items?: HudItemVisibility
  error?: string
} {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { success: false, error: 'Requisição inválida.' }
  }
  const raw = input as Record<string, unknown>
  const entries = Object.entries(raw)
  if (entries.length === 0) {
    return { success: false, error: 'Informe ao menos um item.' }
  }
  for (const [key, value] of entries) {
    if (!isHudItemId(key)) {
      return { success: false, error: `Item desconhecido: ${key}` }
    }
    if (typeof value !== 'boolean') {
      return { success: false, error: `Valor inválido para o item ${key}.` }
    }
  }
  if (!store) return { success: false, error: 'Store persistente indisponível' }

  const current = getHudConfig()
  const items: HudItemVisibility = { ...current.items }
  for (const [key, value] of entries) {
    items[key as HudItemId] = value as boolean
  }
  try {
    store.set('hud', { ...current, items })
    logger.info(
      'store',
      `itens da sobreposição salvos: ${entries.map(([key, value]) => `${key}=${value}`).join(', ')}`
    )
    return { success: true, items }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    logger.error('store', 'Falha ao salvar hud.items:', message)
    return { success: false, error: message }
  }
}

/**
 * Lê as preferências do Big Picture (chave `bigPicture`).
 *
 * O default vem do schema e o conteúdo é sempre normalizado — um config.json
 * editado à mão ou no formato antigo (`{ sounds }`) nunca derruba a leitura.
 * Store indisponível/leitura quebrada → defaults.
 */
export function getBigPicturePrefs(): BigPictureConfig {
  if (!store) return { ...BIG_PICTURE_DEFAULT_PREFS }
  try {
    return normalizeBigPictureConfig(store.get('bigPicture', BIG_PICTURE_DEFAULT_PREFS))
  } catch (err) {
    logger.error('store', 'Falha ao ler bigPicture:', err)
    return { ...BIG_PICTURE_DEFAULT_PREFS }
  }
}

/**
 * Normaliza e persiste as preferências do Big Picture.
 *
 * O renderer não é confiável: monitor/botão/sons inválidos são corrigidos pelo
 * normalizador ANTES de gravar. Objeto parcial é PATCH (a task 06 altera um
 * campo por vez): mescla sobre o que já está salvo para não apagar os demais.
 * Entrada não-objeto mantém o comportamento antigo (normaliza para defaults).
 * Em falha, devolve as preferências atuais para a UI não ficar dessincronizada.
 */
export function setBigPicturePrefs(input: unknown): BigPicturePrefsResult {
  const normalized =
    input && typeof input === 'object' && !Array.isArray(input)
      ? normalizeBigPictureConfig({
          ...getBigPicturePrefs(),
          ...(input as Record<string, unknown>)
        })
      : normalizeBigPictureConfig(input)
  if (!store) {
    return {
      success: false,
      prefs: getBigPicturePrefs(),
      error: 'Store persistente indisponível'
    }
  }
  try {
    store.set('bigPicture', normalized)
    logger.info('store', 'preferências do Big Picture salvas')
    return { success: true, prefs: normalized }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    logger.error('store', 'Falha ao salvar bigPicture:', message)
    return { success: false, prefs: getBigPicturePrefs(), error: message }
  }
}

/**
 * Intervalo do polling do monitor de hardware (chave `hwmonIntervalMs`).
 *
 * Sempre normalizado: o arquivo pode ter sido editado à mão ou vir de uma
 * versão antiga sem a chave — nesses casos o monitor usa o default em vez de
 * falhar. O valor é o MESMO para a aba Monitor e o HUD (timer único).
 */
export function getHwmonIntervalMs(): number {
  if (!store) return HWMON_INTERVAL_DEFAULT_MS
  try {
    return normalizeHwmonIntervalMs(store.get('hwmonIntervalMs', HWMON_INTERVAL_DEFAULT_MS))
  } catch (err) {
    logger.error('store', 'Falha ao ler hwmonIntervalMs:', err)
    return HWMON_INTERVAL_DEFAULT_MS
  }
}

/**
 * Persiste o intervalo do polling do monitor.
 *
 * Tipo errado é ERRO (não cai em default silencioso): quem chama pelo IPC
 * precisa saber que nada foi salvo. Um número fora da faixa é normalizado
 * (clamp + passo) e é esse valor que volta para o renderer.
 */
export function setHwmonIntervalMs(input: unknown): {
  success: boolean
  intervalMs?: number
  error?: string
} {
  if (typeof input !== 'number' || !Number.isFinite(input)) {
    return { success: false, error: 'Intervalo inválido para o monitor de hardware.' }
  }
  if (!store) return { success: false, error: 'Store persistente indisponível' }
  const intervalMs = normalizeHwmonIntervalMs(input)
  try {
    store.set('hwmonIntervalMs', intervalMs)
    logger.info('store', `intervalo do monitor salvo: ${intervalMs} ms`)
    return { success: true, intervalMs }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    logger.error('store', 'Falha ao salvar hwmonIntervalMs:', message)
    return { success: false, error: message }
  }
}

/**
 * Último IP público consultado (chave `remoteAccess`). Defaults seguros:
 * nunca consulta nada ao abrir — só devolve o que foi salvo por clique.
 */
export function getRemoteAccessPrefs(): RemoteAccessPrefs {
  if (!store) return defaultRemoteAccessPrefs()
  try {
    return normalizeRemoteAccessPrefs(store.get('remoteAccess', defaultRemoteAccessPrefs()))
  } catch (err) {
    logger.error('store', 'Falha ao ler remoteAccess:', err)
    return defaultRemoteAccessPrefs()
  }
}

/** Persiste o resultado da consulta explícita de IP público. */
export function setRemotePublicIp(
  ip: unknown,
  checkedAt: unknown
): { success: boolean; error?: string } {
  const address = normalizePublicIp(ip)
  if (!address) return { success: false, error: 'IP público inválido.' }
  const at =
    typeof checkedAt === 'string' && checkedAt.trim() && checkedAt.length <= 40
      ? checkedAt.trim()
      : new Date().toISOString()
  if (!store) return { success: false, error: 'Store persistente indisponível' }
  try {
    const current = getRemoteAccessPrefs()
    store.set('remoteAccess', { ...current, lastPublicIp: address, lastPublicIpCheckedAt: at })
    return { success: true }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    logger.error('store', 'Falha ao salvar remoteAccess:', message)
    return { success: false, error: message }
  }
}

/** "Modo remoto" persistido (default false). */
export function getRemoteMode(): boolean {
  return getRemoteAccessPrefs().mode
}

/** Persiste o "Modo remoto" sem mexer no último IP público consultado. */
export function setRemoteMode(value: unknown): { success: boolean; error?: string } {
  if (typeof value !== 'boolean') {
    return { success: false, error: 'Valor inválido para o modo remoto.' }
  }
  if (!store) return { success: false, error: 'Store persistente indisponível' }
  try {
    const current = getRemoteAccessPrefs()
    store.set('remoteAccess', { ...current, mode: value })
    logger.info('store', `modo remoto ${value ? 'ativado' : 'desativado'}`)
    return { success: true }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    logger.error('store', 'Falha ao salvar modo remoto:', message)
    return { success: false, error: message }
  }
}

/** Lê o Organizador sempre normalizado, inclusive após edição manual do config. */
export function getOrganizador(): OrganizerState {
  const fallback = defaultOrganizerState()
  if (!store) return fallback
  try {
    const raw: unknown = store.get('organizador', fallback)
    return normalizeOrganizerState(raw)
  } catch (err) {
    logger.error('store', 'Falha ao ler organizador:', err)
    return fallback
  }
}

/** Normaliza e persiste o snapshot completo, aplicando caps e poda na escrita. */
export function setOrganizador(input: unknown): { success: boolean; error?: string } {
  const normalized = normalizeOrganizerState(input)
  if (!store) return { success: false, error: 'Store persistente indisponível' }
  try {
    store.set('organizador', normalized)
    return { success: true }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    logger.error('store', 'Falha ao salvar organizador:', message)
    return { success: false, error: message }
  }
}

/** Registra os canais IPC da configuração persistente. */
export function registerConfigIpc(): void {
  ipcMain.handle('config:get', () => getConfigSnapshot())

  ipcMain.handle('config:setApps', (_event, apps: unknown) => setApps(apps))

  ipcMain.handle('config:setSections', (_event, sections: unknown) => setAppSections(sections))

  ipcMain.handle('config:setStartupImportance', (_event, importance: unknown) =>
    setStartupImportance(importance)
  )

  ipcMain.handle(
    'config:migrate',
    (_event, payload: { apps?: unknown; startupImportance?: unknown }) =>
      migrateFromLegacy(payload ?? {})
  )
}

/**
 * Registra os canais IPC das preferências do Hub (tela de Configurações).
 * IPC próprio e mínimo, para não acoplar com a config de apps.
 */
export function registerPrefsIpc(): void {
  ipcMain.handle('prefs:get', () => getLaunchKloudOnStart())

  ipcMain.handle('prefs:set', (_event, value: unknown) => setLaunchKloudOnStart(value))

  ipcMain.handle('prefs:get-notify', () => getNotifyOnCrash())

  ipcMain.handle('prefs:set-notify', (_event, value: unknown) => setNotifyOnCrash(value))

  ipcMain.handle('prefs:get-usage-log', () => getUsageLogPrefs())

  ipcMain.handle('prefs:set-usage-log', (_event, value: unknown) => setUsageLogPrefs(value))
}
