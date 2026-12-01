import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync
} from 'fs'
import { join } from 'path'
import {
  betterSqliteReadonlyOpener,
  checkpointMemoryDb,
  type DatabaseOpener,
  type MemoryDatabase,
  type MemoryDbOpenResult,
  type SqlDatabase
} from '../memory/db'

/**
 * Snapshots automáticos da memória e da configuração.
 *
 * - memória: `VACUUM INTO` na conexão aberta (inclui o WAL já confirmado sem
 *   copiar `memory.sqlite-wal`/`-shm`), verificação de integridade e troca
 *   atômica por `rename` no mesmo volume;
 * - configuração: leitura + `JSON.parse`, gravação em temporário e `rename`;
 * - retenção curta (5 arquivos) por tipo, apagando os mais antigos só depois
 *   que o novo snapshot foi promovido;
 * - nenhuma função lança: falha de backup vira `{ ok:false }` para o chamador
 *   apenas registrar e seguir. O app nunca deixa de abrir por causa disto.
 *
 * Windows: `rename` sobre arquivo aberto falha. Por isso o restore sempre
 * fecha/checkpoint a conexão ativa antes de trocar os arquivos.
 */

/** Quantos snapshots de cada tipo são mantidos. */
export const SNAPSHOT_RETENTION = 5

export const MEMORY_SNAPSHOT_PREFIX = 'memory-'
export const CONFIG_SNAPSHOT_PREFIX = 'config-'

const MEMORY_SNAPSHOT_EXT = '.sqlite'
const CONFIG_SNAPSHOT_EXT = '.json'
const BACKUPS_DIR_NAME = 'backups'
const MEMORY_FILE_NAME = 'memory.sqlite'
const CONFIG_FILE_NAME = 'config.json'

export interface SnapshotLogger {
  warn: (scope: string, message: unknown, ...args: unknown[]) => void
}

export interface SnapshotOptions {
  /** Raiz do perfil (`app.getPath('userData')`). */
  userDataDir: string
  /** Default: `<userDataDir>/backups`. */
  backupsDir?: string
  /** Default: `SNAPSHOT_RETENTION` (5). */
  retention?: number
  now?: () => Date
  logger?: SnapshotLogger
  /**
   * Abre um snapshot em modo somente leitura para a verificação de
   * integridade. Default: `better-sqlite3` com `readonly: true`.
   */
  readonlyOpener?: DatabaseOpener
}

export interface MemorySnapshotOptions extends SnapshotOptions {
  /** Default: `<userDataDir>/memory.sqlite`. */
  databasePath?: string
}

export interface ConfigSnapshotOptions extends SnapshotOptions {
  /** Default: `<userDataDir>/config.json`. */
  configPath?: string
}

export interface SnapshotResult {
  ok: boolean
  /** `true` quando um arquivo novo foi realmente promovido. */
  created: boolean
  path?: string
  error?: string
  /** Snapshots antigos removidos pela retenção. */
  removed?: string[]
}

export interface VerifyBackupResult {
  ok: boolean
  error?: string
  /** Linhas diferentes de `ok` devolvidas por `PRAGMA integrity_check`. */
  messages?: string[]
}

export interface RestoreLatestSnapshotOptions extends MemorySnapshotOptions {
  /**
   * Checkpoint do WAL antes de fechar. Se devolver `false`, o restore é
   * abortado sem tocar nos arquivos (evita perder transações do `-wal`).
   */
  checkpoint?: () => boolean
  /**
   * Fecha a conexão ativa (inclusive cache de statements). Com WAL, deve
   * fazer o checkpoint antes de fechar; `checkpoint` acima cobre o caminho
   * explícito e evita trocar o arquivo com transações ainda no `-wal`.
   */
  close: () => void
  /** Reabre o banco restaurado. O chamador troca as referências de repo/serviço. */
  open: (path: string) => MemoryDbOpenResult
}

export type RestoreLatestSnapshotResult =
  | {
      ok: true
      database: MemoryDatabase
      restoredFrom: string
      /** Banco anterior, preservado para recuperação manual. */
      previousPath: string
    }
  | {
      ok: false
      error: string
      /** `true` quando os arquivos originais voltaram ao lugar. */
      rolledBack: boolean
      previousPath?: string
    }

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function backupsDirOf(options: SnapshotOptions): string {
  return options.backupsDir ?? join(options.userDataDir, BACKUPS_DIR_NAME)
}

function retentionOf(options: SnapshotOptions): number {
  const value = Math.floor(options.retention ?? SNAPSHOT_RETENTION)
  return Number.isFinite(value) && value > 0 ? value : SNAPSHOT_RETENTION
}

/** `2026-12-01T12-34-56-789Z`: seguro no Windows e ordenável por nome. */
function snapshotStamp(date: Date): string {
  return date.toISOString().replace(/[:.]/g, '-')
}

/** Nome livre no diretório; colisões no mesmo milissegundo recebem sufixo. */
function uniqueSnapshotPath(dir: string, prefix: string, stamp: string, ext: string): string {
  let candidate = join(dir, `${prefix}${stamp}${ext}`)
  let index = 1
  while (existsSync(candidate)) {
    candidate = join(dir, `${prefix}${stamp}-${index}${ext}`)
    index += 1
  }
  return candidate
}

function tempPath(dir: string, kind: string, ext: string): string {
  const random = Math.random().toString(36).slice(2)
  return join(dir, `.tmp-${kind}-${process.pid}-${random}${ext}`)
}

function removeQuietly(path: string): boolean {
  try {
    rmSync(path, { force: true })
    return true
  } catch {
    return false
  }
}

interface SnapshotEntry {
  name: string
  path: string
  mtimeMs: number
}

/** Snapshots completos (ignora temporários e arquivos de outro tipo). */
function listSnapshots(dir: string, prefix: string, ext: string): SnapshotEntry[] {
  let names: string[]
  try {
    names = readdirSync(dir)
  } catch {
    return []
  }
  const entries: SnapshotEntry[] = []
  for (const name of names) {
    if (!name.startsWith(prefix) || !name.endsWith(ext)) continue
    const path = join(dir, name)
    try {
      const info = statSync(path)
      if (!info.isFile()) continue
      entries.push({ name, path, mtimeMs: info.mtimeMs })
    } catch {
      // arquivo removido no meio da listagem: ignora
    }
  }
  // Mais novo primeiro; o nome desempata milissegundos iguais.
  entries.sort((a, b) => b.mtimeMs - a.mtimeMs || b.name.localeCompare(a.name))
  return entries
}

function latestSnapshot(dir: string, prefix: string, ext: string): SnapshotEntry | null {
  return listSnapshots(dir, prefix, ext)[0] ?? null
}

/** Mantém os `retention` mais novos; apagar só é tentado após o rename. */
function pruneSnapshots(
  dir: string,
  prefix: string,
  ext: string,
  retention: number,
  logger?: SnapshotLogger
): string[] {
  const removed: string[] = []
  for (const entry of listSnapshots(dir, prefix, ext).slice(retention)) {
    if (removeQuietly(entry.path)) {
      removed.push(entry.path)
    } else {
      logger?.warn('backup', 'não foi possível apagar snapshot antigo', entry.path)
    }
  }
  return removed
}

function messageFromRow(row: unknown): string | null {
  if (!row || typeof row !== 'object') return null
  const record = row as Record<string, unknown>
  const value = record.integrity_check
  return typeof value === 'string' ? value : null
}

function integrityMessages(handle: SqlDatabase): { ok: boolean; messages: string[] } {
  const rows = handle.prepare('PRAGMA integrity_check').all()
  const messages: string[] = []
  for (const row of rows) {
    const message = messageFromRow(row)
    if (message !== null && message !== 'ok') messages.push(message)
  }
  return { ok: messages.length === 0, messages }
}

/**
 * Abre o arquivo em somente leitura e roda `PRAGMA integrity_check`.
 * Nunca lança: arquivo inexistente, vazio ou corrompido vira `{ ok:false }`.
 */
export function verifyBackup(
  path: string,
  options: { readonlyOpener?: DatabaseOpener } = {}
): VerifyBackupResult {
  let handle: SqlDatabase | null = null
  try {
    if (!existsSync(path)) {
      return { ok: false, error: `snapshot não encontrado: ${path}` }
    }
    handle = (options.readonlyOpener ?? betterSqliteReadonlyOpener)(path)
    const checked = integrityMessages(handle)
    if (!checked.ok) {
      return {
        ok: false,
        error: `PRAGMA integrity_check reprovou o snapshot: ${checked.messages.join('; ')}`,
        messages: checked.messages
      }
    }
    return { ok: true }
  } catch (error) {
    return {
      ok: false,
      error: `não foi possível abrir/validar ${path}: ${errorMessage(error)}`
    }
  } finally {
    try {
      handle?.close()
    } catch {
      // fechar duas vezes não é erro
    }
  }
}

/**
 * Cria um snapshot consistente do banco aberto com `VACUUM INTO`.
 *
 * O SQLite lê a visão consolidada da conexão (incluindo o WAL commited) e
 * escreve um arquivo independente; nada é copiado bit a bit enquanto o WAL
 * está ativo. O temporário é validado antes do `rename` final.
 */
export function createMemorySnapshot(
  handle: SqlDatabase,
  options: MemorySnapshotOptions
): SnapshotResult {
  const dir = backupsDirOf(options)
  const databasePath = options.databasePath ?? join(options.userDataDir, MEMORY_FILE_NAME)
  const now = options.now ?? (() => new Date())
  const temp = tempPath(dir, 'memory', MEMORY_SNAPSHOT_EXT)
  try {
    mkdirSync(dir, { recursive: true })
    handle.prepare('VACUUM INTO ?').run(temp)
    const verified = verifyBackup(temp, { readonlyOpener: options.readonlyOpener })
    if (!verified.ok) {
      removeQuietly(temp)
      return {
        ok: false,
        created: false,
        error: `snapshot gerado não passou na verificação: ${verified.error ?? 'erro desconhecido'}`
      }
    }

    const target = uniqueSnapshotPath(
      dir,
      MEMORY_SNAPSHOT_PREFIX,
      snapshotStamp(now()),
      MEMORY_SNAPSHOT_EXT
    )
    try {
      renameSync(temp, target)
    } catch (error) {
      removeQuietly(temp)
      return {
        ok: false,
        created: false,
        error: `falha ao promover o snapshot de ${databasePath}: ${errorMessage(error)}`
      }
    }

    // Só depois do rename bem-sucedido a retenção apaga os antigos.
    const removed = pruneSnapshots(
      dir,
      MEMORY_SNAPSHOT_PREFIX,
      MEMORY_SNAPSHOT_EXT,
      retentionOf(options),
      options.logger
    )
    return { ok: true, created: true, path: target, removed }
  } catch (error) {
    removeQuietly(temp)
    return {
      ok: false,
      created: false,
      error: `falha ao criar snapshot da memória: ${errorMessage(error)}`
    }
  }
}

/**
 * Copia o `config.json` de forma atômica (temporário + rename) depois de
 * validá-lo com `JSON.parse`. Configuração ausente ou inválida não cria
 * snapshot e não derruba o chamador.
 */
export function createConfigSnapshot(options: ConfigSnapshotOptions): SnapshotResult {
  const dir = backupsDirOf(options)
  const configPath = options.configPath ?? join(options.userDataDir, CONFIG_FILE_NAME)
  const now = options.now ?? (() => new Date())
  const temp = tempPath(dir, 'config', CONFIG_SNAPSHOT_EXT)
  try {
    mkdirSync(dir, { recursive: true })
    const text = readFileSync(configPath, 'utf8')
    const parsed: unknown = JSON.parse(text)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {
        ok: false,
        created: false,
        error: 'config.json não contém um objeto JSON'
      }
    }
    writeFileSync(temp, text, 'utf8')

    const target = uniqueSnapshotPath(
      dir,
      CONFIG_SNAPSHOT_PREFIX,
      snapshotStamp(now()),
      CONFIG_SNAPSHOT_EXT
    )
    try {
      renameSync(temp, target)
    } catch (error) {
      removeQuietly(temp)
      return {
        ok: false,
        created: false,
        error: `falha ao promover o snapshot de ${configPath}: ${errorMessage(error)}`
      }
    }

    const removed = pruneSnapshots(
      dir,
      CONFIG_SNAPSHOT_PREFIX,
      CONFIG_SNAPSHOT_EXT,
      retentionOf(options),
      options.logger
    )
    return { ok: true, created: true, path: target, removed }
  } catch (error) {
    removeQuietly(temp)
    if (!existsSync(configPath)) {
      return { ok: false, created: false, error: `config.json não encontrado: ${configPath}` }
    }
    return {
      ok: false,
      created: false,
      error: `falha ao criar snapshot da configuração: ${errorMessage(error)}`
    }
  }
}

/** Assinatura barata de mudança: tamanho + mtime do banco e do `-wal`. */
export function databaseSignature(databasePath: string): string {
  return `db=${fileSignature(databasePath)};wal=${fileSignature(`${databasePath}-wal`)}`
}

/** Assinatura barata de mudança do `config.json`. */
export function configSignature(configPath: string): string {
  return fileSignature(configPath)
}

function fileSignature(path: string): string {
  try {
    const info = statSync(path)
    return `${info.size}:${Math.floor(info.mtimeMs)}`
  } catch {
    return 'missing'
  }
}

/** Remove `-wal`/`-shm` depois do checkpoint e antes de trocar o arquivo. */
function removeSidecars(databasePath: string): void {
  removeQuietly(`${databasePath}-wal`)
  removeQuietly(`${databasePath}-shm`)
}

function rollbackFiles(state: {
  databasePath: string
  backupPath: string
  previousPath: string
  backupMoved: boolean
}): string | null {
  try {
    if (state.backupMoved) {
      // Devolve a cópia restaurada ao nome de snapshot original; se o rename
      // falhar (arquivo aberto/antivírus), tenta copiar e depois libera o nome.
      try {
        renameSync(state.databasePath, state.backupPath)
      } catch {
        try {
          copyFileSync(state.databasePath, state.backupPath)
        } catch {
          // a cópia é best-effort; o importante é recuperar o original
        }
        removeQuietly(state.databasePath)
      }
    }
    removeSidecars(state.databasePath)
    renameSync(state.previousPath, state.databasePath)
    return null
  } catch (error) {
    return errorMessage(error)
  }
}

/** Falha depois da troca: tenta devolver o banco original e explica o estado. */
function failedAfterSwap(
  message: string,
  state: {
    databasePath: string
    backupPath: string
    previousPath: string
    backupMoved: boolean
  }
): RestoreLatestSnapshotResult {
  const rollbackError = rollbackFiles(state)
  return {
    ok: false,
    rolledBack: rollbackError === null,
    previousPath: state.previousPath,
    error:
      message +
      (rollbackError ? `; rollback também falhou: ${rollbackError}` : '; original restaurado')
  }
}

/**
 * Restaura o snapshot de memória mais novo.
 *
 * Ordem: verifica o backup ANTES de tocar no banco ativo; checkpoint +
 * fechamento; renomeia o banco atual para `memory.sqlite.pre-restore-<ts>`;
 * move o snapshot para o lugar; reabre e roda `PRAGMA integrity_check`.
 * Qualquer falha depois da troca devolve o arquivo original e reporta o erro.
 */
export function restoreLatestSnapshot(
  options: RestoreLatestSnapshotOptions
): RestoreLatestSnapshotResult {
  const dir = backupsDirOf(options)
  const databasePath = options.databasePath ?? join(options.userDataDir, MEMORY_FILE_NAME)
  const now = options.now ?? (() => new Date())
  let previousPath: string | undefined

  try {
    const latest = latestSnapshot(dir, MEMORY_SNAPSHOT_PREFIX, MEMORY_SNAPSHOT_EXT)
    if (!latest) {
      return {
        ok: false,
        rolledBack: false,
        error: `nenhum snapshot de memória encontrado em ${dir}`
      }
    }

    // Valida antes de fechar a conexão: backup inválido não derruba o app.
    const verified = verifyBackup(latest.path, { readonlyOpener: options.readonlyOpener })
    if (!verified.ok) {
      return {
        ok: false,
        rolledBack: false,
        error: `o snapshot ${latest.name} não passou na verificação de integridade: ${
          verified.error ?? 'erro desconhecido'
        }`
      }
    }

    if (options.checkpoint && !options.checkpoint()) {
      return {
        ok: false,
        rolledBack: false,
        error: 'não foi possível fazer checkpoint do WAL antes de restaurar'
      }
    }

    try {
      options.close()
    } catch (error) {
      return {
        ok: false,
        rolledBack: false,
        error: `falha ao fechar o banco antes do restore: ${errorMessage(error)}`
      }
    }

    // O arquivo anterior fica ao lado do banco ativo, não em `backups/`.
    const stamp = snapshotStamp(now())
    previousPath = `${databasePath}.pre-restore-${stamp}`
    let suffix = 1
    while (existsSync(previousPath)) {
      previousPath = `${databasePath}.pre-restore-${stamp}-${suffix}`
      suffix += 1
    }

    try {
      removeSidecars(databasePath)
      renameSync(databasePath, previousPath)
    } catch (error) {
      return {
        ok: false,
        rolledBack: false,
        error: `falha ao guardar o banco atual antes do restore: ${errorMessage(error)}`
      }
    }

    const rollbackState = {
      databasePath,
      backupPath: latest.path,
      previousPath,
      backupMoved: false
    }
    try {
      renameSync(latest.path, databasePath)
      rollbackState.backupMoved = true
    } catch (error) {
      return failedAfterSwap(
        `falha ao mover o snapshot para ${databasePath}: ${errorMessage(error)}`,
        rollbackState
      )
    }

    let opened: MemoryDbOpenResult
    try {
      opened = options.open(databasePath)
    } catch (error) {
      return failedAfterSwap(
        `o snapshot restaurado não abriu: ${errorMessage(error)}`,
        rollbackState
      )
    }
    if (!opened.ok) {
      return failedAfterSwap(`o snapshot restaurado não abriu: ${opened.error}`, rollbackState)
    }

    let checked: { ok: boolean; messages: string[] }
    try {
      checked = integrityMessages(opened.database.handle)
    } catch (error) {
      try {
        opened.database.close()
      } catch {
        // já fechado
      }
      return failedAfterSwap(
        `falha ao validar o banco restaurado: ${errorMessage(error)}`,
        rollbackState
      )
    }
    if (!checked.ok) {
      try {
        opened.database.close()
      } catch {
        // já fechado
      }
      return failedAfterSwap(
        `o banco restaurado não passou no integrity_check: ${checked.messages.join('; ')}`,
        rollbackState
      )
    }

    return {
      ok: true,
      database: opened.database,
      restoredFrom: latest.path,
      previousPath
    }
  } catch (error) {
    return {
      ok: false,
      rolledBack: false,
      ...(previousPath ? { previousPath } : {}),
      error: `falha ao restaurar o snapshot de memória: ${errorMessage(error)}`
    }
  }
}

// Reexportado para o wiring de shutdown/manutenção importar de um lugar só.
export { checkpointMemoryDb }
