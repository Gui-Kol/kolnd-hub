// Menu "Mais opções" do cabeçalho do Chat.
//
// Três ações seguras: ligar/desligar o bloqueador de anúncios (só na sessão do
// Chat), abrir o Go Live no navegador padrão (sem query/hash) e limpar a
// sessão/cache da partição do Chat. O menu não executa nada no guest — quem age
// é o main pelos IPCs já validados. Fecha com Esc/clique fora e devolve o foco
// ao botão que o abriu.
import { useEffect, useRef, useState } from 'react'
import {
  Bell,
  BellOff,
  ExternalLink,
  LogOut,
  MessageCircle,
  MoreHorizontal,
  ShieldCheck,
  ShieldOff
} from 'lucide-react'
import { IconButton } from './ui'

interface ChatOptionsMenuProps {
  /** `true` enquanto a sessão está sendo limpa: evita abrir outra operação. */
  disabled?: boolean
  /** Estado persistido do bloqueador (só o Chat). */
  adBlockEnabled: boolean
  /** Contador agregado desta execução; `0` esconde o número. */
  adBlockBlocked: number
  /** WhatsApp Web habilitado (lazy até a primeira ativação). */
  whatsAppEnabled: boolean
  /** Som curto de não lidas do WhatsApp. */
  whatsAppSound: boolean
  /** Silencia áudio do guest + som do Hub (badge continua). */
  whatsAppMuted: boolean
  onToggleAdBlock: (enabled: boolean) => void
  onToggleWhatsApp: (enabled: boolean) => void
  onToggleWhatsAppSound: (enabled: boolean) => void
  onToggleWhatsAppMuted: (enabled: boolean) => void
  onOpenInBrowser: () => void
  onClearSession: () => void
}

export function ChatOptionsMenu({
  disabled = false,
  adBlockEnabled,
  adBlockBlocked,
  whatsAppEnabled,
  whatsAppSound,
  whatsAppMuted,
  onToggleAdBlock,
  onToggleWhatsApp,
  onToggleWhatsAppSound,
  onToggleWhatsAppMuted,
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
              role="menuitemcheckbox"
              aria-checked={adBlockEnabled}
              data-testid="chat-options-adblock"
              onClick={() => onToggleAdBlock(!adBlockEnabled)}
              className="flex w-full items-start gap-3 px-4 py-2.5 text-left text-sm text-ink-primary transition-colors duration-1 ease-standard hover:bg-surface-2"
            >
              {adBlockEnabled ? (
                <ShieldCheck
                  size={16}
                  aria-hidden="true"
                  className="mt-0.5 shrink-0 text-success"
                />
              ) : (
                <ShieldOff
                  size={16}
                  aria-hidden="true"
                  className="mt-0.5 shrink-0 text-ink-secondary"
                />
              )}
              <span className="min-w-0 flex-1">
                <span className="block">Bloqueador de anúncios</span>
                <span className="block text-[11px] text-ink-tertiary">
                  Só no Chat
                  {adBlockBlocked > 0
                    ? ` · ${adBlockBlocked} bloqueado${adBlockBlocked === 1 ? '' : 's'}`
                    : ''}
                </span>
              </span>
              <span aria-hidden="true" className="mt-0.5 text-[11px] text-ink-tertiary">
                {adBlockEnabled ? 'Ligado' : 'Desligado'}
              </span>
            </button>
            <div aria-hidden="true" className="h-px bg-[var(--border-subtle)]" />
            <button
              type="button"
              role="menuitemcheckbox"
              aria-checked={whatsAppEnabled}
              data-testid="chat-options-whatsapp"
              onClick={() => onToggleWhatsApp(!whatsAppEnabled)}
              className="flex w-full items-start gap-3 px-4 py-2.5 text-left text-sm text-ink-primary transition-colors duration-1 ease-standard hover:bg-surface-2"
            >
              <MessageCircle
                size={16}
                aria-hidden="true"
                className="mt-0.5 shrink-0 text-ink-secondary"
              />
              <span className="min-w-0 flex-1">
                <span className="block">WhatsApp Web</span>
                <span className="block text-[11px] text-ink-tertiary">
                  Sessão separada, sem compartilhar cookies
                </span>
              </span>
              <span aria-hidden="true" className="mt-0.5 text-[11px] text-ink-tertiary">
                {whatsAppEnabled ? 'Ligado' : 'Desligado'}
              </span>
            </button>
            {whatsAppEnabled && (
              <>
                <button
                  type="button"
                  role="menuitemcheckbox"
                  aria-checked={whatsAppSound}
                  data-testid="chat-options-whatsapp-sound"
                  onClick={() => onToggleWhatsAppSound(!whatsAppSound)}
                  className="flex w-full items-center gap-3 px-4 py-2.5 text-left text-sm text-ink-primary transition-colors duration-1 ease-standard hover:bg-surface-2"
                >
                  {whatsAppSound ? (
                    <Bell size={16} aria-hidden="true" className="shrink-0 text-ink-secondary" />
                  ) : (
                    <BellOff size={16} aria-hidden="true" className="shrink-0 text-ink-secondary" />
                  )}
                  <span className="min-w-0 flex-1">Som de notificação</span>
                  <span aria-hidden="true" className="text-[11px] text-ink-tertiary">
                    {whatsAppSound ? 'Ligado' : 'Desligado'}
                  </span>
                </button>
                <button
                  type="button"
                  role="menuitemcheckbox"
                  aria-checked={whatsAppMuted}
                  data-testid="chat-options-whatsapp-muted"
                  onClick={() => onToggleWhatsAppMuted(!whatsAppMuted)}
                  className="flex w-full items-center gap-3 px-4 py-2.5 text-left text-sm text-ink-primary transition-colors duration-1 ease-standard hover:bg-surface-2"
                >
                  <BellOff size={16} aria-hidden="true" className="shrink-0 text-ink-secondary" />
                  <span className="min-w-0 flex-1">Silenciar WhatsApp</span>
                  <span aria-hidden="true" className="text-[11px] text-ink-tertiary">
                    {whatsAppMuted ? 'Ligado' : 'Desligado'}
                  </span>
                </button>
              </>
            )}
            <div aria-hidden="true" className="h-px bg-[var(--border-subtle)]" />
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
