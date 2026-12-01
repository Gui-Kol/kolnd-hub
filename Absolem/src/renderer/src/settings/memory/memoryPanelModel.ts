import type {
  SimpleResult,
  StoreGetResult,
  MemoryExportResult,
  MemoryCreateResult,
  MemoryImportResult,
  MemoryListResult,
  MemoryRemoveAllResult,
  MemoryRemoveResult,
  MemorySearchResult,
  MemoryStatsResult,
  MemoryUpdateResult,
  MemoryListRequest
} from '../../../../shared/ipc'
import type { MemoryConfig, StoreKey } from '../../../../shared/config'
import { MEMORY_NOTE_MAX, type MemoryKind, type MemoryRecord } from '../../../../shared/memory'

/**
 * Modelo não visual do painel de memória: tipos de API, leitura de
 * configuração, paginação e formatadores puros.
 */

export interface MemoryPanelApi {
  list: (request?: MemoryListRequest) => Promise<MemoryListResult>
  search: (request: { query: string; limit?: number }) => Promise<MemorySearchResult>
  create: (request: {
    kind: MemoryKind
    content: string
    tags?: string[]
  }) => Promise<MemoryCreateResult>
  update: (request: {
    id: string
    patch: { content?: string; tags?: string[]; pinned?: boolean; kind?: MemoryKind }
  }) => Promise<MemoryUpdateResult>
  remove: (request: { id: string }) => Promise<MemoryRemoveResult>
  removeAll: (request: {
    confirm: string
    includeTurns?: boolean
  }) => Promise<MemoryRemoveAllResult>
  stats: () => Promise<MemoryStatsResult>
  export: (request?: { includeTranscripts?: boolean }) => Promise<MemoryExportResult>
  import: () => Promise<MemoryImportResult>
  storeGet: (key: StoreKey) => Promise<StoreGetResult>
  storeSet: (key: StoreKey, value: unknown) => Promise<SimpleResult>
}

export type KindFilter = MemoryKind | 'all'

const DATE_FORMAT = new Intl.DateTimeFormat('pt-BR', {
  dateStyle: 'short',
  timeStyle: 'short'
})

export function defaultApi(): MemoryPanelApi {
  const memory = window.absolem.memory
  return {
    list: (request) => memory.list(request),
    search: (request) => memory.search(request),
    create: (request) => memory.create(request),
    update: (request) => memory.update(request),
    remove: (request) => memory.remove(request),
    removeAll: (request) => memory.removeAll(request),
    stats: () => memory.stats(),
    export: (request) => memory.export(request),
    import: () => memory.import(),
    storeGet: (key) => window.absolem.storeGet(key),
    storeSet: (key, value) => window.absolem.storeSet(key, value)
  }
}

export function readConfig(value: unknown): MemoryConfig | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const record = value as Record<string, unknown>
  return {
    enabled: record.enabled !== false,
    autoExtract: record.autoExtract !== false,
    lastConsolidationAt:
      typeof record.lastConsolidationAt === 'number' && Number.isFinite(record.lastConsolidationAt)
        ? record.lastConsolidationAt
        : null,
    note: typeof record.note === 'string' ? record.note.slice(0, MEMORY_NOTE_MAX) : ''
  }
}

/** Lê todas as memórias ativas em páginas (a lista da UI é filtrada). */
export async function loadAllMemories(client: MemoryPanelApi): Promise<MemoryRecord[]> {
  const out: MemoryRecord[] = []
  let offset = 0
  for (let page = 0; page < 20; page += 1) {
    const result = await client.list({ sort: 'date', limit: 500, offset })
    if (!result.ok) return out
    out.push(...result.memories)
    if (!result.hasMore || result.memories.length === 0) break
    offset += result.memories.length
  }
  return out
}

export function formatDate(value: number | null): string {
  if (value === null || !Number.isFinite(value) || value <= 0) return '—'
  return DATE_FORMAT.format(new Date(value))
}

export function parseTagInput(value: string): string[] {
  return [
    ...new Set(
      value
        .split(',')
        .map((tag) => tag.trim())
        .filter((tag) => tag.length > 0)
        .slice(0, 8)
    )
  ]
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  return `${(bytes / 1024).toFixed(1)} KB`
}
