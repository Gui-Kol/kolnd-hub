import { useEffect, useMemo, useState } from 'react'
import type { MemoryListRequest } from '../../../../shared/ipc'
import type { MemoryConfig } from '../../../../shared/config'
import {
  MEMORY_KIND_LABELS,
  MEMORY_NOTE_MAX,
  type MemoryArchiveRecord,
  type MemoryKind,
  type MemoryMaintenanceEntry,
  type MemoryRecord,
  type MemorySort,
  type MemoryStats
} from '../../../../shared/memory'
import {
  defaultApi,
  formatBytes,
  loadAllMemories,
  parseTagInput,
  readConfig,
  type KindFilter,
  type MemoryPanelApi
} from './memoryPanelModel'

/**
 * Estado e efeitos do painel de memória.
 *
 * O componente visual só consome o retorno daqui; toda a conversa com o IPC e
 * as regras de recarga vivem neste hook.
 */
export function useMemoryPanel(api?: MemoryPanelApi) {
  const client = useMemo(() => api ?? defaultApi(), [api])
  const [memories, setMemories] = useState<MemoryRecord[]>([])
  const [allMemories, setAllMemories] = useState<MemoryRecord[]>([])
  const [archived, setArchived] = useState<MemoryArchiveRecord[]>([])
  const [maintenance, setMaintenance] = useState<MemoryMaintenanceEntry[]>([])
  const [stats, setStats] = useState<MemoryStats | null>(null)
  const [config, setConfig] = useState<MemoryConfig>({
    enabled: true,
    autoExtract: true,
    lastConsolidationAt: null,
    note: ''
  })
  const [noteDraft, setNoteDraft] = useState('')
  const [query, setQuery] = useState('')
  const [kind, setKind] = useState<KindFilter>('all')
  const [sort, setSort] = useState<MemorySort>('date')
  const [reloadToken, setReloadToken] = useState(0)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [draftContent, setDraftContent] = useState('')
  const [draftTags, setDraftTags] = useState('')
  const [confirmRemoveId, setConfirmRemoveId] = useState<string | null>(null)
  const [confirmAllText, setConfirmAllText] = useState('')
  const [includeTurns, setIncludeTurns] = useState(false)
  const [includeTranscripts, setIncludeTranscripts] = useState(false)
  const [newKind, setNewKind] = useState<MemoryKind>('fact')
  const [newContent, setNewContent] = useState('')
  const [newTags, setNewTags] = useState('')

  useEffect(() => {
    let cancelled = false
    void client
      .storeGet('memory')
      .then((result) => {
        if (cancelled || !result.ok) return
        const parsed = readConfig(result.value)
        if (parsed) {
          setConfig(parsed)
          setNoteDraft(parsed.note)
        }
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [client])

  useEffect(() => {
    let cancelled = false
    const request: MemoryListRequest = {
      sort,
      limit: 200,
      ...(query.trim() ? { query: query.trim() } : {}),
      ...(kind === 'all' ? {} : { kind })
    }
    void Promise.all([loadAllMemories(client), client.stats(), client.list(request)])
      .then(([allResult, statsResult, listResult]) => {
        if (cancelled) return
        if (!listResult.ok) {
          setError(listResult.error)
          return
        }
        setMemories(listResult.memories)
        setAllMemories(allResult)
        setArchived(listResult.archived)
        setMaintenance(listResult.maintenance)
        setStats(statsResult.ok ? statsResult.stats : null)
        setError(null)
      })
      .catch(() => {
        if (!cancelled) setError('Não foi possível carregar a memória.')
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [client, query, kind, sort, reloadToken])

  function refresh(message?: string): void {
    if (message) setNotice(message)
    setReloadToken((token) => token + 1)
  }

  async function toggleConfig(patch: Partial<MemoryConfig>): Promise<void> {
    const next = { ...config, ...patch }
    setConfig(next)
    const result = await client.storeSet('memory', next)
    if (!result.ok) {
      setError(result.error)
      return
    }
    setNotice(patch.enabled === false ? 'Memória pausada. Nada foi apagado.' : 'Preferência salva.')
  }

  async function saveNote(): Promise<void> {
    const note = noteDraft.slice(0, MEMORY_NOTE_MAX)
    const next = { ...config, note }
    setConfig(next)
    const result = await client.storeSet('memory', next)
    if (!result.ok) {
      setError(result.error)
      return
    }
    setError(null)
    setNotice('Memória em texto salva. O Absolem lê no início de cada sessão.')
  }

  function startEdit(memory: MemoryRecord): void {
    setEditingId(memory.id)
    setDraftContent(memory.content)
    setDraftTags(memory.tags.join(', '))
    setConfirmRemoveId(null)
    setError(null)
  }

  async function saveEdit(id: string): Promise<void> {
    const result = await client.update({
      id,
      patch: { content: draftContent, tags: parseTagInput(draftTags) }
    })
    if (!result.ok) {
      setError(result.error)
      return
    }
    setEditingId(null)
    refresh('Memória atualizada.')
  }

  async function removeMemory(id: string): Promise<void> {
    const result = await client.remove({ id })
    if (!result.ok) {
      setError(result.error)
      return
    }
    setConfirmRemoveId(null)
    refresh(result.removed ? 'Memória apagada.' : 'Memória já não existia.')
  }

  async function removeAll(): Promise<void> {
    const result = await client.removeAll({
      confirm: confirmAllText,
      includeTurns
    })
    if (!result.ok) {
      setError(result.error)
      return
    }
    setConfirmAllText('')
    refresh(`Tudo apagado: ${result.removed} memória(s).`)
  }

  async function exportMemories(): Promise<void> {
    const result = await client.export({ includeTranscripts })
    if (!result.ok) {
      setError(result.error)
      return
    }
    if (result.canceled) return
    setNotice(
      `Exportado: ${result.count ?? 0} memória(s), ${formatBytes(result.bytes ?? 0)}${
        result.sessions !== undefined ? `, ${result.sessions} sessão(ões)` : ''
      }${result.filePath ? ` em ${result.filePath}` : ''}.`
    )
  }

  async function importMemories(): Promise<void> {
    const result = await client.import()
    if (!result.ok) {
      setError(result.error)
      return
    }
    if (result.canceled) return
    setNotice(
      `Importado: ${result.imported ?? 0}, duplicado(s): ${result.duplicates ?? 0}, inválido(s): ${
        result.invalid ?? 0
      }.`
    )
    refresh()
  }

  async function createMemory(): Promise<void> {
    if (!newContent.trim()) {
      setError('Escreva o conteúdo da nova memória.')
      return
    }
    const result = await client.create({
      kind: newKind,
      content: newContent,
      tags: parseTagInput(newTags)
    })
    if (!result.ok) {
      setError(result.error)
      return
    }
    setNewContent('')
    setNewTags('')
    refresh('Memória adicionada.')
  }

  const profile = useMemo(
    () =>
      memories
        .filter((memory) => memory.kind === 'profile' || memory.kind === 'preference')
        .slice()
        .sort((a, b) => b.useCount - a.useCount)
        .slice(0, 5),
    [memories]
  )

  /**
   * Visão somente leitura do que está salvo: a memória em texto (já salva) e
   * todas as memórias ativas, sem os filtros da lista.
   */
  const allText = useMemo(() => {
    const lines: string[] = []
    const note = config.note.trim()
    if (note) lines.push('Memória em texto:', note, '')
    if (allMemories.length === 0) {
      lines.push('Nenhuma memória registrada.')
    } else {
      lines.push(`Memórias registradas (${allMemories.length}):`)
      for (const memory of allMemories) {
        const tags = memory.tags.length > 0 ? ` [${memory.tags.join(', ')}]` : ''
        const pinned = memory.pinned ? ' (fixada)' : ''
        lines.push(`- [${MEMORY_KIND_LABELS[memory.kind]}] ${memory.content}${tags}${pinned}`)
      }
    }
    return lines.join('\n')
  }, [config.note, allMemories])

  return {
    memories,
    allMemories,
    archived,
    maintenance,
    stats,
    config,
    noteDraft,
    setNoteDraft,
    query,
    setQuery,
    kind,
    setKind,
    sort,
    setSort,
    loading,
    error,
    notice,
    editingId,
    setEditingId,
    draftContent,
    setDraftContent,
    draftTags,
    setDraftTags,
    confirmRemoveId,
    setConfirmRemoveId,
    confirmAllText,
    setConfirmAllText,
    includeTurns,
    setIncludeTurns,
    includeTranscripts,
    setIncludeTranscripts,
    newKind,
    setNewKind,
    newContent,
    setNewContent,
    newTags,
    setNewTags,
    profile,
    allText,
    toggleConfig,
    saveNote,
    startEdit,
    saveEdit,
    removeMemory,
    removeAll,
    exportMemories,
    importMemories,
    createMemory
  }
}
