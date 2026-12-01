import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, describe, expect, it } from 'vitest'
import { checkpointMemoryDb, openMemoryDatabase, optimizeMemoryDb } from './db'
import { createMemoryRepository } from './repository'
import { nodeSqliteOpener } from './testing/nodeSqlite'

const dirs: string[] = []

function tempPath(): string {
  const dir = mkdtempSync(join(tmpdir(), 'absolem-manutencao-'))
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

interface FakeDatabase {
  db: Parameters<typeof checkpointMemoryDb>[0]
  execs: string[]
  prepares: string[]
}

function fakeDatabase(): FakeDatabase {
  const execs: string[] = []
  const prepares: string[] = []
  return {
    execs,
    prepares,
    db: {
      exec: (sql) => {
        execs.push(sql)
      },
      prepare: (sql) => {
        prepares.push(sql)
        return {
          run: () => ({ changes: 0, lastInsertRowid: 0 }),
          get: () => undefined,
          all: () => []
        }
      },
      close: () => undefined
    }
  }
}

describe('manutenção do banco de memória', () => {
  it('checkpointMemoryDb executa wal_checkpoint(TRUNCATE)', () => {
    const fake = fakeDatabase()
    expect(checkpointMemoryDb(fake.db)).toBe(true)
    expect(fake.execs).toContain('PRAGMA wal_checkpoint(TRUNCATE)')
  })

  it('optimizeMemoryDb executa optimize e ANALYZE opcional', () => {
    const fake = fakeDatabase()
    expect(optimizeMemoryDb(fake.db)).toBe(true)
    expect(fake.execs).toContain('PRAGMA optimize')
    expect(fake.execs).not.toContain('ANALYZE')

    expect(optimizeMemoryDb(fake.db, { analyze: true })).toBe(true)
    expect(fake.execs).toContain('ANALYZE')
  })

  it('checkpoint e optimize são no-op sem handle e com banco fechado', () => {
    expect(checkpointMemoryDb(null)).toBe(false)
    expect(checkpointMemoryDb(undefined)).toBe(false)
    expect(optimizeMemoryDb(null)).toBe(false)

    const opened = openMemoryDatabase({ path: tempPath(), opener: nodeSqliteOpener })
    expect(opened.ok).toBe(true)
    if (!opened.ok) return
    opened.database.close()

    expect(() => checkpointMemoryDb(opened.database.handle)).not.toThrow()
    expect(checkpointMemoryDb(opened.database.handle)).toBe(false)
    // A forma `MemoryDatabase` também é aceita e respeita o estado fechado.
    expect(checkpointMemoryDb(opened.database)).toBe(false)
    expect(optimizeMemoryDb(opened.database.handle)).toBe(false)
  })

  it('checkpoint roda em banco real e optimize é idempotente', () => {
    const opened = openMemoryDatabase({ path: tempPath(), opener: nodeSqliteOpener })
    expect(opened.ok).toBe(true)
    if (!opened.ok) return
    const repo = createMemoryRepository(opened.database.handle)
    try {
      repo.insert({ kind: 'fact', content: 'Fato para manutenção', tags: ['manutencao'] })

      expect(checkpointMemoryDb(opened.database.handle)).toBe(true)
      expect(checkpointMemoryDb(opened.database)).toBe(true)

      expect(optimizeMemoryDb(opened.database.handle)).toBe(true)
      expect(optimizeMemoryDb(opened.database.handle)).toBe(true)
      expect(optimizeMemoryDb(opened.database.handle, { analyze: true })).toBe(true)

      // O conteúdo continua legível e buscável depois da manutenção.
      expect(repo.list().total).toBe(1)
      expect(repo.search('manutenção').map((memory) => memory.content)).toEqual([
        'Fato para manutenção'
      ])
    } finally {
      opened.database.close()
    }
  })
})
