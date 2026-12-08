// Limpeza de caches de jogos (Meu PC → Saúde → Limpeza).
//
// Segurança por construção:
// - allowlist fechada por ID; nenhum caminho/appid vem do renderer;
// - cada raiz é resolvida no main e revalidada com `lstat` (diretório real,
//   nunca symlink/junction);
// - a raiz jamais é apagada: só o conteúdo; subpastas vazias caem de baixo
//   para cima;
// - itens travados/sem permissão são contados e pulados; erros não abortam;
// - Steam só é limpo quando nenhum jogo da biblioteca está rodando e a
//   checagem de processos está disponível;
// - sem UAC e sem logar caminho completo do usuário.
import type { Dirent } from 'fs'
import { lstat, readdir, rmdir, unlink } from 'fs/promises'
import { join } from 'path'
import {
  GAME_CACHE_TARGET_LABELS,
  aggregateGameCacheCleanTotals,
  isGameCacheTargetId,
  isPathInsideRoot,
  isSteamCacheAppId,
  normalizeGameCacheCleanRequest,
  toDisplayPath,
  type GameCacheCleanResult,
  type GameCacheCleanTargetResult,
  type GameCachePreviewResult,
  type GameCacheTargetId,
  type GameCacheTargetPreview,
  type GameCacheUsage
} from '../shared/gameCaches'
import { measureDirectory } from './directorySize'
import { getGames } from './games'
import { runningGamesMap } from './games/launch'
import { logger } from './logger'
import { findSteamLibrariesAsync, findSteamRootAsync } from './steamScanner'

type DriverCacheTargetId = Exclude<GameCacheTargetId, 'steam-shadercache'>

const DRIVER_CACHE_TARGET_IDS: readonly DriverCacheTargetId[] = [
  'd3d',
  'nvidia-dx',
  'nvidia-gl',
  'amd-dx'
]

/** Subpastas fixas sob %LOCALAPPDATA%. Nada aqui é aceito do renderer. */
const DRIVER_CACHE_SEGMENTS: Record<DriverCacheTargetId, string[]> = {
  d3d: ['D3DSCache'],
  'nvidia-dx': ['NVIDIA', 'DXCache'],
  'nvidia-gl': ['NVIDIA', 'GLCache'],
  'amd-dx': ['AMD', 'DxCache']
}

/** Orçamento da medição do shadercache da Steam no preview. */
const STEAM_MAX_APP_IDS = 200
const STEAM_MEASURE_BUDGET_MS = 5000

interface CacheEnvironment {
  localAppData: string
  userProfile: string
}

interface CleanCounters {
  bytes: number
  arquivos: number
  pulados: number
  erros: number
}

function readEnvironment(): CacheEnvironment {
  return {
    localAppData: (process.env.LOCALAPPDATA ?? '').trim(),
    userProfile: (process.env.USERPROFILE ?? '').trim()
  }
}

const isLockedCode = (code?: string): boolean =>
  code === 'EPERM' || code === 'EACCES' || code === 'EBUSY'

function errorCode(err: unknown): string | undefined {
  return (err as NodeJS.ErrnoException).code
}

interface RootInspection {
  ok: boolean
  motivo?: string
}

/** Raiz precisa ser diretório real e legível; symlink/junction é recusado. */
async function inspectRoot(root: string): Promise<RootInspection> {
  let stats: import('fs').Stats
  try {
    stats = await lstat(root)
  } catch (err) {
    const code = errorCode(err)
    if (code === 'ENOENT')
      return { ok: false, motivo: 'Pasta de cache não encontrada nesta máquina.' }
    if (isLockedCode(code)) return { ok: false, motivo: 'Sem permissão para acessar esta pasta.' }
    return { ok: false, motivo: 'Não foi possível acessar esta pasta de cache agora.' }
  }

  if (stats.isSymbolicLink() || !stats.isDirectory()) {
    return {
      ok: false,
      motivo: 'A pasta de cache não é um diretório seguro (link simbólico ou junction).'
    }
  }

  try {
    await readdir(root, { withFileTypes: true })
  } catch (err) {
    const code = errorCode(err)
    if (isLockedCode(code)) return { ok: false, motivo: 'Sem permissão para ler esta pasta.' }
    return { ok: false, motivo: 'Não foi possível ler esta pasta de cache agora.' }
  }

  return { ok: true }
}

/** Mede o shadercache considerando somente diretórios de appid numéricos. */
async function measureSteamCaches(roots: string[]): Promise<{
  sizeBytes: number
  fileCount: number
  truncated: boolean
  appIds: number[]
}> {
  const startedAt = Date.now()
  const appIds = new Set<number>()
  let sizeBytes = 0
  let fileCount = 0
  let truncated = false

  scan: for (const root of roots) {
    if (Date.now() - startedAt > STEAM_MEASURE_BUDGET_MS) {
      truncated = true
      break
    }

    let entries: Dirent[]
    try {
      entries = await readdir(root, { withFileTypes: true })
    } catch {
      truncated = true
      continue
    }

    for (const entry of entries) {
      if (!entry.isDirectory() || entry.isSymbolicLink()) continue
      if (!isSteamCacheAppId(entry.name)) continue
      if (appIds.size >= STEAM_MAX_APP_IDS) {
        truncated = true
        break scan
      }

      const appId = Number(entry.name)
      if (appIds.has(appId)) continue

      const remaining = STEAM_MEASURE_BUDGET_MS - (Date.now() - startedAt)
      if (remaining <= 0) {
        truncated = true
        break scan
      }

      const measured = await measureDirectory(join(root, entry.name), { timeLimitMs: remaining })
      sizeBytes += measured.sizeBytes
      fileCount += measured.fileCount
      if (measured.truncated) truncated = true
      appIds.add(appId)
    }
  }

  return {
    sizeBytes,
    fileCount,
    truncated,
    appIds: [...appIds].sort((a, b) => a - b)
  }
}

interface SteamCacheRoots {
  roots: string[]
  motivo?: string
}

/** Descobre as raízes de shadercache existentes e seguras (todas as bibliotecas). */
async function discoverSteamCacheRoots(): Promise<SteamCacheRoots> {
  try {
    const steamRoot = await findSteamRootAsync()
    if (!steamRoot) return { roots: [], motivo: 'Steam não encontrada nesta máquina.' }

    const libraries = await findSteamLibrariesAsync(steamRoot)
    if (libraries.length === 0) {
      return { roots: [], motivo: 'Nenhuma biblioteca Steam acessível nesta máquina.' }
    }

    const roots: string[] = []
    for (const library of libraries) {
      const cacheRoot = join(library, 'steamapps', 'shadercache')
      const inspection = await inspectRoot(cacheRoot)
      if (inspection.ok) roots.push(cacheRoot)
    }

    if (roots.length === 0) {
      return { roots: [], motivo: 'Nenhuma pasta de shadercache da Steam foi encontrada.' }
    }
    return { roots }
  } catch {
    return { roots: [], motivo: 'Não foi possível analisar o shadercache da Steam agora.' }
  }
}

/** Steam: `getGames()` + uma única listagem de processos para todos os ids. */
async function resolveSteamUsage(): Promise<GameCacheUsage> {
  try {
    const ids = getGames().map((game) => game.id)
    const map = await runningGamesMap(ids)
    if (!map.ok) return 'nao-verificado'
    return ids.some((id) => map.running[id] === true) ? 'sim' : 'nao'
  } catch {
    return 'nao-verificado'
  }
}

async function previewDriverTarget(
  id: DriverCacheTargetId,
  env: CacheEnvironment
): Promise<GameCacheTargetPreview> {
  const label = GAME_CACHE_TARGET_LABELS[id]
  const root = env.localAppData ? join(env.localAppData, ...DRIVER_CACHE_SEGMENTS[id]) : null

  const preview: GameCacheTargetPreview = {
    id,
    label,
    paths: root ? [toDisplayPath(root, env)] : [],
    sizeBytes: 0,
    fileCount: 0,
    emUso: 'nao-verificado',
    acessivel: false,
    podeLimpar: false,
    truncated: false
  }

  if (!root) {
    preview.motivo = 'Não foi possível localizar %LOCALAPPDATA% nesta máquina.'
    return preview
  }

  const inspection = await inspectRoot(root)
  if (!inspection.ok) {
    preview.motivo = inspection.motivo
    return preview
  }

  // Drivers não exigem fechar jogos: o preview só mede; arquivos travados
  // serão pulados e contados na hora da limpeza.
  const measured = await measureDirectory(root)
  preview.sizeBytes = measured.sizeBytes
  preview.fileCount = measured.fileCount
  preview.truncated = measured.truncated
  preview.acessivel = true
  preview.podeLimpar = true
  return preview
}

async function previewSteamTarget(env: CacheEnvironment): Promise<GameCacheTargetPreview> {
  const preview: GameCacheTargetPreview = {
    id: 'steam-shadercache',
    label: GAME_CACHE_TARGET_LABELS['steam-shadercache'],
    paths: [],
    sizeBytes: 0,
    fileCount: 0,
    emUso: 'nao-verificado',
    acessivel: false,
    podeLimpar: false,
    truncated: false,
    appIds: []
  }

  const discovery = await discoverSteamCacheRoots()
  preview.paths = discovery.roots.map((root) => toDisplayPath(root, env))
  if (discovery.roots.length === 0) {
    preview.motivo = discovery.motivo
    return preview
  }

  preview.acessivel = true
  const measured = await measureSteamCaches(discovery.roots)
  preview.sizeBytes = measured.sizeBytes
  preview.fileCount = measured.fileCount
  preview.truncated = measured.truncated
  preview.appIds = measured.appIds

  const usage = await resolveSteamUsage()
  preview.emUso = usage
  if (usage === 'sim') {
    preview.motivo = 'Feche os jogos em execução antes de limpar o shadercache da Steam.'
    return preview
  }
  if (usage === 'nao-verificado') {
    preview.motivo =
      'Não foi possível verificar se há jogos em execução. O shadercache da Steam não será limpo por segurança.'
    return preview
  }
  if (measured.appIds.length === 0) {
    preview.motivo = 'Nenhum cache de shader da Steam para limpar.'
    return preview
  }

  preview.podeLimpar = true
  return preview
}

/** Preview assíncrono e somente leitura — nunca apaga nada. */
export async function previewGameCaches(): Promise<GameCachePreviewResult> {
  try {
    const env = readEnvironment()
    const targets: GameCacheTargetPreview[] = []
    for (const id of DRIVER_CACHE_TARGET_IDS) {
      targets.push(await previewDriverTarget(id, env))
    }
    targets.push(await previewSteamTarget(env))
    return { ok: true, targets }
  } catch {
    return {
      ok: false,
      targets: [],
      error:
        'Não foi possível analisar os caches de jogos agora. Tente novamente em alguns instantes.'
    }
  }
}

/**
 * Limpa o conteúdo de uma raiz. `root` é a raiz-alvo original (defesa em
 * profundidade: nunca opera fora dela); a própria raiz nunca é removida.
 */
async function cleanDirectory(dir: string, root: string, counters: CleanCounters): Promise<void> {
  let entries: Dirent[]
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch (err) {
    const code = errorCode(err)
    if (isLockedCode(code)) counters.pulados += 1
    else counters.erros += 1
    return
  }

  for (const entry of entries) {
    const fullPath = join(dir, entry.name)
    if (!isPathInsideRoot(fullPath, root)) continue
    if (entry.isSymbolicLink()) continue

    try {
      if (entry.isDirectory()) {
        await cleanDirectory(fullPath, root, counters)
        try {
          await rmdir(fullPath)
        } catch (err) {
          const code = errorCode(err)
          // ENOTEMPTY/EEXIST = sobrou algo dentro (travado ou reaberto) — normal.
          if (code === 'ENOTEMPTY' || code === 'EEXIST') continue
          if (isLockedCode(code)) counters.pulados += 1
          else counters.erros += 1
        }
        continue
      }

      if (!entry.isFile()) continue

      const stats = await lstat(fullPath)
      if (stats.isSymbolicLink() || !stats.isFile()) continue
      const size = stats.size
      await unlink(fullPath)
      counters.arquivos += 1
      counters.bytes += size
    } catch (err) {
      const code = errorCode(err)
      if (isLockedCode(code)) counters.pulados += 1
      else counters.erros += 1
    }
  }
}

function describeCounters(counters: CleanCounters): string | undefined {
  const parts: string[] = []
  if (counters.pulados > 0) {
    parts.push(
      `${counters.pulados} arquivo${counters.pulados === 1 ? '' : 's'} em uso ou sem permissão ${
        counters.pulados === 1 ? 'foi mantido' : 'foram mantidos'
      }.`
    )
  }
  if (counters.erros > 0) {
    parts.push(
      `${counters.erros} falha${counters.erros === 1 ? '' : 's'} inesperada${
        counters.erros === 1 ? '' : 's'
      } ao limpar.`
    )
  }
  return parts.length > 0 ? parts.join(' ') : undefined
}

async function cleanSteamTarget(target: GameCacheCleanTargetResult): Promise<void> {
  // Revalidação no momento da limpeza: preview antigo não basta.
  const usage = await resolveSteamUsage()
  if (usage === 'sim') {
    target.motivo = 'Feche os jogos em execução antes de limpar o shadercache da Steam.'
    return
  }
  if (usage === 'nao-verificado') {
    target.motivo =
      'Não foi possível verificar se há jogos em execução. Nada foi apagado do shadercache da Steam.'
    return
  }

  const discovery = await discoverSteamCacheRoots()
  if (discovery.roots.length === 0) {
    target.motivo = discovery.motivo
    return
  }

  let appDirsSeen = 0
  for (const root of discovery.roots) {
    // Revalida a raiz pouco antes de tocar no conteúdo.
    const inspection = await inspectRoot(root)
    if (!inspection.ok) {
      target.erros += 1
      continue
    }

    let entries: Dirent[]
    try {
      entries = await readdir(root, { withFileTypes: true })
    } catch (err) {
      const code = errorCode(err)
      if (isLockedCode(code)) target.pulados += 1
      else target.erros += 1
      continue
    }

    for (const entry of entries) {
      if (!entry.isDirectory() || entry.isSymbolicLink()) continue
      if (!isSteamCacheAppId(entry.name)) continue

      const appDir = join(root, entry.name)
      if (!isPathInsideRoot(appDir, root)) continue
      appDirsSeen += 1

      await cleanDirectory(appDir, root, target)
      try {
        await rmdir(appDir)
      } catch (err) {
        const code = errorCode(err)
        if (code === 'ENOTEMPTY' || code === 'EEXIST') continue
        if (isLockedCode(code)) target.pulados += 1
        else target.erros += 1
      }
    }
  }

  const counters = describeCounters(target)
  if (counters) target.motivo = counters
  else if (appDirsSeen === 0) target.motivo = 'Nenhum cache de shader da Steam para limpar.'
}

async function cleanTarget(
  id: GameCacheTargetId,
  env: CacheEnvironment
): Promise<GameCacheCleanTargetResult> {
  const target: GameCacheCleanTargetResult = {
    id,
    label: GAME_CACHE_TARGET_LABELS[id],
    bytes: 0,
    arquivos: 0,
    pulados: 0,
    erros: 0
  }

  try {
    if (id === 'steam-shadercache') {
      await cleanSteamTarget(target)
      return target
    }

    if (!env.localAppData) {
      target.motivo = 'Não foi possível localizar %LOCALAPPDATA% nesta máquina.'
      return target
    }

    const root = join(env.localAppData, ...DRIVER_CACHE_SEGMENTS[id])
    const inspection = await inspectRoot(root)
    if (!inspection.ok) {
      target.motivo = inspection.motivo
      return target
    }

    await cleanDirectory(root, root, target)
    const counters = describeCounters(target)
    if (counters) target.motivo = counters
    return target
  } catch {
    // Um alvo com falha inesperada nunca aborta os demais.
    target.erros += 1
    target.motivo = 'Falha inesperada ao limpar este cache; os demais alvos continuaram.'
    return target
  }
}

function emptyCleanResult(ok: boolean, error?: string): GameCacheCleanResult {
  return { ok, targets: [], bytes: 0, arquivos: 0, pulados: 0, erros: 0, error }
}

let cleanInProgress = false

/** Valida o request, limpa os alvos permitidos e devolve contadores por alvo. */
export async function cleanGameCaches(request: unknown): Promise<GameCacheCleanResult> {
  const normalized = normalizeGameCacheCleanRequest(request)
  if (!normalized.ok) return emptyCleanResult(false, normalized.error)

  if (cleanInProgress) {
    return emptyCleanResult(
      false,
      'Já existe uma limpeza de caches de jogos em andamento. Aguarde o término e tente de novo.'
    )
  }

  cleanInProgress = true
  try {
    const env = readEnvironment()
    const targets: GameCacheCleanTargetResult[] = []
    for (const id of normalized.alvos) {
      if (!isGameCacheTargetId(id)) continue // defesa redundante; normalização já validou
      targets.push(await cleanTarget(id, env))
    }

    const totals = aggregateGameCacheCleanTotals(targets)
    logger.info(
      'game-caches',
      `Limpeza concluída (${targets.map((target) => target.id).join(', ')}): ` +
        `${totals.arquivos} arquivo(s), ${totals.bytes} byte(s), ` +
        `${totals.pulados} pulado(s), ${totals.erros} erro(s)`
    )
    return { ok: true, targets, ...totals }
  } catch {
    return emptyCleanResult(
      false,
      'Não foi possível concluir a limpeza dos caches. Nada fora das pastas permitidas foi alterado.'
    )
  } finally {
    cleanInProgress = false
  }
}
