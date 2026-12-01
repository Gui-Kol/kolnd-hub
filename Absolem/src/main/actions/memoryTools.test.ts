import { describe, expect, it, vi } from 'vitest'
import type { MemoryRecord } from '../../shared/memory'
import type { MemoryService } from '../ipc/memory'
import type { NewMemoryInput } from '../memory/repository'
import type { ToolEntry, ToolHandler } from '../gemini/tools/internal'
import { createToolRegistry } from '../gemini/tools/registry'
import { createMemoryTools } from './memoryTools'

vi.mock('../memory/instance', () => ({
  getMemoryRuntime: () => null
}))

function memory(id: string, content: string, overrides: Partial<MemoryRecord> = {}): MemoryRecord {
  return {
    id,
    kind: 'fact',
    content,
    tags: [],
    confidence: 1,
    source: 'user',
    createdAt: 1,
    updatedAt: 1,
    lastUsedAt: null,
    useCount: 0,
    expiresAt: null,
    pinned: false,
    ...overrides
  }
}

function fakeService(initial: MemoryRecord[] = []): {
  service: MemoryService
  memories: MemoryRecord[]
  search: ReturnType<typeof vi.fn>
  create: ReturnType<typeof vi.fn>
  remove: ReturnType<typeof vi.fn>
  list: ReturnType<typeof vi.fn>
} {
  const memories = [...initial]
  const create = vi.fn((input: NewMemoryInput) => {
    const record = memory(`new-${memories.length + 1}`, String(input.content), {
      kind: input.kind as MemoryRecord['kind'],
      tags: Array.isArray(input.tags) ? input.tags.map(String) : []
    })
    memories.push(record)
    return record
  })
  const remove = vi.fn((id: string) => {
    const index = memories.findIndex((item) => item.id === id)
    if (index < 0) return false
    memories.splice(index, 1)
    return true
  })
  const list = vi.fn((query: { limit?: number } = {}) => ({
    memories: memories.slice(0, query.limit ?? memories.length),
    total: memories.length
  }))
  const search = vi.fn((query: string, limit = 50) =>
    memories.filter((item) => item.content.includes(query)).slice(0, limit)
  )
  const service: MemoryService = {
    list,
    archived: () => [],
    maintenance: () => [],
    search,
    create,
    update: () => null,
    remove,
    removeAll: () => ({ removed: 0, turns: 0, sessions: 0 }),
    stats: () =>
      ({
        total: memories.length,
        byKind: { fact: 0, preference: 0, profile: 0, temporary: 0 },
        oldest: null,
        newest: null,
        pinned: 0,
        approxBytes: 0,
        lastExtractionAt: null,
        lastConsolidationAt: null,
        maintenance: []
      }) as ReturnType<MemoryService['stats']>,
    exportFile: async () => ({ ok: true, canceled: true }),
    importFile: async () => ({ ok: true, canceled: true }),
    recordAudit: () => undefined
  }
  return { service, memories, search, create, remove, list }
}

function setup(initial: MemoryRecord[] = []): {
  entries: ToolEntry[]
  service: MemoryService
  memories: MemoryRecord[]
  search: ReturnType<typeof vi.fn>
  create: ReturnType<typeof vi.fn>
  remove: ReturnType<typeof vi.fn>
  list: ReturnType<typeof vi.fn>
  call: (name: string, args: Record<string, unknown>) => Promise<unknown>
} {
  const fake = fakeService(initial)
  const entries = createMemoryTools({ getService: () => fake.service })
  const registry = createToolRegistry()
  for (const entry of entries) expect(registry.registerTool(entry.definition).ok).toBe(true)
  const handlers = new Map<string, ToolHandler>(
    entries.map((entry) => [entry.definition.name, entry.handler])
  )
  return {
    entries,
    ...fake,
    call: async (name, args) => {
      const handler = handlers.get(name)
      if (!handler) throw new Error(`handler ausente: ${name}`)
      return handler(args)
    }
  }
}

describe('ferramentas de memória', () => {
  it('registra remember/search como internas e forget com memory.delete sensível', () => {
    const { entries } = setup()
    const byName = new Map(entries.map((entry) => [entry.definition.name, entry.definition]))

    expect(byName.get('remember')).toMatchObject({
      category: 'internal',
      sensitive: false
    })
    expect(byName.get('search_memories')).toMatchObject({
      category: 'internal',
      sensitive: false
    })
    expect(byName.get('forget')).toMatchObject({
      category: 'memory.delete',
      sensitive: true
    })
  })

  it('remember grava com source user e confiança 1', async () => {
    const { call, create, memories } = setup()

    const result = (await call('remember', { content: 'Prefere café sem açúcar' })) as {
      id: string
      kind: string
      content: string
    }

    expect(create).toHaveBeenCalledWith({
      kind: 'fact',
      content: 'Prefere café sem açúcar',
      tags: [],
      confidence: 1,
      source: 'user'
    })
    expect(result).toMatchObject({
      id: 'new-1',
      kind: 'fact',
      content: 'Prefere café sem açúcar'
    })
    expect(memories).toHaveLength(1)
  })

  it('remember aceita kind e tags válidos', async () => {
    const { call, create } = setup()

    await call('remember', {
      content: 'Trabalha na Kolnd',
      kind: 'profile',
      tags: ['trabalho', 'kolnd']
    })

    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'profile', tags: ['trabalho', 'kolnd'] })
    )
  })

  it('remember recusa vazio, segredo, kind inválido e tags demais', async () => {
    const { call, create } = setup()

    await expect(call('remember', { content: '   ' })).rejects.toThrow('conteúdo está vazio')
    await expect(call('remember', { content: 'minha senha: abc12345' })).rejects.toThrow(
      'não registro segredos'
    )
    await expect(call('remember', { content: 'ok', kind: 'segredo' })).rejects.toThrow(
      'tipo de memória inválido'
    )
    await expect(
      call('remember', {
        content: 'ok',
        tags: ['1', '2', '3', '4', '5', '6', '7', '8', '9']
      })
    ).rejects.toThrow('no máximo 8 tags')
    expect(create).not.toHaveBeenCalled()
  })

  it('search_memories usa limite padrão 10 e devolve só campos públicos', async () => {
    const { call, search } = setup([memory('m1', 'Gosta de café')])

    const result = (await call('search_memories', { query: 'café' })) as {
      memories: Array<Record<string, unknown>>
      count: number
    }

    expect(search).toHaveBeenCalledWith('café', 10)
    expect(result.count).toBe(1)
    expect(result.memories[0]).toEqual({
      id: 'm1',
      kind: 'fact',
      content: 'Gosta de café',
      tags: [],
      confidence: 1,
      pinned: false
    })
  })

  it('search_memories valida limite e query', async () => {
    const { call } = setup()

    await expect(call('search_memories', { query: 'x', limit: 21 })).rejects.toThrow('entre 1 e 20')
    await expect(call('search_memories', { query: '  ' })).rejects.toThrow('informe o que procurar')
  })

  it('forget apaga por id', async () => {
    const { call, remove, memories } = setup([memory('m1', 'Gosta de café')])

    const result = (await call('forget', { id: 'm1' })) as { id: string }
    expect(remove).toHaveBeenCalledWith('m1')
    expect(result.id).toBe('m1')
    expect(memories).toHaveLength(0)
  })

  it('forget apaga por conteúdo exato normalizado', async () => {
    const { call, remove } = setup([
      memory('m1', 'Gosta de café'),
      memory('m2', 'Trabalha na Kolnd')
    ])

    const result = (await call('forget', { content: '  gosta   de CAFÉ ' })) as { id: string }
    expect(remove).toHaveBeenCalledWith('m1')
    expect(result.id).toBe('m1')
  })

  it('forget recusa conteúdo ausente, ambíguo ou id inexistente', async () => {
    const { call, remove } = setup([memory('m1', 'Gosta de café'), memory('m2', 'Gosta de café')])

    await expect(call('forget', {})).rejects.toThrow('informe o id ou o conteúdo')
    await expect(call('forget', { id: 'm1', content: 'Gosta de café' })).rejects.toThrow(
      'informe apenas um'
    )
    await expect(call('forget', { content: 'não existe' })).rejects.toThrow(
      'nenhuma memória corresponde'
    )
    await expect(call('forget', { content: 'Gosta de café' })).rejects.toThrow(
      'memórias correspondem'
    )
    await expect(call('forget', { id: 'ausente' })).rejects.toThrow('memória não encontrada')
    expect(remove).toHaveBeenCalledWith('ausente')
    expect(remove).toHaveBeenCalledTimes(1)
  })
})
