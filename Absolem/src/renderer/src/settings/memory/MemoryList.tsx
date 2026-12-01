import {
  MEMORY_KINDS,
  MEMORY_KIND_LABELS,
  type MemoryRecord,
  type MemorySort
} from '../../../../shared/memory'
import { formatDate, type KindFilter } from './memoryPanelModel'

export interface MemoryListProps {
  memories: MemoryRecord[]
  loading: boolean
  query: string
  onQuery: (value: string) => void
  kind: KindFilter
  onKind: (value: KindFilter) => void
  sort: MemorySort
  onSort: (value: MemorySort) => void
  editingId: string | null
  onCancelEdit: () => void
  draftContent: string
  onDraftContent: (value: string) => void
  draftTags: string
  onDraftTags: (value: string) => void
  onStartEdit: (memory: MemoryRecord) => void
  onSaveEdit: (id: string) => void
  confirmRemoveId: string | null
  onConfirmRemove: (id: string | null) => void
  onRemove: (id: string) => void
}

/** Filtros, busca e lista editável das memórias ativas. */
export function MemoryList({
  memories,
  loading,
  query,
  onQuery,
  kind,
  onKind,
  sort,
  onSort,
  editingId,
  onCancelEdit,
  draftContent,
  onDraftContent,
  draftTags,
  onDraftTags,
  onStartEdit,
  onSaveEdit,
  confirmRemoveId,
  onConfirmRemove,
  onRemove
}: MemoryListProps) {
  return (
    <section aria-labelledby="memory-list-title" className="flex flex-col gap-3">
      <h3 id="memory-list-title" className="text-sm font-semibold text-ink-primary">
        Memórias
      </h3>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <div className="flex flex-col gap-1">
          <label htmlFor="memory-search" className="text-xs text-ink-secondary">
            Buscar
          </label>
          <input
            id="memory-search"
            type="search"
            value={query}
            onChange={(event) => onQuery(event.target.value)}
            placeholder="palavra ou assunto"
            className="rounded border border-surface-2 bg-surface-1 px-3 py-2 text-sm text-ink-primary"
          />
        </div>
        <div className="flex flex-col gap-1">
          <label htmlFor="memory-kind" className="text-xs text-ink-secondary">
            Tipo
          </label>
          <select
            id="memory-kind"
            value={kind}
            onChange={(event) => onKind(event.target.value as KindFilter)}
            className="rounded border border-surface-2 bg-surface-1 px-3 py-2 text-sm text-ink-primary"
          >
            <option value="all">Todos</option>
            {MEMORY_KINDS.map((item) => (
              <option key={item} value={item}>
                {MEMORY_KIND_LABELS[item]}
              </option>
            ))}
          </select>
        </div>
        <div className="flex flex-col gap-1">
          <label htmlFor="memory-sort" className="text-xs text-ink-secondary">
            Ordenar por
          </label>
          <select
            id="memory-sort"
            value={sort}
            onChange={(event) => onSort(event.target.value as MemorySort)}
            className="rounded border border-surface-2 bg-surface-1 px-3 py-2 text-sm text-ink-primary"
          >
            <option value="date">Data</option>
            <option value="usage">Uso</option>
            <option value="confidence">Confiança</option>
          </select>
        </div>
      </div>

      {loading ? <p className="text-xs text-ink-tertiary">Carregando...</p> : null}
      {!loading && memories.length === 0 ? (
        <p className="rounded border border-surface-2 px-3 py-2 text-xs text-ink-secondary">
          Nenhuma memória encontrada. O Absolem aprende com a conversa: dá para pedir &quot;lembre
          disso&quot; ou &quot;esqueça isso&quot;. A memória guarda fatos, preferências, perfil e
          lembretes temporários; desligue a extração automática acima para parar de registrar sem
          apagar o que existe.
        </p>
      ) : null}

      <ul className="flex flex-col gap-2">
        {memories.map((memory) => (
          <li
            key={memory.id}
            data-memory-item
            className="flex flex-col gap-2 rounded border border-surface-2 px-3 py-2"
          >
            <div className="flex flex-wrap items-center gap-2 text-xs text-ink-tertiary">
              <span className="rounded bg-surface-2 px-2 py-0.5 text-ink-secondary">
                {MEMORY_KIND_LABELS[memory.kind]}
              </span>
              {memory.pinned ? <span>fixada</span> : null}
              <span>{formatDate(memory.updatedAt)}</span>
              {memory.kind === 'temporary' ? (
                <span>expira em {formatDate(memory.expiresAt)}</span>
              ) : null}
              <span>{memory.useCount} uso(s)</span>
            </div>

            {editingId === memory.id ? (
              <div className="flex flex-col gap-2">
                <label
                  htmlFor={`memory-content-${memory.id}`}
                  className="text-xs text-ink-secondary"
                >
                  Conteúdo
                </label>
                <textarea
                  id={`memory-content-${memory.id}`}
                  value={draftContent}
                  maxLength={400}
                  onChange={(event) => onDraftContent(event.target.value)}
                  className="min-h-[64px] rounded border border-surface-2 bg-surface-1 px-2 py-1 text-sm text-ink-primary"
                />
                <label htmlFor={`memory-tags-${memory.id}`} className="text-xs text-ink-secondary">
                  Tags (separadas por vírgula)
                </label>
                <input
                  id={`memory-tags-${memory.id}`}
                  value={draftTags}
                  onChange={(event) => onDraftTags(event.target.value)}
                  className="rounded border border-surface-2 bg-surface-1 px-2 py-1 text-sm text-ink-primary"
                />
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      onSaveEdit(memory.id)
                    }}
                    className="rounded bg-accent px-3 py-1 text-xs font-medium text-surface-base"
                  >
                    Salvar
                  </button>
                  <button
                    type="button"
                    onClick={onCancelEdit}
                    className="rounded border border-surface-2 px-3 py-1 text-xs text-ink-secondary"
                  >
                    Cancelar
                  </button>
                </div>
              </div>
            ) : (
              <>
                <p className="text-sm text-ink-primary">{memory.content}</p>
                {memory.tags.length > 0 ? (
                  <p className="text-xs text-ink-tertiary">tags: {memory.tags.join(', ')}</p>
                ) : null}
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => onStartEdit(memory)}
                    className="rounded border border-surface-2 px-2 py-1 text-xs text-ink-secondary"
                  >
                    Editar
                  </button>
                  <button
                    type="button"
                    onClick={() => onConfirmRemove(memory.id)}
                    className="rounded border border-red-400/40 px-2 py-1 text-xs text-red-300"
                  >
                    Apagar
                  </button>
                </div>
              </>
            )}

            {confirmRemoveId === memory.id ? (
              <div className="flex flex-wrap items-center gap-2 rounded border border-red-400/40 px-2 py-1 text-xs text-red-200">
                <span>Apagar esta memória? Não há como desfazer.</span>
                <button
                  type="button"
                  onClick={() => {
                    onRemove(memory.id)
                  }}
                  className="rounded bg-red-400/20 px-2 py-1 text-red-100"
                >
                  Confirmar
                </button>
                <button
                  type="button"
                  onClick={() => onConfirmRemove(null)}
                  className="rounded border border-surface-2 px-2 py-1 text-xs text-ink-secondary"
                >
                  Cancelar
                </button>
              </div>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  )
}
