import type { CachedSqlDatabase, MemoryDatabase, SqlDatabase } from './db'

/**
 * Manutenção do banco de memória: `PRAGMA optimize`, `ANALYZE` e checkpoint
 * do WAL.
 *
 * Todas as funções são best-effort: nunca lançam, inclusive com a conexão já
 * fechada. O chamador decide quando rodar; nada aqui bloqueia o caminho quente
 * (a chamada é do tipo "uma vez ao abrir, a cada N minutos e no encerramento").
 */

export interface OptimizeMemoryDbOptions {
  /**
   * Roda também um `ANALYZE` completo. É caro em bancos grandes; o
   * `PRAGMA optimize` normal já analisa as tabelas que mudaram o bastante.
   */
  analyze?: boolean
}

function resolveHandle(
  target: SqlDatabase | MemoryDatabase | null | undefined
): SqlDatabase | null {
  if (!target) return null
  if (typeof (target as SqlDatabase).prepare === 'function') {
    const handle = target as CachedSqlDatabase
    if (typeof handle.isClosed === 'function' && handle.isClosed()) return null
    return handle
  }
  const database = target as MemoryDatabase
  const handle = database.handle ?? null
  if (handle && typeof handle.isClosed === 'function' && handle.isClosed()) return null
  return handle
}

/**
 * `PRAGMA optimize` (com `analysis_limit` conservador) e, opcionalmente,
 * `ANALYZE`. Idempotente: pode rodar quantas vezes for; devolve `false`
 * quando a conexão está fechada ou o SQLite recusou a manutenção.
 */
export function optimizeMemoryDb(
  target: SqlDatabase | MemoryDatabase | null | undefined,
  options: OptimizeMemoryDbOptions = {}
): boolean {
  const db = resolveHandle(target)
  if (!db) return false
  try {
    db.exec('PRAGMA analysis_limit = 400')
    db.exec('PRAGMA optimize')
    if (options.analyze === true) db.exec('ANALYZE')
    return true
  } catch {
    // banco fechado/somente leitura: manutenção é opcional e nunca derruba o app
    return false
  }
}

/**
 * `PRAGMA wal_checkpoint(TRUNCATE)`: encurta o `-wal` no encerramento. Ignora
 * conexão fechada/lock de leitor e nunca lança (o shutdown é best-effort).
 */
export function checkpointMemoryDb(
  target: SqlDatabase | MemoryDatabase | null | undefined
): boolean {
  const db = resolveHandle(target)
  if (!db) return false
  try {
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
    return true
  } catch {
    // `TRUNCATE` pode falhar com leitor aberto; o WAL é recuperado na próxima
    // abertura, então não há nada a corrigir no shutdown.
    return false
  }
}
