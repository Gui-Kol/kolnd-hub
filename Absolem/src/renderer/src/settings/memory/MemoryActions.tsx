import {
  MEMORY_KINDS,
  MEMORY_KIND_LABELS,
  MEMORY_REMOVE_ALL_CONFIRM,
  type MemoryArchiveRecord,
  type MemoryKind,
  type MemoryMaintenanceEntry
} from '../../../../shared/memory'
import { formatDate } from './memoryPanelModel'

export interface MemoryActionsProps {
  newKind: MemoryKind
  onNewKind: (value: MemoryKind) => void
  newTags: string
  onNewTags: (value: string) => void
  newContent: string
  onNewContent: (value: string) => void
  onCreate: () => void
  includeTranscripts: boolean
  onIncludeTranscripts: (value: boolean) => void
  onExport: () => void
  onImport: () => void
  includeTurns: boolean
  onIncludeTurns: (value: boolean) => void
  confirmAllText: string
  onConfirmAllText: (value: string) => void
  onRemoveAll: () => void
  archived: MemoryArchiveRecord[]
  maintenance: MemoryMaintenanceEntry[]
}

/** Criação manual e bloco de exportar/importar/apagar, com os arquivados. */
export function MemoryActions({
  newKind,
  onNewKind,
  newTags,
  onNewTags,
  newContent,
  onNewContent,
  onCreate,
  includeTranscripts,
  onIncludeTranscripts,
  onExport,
  onImport,
  includeTurns,
  onIncludeTurns,
  confirmAllText,
  onConfirmAllText,
  onRemoveAll,
  archived,
  maintenance
}: MemoryActionsProps) {
  return (
    <>
      <section aria-labelledby="memory-create-title" className="flex flex-col gap-3">
        <h3 id="memory-create-title" className="text-sm font-semibold text-ink-primary">
          Adicionar memória
        </h3>
        <p className="text-xs text-ink-tertiary">
          A memória manual fica no mesmo banco local, sem cifragem. Não guarde senhas, chaves ou
          números de cartão.
        </p>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="flex flex-col gap-1">
            <label htmlFor="memory-new-kind" className="text-xs text-ink-secondary">
              Tipo
            </label>
            <select
              id="memory-new-kind"
              value={newKind}
              onChange={(event) => onNewKind(event.target.value as MemoryKind)}
              className="rounded border border-surface-2 bg-surface-1 px-3 py-2 text-sm text-ink-primary"
            >
              {MEMORY_KINDS.map((item) => (
                <option key={item} value={item}>
                  {MEMORY_KIND_LABELS[item]}
                </option>
              ))}
            </select>
          </div>
          <div className="flex flex-col gap-1">
            <label htmlFor="memory-new-tags" className="text-xs text-ink-secondary">
              Tags (separadas por vírgula)
            </label>
            <input
              id="memory-new-tags"
              value={newTags}
              onChange={(event) => onNewTags(event.target.value)}
              className="rounded border border-surface-2 bg-surface-1 px-3 py-2 text-sm text-ink-primary"
            />
          </div>
        </div>
        <label htmlFor="memory-new-content" className="text-xs text-ink-secondary">
          Conteúdo
        </label>
        <textarea
          id="memory-new-content"
          value={newContent}
          maxLength={400}
          onChange={(event) => onNewContent(event.target.value)}
          className="min-h-[64px] rounded border border-surface-2 bg-surface-1 px-2 py-1 text-sm text-ink-primary"
        />
        <button
          type="button"
          onClick={onCreate}
          className="self-start rounded border border-surface-2 px-3 py-1.5 text-xs text-ink-secondary"
        >
          Adicionar memória
        </button>
      </section>

      <section aria-labelledby="memory-io-title" className="flex flex-col gap-3">
        <h3 id="memory-io-title" className="text-sm font-semibold text-ink-primary">
          Exportar, importar e apagar
        </h3>
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={onExport}
            className="rounded border border-surface-2 px-3 py-1.5 text-xs text-ink-secondary"
          >
            Exportar memórias…
          </button>
          <label
            className="flex items-center gap-2 text-xs text-ink-secondary"
            htmlFor="memory-export-turns"
          >
            <input
              id="memory-export-turns"
              type="checkbox"
              checked={includeTranscripts}
              onChange={(event) => onIncludeTranscripts(event.target.checked)}
            />
            Incluir transcrições
          </label>
          <button
            type="button"
            onClick={onImport}
            className="rounded border border-surface-2 px-3 py-1.5 text-xs text-ink-secondary"
          >
            Importar memórias…
          </button>
        </div>

        <div className="flex flex-col gap-2 rounded border border-red-400/40 px-3 py-2">
          <p className="text-xs text-red-200">
            Apagar tudo é irreversível. O banco é local e não cifrado; depois de apagar, rode a
            limpeza (VACUUM) que o app executa automaticamente.
          </p>
          <label
            className="flex items-center gap-2 text-xs text-ink-secondary"
            htmlFor="memory-include-turns"
          >
            <input
              id="memory-include-turns"
              type="checkbox"
              checked={includeTurns}
              onChange={(event) => onIncludeTurns(event.target.checked)}
            />
            Apagar também as transcrições das sessões
          </label>
          <label htmlFor="memory-confirm-all" className="text-xs text-ink-secondary">
            Escreva {MEMORY_REMOVE_ALL_CONFIRM} para confirmar
          </label>
          <div className="flex flex-wrap gap-2">
            <input
              id="memory-confirm-all"
              value={confirmAllText}
              onChange={(event) => onConfirmAllText(event.target.value)}
              className="rounded border border-surface-2 bg-surface-1 px-2 py-1 text-sm text-ink-primary"
            />
            <button
              type="button"
              disabled={confirmAllText !== MEMORY_REMOVE_ALL_CONFIRM}
              onClick={onRemoveAll}
              className="rounded border border-red-400/50 px-3 py-1 text-xs text-red-200 disabled:opacity-40"
            >
              Apagar tudo
            </button>
          </div>
        </div>

        <details className="rounded border border-surface-2 px-3 py-2">
          <summary className="cursor-pointer text-xs text-ink-secondary">
            Memórias arquivadas ({archived.length}, somente leitura)
          </summary>
          {archived.length === 0 ? (
            <p className="mt-2 text-xs text-ink-tertiary">Nada arquivado.</p>
          ) : (
            <ul className="mt-2 flex flex-col gap-1 text-xs text-ink-tertiary">
              {archived.slice(0, 50).map((memory) => (
                <li key={`${memory.id}-${memory.archivedAt}`}>
                  [{MEMORY_KIND_LABELS[memory.kind]}] {memory.content} — {memory.reason} em{' '}
                  {formatDate(memory.archivedAt)}
                </li>
              ))}
            </ul>
          )}
        </details>

        <details className="rounded border border-surface-2 px-3 py-2">
          <summary className="cursor-pointer text-xs text-ink-secondary">
            Relatório de manutenção
          </summary>
          {maintenance.length === 0 ? (
            <p className="mt-2 text-xs text-ink-tertiary">Nenhuma manutenção registrada.</p>
          ) : (
            <ul className="mt-2 flex flex-col gap-1 text-xs text-ink-tertiary">
              {maintenance.map((entry, index) => (
                <li key={`${entry.at}-${index}`}>
                  {formatDate(entry.at)} — {entry.detail}
                </li>
              ))}
            </ul>
          )}
        </details>
      </section>
    </>
  )
}
