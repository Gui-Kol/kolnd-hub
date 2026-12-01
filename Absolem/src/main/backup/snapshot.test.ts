import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  checkpointMemoryDb,
  openMemoryDatabase,
  type MemoryDatabase,
  type MemoryDbOpenResult
} from '../memory/db'
import { createMemoryRepository } from '../memory/repository'
import { nodeSqliteOpener, nodeSqliteReadonlyOpener } from '../memory/testing/nodeSqlite'
import {
  CONFIG_SNAPSHOT_PREFIX,
  MEMORY_SNAPSHOT_PREFIX,
  SNAPSHOT_RETENTION,
  configSignature,
  createConfigSnapshot,
  createMemorySnapshot,
  databaseSignature,
  restoreLatestSnapshot,
  verifyBackup,
  type MemorySnapshotOptions
} from './snapshot'

const dirs: string[] = []

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'absolem-backup-'))
  dirs.push(dir)
  return dir
}

function openTestDb(dir: string): MemoryDatabase {
  const opened = openMemoryDatabase({
    path: join(dir, 'memory.sqlite'),
    opener: nodeSqliteOpener
  })
  if (!opened.ok) throw new Error(`falha ao abrir banco de teste: ${opened.error}`)
  return opened.database
}

function options(dir: string, now?: () => Date): MemorySnapshotOptions {
  return {
    userDataDir: dir,
    readonlyOpener: nodeSqliteReadonlyOpener,
    ...(now ? { now } : {})
  }
}

function memorySnapshots(dir: string): string[] {
  const backups = join(dir, 'backups')
  try {
    return readdirSync(backups).filter(
      (name) => name.startsWith(MEMORY_SNAPSHOT_PREFIX) && name.endsWith('.sqlite')
    )
  } catch {
    return []
  }
}

function configSnapshots(dir: string): string[] {
  const backups = join(dir, 'backups')
  try {
    return readdirSync(backups).filter(
      (name) => name.startsWith(CONFIG_SNAPSHOT_PREFIX) && name.endsWith('.json')
    )
  } catch {
    return []
  }
}

function contentsIn(path: string): string[] {
  const handle = nodeSqliteReadonlyOpener(path)
  try {
    const rows = handle.prepare('SELECT content FROM memories ORDER BY content').all()
    return rows.map((row) => (row as { content: string }).content)
  } finally {
    handle.close()
  }
}

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true })
    } catch {
      // Windows pode manter um arquivo aberto por alguns ms
    }
  }
})

describe('snapshot da memória', () => {
  it('cria snapshot íntegro com o conteúdo consolidado do banco', () => {
    const dir = tempDir()
    const database = openTestDb(dir)
    try {
      const repo = createMemoryRepository(database.handle)
      repo.insert({ kind: 'fact', content: 'Gosta de café sem açúcar', tags: ['café'] })

      const result = createMemorySnapshot(database.handle, options(dir))

      expect(result.ok).toBe(true)
      expect(result.created).toBe(true)
      if (!result.ok || !result.path) return
      expect(existsSync(result.path)).toBe(true)
      expect(verifyBackup(result.path, { readonlyOpener: nodeSqliteReadonlyOpener })).toEqual({
        ok: true
      })
      expect(contentsIn(result.path)).toEqual(['Gosta de café sem açúcar'])
    } finally {
      database.close()
    }
  })

  it('retenção mantém os 5 mais novos e apaga os antigos depois do rename', () => {
    const dir = tempDir()
    const database = openTestDb(dir)
    try {
      const repo = createMemoryRepository(database.handle)
      repo.insert({ kind: 'fact', content: 'Fato para retenção' })
      let clock = Date.parse('2026-01-01T00:00:00.000Z')
      const now = (): Date => {
        clock += 1000
        return new Date(clock)
      }

      const paths: string[] = []
      for (let index = 0; index < SNAPSHOT_RETENTION + 2; index += 1) {
        const result = createMemorySnapshot(database.handle, options(dir, now))
        expect(result.ok).toBe(true)
        if (result.path) paths.push(result.path)
      }

      expect(memorySnapshots(dir)).toHaveLength(SNAPSHOT_RETENTION)
      expect(existsSync(paths[0] ?? '')).toBe(false)
      expect(existsSync(paths[1] ?? '')).toBe(false)
      expect(existsSync(paths[2] ?? '')).toBe(true)
      expect(existsSync(paths[paths.length - 1] ?? '')).toBe(true)
    } finally {
      database.close()
    }
  })

  it('verifyBackup recusa arquivo inexistente ou corrompido sem lançar', () => {
    const dir = tempDir()
    const missing = join(dir, 'nao-existe.sqlite')
    expect(() => verifyBackup(missing, { readonlyOpener: nodeSqliteReadonlyOpener })).not.toThrow()
    expect(verifyBackup(missing, { readonlyOpener: nodeSqliteReadonlyOpener }).ok).toBe(false)

    const corrupt = join(dir, 'corrompido.sqlite')
    writeFileSync(corrupt, 'isto não é um banco SQLite')
    const result = verifyBackup(corrupt, { readonlyOpener: nodeSqliteReadonlyOpener })
    expect(result.ok).toBe(false)
    expect(result.error).toBeTruthy()
  })

  it('assinatura muda quando o banco altera (heurística do timer)', () => {
    const dir = tempDir()
    const database = openTestDb(dir)
    try {
      const before = databaseSignature(database.path)
      createMemoryRepository(database.handle).insert({
        kind: 'fact',
        content: 'Mudança que invalida a assinatura'
      })
      checkpointMemoryDb(database.handle)
      expect(databaseSignature(database.path)).not.toBe(before)
    } finally {
      database.close()
    }
  })
})

describe('restore do snapshot de memória', () => {
  it('restaura o snapshot mais novo e preserva o banco anterior', () => {
    const dir = tempDir()
    const database = openTestDb(dir)
    const repo = createMemoryRepository(database.handle)
    repo.insert({ kind: 'fact', content: 'antes do snapshot' })
    const snapshot = createMemorySnapshot(database.handle, options(dir))
    expect(snapshot.ok).toBe(true)
    repo.insert({ kind: 'fact', content: 'depois do snapshot' })

    const result = restoreLatestSnapshot({
      ...options(dir),
      checkpoint: () => checkpointMemoryDb(database.handle),
      close: () => database.close(),
      open: (path): MemoryDbOpenResult => openMemoryDatabase({ path, opener: nodeSqliteOpener })
    })

    expect(result.ok).toBe(true)
    if (!result.ok) return
    try {
      const restored = createMemoryRepository(result.database.handle)
        .list({ limit: 10 })
        .memories.map((memory) => memory.content)
      expect(restored).toContain('antes do snapshot')
      expect(restored).not.toContain('depois do snapshot')
      expect(existsSync(result.previousPath)).toBe(true)
      expect(contentsIn(result.previousPath)).toContain('depois do snapshot')
    } finally {
      result.database.close()
    }
  })

  it('faz rollback quando o banco restaurado não abre', () => {
    const dir = tempDir()
    const database = openTestDb(dir)
    const repo = createMemoryRepository(database.handle)
    repo.insert({ kind: 'fact', content: 'original' })
    const snapshot = createMemorySnapshot(database.handle, options(dir))
    expect(snapshot.ok).toBe(true)
    if (!snapshot.ok || !snapshot.path) return
    repo.insert({ kind: 'fact', content: 'alteração posterior' })

    const result = restoreLatestSnapshot({
      ...options(dir),
      checkpoint: () => checkpointMemoryDb(database.handle),
      close: () => database.close(),
      open: () => ({ ok: false, error: 'falha simulada no open' })
    })

    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.rolledBack).toBe(true)
    expect(result.error).toContain('falha simulada no open')
    // O snapshot voltou ao nome original e o banco pré-restore está no lugar.
    expect(existsSync(snapshot.path)).toBe(true)

    const reopened = openMemoryDatabase({
      path: join(dir, 'memory.sqlite'),
      opener: nodeSqliteOpener
    })
    expect(reopened.ok).toBe(true)
    if (!reopened.ok) return
    try {
      const contents = createMemoryRepository(reopened.database.handle)
        .list({ limit: 10 })
        .memories.map((memory) => memory.content)
      expect(contents).toContain('original')
      expect(contents).toContain('alteração posterior')
    } finally {
      reopened.database.close()
    }
  })

  it('backup inválido é recusado antes de fechar a conexão ativa', () => {
    const dir = tempDir()
    const database = openTestDb(dir)
    try {
      const repo = createMemoryRepository(database.handle)
      repo.insert({ kind: 'fact', content: 'banco ativo intacto' })
      const snapshot = createMemorySnapshot(database.handle, options(dir))
      expect(snapshot.ok).toBe(true)
      if (!snapshot.ok || !snapshot.path) return
      writeFileSync(snapshot.path, 'snapshot corrompido de propósito')

      const close = vi.fn()
      const result = restoreLatestSnapshot({
        ...options(dir),
        close,
        open: (path): MemoryDbOpenResult => openMemoryDatabase({ path, opener: nodeSqliteOpener })
      })

      expect(result.ok).toBe(false)
      if (result.ok) return
      expect(result.error).toContain('integridade')
      expect(close).not.toHaveBeenCalled()
      // A conexão ativa nunca foi fechada; a memória continua legível.
      expect(repo.list({ limit: 10 }).memories.map((memory) => memory.content)).toEqual([
        'banco ativo intacto'
      ])
    } finally {
      database.close()
    }
  })
})

describe('snapshot da configuração', () => {
  it('copia o config.json validado e mantém os 5 mais novos', () => {
    const dir = tempDir()
    const configPath = join(dir, 'config.json')
    writeFileSync(
      configPath,
      JSON.stringify({ memory: { enabled: true }, schemaVersion: 1 }),
      'utf8'
    )
    let clock = Date.parse('2026-02-01T00:00:00.000Z')
    const now = (): Date => {
      clock += 1000
      return new Date(clock)
    }

    const paths: string[] = []
    for (let index = 0; index < SNAPSHOT_RETENTION + 2; index += 1) {
      const result = createConfigSnapshot({ ...options(dir, now), configPath })
      expect(result.ok).toBe(true)
      expect(result.created).toBe(true)
      if (result.path) paths.push(result.path)
    }

    expect(configSnapshots(dir)).toHaveLength(SNAPSHOT_RETENTION)
    expect(existsSync(paths[0] ?? '')).toBe(false)
    expect(existsSync(paths[1] ?? '')).toBe(false)
    const latest = paths[paths.length - 1]
    expect(latest).toBeTruthy()
    if (!latest) return
    const parsed = JSON.parse(readFileSync(latest, 'utf8')) as {
      memory?: { enabled?: boolean }
    }
    expect(parsed.memory?.enabled).toBe(true)
  })

  it('config inválida ou ausente não cria snapshot', () => {
    const dir = tempDir()
    const configPath = join(dir, 'config.json')

    const missing = createConfigSnapshot({ ...options(dir), configPath })
    expect(missing.ok).toBe(false)
    expect(missing.created).toBe(false)
    expect(configSnapshots(dir)).toHaveLength(0)

    writeFileSync(configPath, '{ isto não é json', 'utf8')
    const invalid = createConfigSnapshot({ ...options(dir), configPath })
    expect(invalid.ok).toBe(false)
    expect(invalid.created).toBe(false)
    expect(configSnapshots(dir)).toHaveLength(0)
  })

  it('assinatura do config muda quando o arquivo é reescrito', () => {
    const dir = tempDir()
    const configPath = join(dir, 'config.json')
    writeFileSync(configPath, JSON.stringify({ a: 1 }), 'utf8')
    const before = configSignature(configPath)
    writeFileSync(configPath, JSON.stringify({ a: 1, b: 'mais conteúdo' }), 'utf8')
    expect(configSignature(configPath)).not.toBe(before)
  })
})
