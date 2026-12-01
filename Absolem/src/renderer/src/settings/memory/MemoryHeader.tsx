import type { MemoryConfig } from '../../../../shared/config'

export interface MemoryHeaderProps {
  config: MemoryConfig
  onToggle: (patch: Partial<MemoryConfig>) => void
}

/** Cabeçalho da tela de memória com os dois interruptores de pausa. */
export function MemoryHeader({ config, onToggle }: MemoryHeaderProps) {
  return (
    <header className="flex flex-col gap-2">
      <h2 id="memory-title" className="text-base font-semibold text-ink-primary">
        Memória
      </h2>
      <p className="text-xs text-ink-tertiary">
        O Absolem registra fatos, preferências e seu perfil para lembrar entre sessões. Tudo fica em
        SQLite nesta máquina; nada é enviado além do texto da conversa. Você pode editar, apagar ou
        pausar a qualquer momento.
      </p>
      <div className="flex flex-wrap gap-4 rounded border border-surface-2 px-3 py-2">
        <label
          className="flex items-center gap-2 text-sm text-ink-primary"
          htmlFor="memory-enabled"
        >
          <input
            id="memory-enabled"
            type="checkbox"
            checked={config.enabled}
            onChange={(event) => {
              onToggle({ enabled: event.target.checked })
            }}
          />
          Memória ligada
        </label>
        <label
          className="flex items-center gap-2 text-sm text-ink-primary"
          htmlFor="memory-auto-extract"
        >
          <input
            id="memory-auto-extract"
            type="checkbox"
            checked={config.autoExtract}
            onChange={(event) => {
              onToggle({ autoExtract: event.target.checked })
            }}
          />
          Extração automática
        </label>
        <span className="text-xs text-ink-tertiary">
          Pausar interrompe extração e recuperação sem apagar nada.
        </span>
      </div>
    </header>
  )
}
