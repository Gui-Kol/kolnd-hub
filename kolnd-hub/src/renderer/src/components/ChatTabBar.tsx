// Barra de abas do Chat (Go Live | WhatsApp). Só aparece quando o WhatsApp Web
// foi habilitado no menu. A troca é de visibilidade: as duas <webview> ficam
// montadas e vivas — este componente nunca recria guest.
import { useRef } from 'react'
import type { KeyboardEvent } from 'react'
import { MessageCircle, Radio } from 'lucide-react'
import type { ChatUnread } from '../../../shared/chat'

export type ChatTab = 'golive' | 'whatsapp'

interface ChatTabBarProps {
  activeTab: ChatTab
  onSelect: (tab: ChatTab) => void
  whatsAppUnread: ChatUnread
}

const TABS: readonly { id: ChatTab; label: string; panelId: string }[] = [
  { id: 'golive', label: 'Go Live', panelId: 'chat-golive-panel' },
  { id: 'whatsapp', label: 'WhatsApp', panelId: 'chat-whatsapp-panel' }
]

/** Rótulo acessível do badge do WhatsApp (nunca expõe título/contato). */
function whatsAppTabLabel(unread: ChatUnread): string {
  if (!unread.hasUnread) return 'WhatsApp'
  if (unread.count <= 0) return 'WhatsApp, mensagens não lidas'
  return `WhatsApp, ${unread.count} não lida${unread.count === 1 ? '' : 's'}`
}

/** Texto curto do badge: `9+`, número ou ponto quando não há contagem. */
function badgeText(unread: ChatUnread): string | null {
  if (!unread.hasUnread) return null
  if (unread.count <= 0) return '•'
  return unread.count > 9 ? '9+' : String(unread.count)
}

export function ChatTabBar({ activeTab, onSelect, whatsAppUnread }: ChatTabBarProps): JSX.Element {
  const tabRefs = useRef<Record<ChatTab, HTMLButtonElement | null>>({
    golive: null,
    whatsapp: null
  })

  const moveFocus = (next: ChatTab): void => {
    onSelect(next)
    const target = tabRefs.current[next]
    if (target?.isConnected) target.focus()
  }

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    const currentIndex = TABS.findIndex((tab) => tab.id === activeTab)
    if (currentIndex < 0) return
    let nextIndex: number | null = null
    if (event.key === 'ArrowRight') nextIndex = (currentIndex + 1) % TABS.length
    else if (event.key === 'ArrowLeft') nextIndex = (currentIndex - 1 + TABS.length) % TABS.length
    else if (event.key === 'Home') nextIndex = 0
    else if (event.key === 'End') nextIndex = TABS.length - 1
    if (nextIndex === null) return
    event.preventDefault()
    moveFocus(TABS[nextIndex].id)
  }

  return (
    <div
      role="tablist"
      aria-label="Seções do Chat"
      tabIndex={-1}
      data-testid="chat-tabbar"
      onKeyDown={handleKeyDown}
      className="flex shrink-0 items-center gap-1 border-b border-[var(--border-subtle)] bg-surface-sunken px-2 py-1.5 sm:px-3"
    >
      {TABS.map((tab) => {
        const selected = tab.id === activeTab
        const isWhatsApp = tab.id === 'whatsapp'
        const badge = isWhatsApp ? badgeText(whatsAppUnread) : null
        return (
          <button
            key={tab.id}
            ref={(el) => {
              tabRefs.current[tab.id] = el
            }}
            type="button"
            role="tab"
            id={`chat-tab-${tab.id}`}
            aria-selected={selected}
            aria-controls={tab.panelId}
            aria-label={isWhatsApp ? whatsAppTabLabel(whatsAppUnread) : 'Go Live'}
            tabIndex={selected ? 0 : -1}
            data-testid={`chat-tab-${tab.id}`}
            onClick={() => onSelect(tab.id)}
            className={`flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors duration-1 ease-standard ${
              selected
                ? 'bg-surface-1 text-ink-primary shadow-elevation-1'
                : 'text-ink-secondary hover:bg-surface-2 hover:text-ink-primary'
            }`}
          >
            {isWhatsApp ? (
              <MessageCircle size={13} aria-hidden="true" />
            ) : (
              <Radio size={13} aria-hidden="true" />
            )}
            <span>{tab.label}</span>
            {badge && (
              <span
                data-testid="chat-whatsapp-tab-badge"
                aria-hidden="true"
                className="ml-0.5 inline-flex min-w-[1.1rem] items-center justify-center rounded-full bg-accent px-1 text-[10px] font-semibold leading-4 text-accent-contrast"
              >
                {badge}
              </span>
            )}
          </button>
        )
      })}
    </div>
  )
}
