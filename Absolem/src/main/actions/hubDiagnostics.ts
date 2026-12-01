import { join, win32 } from 'path'
import type { ProcessInfo } from './processes'

/**
 * Diagnóstico somente leitura do Kolnd Hub (task 06).
 *
 * Os dados do Hub ficam em `%APPDATA%\kolnd-hub`: `config.json`,
 * `logs\kolnd-hub.log` e `first-run-complete.flag`. Este módulo é puro: `fs` e
 * a listagem de processos são injetados, então os testes nunca tocam no disco
 * nem executam `tasklist`. O caminho pessoal completo nunca vai para a
 * resposta: o modelo recebe apenas o rótulo `%APPDATA%\kolnd-hub`.
 */

export const HUB_DATA_DIR_NAME = 'kolnd-hub'
export const HUB_CONFIG_FILE = 'config.json'
export const HUB_LOG_FILE = 'kolnd-hub.log'
export const HUB_FIRST_RUN_FLAG = 'first-run-complete.flag'

export const HUB_DATA_PATH_LABEL = '%APPDATA%\\kolnd-hub'
export const HUB_LOG_PATH_LABEL = '%APPDATA%\\kolnd-hub\\logs\\kolnd-hub.log'
export const HUB_CONFIG_PATH_LABEL = '%APPDATA%\\kolnd-hub\\config.json'

export const HUB_LOG_MAX_BYTES = 64 * 1024
export const HUB_LOG_DEFAULT_LINES = 50
export const HUB_LOG_MAX_LINES = 200

export interface HubPaths {
  dataDir: string
  logsDir: string
  logPath: string
  configPath: string
  firstRunFlagPath: string
}

/** Caminhos do Hub derivados de `app.getPath('appData')`. */
export function hubPaths(appDataDir: string): HubPaths {
  const dataDir = join(appDataDir, HUB_DATA_DIR_NAME)
  const logsDir = join(dataDir, 'logs')
  return {
    dataDir,
    logsDir,
    logPath: join(logsDir, HUB_LOG_FILE),
    configPath: join(dataDir, HUB_CONFIG_FILE),
    firstRunFlagPath: join(dataDir, HUB_FIRST_RUN_FLAG)
  }
}

export type HubFileKind = 'log' | 'config'

/** Allowlist explícita: só o log e o config do Hub podem ser lidos. */
export function resolveAllowedHubFile(paths: HubPaths, kind: HubFileKind): string {
  return kind === 'log' ? paths.logPath : paths.configPath
}

function normalizeForCompare(path: string): string {
  return win32
    .normalize(path.trim())
    .replace(/[\\/]+$/, '')
    .toLowerCase()
}

/**
 * Recusa qualquer caminho fora da allowlist. Ferramenta nenhuma aceita caminho
 * arbitrário; a guarda existe para que a regra fique provada em teste.
 */
export function assertAllowedHubFile(paths: HubPaths, requested: string): string {
  const normalized = normalizeForCompare(requested)
  const allowed = [paths.logPath, paths.configPath]
  const match = allowed.find((path) => normalizeForCompare(path) === normalized)
  if (!match) {
    throw new Error('Caminho fora da allowlist do Hub.')
  }
  return match
}

export interface HubStatusFs {
  exists: (path: string) => Promise<boolean>
}

export interface HubStatusDeps {
  hubVersion: string
  paths: HubPaths
  fs: HubStatusFs
  listProcesses: () => Promise<ProcessInfo[]>
}

export interface HubStatusRunning {
  absolem: boolean
  kloudGames: boolean
}

export interface HubProcessCounts {
  absolem: number
  kloudGames: number
}

export interface HubStatus {
  version: string
  dataPath: string
  firstRunComplete: boolean
  running: HubStatusRunning
  processCounts: HubProcessCounts
}

const ABSOLEM_PROCESS = /^absolem(?:\.exe)?$/i
const KLOUD_GAMES_PROCESS = /^kloud[-_ ]?games(?:\.exe)?$/i

function countProcesses(processes: ProcessInfo[], pattern: RegExp): number {
  return processes.filter((process) => pattern.test(process.name.trim())).length
}

/** Versão, marcador da primeira execução e processos vivos — sem efeito. */
export async function getHubStatus(deps: HubStatusDeps): Promise<HubStatus> {
  const [firstRunComplete, processes] = await Promise.all([
    deps.fs.exists(deps.paths.firstRunFlagPath),
    deps.listProcesses()
  ])
  const absolem = countProcesses(processes, ABSOLEM_PROCESS)
  const kloudGames = countProcesses(processes, KLOUD_GAMES_PROCESS)
  return {
    version: deps.hubVersion,
    dataPath: HUB_DATA_PATH_LABEL,
    firstRunComplete,
    running: { absolem: absolem > 0, kloudGames: kloudGames > 0 },
    processCounts: { absolem, kloudGames }
  }
}

export interface HubLogFs {
  exists: (path: string) => Promise<boolean>
  stat: (path: string) => Promise<{ size: number }>
  /** Lê no máximo `maxBytes` do fim do arquivo; produção usa `open` + `read`. */
  readTail: (path: string, maxBytes: number) => Promise<Buffer>
}

export interface HubLogDeps {
  fs: HubLogFs
  /** Em produção: `redactForLevel('info', line)`. */
  redact: (line: string) => string
}

export interface HubLogInput {
  /** Padrão 50, máximo 200. */
  lines?: number
  /** Só para provar a allowlist em teste; a ferramenta nunca expõe caminho. */
  path?: string
}

export interface HubLogResult {
  path: string
  lines: string[]
  count: number
  truncated: boolean
  maxLines: number
  maxBytes: number
}

function normalizeLineCount(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return HUB_LOG_DEFAULT_LINES
  return Math.min(HUB_LOG_MAX_LINES, Math.max(1, Math.trunc(value)))
}

/**
 * Últimas N linhas do log do Hub. Lê no máximo 64 KB do fim, descarta a
 * primeira linha possivelmente cortada e redige cada linha antes de devolver.
 * O caminho completo nunca aparece: só o rótulo `%APPDATA%\kolnd-hub`.
 */
export async function readHubLogTail(
  deps: HubLogDeps,
  paths: HubPaths,
  input: HubLogInput = {}
): Promise<HubLogResult> {
  const target = assertAllowedHubFile(paths, input.path ?? paths.logPath)
  if (!(await deps.fs.exists(target))) {
    throw new Error('O log do Hub ainda não existe.')
  }

  const stats = await deps.fs.stat(target)
  const bytesTruncated = stats.size > HUB_LOG_MAX_BYTES
  const buffer = await deps.fs.readTail(target, HUB_LOG_MAX_BYTES)
  let text = buffer.toString('utf8')
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1)
  if (bytesTruncated) {
    // O corte pode começar no meio de uma linha (ou de um caractere UTF-8):
    // descarta até o primeiro \n para não devolver lixo.
    const firstBreak = text.indexOf('\n')
    text = firstBreak >= 0 ? text.slice(firstBreak + 1) : text
  }

  const allLines = text.split(/\r?\n/)
  while (allLines.length > 0 && allLines[allLines.length - 1] === '') allLines.pop()

  const maxLines = normalizeLineCount(input.lines)
  const tail = allLines.slice(-maxLines)
  return {
    path: HUB_LOG_PATH_LABEL,
    lines: tail.map((line) => deps.redact(line)),
    count: tail.length,
    truncated: bytesTruncated || allLines.length > maxLines,
    maxLines,
    maxBytes: HUB_LOG_MAX_BYTES
  }
}

export interface HubConfigFs {
  exists: (path: string) => Promise<boolean>
  readText: (path: string) => Promise<string>
}

export interface HubConfigDeps {
  fs: HubConfigFs
}

export interface HubConfigInput {
  /** Só para provar a allowlist em teste; a ferramenta nunca expõe caminho. */
  path?: string
}

export interface HubAppSummary {
  id: string
  name: string
}

export interface HubSectionSummary {
  id?: string
  title: string
}

export interface HubUsageLogPreferences {
  enabled: boolean
  retentionDays?: number
}

export interface HubRamAutoPreferences {
  enabled: boolean
  intervalMinutes?: number
}

export interface HubConfigPreferences {
  launchKloudOnStart?: boolean
  notifyOnCrash?: boolean
  usageLog?: HubUsageLogPreferences
  ramAuto?: HubRamAutoPreferences
  bigPicture?: { sounds: boolean }
  hud?: { visible: boolean }
  remoteAccess?: { mode: boolean }
}

/**
 * Resumo do `config.json` do Hub com whitelist explícita. Nunca devolve o JSON
 * cru, comandos, diretórios, ícones, tokens ou qualquer caminho absoluto.
 */
export interface HubConfigSummary {
  path: string
  schemaVersion?: string
  appCount: number
  apps: HubAppSummary[]
  gameCount: number
  collectionCount: number
  benchmarkCount: number
  sections: HubSectionSummary[]
  preferences: HubConfigPreferences
  gameIconsVersion?: number
  hwmonIntervalMs?: number
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function arrayOf(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

const WINDOWS_ABSOLUTE_PATH = /^[A-Za-z]:[\\/]|^\\\\/

function stripControlCharacters(value: string): string {
  let clean = ''
  for (const char of value.slice(0, 300)) {
    const code = char.charCodeAt(0)
    clean += code < 0x20 || code === 0x7f ? ' ' : char
  }
  return clean
}

/** Texto curto e sem controle; descarta valores que pareçam caminho absoluto. */
function safeLabel(value: unknown, maxLength = 120): string | undefined {
  if (typeof value !== 'string') return undefined
  const clean = stripControlCharacters(value).replace(/\s+/g, ' ').trim()
  if (!clean || WINDOWS_ABSOLUTE_PATH.test(clean)) return undefined
  return clean.slice(0, maxLength)
}

function safeVersion(value: unknown): string | undefined {
  const text = safeLabel(value, 32)
  return text && /^\d+(?:\.\d+){0,3}(?:[-+][0-9A-Za-z.-]+)?$/.test(text) ? text : undefined
}

function safeBoolean(value: unknown): boolean | undefined {
  return typeof value === 'boolean' ? value : undefined
}

function safeInteger(value: unknown, min: number, max: number): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined
  const parsed = Math.trunc(value)
  return parsed >= min && parsed <= max ? parsed : undefined
}

function summarizeApps(value: unknown): HubAppSummary[] {
  const apps: HubAppSummary[] = []
  for (const item of arrayOf(value).slice(0, 100)) {
    if (!isRecord(item)) continue
    const name = safeLabel(item.name)
    if (!name) continue
    apps.push({ id: safeLabel(item.id, 64) ?? '', name })
  }
  return apps
}

function summarizeSections(value: unknown): HubSectionSummary[] {
  const sections: HubSectionSummary[] = []
  for (const item of arrayOf(value).slice(0, 100)) {
    if (!isRecord(item)) continue
    const title = safeLabel(item.title)
    if (!title) continue
    const id = safeLabel(item.id, 64)
    sections.push(id ? { id, title } : { title })
  }
  return sections
}

function summarizePreferences(root: Record<string, unknown>): HubConfigPreferences {
  const preferences: HubConfigPreferences = {}

  const launchKloudOnStart = safeBoolean(root.launchKloudOnStart)
  if (launchKloudOnStart !== undefined) preferences.launchKloudOnStart = launchKloudOnStart

  const notifyOnCrash = safeBoolean(root.notifyOnCrash)
  if (notifyOnCrash !== undefined) preferences.notifyOnCrash = notifyOnCrash

  if (isRecord(root.usageLog)) {
    const enabled = safeBoolean(root.usageLog.enabled)
    if (enabled !== undefined) {
      const retentionDays = safeInteger(root.usageLog.retentionDays, 1, 3_650)
      preferences.usageLog = {
        enabled,
        ...(retentionDays !== undefined ? { retentionDays } : {})
      }
    }
  }

  if (isRecord(root.ramAuto)) {
    const enabled = safeBoolean(root.ramAuto.enabled)
    if (enabled !== undefined) {
      const intervalMinutes = safeInteger(root.ramAuto.intervalMinutes, 1, 10_080)
      preferences.ramAuto = {
        enabled,
        ...(intervalMinutes !== undefined ? { intervalMinutes } : {})
      }
    }
  }

  if (isRecord(root.bigPicture)) {
    const sounds = safeBoolean(root.bigPicture.sounds)
    if (sounds !== undefined) preferences.bigPicture = { sounds }
  }

  if (isRecord(root.hud)) {
    const visible = safeBoolean(root.hud.visible)
    if (visible !== undefined) preferences.hud = { visible }
  }

  if (isRecord(root.remoteAccess)) {
    const mode = safeBoolean(root.remoteAccess.mode)
    if (mode !== undefined) preferences.remoteAccess = { mode }
  }

  return preferences
}

/** Extrai só os campos seguros conhecidos de um objeto de config já parseado. */
export function summarizeHubConfig(root: Record<string, unknown>): HubConfigSummary {
  const apps = summarizeApps(root.apps)
  const games = arrayOf(root.games)
  const collections = arrayOf(root.gameCollections)
  const benchmarks = arrayOf(root.benchmarkHistory)
  const internal = isRecord(root.__internal__) ? root.__internal__ : null
  const migrations = internal && isRecord(internal.migrations) ? internal.migrations : null

  const summary: HubConfigSummary = {
    path: HUB_CONFIG_PATH_LABEL,
    appCount: apps.length,
    apps,
    gameCount: games.length,
    collectionCount: collections.length,
    benchmarkCount: benchmarks.length,
    sections: summarizeSections(root.sections),
    preferences: summarizePreferences(root)
  }

  const schemaVersion = migrations ? safeVersion(migrations.version) : undefined
  if (schemaVersion) summary.schemaVersion = schemaVersion

  const gameIconsVersion = safeInteger(root.gameIconsVersion, 0, 1_000_000)
  if (gameIconsVersion !== undefined) summary.gameIconsVersion = gameIconsVersion

  const hwmonIntervalMs = safeInteger(root.hwmonIntervalMs, 100, 60_000)
  if (hwmonIntervalMs !== undefined) summary.hwmonIntervalMs = hwmonIntervalMs

  return summary
}

/** Lê o config do Hub e devolve apenas o resumo whitelisted. */
export async function readHubConfigSummary(
  deps: HubConfigDeps,
  paths: HubPaths,
  input: HubConfigInput = {}
): Promise<HubConfigSummary> {
  const target = assertAllowedHubFile(paths, input.path ?? paths.configPath)
  if (!(await deps.fs.exists(target))) {
    throw new Error('O config.json do Hub ainda não existe.')
  }

  const raw = await deps.fs.readText(target)
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new Error('O config.json do Hub não é um JSON válido.')
  }
  if (!isRecord(parsed)) {
    throw new Error('O config.json do Hub não tem um objeto raiz.')
  }
  return summarizeHubConfig(parsed)
}
