import { execFile } from 'child_process'
import { join } from 'path'
import { shell } from 'electron'
import { logger } from './logger'
import { readDisplayInfo } from './displaySettings'
import { collectHwSnapshot } from './hwmon'
import { getSaudeDiscos } from './saude-discos'
import { getStoredGames } from './store'
import {
  buildMonitorItems,
  buildVrrItem,
  evaluateDiskFree,
  evaluateDriverAge,
  evaluateGameMode,
  evaluateHags,
  evaluatePowerScheme,
  evaluateReboot,
  gameDriveFromExePath,
  parsePowerSchemeGuid,
  parseRegDword,
  PRE_JOGO_CACHE_TTL_MS,
  PRE_JOGO_GAME_MODE_KEY,
  PRE_JOGO_GAME_MODE_VALUE,
  PRE_JOGO_HAGS_KEY,
  PRE_JOGO_HAGS_VALUE,
  PRE_JOGO_REBOOT_PENDING_RENAMES_KEY,
  PRE_JOGO_REBOOT_PENDING_RENAMES_VALUE,
  PRE_JOGO_REBOOT_SERVICING_KEY,
  PRE_JOGO_REBOOT_WINDOWS_UPDATE_KEY,
  type PreJogoCheckParams,
  type PreJogoGameRef,
  type PreJogoItem,
  type PreJogoRebootSources,
  type PreJogoSettingsKey,
  type PreJogoSnapshot
} from '../shared/pre-jogo'

/**
 * Probes read-only do checklist pré-jogo.
 *
 * Nada aqui altera o sistema: `powercfg`/`reg` só consultam, o display usa o
 * mesmo script de leitura de `display:get`, o driver vem do snapshot de hwmon e
 * o disco vem da leitura básica de saúde de discos (sem UAC). Cache de 30 s em
 * memória, sem electron-store e sem migração. Nenhum log carrega caminho do
 * jogo, nome do PC/usuário ou qualquer identificador pessoal.
 */

const EXEC_TIMEOUT_MS = 4_000
const EXEC_MAX_BUFFER = 64 * 1024

interface ExecSuccess {
  ok: true
  stdout: string
}

interface ExecFailure {
  ok: false
  /** Código de saída; 1 costuma significar "chave/valor ausente" no reg.exe. */
  code: number | null
}

type ExecResult = ExecSuccess | ExecFailure

/**
 * Caminho absoluto de um binário do sistema. O PATH pode estar adulterado por
 * um processo do usuário; `%SystemRoot%\System32` é fixo (fallback `C:\Windows`).
 */
function system32Binary(fileName: string): string {
  const root = process.env.SystemRoot?.trim()
  const base = root && /^[A-Za-z]:[\\/]/.test(root) ? root : 'C:\\Windows'
  return join(base, 'System32', fileName)
}

/** `execFile` assíncrono com timeout — nunca bloqueia o main. */
function runExec(file: string, args: string[]): Promise<ExecResult> {
  return new Promise((resolve) => {
    execFile(
      file,
      args,
      {
        windowsHide: true,
        timeout: EXEC_TIMEOUT_MS,
        maxBuffer: EXEC_MAX_BUFFER,
        encoding: 'utf8'
      },
      (error, stdout) => {
        if (error) {
          resolve({ ok: false, code: typeof error.code === 'number' ? error.code : null })
          return
        }
        resolve({ ok: true, stdout: typeof stdout === 'string' ? stdout : '' })
      }
    )
  })
}

async function readPowerSchemeGuid(): Promise<string | null> {
  const result = await runExec(system32Binary('powercfg.exe'), ['/getactivescheme'])
  return result.ok ? parsePowerSchemeGuid(result.stdout) : null
}

async function readRegDword(key: string, valueName: string): Promise<number | null> {
  const result = await runExec(system32Binary('reg.exe'), ['query', key, '/v', valueName])
  if (!result.ok) return null
  return parseRegDword(result.stdout, valueName)
}

/** Existência de uma chave: exit 1 = ausente; outro erro = leitura desconhecida. */
async function readKeyPending(key: string): Promise<boolean | null> {
  const result = await runExec(system32Binary('reg.exe'), ['query', key])
  if (result.ok) return true
  return result.code === 1 ? false : null
}

/**
 * `PendingFileRenameOperations` é REG_MULTI_SZ. A chave existe sempre, então o
 * que importa é o valor estar presente e com dados. O nome precisa casar
 * inteiro: `PendingFileRenameOperationsBackup` não pode responder pelo valor
 * real, por isso linhas que não casam continuam a busca.
 */
export function regValueHasData(stdout: string, valueName: string): boolean {
  if (typeof stdout !== 'string' || !valueName) return false
  const wanted = valueName.toLowerCase()
  for (const line of stdout.split(/\r?\n/)) {
    const match = /^\s*(\S+)\s+(REG_[A-Z0-9_]+)(?:\s+(.*))?$/i.exec(line)
    if (!match || match[1].toLowerCase() !== wanted) continue
    if (!/^REG_(?:MULTI_SZ|SZ|EXPAND_SZ)$/i.test(match[2])) return false
    return (match[3] ?? '').trim().length > 0
  }
  return false
}

async function readPendingRenames(): Promise<boolean | null> {
  const result = await runExec(system32Binary('reg.exe'), [
    'query',
    PRE_JOGO_REBOOT_PENDING_RENAMES_KEY,
    '/v',
    PRE_JOGO_REBOOT_PENDING_RENAMES_VALUE
  ])
  if (!result.ok) return result.code === 1 ? false : null
  return regValueHasData(result.stdout, PRE_JOGO_REBOOT_PENDING_RENAMES_VALUE)
}

async function readRebootPending(): Promise<PreJogoRebootSources> {
  const [windowsUpdate, servicing, pendingRenames] = await Promise.all([
    readKeyPending(PRE_JOGO_REBOOT_WINDOWS_UPDATE_KEY),
    readKeyPending(PRE_JOGO_REBOOT_SERVICING_KEY),
    readPendingRenames()
  ])
  return { windowsUpdate, servicing, pendingRenames }
}

async function readDriverItem(): Promise<PreJogoItem> {
  const snapshot = await collectHwSnapshot()
  const item = evaluateDriverAge(snapshot.gpu.driverDate, Date.now())
  const model = snapshot.gpu.model?.trim()
  return model ? { ...item, titulo: `Driver de vídeo — ${model}` } : item
}

interface GameDiskResult {
  game?: PreJogoGameRef
  item: PreJogoItem
}

/**
 * Deriva a letra do disco do `exePath` (nunca aceita caminho do renderer) e
 * cruza com os volumes da leitura básica. Volume/jogo ausente vira
 * `desconhecido`, sem abrir caminho nem pedir UAC.
 */
async function readGameDisk(gameId?: string): Promise<GameDiskResult> {
  if (!gameId) {
    return { item: evaluateDiskFree({ drive: null, freeBytes: null, totalBytes: null }) }
  }

  const game = getStoredGames().find((entry) => entry.id === gameId)
  if (!game) {
    return {
      item: {
        ...evaluateDiskFree({ drive: null, freeBytes: null, totalBytes: null }),
        motivo: 'Jogo não encontrado na biblioteca.'
      }
    }
  }

  const drive = gameDriveFromExePath(game.exePath)
  if (!drive) {
    return {
      game: { id: game.id, name: game.name, drive: '' },
      item: {
        ...evaluateDiskFree({ drive: null, freeBytes: null, totalBytes: null }),
        motivo: 'Não foi possível identificar o disco do jogo.'
      }
    }
  }

  const ref: PreJogoGameRef = { id: game.id, name: game.name, drive }

  let snapshot: Awaited<ReturnType<typeof getSaudeDiscos>>
  try {
    snapshot = await getSaudeDiscos()
  } catch {
    return { game: ref, item: evaluateDiskFree({ drive, freeBytes: null, totalBytes: null }) }
  }

  const volumes = [
    ...snapshot.disks.flatMap((disk) => disk.volumes),
    ...(snapshot.volumesSemDisco ?? [])
  ]
  const volume = volumes.find((entry) => entry.letra === drive)
  return {
    game: ref,
    item: evaluateDiskFree({
      drive,
      freeBytes: volume?.livreBytes.valor ?? null,
      totalBytes: volume?.tamanhoBytes.valor ?? null
    })
  }
}

/** Falha inesperada de um probe vira item `desconhecido`, nunca `ok`. */
async function safe<T>(label: string, task: () => Promise<T>, fallback: T): Promise<T> {
  try {
    return await task()
  } catch {
    logger.warn('pre-jogo', `falha ao avaliar ${label}`)
    return fallback
  }
}

interface CacheEntry {
  snapshot: PreJogoSnapshot
  storedAt: number
}

/** Limite por `gameId` (mais '' sem jogo): evita crescer sem teto. */
export const PRE_JOGO_CACHE_MAX_ENTRIES = 24

const cache = new Map<string, CacheEntry>()
const inFlight = new Map<string, Promise<PreJogoSnapshot>>()

function pruneExpiredCache(now: number): void {
  for (const [key, entry] of cache) {
    if (now - entry.storedAt >= PRE_JOGO_CACHE_TTL_MS) cache.delete(key)
  }
}

/** Lê e marca como recém-usada (LRU por ordem de inserção no Map). */
function readCache(key: string): PreJogoSnapshot | null {
  const entry = cache.get(key)
  if (!entry) return null
  if (Date.now() - entry.storedAt >= PRE_JOGO_CACHE_TTL_MS) {
    cache.delete(key)
    return null
  }
  cache.delete(key)
  cache.set(key, entry)
  return entry.snapshot
}

function writeCache(key: string, snapshot: PreJogoSnapshot): void {
  pruneExpiredCache(Date.now())
  cache.delete(key)
  cache.set(key, { snapshot, storedAt: Date.now() })
  while (cache.size > PRE_JOGO_CACHE_MAX_ENTRIES) {
    const oldest = cache.keys().next().value
    if (oldest === undefined) break
    cache.delete(oldest)
  }
}

/** Apenas para testes: descarta cache e requisições em voo. */
export function clearPreJogoCacheForTests(): void {
  cache.clear()
  inFlight.clear()
}

/** Apenas para testes: tamanho atual do cache (LRU). */
export function getPreJogoCacheSizeForTests(): number {
  return cache.size
}

const DISPLAY_FALLBACK = buildMonitorItems({
  ok: false,
  displays: [],
  error: 'Não foi possível ler as configurações de tela.'
})

/**
 * Executa os probes. Cada um é independente: uma falha isolada não derruba os
 * demais.
 */
async function runPreJogoChecks(params: PreJogoCheckParams, at: string): Promise<PreJogoSnapshot> {
  const [monitors, power, gameMode, hags, vrr, driver, disk, reboot] = await Promise.all([
    safe('monitor', async () => buildMonitorItems(await readDisplayInfo()), DISPLAY_FALLBACK),
    safe(
      'energia',
      async () => evaluatePowerScheme(await readPowerSchemeGuid()),
      evaluatePowerScheme(null)
    ),
    safe(
      'game-mode',
      async () =>
        evaluateGameMode(await readRegDword(PRE_JOGO_GAME_MODE_KEY, PRE_JOGO_GAME_MODE_VALUE)),
      evaluateGameMode(null)
    ),
    safe(
      'hags',
      async () => evaluateHags(await readRegDword(PRE_JOGO_HAGS_KEY, PRE_JOGO_HAGS_VALUE)),
      evaluateHags(null)
    ),
    safe('vrr', async () => buildVrrItem(), buildVrrItem()),
    safe('driver', () => readDriverItem(), evaluateDriverAge(null, Date.now())),
    safe('disco', () => readGameDisk(params.gameId), {
      item: evaluateDiskFree({ drive: null, freeBytes: null, totalBytes: null })
    }),
    safe(
      'reinicio',
      async () => evaluateReboot(await readRebootPending()),
      evaluateReboot({ windowsUpdate: null, servicing: null, pendingRenames: null })
    )
  ])

  const items: PreJogoItem[] = [...monitors, power, gameMode, hags, vrr, driver, disk.item, reboot]
  const snapshot: PreJogoSnapshot = {
    supported: true,
    at,
    items,
    ...(disk.game ? { game: disk.game } : {})
  }

  const attention = items.filter((item) => item.status === 'atencao').length
  const unknown = items.filter((item) => item.status === 'desconhecido').length
  logger.info(
    'pre-jogo',
    `checklist executado: ${items.length} itens, ${attention} atenção, ${unknown} desconhecidos`
  )
  return snapshot
}

/**
 * Executa o checklist. `force` ignora cache e requisição em voo e sempre refaz
 * a leitura; sem `force`, respostas concorrentes para o mesmo jogo são
 * coalescidas no mesmo Promise. O cache é LRU de até 24 chaves.
 */
export async function checkPreJogo(params: PreJogoCheckParams = {}): Promise<PreJogoSnapshot> {
  const supported = process.platform === 'win32'
  const at = new Date().toISOString()
  if (!supported) return { supported: false, at, items: [] }

  const cacheKey = params.gameId ?? ''
  if (!params.force) {
    const cached = readCache(cacheKey)
    if (cached) return cached
    const pending = inFlight.get(cacheKey)
    if (pending) return pending
  }

  const task = runPreJogoChecks(params, at)
  if (!params.force) inFlight.set(cacheKey, task)

  try {
    const snapshot = await task
    writeCache(cacheKey, snapshot)
    return snapshot
  } finally {
    if (inFlight.get(cacheKey) === task) inFlight.delete(cacheKey)
  }
}

/** Mapa fixo de chaves → telas nativas. Nunca aceita URI vinda do renderer. */
const SETTINGS_URIS: Record<PreJogoSettingsKey, readonly string[]> = {
  display: ['ms-settings:display-advanced'],
  energia: ['ms-settings:powersleep'],
  'game-mode': ['ms-settings:gaming-gamemode'],
  graficos: ['ms-settings:display-advancedgraphics', 'ms-settings:graphics'],
  'windows-update': ['ms-settings:windowsupdate'],
  armazenamento: ['ms-settings:storagesense']
}

/**
 * Abre a tela de Configurações correspondente. Para HAGS/VRR tenta a página de
 * gráficos avançados e, se o Windows rejeitar, cai para a página de gráficos
 * (Windows 10 pode não ter a primeira).
 */
export async function openPreJogoSettings(key: PreJogoSettingsKey): Promise<boolean> {
  const uris = SETTINGS_URIS[key]
  if (!uris) return false
  for (const uri of uris) {
    try {
      await shell.openExternal(uri)
      logger.info('pre-jogo', `Configurações abertas (${key})`)
      return true
    } catch {
      // Tenta o próximo fallback; nenhuma URI vem do renderer.
    }
  }
  logger.warn('pre-jogo', `não foi possível abrir Configurações (${key})`)
  return false
}
