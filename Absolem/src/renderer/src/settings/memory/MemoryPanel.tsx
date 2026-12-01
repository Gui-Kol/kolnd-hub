import { MemoryActions } from './MemoryActions'
import { MemoryHeader } from './MemoryHeader'
import { MemoryList } from './MemoryList'
import { MemoryNoteAndOverview } from './MemoryNoteAndOverview'
import type { MemoryPanelApi } from './memoryPanelModel'
import { useMemoryPanel } from './useMemoryPanel'

/**
 * Tela de memória (rota `#settings/memory`).
 *
 * O usuário vê, filtra, edita, apaga e pausa a memória, exporta/importa e lê o
 * relatório de manutenção. A extração automática pode ser desligada sem apagar
 * nada. "Apagar tudo" exige o texto literal `APAGAR TUDO`.
 *
 * Este arquivo é só a casca: estado e IPC em `useMemoryPanel`, seções visuais
 * em `MemoryHeader`, `MemoryNoteAndOverview`, `MemoryList` e `MemoryActions`.
 */

export type { MemoryPanelApi }

export interface MemoryPanelProps {
  /** Injeção para o teste de componente; em produção usa `window.absolem`. */
  api?: MemoryPanelApi
}

export function MemoryPanel({ api }: MemoryPanelProps) {
  const panel = useMemoryPanel(api)

  return (
    <section aria-labelledby="memory-title" className="flex flex-col gap-6">
      <MemoryHeader
        config={panel.config}
        onToggle={(patch) => {
          void panel.toggleConfig(patch)
        }}
      />

      {panel.error ? (
        <p role="alert" className="rounded border border-red-400/40 px-3 py-2 text-sm text-red-300">
          {panel.error}
        </p>
      ) : null}
      {panel.notice ? (
        <p
          role="status"
          className="rounded border border-surface-2 px-3 py-2 text-xs text-ink-secondary"
        >
          {panel.notice}
        </p>
      ) : null}

      <MemoryNoteAndOverview
        noteDraft={panel.noteDraft}
        onNoteDraft={panel.setNoteDraft}
        onSaveNote={() => {
          void panel.saveNote()
        }}
        allText={panel.allText}
        allMemoriesCount={panel.allMemories.length}
        stats={panel.stats}
        config={panel.config}
        profile={panel.profile}
      />

      <MemoryList
        memories={panel.memories}
        loading={panel.loading}
        query={panel.query}
        onQuery={panel.setQuery}
        kind={panel.kind}
        onKind={panel.setKind}
        sort={panel.sort}
        onSort={panel.setSort}
        editingId={panel.editingId}
        onCancelEdit={() => panel.setEditingId(null)}
        draftContent={panel.draftContent}
        onDraftContent={panel.setDraftContent}
        draftTags={panel.draftTags}
        onDraftTags={panel.setDraftTags}
        onStartEdit={panel.startEdit}
        onSaveEdit={(id) => {
          void panel.saveEdit(id)
        }}
        confirmRemoveId={panel.confirmRemoveId}
        onConfirmRemove={panel.setConfirmRemoveId}
        onRemove={(id) => {
          void panel.removeMemory(id)
        }}
      />

      <MemoryActions
        newKind={panel.newKind}
        onNewKind={panel.setNewKind}
        newTags={panel.newTags}
        onNewTags={panel.setNewTags}
        newContent={panel.newContent}
        onNewContent={panel.setNewContent}
        onCreate={() => {
          void panel.createMemory()
        }}
        includeTranscripts={panel.includeTranscripts}
        onIncludeTranscripts={panel.setIncludeTranscripts}
        onExport={() => {
          void panel.exportMemories()
        }}
        onImport={() => {
          void panel.importMemories()
        }}
        includeTurns={panel.includeTurns}
        onIncludeTurns={panel.setIncludeTurns}
        confirmAllText={panel.confirmAllText}
        onConfirmAllText={panel.setConfirmAllText}
        onRemoveAll={() => {
          void panel.removeAll()
        }}
        archived={panel.archived}
        maintenance={panel.maintenance}
      />
    </section>
  )
}
