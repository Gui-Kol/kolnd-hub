import { beforeEach, describe, expect, it, vi } from 'vitest'
import { IPC } from '../../shared/ipc'
import {
  MEMORY_CONTENT_MAX,
  MEMORY_REMOVE_ALL_CONFIRM,
  type MemoryRecord
} from '../../shared/memory'

vi.mock('electron', () => ({ ipcMain: { handle: vi.fn() } }))

const { createMemoryHandlers } = await import('./memory')
type MemoryPayloadHandler = import('./memory').MemoryPayloadHandler

function record(kind: MemoryRecord['kind'] = 'fact', content = 'Fato'): MemoryRecord {
  return {
    id: 'mem-1',
    kind,
    content,
    tags: [],
    confidence: 0.8,
    source: 'manual',
    createdAt: 1,
    updatedAt: 1,
    lastUsedAt: null,
    useCount: 0,
    expiresAt: null,
    pinned: false
  }
}

interface FakeService {
  list: ReturnType<typeof vi.fn>
  archived: ReturnType<typeof vi.fn>
  maintenance: ReturnType<typeof vi.fn>
  search: ReturnType<typeof vi.fn>
  create: ReturnType<typeof vi.fn>
  update: ReturnType<typeof vi.fn>
  remove: ReturnType<typeof vi.fn>
  removeAll: ReturnType<typeof vi.fn>
  stats: ReturnType<typeof vi.fn>
  exportFile: ReturnType<typeof vi.fn>
  importFile: ReturnType<typeof vi.fn>
  recordAudit: ReturnType<typeof vi.fn>
}

let service: FakeService
let handlers: Record<string, MemoryPayloadHandler>

function makeService(): FakeService {
  return {
    list: vi.fn(() => ({ memories: [record()], total: 3 })),
    archived: vi.fn(() => []),
    maintenance: vi.fn(() => []),
    search: vi.fn(() => [record()]),
    create: vi.fn(() => record()),
    update: vi.fn(() => record()),
    remove: vi.fn(() => true),
    removeAll: vi.fn(() => ({ removed: 2, turns: 1, sessions: 1 })),
    stats: vi.fn(() => ({})),
    exportFile: vi.fn(async () => ({ ok: true, canceled: false, filePath: 'C:\\mem.json' })),
    importFile: vi.fn(async () => ({ ok: true, canceled: false, imported: 1 })),
    recordAudit: vi.fn()
  }
}

function call(channel: string, payload?: unknown): unknown {
  const handler = handlers[channel]
  if (!handler) throw new Error(`handler ausente: ${channel}`)
  return handler(payload)
}

beforeEach(() => {
  service = makeService()
  handlers = createMemoryHandlers(service)
})

describe('IPC de memória: list', () => {
  it('sem payload usa os defaults e calcula hasMore', () => {
    const result = call(IPC.memoryList) as {
      ok: true
      memories: MemoryRecord[]
      total: number
      hasMore: boolean
    }

    expect(result.ok).toBe(true)
    expect(result.total).toBe(3)
    expect(result.hasMore).toBe(true)
    expect(service.list).toHaveBeenCalledWith({})
    expect(service.archived).toHaveBeenCalledWith(50)
    expect(service.maintenance).toHaveBeenCalledWith(20)
  })

  it('aceita todos os filtros válidos', () => {
    call(IPC.memoryList, {
      query: 'café',
      kind: 'preference',
      sort: 'usage',
      offset: 2,
      limit: 10
    })

    expect(service.list).toHaveBeenCalledWith({
      query: 'café',
      kind: 'preference',
      sort: 'usage',
      offset: 2,
      limit: 10
    })
  })

  it('recusa payload e cada filtro inválido', () => {
    const invalid: unknown[] = [
      'lista',
      [],
      { extra: true },
      { query: 7 },
      { query: 'a'.repeat(501) },
      { kind: 'segredo' },
      { sort: 'aleatoria' },
      { offset: -1 },
      { offset: 1.5 },
      { limit: 0 },
      { limit: 501 },
      { limit: 2.5 }
    ]

    for (const payload of invalid) {
      expect(call(IPC.memoryList, payload)).toMatchObject({ ok: false })
    }
    expect(service.list).not.toHaveBeenCalled()
  })

  it('hasMore fica falso na última página', () => {
    service.list.mockReturnValue({ memories: [record()], total: 3 })
    const result = call(IPC.memoryList, { offset: 2, limit: 1 }) as { hasMore: boolean }
    expect(result.hasMore).toBe(false)
  })
})

describe('IPC de memória: search', () => {
  it('aceita query e limite padrão', () => {
    const result = call(IPC.memorySearch, { query: '  café  ' }) as { ok: true }
    expect(result.ok).toBe(true)
    expect(service.search).toHaveBeenCalledWith('café', 50)
  })

  it('aceita limite explícito', () => {
    call(IPC.memorySearch, { query: 'café', limit: 200 })
    expect(service.search).toHaveBeenCalledWith('café', 200)
  })

  it('recusa payload, campo desconhecido, query e limite inválidos', () => {
    const invalid: unknown[] = [
      'x',
      {},
      { query: 'x', extra: 1 },
      { query: '   ' },
      { query: 'a'.repeat(501) },
      { query: 'x', limit: 0 },
      { query: 'x', limit: 201 },
      { query: 'x', limit: 1.5 },
      { query: 'x', limit: '10' }
    ]

    for (const payload of invalid) {
      expect(call(IPC.memorySearch, payload)).toMatchObject({ ok: false })
    }
    expect(service.search).not.toHaveBeenCalled()
  })

  it('exceção do serviço vira erro', () => {
    service.search.mockImplementation(() => {
      throw new Error('banco fechado')
    })
    expect(call(IPC.memorySearch, { query: 'x' })).toEqual({
      ok: false,
      error: 'banco fechado'
    })
  })
})

describe('IPC de memória: create', () => {
  it('normaliza todos os campos e audita', () => {
    const result = call(IPC.memoryCreate, {
      kind: 'fact',
      content: '  Fato novo  ',
      tags: ['a', 'b'],
      confidence: 0.5,
      expiresAt: 1234.9,
      pinned: true
    }) as { ok: true }

    expect(result.ok).toBe(true)
    expect(service.create).toHaveBeenCalledWith({
      kind: 'fact',
      content: 'Fato novo',
      source: 'manual',
      tags: ['a', 'b'],
      confidence: 0.5,
      expiresAt: 1234,
      pinned: true
    })
    expect(service.recordAudit).toHaveBeenCalledWith('create', 'mem-1', 'fact')
  })

  it('aceita expiresAt nulo', () => {
    call(IPC.memoryCreate, { kind: 'temporary', content: 'x', expiresAt: null })
    expect(service.create).toHaveBeenCalledWith(expect.objectContaining({ expiresAt: null }))
  })

  it('recusa payload, campos desconhecidos e valores fora do contrato', () => {
    const invalid: unknown[] = [
      null,
      'memória',
      {},
      { kind: 'fact', content: 'x', extra: 1 },
      { kind: 'segredo', content: 'x' },
      { kind: 'fact', content: '   ' },
      { kind: 'fact', content: 'a'.repeat(MEMORY_CONTENT_MAX + 1) },
      { kind: 'fact', content: 'x', tags: 'a' },
      { kind: 'fact', content: 'x', tags: [1] },
      { kind: 'fact', content: 'x', confidence: -0.1 },
      { kind: 'fact', content: 'x', confidence: 1.1 },
      { kind: 'fact', content: 'x', confidence: Number.NaN },
      { kind: 'fact', content: 'x', expiresAt: 0 },
      { kind: 'fact', content: 'x', expiresAt: 'amanhã' },
      { kind: 'fact', content: 'x', pinned: 'sim' }
    ]

    for (const payload of invalid) {
      expect(call(IPC.memoryCreate, payload)).toMatchObject({ ok: false })
    }
    expect(service.create).not.toHaveBeenCalled()
  })
})

describe('IPC de memória: update', () => {
  it('aplica só os campos presentes e audita', () => {
    call(IPC.memoryUpdate, {
      id: '  mem-1  ',
      patch: { kind: 'profile', content: 'Novo', tags: [], confidence: 0, pinned: false }
    })

    expect(service.update).toHaveBeenCalledWith('mem-1', {
      kind: 'profile',
      content: 'Novo',
      tags: [],
      confidence: 0,
      pinned: false
    })
    expect(service.recordAudit).toHaveBeenCalledWith('update', 'mem-1', 'fact')
  })

  it('memória inexistente devolve erro e não audita', () => {
    service.update.mockReturnValue(null)

    expect(call(IPC.memoryUpdate, { id: 'mem-1', patch: {} })).toEqual({
      ok: false,
      error: 'Memória não encontrada.'
    })
    expect(service.recordAudit).not.toHaveBeenCalled()
  })

  it('recusa payload, id e patch inválidos', () => {
    const invalid: unknown[] = [
      null,
      [],
      {},
      { id: '', patch: {} },
      { id: 'mem-1' },
      { id: 'mem-1', patch: 'x' },
      { id: 'mem-1', patch: {}, extra: 1 },
      { id: 'mem-1', patch: { kind: 'segredo' } },
      { id: 'mem-1', patch: { content: '  ' } },
      { id: 'mem-1', patch: { tags: [1] } },
      { id: 'mem-1', patch: { confidence: 2 } },
      { id: 'mem-1', patch: { expiresAt: -1 } },
      { id: 'mem-1', patch: { pinned: 1 } }
    ]

    for (const payload of invalid) {
      expect(call(IPC.memoryUpdate, payload)).toMatchObject({ ok: false })
    }
    expect(service.update).not.toHaveBeenCalled()
  })
})

describe('IPC de memória: remove e remove-all', () => {
  it('remove só audita quando algo saiu', () => {
    expect(call(IPC.memoryRemove, { id: 'mem-1' })).toEqual({ ok: true, removed: true })
    expect(service.recordAudit).toHaveBeenCalledWith('remove', 'mem-1', null)

    service.remove.mockReturnValue(false)
    expect(call(IPC.memoryRemove, { id: 'mem-2' })).toEqual({ ok: true, removed: false })
    expect(service.recordAudit).toHaveBeenCalledTimes(1)
  })

  it('remove recusa payload inválido', () => {
    for (const payload of [null, 'id', {}, { id: '' }, { id: 'x', extra: 1 }]) {
      expect(call(IPC.memoryRemove, payload)).toMatchObject({ ok: false })
    }
    expect(service.remove).not.toHaveBeenCalled()
  })

  it('remove-all exige confirmação literal', () => {
    expect(
      call(IPC.memoryRemoveAll, { confirm: MEMORY_REMOVE_ALL_CONFIRM, includeTurns: true })
    ).toEqual({ ok: true, removed: 2, turns: 1, sessions: 1 })
    expect(service.removeAll).toHaveBeenCalledWith({ includeTurns: true })
    expect(service.recordAudit).toHaveBeenCalledWith('remove-all', null, null)
  })

  it('remove-all recusa payload e confirmação incorreta', () => {
    const invalid: unknown[] = [
      null,
      'tudo',
      {},
      { confirm: 'apagar tudo' },
      { confirm: MEMORY_REMOVE_ALL_CONFIRM, extra: 1 },
      { confirm: MEMORY_REMOVE_ALL_CONFIRM, includeTurns: 'sim' }
    ]

    for (const payload of invalid) {
      expect(call(IPC.memoryRemoveAll, payload)).toMatchObject({ ok: false })
    }
    expect(service.removeAll).not.toHaveBeenCalled()
  })
})

describe('IPC de memória: stats', () => {
  it('só aceita payload vazio', () => {
    expect(call(IPC.memoryStats)).toMatchObject({ ok: true })
    expect(call(IPC.memoryStats, { extra: 1 })).toMatchObject({ ok: false })
    expect(call(IPC.memoryStats, null)).toMatchObject({ ok: true })
  })
})

describe('IPC de memória: export/import', () => {
  it('export default sem transcrições e audita o sucesso', async () => {
    await expect(call(IPC.memoryExport)).resolves.toEqual({
      ok: true,
      canceled: false,
      filePath: 'C:\\mem.json'
    })
    expect(service.exportFile).toHaveBeenCalledWith({ includeTranscripts: false })
    expect(service.recordAudit).toHaveBeenCalledWith('export', null, null)
  })

  it('export não audita cancelamento', async () => {
    service.exportFile.mockResolvedValue({ ok: true, canceled: true })
    await call(IPC.memoryExport, { includeTranscripts: true })
    expect(service.recordAudit).not.toHaveBeenCalled()
  })

  it('export recusa payload e converte exceção em erro', async () => {
    expect(await call(IPC.memoryExport, 'x')).toMatchObject({ ok: false })
    expect(await call(IPC.memoryExport, { extra: 1 })).toMatchObject({ ok: false })
    expect(await call(IPC.memoryExport, { includeTranscripts: 'sim' })).toMatchObject({ ok: false })
    expect(service.exportFile).not.toHaveBeenCalled()

    service.exportFile.mockRejectedValue(new Error('sem disco'))
    await expect(call(IPC.memoryExport)).resolves.toEqual({ ok: false, error: 'sem disco' })
  })

  it('import audita sucesso e recusa payload', async () => {
    await expect(call(IPC.memoryImport)).resolves.toEqual({
      ok: true,
      canceled: false,
      imported: 1
    })
    expect(service.recordAudit).toHaveBeenCalledWith('import', null, null)

    expect(await call(IPC.memoryImport, { extra: 1 })).toMatchObject({ ok: false })
    expect(service.importFile).toHaveBeenCalledTimes(1)
  })

  it('import cancelado não audita e exceção vira erro', async () => {
    service.importFile.mockResolvedValue({ ok: true, canceled: true })
    await call(IPC.memoryImport)
    expect(service.recordAudit).not.toHaveBeenCalled()

    service.importFile.mockRejectedValue(new Error('arquivo inválido'))
    await expect(call(IPC.memoryImport)).resolves.toEqual({
      ok: false,
      error: 'arquivo inválido'
    })
  })
})
