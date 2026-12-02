// Menu "Mais opções" do cabeçalho do Chat.
//
// Duas ações seguras: abrir o Go Live no navegador padrão (sem query/hash) e
// limpar a sessão/cache da partição do Chat. O menu não executa nada no guest —
// quem age é o main pelos IPCs já validados. Fecha com Esc/clique fora e
// devolve o foco ao botão que o abriu.
import { useEffect, useRef, useState } from 'react'
import { ExternalLink, LogOut, MoreHorizontal } from 'lucide-react'
import { IconButton } from './ui'

interface ChatOptionsMenuProps {
  /** `true` enquanto a sessão está sendo limpa: evita abrir outra operação. */
  disabled?: boolean
  onOpenInBrowser: () => void
  onClearSession: () => void
}

export function ChatOptionsMenu({
  disabled = false,
  onOpenInBrowser,
  onClearSession
}: ChatOptionsMenuProps): JSX.Element {
  const [open, setOpen] = useState(false)
  const toggleRef = useRef<HTMLButtonElement | null>(null)

  useEffect(() => {
    if (!open) return
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      setOpen(false)
      toggleRef.current?.focus()
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [open])

  const closeAndFocus = (): void => {
    setOpen(false)
    toggleRef.current?.focus()
  }

  return (
    <div className="relative">
      <IconButton
        ref={toggleRef}
        size="sm"
        aria-label="Mais opções do Chat"
        title="Mais opções do Chat"
        aria-haspopup="menu"
        aria-expanded={open}
        data-testid="chat-options-toggle"
        disabled={disabled}
        onClick={() => setOpen((value) => !value)}
      >
        <MoreHorizontal size={14} aria-hidden="true" />
      </IconButton>

      {open && (
        <>
          <button
            type="button"
            aria-label="Fechar menu do Chat"
            className="fixed inset-0 z-10 cursor-default bg-transparent"
            onClick={() => setOpen(false)}
          />
          <div
            role="menu"
            data-testid="chat-options-menu"
            className="absolute right-0 z-dropdown mt-2 w-60 overflow-hidden rounded-card border border-[var(--border-subtle)] bg-surface-1 shadow-elevation-3"
          >
            <button
              type="button"
              role="menuitem"
              data-testid="chat-options-open-browser"
              onClick={() => {
                closeAndFocus()
                onOpenInBrowser()
              }}
              className="flex w-full items-center gap-3 px-4 py-2.5 text-left text-sm text-ink-primary transition-colors duration-1 ease-standard hover:bg-surface-2"
            >
              <ExternalLink size={16} aria-hidden="true" className="shrink-0 text-ink-secondary" />
              Abrir no navegador
            </button>
            <div aria-hidden="true" className="h-px bg-[var(--border-subtle)]" />
            <button
              type="button"
              role="menuitem"
              data-testid="chat-options-clear-session"
              onClick={() => {
                closeAndFocus()
                onClearSession()
              }}
              className="flex w-full items-center gap-3 px-4 py-2.5 text-left text-sm text-danger transition-colors duration-1 ease-standard hover:bg-danger-bg"
            >
              <LogOut size={16} aria-hidden="true" className="shrink-0" />
              Limpar sessão do Chat
            </button>
          </div>
        </>
      )}
    </div>
  )
}
