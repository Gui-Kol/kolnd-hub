import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  createCachedSqlDatabase,
  migrateMemoryDatabase,
  openMemoryDatabase,
  type DatabaseOpener,
  type SqlDatabase
} from './db'
import { createMemoryRepository, type MemoryRepository } from './repository'
import { nodeSqliteOpener } from './testing/nodeSqlite'
import { createTestMemoryDatabase } from './testing/tempDatabase'

const dirs: string[] = []

function tempPath(): string {
  const dir = mkdtempSync(join(tmpdir(), 'absolem-statements-'))
  dirs.push(dir)
  return join(dir, 'memory.sqlite')
}

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true })
    } catch {
      // arquivo ainda aberto no Windows: o próximo teste usa outro diretório
    }
  }
})

/** Opener que conta os `prepare` que chegam ao driver (SQL real). */
function countingOpener(): {
  opener: DatabaseOpener
  prepared: () => number
  reset: () => void
} {
  let prepared = 0
  return {
    opener: (path) => {
      const raw = nodeSqliteOpener(path)
      return {
        exec: (sql) => raw.exec(sql),
        prepare: (sql) => {
          prepared += 1
          return raw.prepare(sql)
        },
        close: () => raw.close()
      }
    },
    prepared: () => prepared,
    reset: () => {
      prepared = 0
    }
  }
}

/** Conexão sem cache, para medir o "antes". */
function openUncached(path: string): {
  db: SqlDatabase
  prepared: () => number
  reset: () => void
} {
  const raw = nodeSqliteOpener(path)
  let prepared = 0
  const db: SqlDatabase = {
    exec: (sql) => raw.exec(sql),
    prepare: (sql) => {
      prepared += 1
      return raw.prepare(sql)
    },
    close: () => raw.close()
  }
  raw.prepare('PRAGMA journal_mode = WAL').get()
  migrateMemoryDatabase(db)
  return {
    db,
    prepared: () => prepared,
    reset: () => {
      prepared = 0
    }
  }
}

function workload(repo: MemoryRepository): void {
  const ids: string[] = []
  for (let index = 0; index < 40; index += 1) {
    ids.push(
      repo.insert({
        kind: 'fact',
        content: `fato numero ${index} sobre cafe`,
        tags: ['bench']
      }).id
    )
  }
  for (let index = 0; index < 30; index += 1) {
    repo.search('cafe', { limit: 10 })
    repo.list({ limit: 10, sort: index % 2 === 0 ? 'date' : 'usage' })
  }
  for (let index = 0; index < 10; index += 1) repo.touch(ids, 1000 + index)
  repo.list({ limit: 10, kind: 'fact' })
  const first = ids[0]
  const second = ids[1]
  const third = ids[2]
  if (first) repo.get(first)
  if (second) repo.update(second, { content: 'conteudo atualizado' })
  if (third) repo.remove(third)
}

describe('cache de prepared statements', () => {
  it('reutiliza a mesma instância para o mesmo SQL', () => {
    const db = createTestMemoryDatabase()
    try {
      const sql = 'SELECT 1 AS value'
      const first = db.database.handle.prepare(sql)
      const second = db.database.handle.prepare(sql)
      expect(second).toBe(first)
      expect(db.database.handle.statementCache.stats().hits).toBe(1)
    } finally {
      db.cleanup()
    }
  })

  it('SQL diferente gera instância diferente e o cache tem teto', () => {
    const raw = nodeSqliteOpener(':memory:')
    const cached = createCachedSqlDatabase(raw, { maxStatements: 2 })
    try {
      const one = cached.prepare('SELECT 1 AS value')
      expect(cached.prepare('SELECT 1 AS value')).toBe(one)
      cached.prepare('SELECT 2 AS value')
      cached.prepare('SELECT 3 AS value')

      const stats = cached.statementCache.stats()
      expect(stats.size).toBe(2)
      expect(stats.misses).toBe(2)
      expect(stats.bypassed).toBe(1)
    } finally {
      cached.close()
    }
  })

  it('limpa o cache ao fechar e não vaza entre conexões', () => {
    const path = tempPath()
    const first = openMemoryDatabase({ path, opener: nodeSqliteOpener })
    expect(first.ok).toBe(true)
    if (!first.ok) return

    const sql = 'SELECT 1 AS value'
    const statement = first.database.handle.prepare(sql)
    expect(first.database.handle.prepare(sql)).toBe(statement)

    first.database.close()
    expect(first.database.handle.isClosed()).toBe(true)
    expect(first.database.handle.statementCache.stats().size).toBe(0)

    const second = openMemoryDatabase({ path, opener: nodeSqliteOpener })
    expect(second.ok).toBe(true)
    if (!second.ok) return
    expect(second.database.handle.isClosed()).toBe(false)
    expect(second.database.handle.prepare(sql)).not.toBe(statement)
    second.database.close()
  })

  it('reduz o número de prepares em um fluxo típico', () => {
    const uncached = openUncached(tempPath())
    let before: number
    try {
      uncached.reset()
      workload(createMemoryRepository(uncached.db))
      before = uncached.prepared()
    } finally {
      uncached.db.close()
    }

    const counter = countingOpener()
    const opened = openMemoryDatabase({ path: tempPath(), opener: counter.opener })
    expect(opened.ok).toBe(true)
    if (!opened.ok) return
    let after: number
    try {
      counter.reset()
      workload(createMemoryRepository(opened.database.handle))
      after = counter.prepared()
    } finally {
      opened.database.close()
    }

    // Sem cache: ~1 prepare por chamada. Com cache: só os SQL únicos do fluxo.
    expect(after).toBeLessThan(before)
    expect(after * 5).toBeLessThan(before)
    if (process.env.MEMORY_BENCH === '1') {
      process.stdout.write(
        `MEMORY_PREPARE_JSON ${JSON.stringify({ before, after, ratio: before / after })}\n`
      )
    }
  })
})
