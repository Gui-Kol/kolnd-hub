import type { MemoryConfig } from '../../../../shared/config'
import { MEMORY_NOTE_MAX, type MemoryRecord, type MemoryStats } from '../../../../shared/memory'
import { formatBytes, formatDate } from './memoryPanelModel'

export interface MemoryNoteAndOverviewProps {
  noteDraft: string
  onNoteDraft: (value: string) => void
  onSaveNote: () => void
  allText: string
  allMemoriesCount: number
  stats: MemoryStats | null
  config: MemoryConfig
  profile: MemoryRecord[]
}

/**
 * Memória em texto, visão "tudo em texto" e o resumo de estatísticas, na
 * mesma ordem em que aparecem na tela.
 */
export function MemoryNoteAndOverview({
  noteDraft,
  onNoteDraft,
  onSaveNote,
  allText,
  allMemoriesCount,
  stats,
  config,
  profile
}: MemoryNoteAndOverviewProps) {
  return (
    <>
      <section aria-labelledby="memory-note-title" className="flex flex-col gap-3">
        <h3 id="memory-note-title" className="text-sm font-semibold text-ink-primary">
          Memória em texto
        </h3>
        <p className="text-xs text-ink-tertiary">
          Texto livre que o Absolem lê no início de cada sessão, mesmo com a memória automática
          pausada. Use para o que você quer garantir que ele saiba sempre.
        </p>
        <textarea
          id="memory-note"
          value={noteDraft}
          maxLength={MEMORY_NOTE_MAX}
          onChange={(event) => onNoteDraft(event.target.value)}
          aria-labelledby="memory-note-title"
          aria-describedby="memory-note-hint"
          className="min-h-[120px] rounded border border-surface-2 bg-surface-1 px-3 py-2 text-sm text-ink-primary"
        />
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={onSaveNote}
            className="rounded bg-accent px-3 py-1 text-xs font-medium text-surface-base"
          >
            Salvar memória em texto
          </button>
          <span id="memory-note-hint" className="text-xs text-ink-tertiary">
            {noteDraft.length}/{MEMORY_NOTE_MAX} caracteres
          </span>
        </div>
      </section>

      <section aria-labelledby="memory-all-title" className="flex flex-col gap-2">
        <h3 id="memory-all-title" className="text-sm font-semibold text-ink-primary">
          Tudo em texto
        </h3>
        <p className="text-xs text-ink-tertiary">
          Visão somente leitura de tudo o que está salvo: a memória em texto acima e todas as
          memórias registradas.
        </p>
        <details className="rounded border border-surface-2 px-3 py-2">
          <summary className="cursor-pointer text-xs text-ink-secondary">
            Mostrar tudo em texto ({allMemoriesCount} memória(s))
          </summary>
          <pre
            data-memory-all-text
            className="mt-2 max-h-80 overflow-auto whitespace-pre-wrap break-words text-xs text-ink-secondary"
          >
            {allText}
          </pre>
        </details>
      </section>

      <section aria-labelledby="memory-stats-title" className="flex flex-col gap-2">
        <h3 id="memory-stats-title" className="text-sm font-semibold text-ink-primary">
          Resumo
        </h3>
        <p className="text-xs text-ink-secondary" data-memory-stats>
          {stats
            ? `Total ${stats.total} · Fixadas ${stats.pinned} · Aproximadamente ${formatBytes(
                stats.approxBytes
              )} · Última extração ${formatDate(stats.lastExtractionAt)} · Última consolidação ${formatDate(
                stats.lastConsolidationAt ?? config.lastConsolidationAt
              )}`
            : 'Carregando estatísticas...'}
        </p>
        {profile.length > 0 ? (
          <div>
            <p className="text-xs text-ink-tertiary">Perfil e preferências mais usados:</p>
            <ul className="list-inside list-disc text-xs text-ink-secondary">
              {profile.map((memory) => (
                <li key={memory.id}>
                  {memory.content} ({memory.useCount} uso(s))
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </section>
    </>
  )
}
