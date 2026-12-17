import { createContext, useContext, useEffect, useRef, useState } from 'react'
import { ChevronDown, Gamepad2, Gauge, Search } from 'lucide-react'
import { MegaMenu } from './MegaMenu'
import { Badge } from './ui'
import { useGameSuspension } from '../hooks/useGameSuspension'
import { CHAT_UNREAD_NONE, chatUnreadAriaLabel, type ChatUnread } from '../../../shared/chat'
import type { Page } from '../types'

/**
 * Não lidas do Chat entregues ao Topbar/MegaMenu sem tocar no `Layout`: o App
 * é o dono da assinatura IPC e fornece o valor pelo contexto abaixo.
 */
const ChatUnreadContext = createContext<ChatUnread>(CHAT_UNREAD_NONE)

export const ChatUnreadProvider = ChatUnreadContext.Provider

/** Valor atual das não lidas (zero quando o Chat está ativo/limpo). */
export function useChatUnread(): ChatUnread {
  return useContext(ChatUnreadContext)
}

export interface TopbarProps {
  currentPage: Page
  onNavigate: (page: Page) => void
  runningCount: number
  /** Total de ferramentas configuradas — mesmo número do card "Sessão" do mega. */
  toolCount: number
  pcName?: string | null
  onOpenSearch: () => void
  /** Abre o Big Picture (overlay em tela cheia). */
  onEnterBigPicture?: () => void
  onExit?: () => void
}

// Ordem da topbar (plano 3.1): Ferramentas · Biblioteca · Chat · Meu PC · Configurações.
// O nome real do PC fica na titlebar e no mega menu — aqui o rótulo é estável.
// Absolem ganha entrada própria (task v1.4.5/04) — removido da lista de ferramentas.
const NAV_ITEMS: { id: Page; label: string }[] = [
  { id: 'dashboard', label: 'Ferramentas' },
  { id: 'biblioteca', label: 'Biblioteca' },
  { id: 'chat', label: 'Chat' },
  { id: 'inicializacao', label: 'Meu PC' },
  { id: 'absolem', label: 'Absolem' },
  { id: 'settings', label: 'Configurações' }
]

const MENU_ID = 'topbar-mais-menu'

/**
 * Topbar do shell "Estação" (56 px): navegação horizontal, status de ativos,
 * busca global e o botão "Mais" que abre o mega menu. Todos os destinos/ações
 * já existiam na sidebar — nenhuma rota nova.
 */
export function Topbar({
  currentPage,
  onNavigate,
  runningCount,
  toolCount,
  pcName,
  onOpenSearch,
  onEnterBigPicture,
  onExit
}: TopbarProps): JSX.Element {
  const [menuOpen, setMenuOpen] = useState(false)
  const chatUnread = useChatUnread()
  const { suspended: gameSuspended } = useGameSuspension()
  const menuButtonRef = useRef<HTMLButtonElement | null>(null)
  const menuRef = useRef<HTMLDivElement | null>(null)

  // Fecha o mega menu. `restoreFocus` devolve o foco ao botão "Mais" (Esc e
  // escolha de um item por teclado); clique fora não rouba o foco do alvo.
  const closeMenu = (restoreFocus: boolean): void => {
    setMenuOpen(false)
    if (restoreFocus) menuButtonRef.current?.focus()
  }

  // Fechamento do mega: Esc devolve o foco ao botão "Mais"; clique fora só fecha.
  // O pointerdown ignora o próprio botão para o toggle do clique não ser cancelado.
  useEffect(() => {
    if (!menuOpen) return

    const onPointerDown = (event: MouseEvent): void => {
      const target = event.target
      if (!(target instanceof Node)) return
      if (menuRef.current?.contains(target)) return
      if (menuButtonRef.current?.contains(target)) return
      setMenuOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      setMenuOpen(false)
      menuButtonRef.current?.focus()
    }

    document.addEventListener('mousedown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return (): void => {
      document.removeEventListener('mousedown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [menuOpen])

  return (
    <header className="relative z-chrome flex h-14 shrink-0 items-center justify-between gap-3 border-b border-[var(--border-subtle)] bg-surface-1 pl-4 pr-2 min-[980px]:pl-5 min-[980px]:pr-3">
      {/* ── Navegação principal ───────────────────────────── */}
      <nav aria-label="Navegação principal" className="flex h-full items-stretch">
        {NAV_ITEMS.map((item) => {
          const active = currentPage === item.id
          const unread = item.id === 'chat' ? chatUnread : CHAT_UNREAD_NONE
          const unreadLabel = chatUnreadAriaLabel(unread)
          const badge = unread.hasUnread
            ? unread.count > 9
              ? '9+'
              : unread.count > 0
                ? String(unread.count)
                : null
            : null
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onNavigate(item.id)}
              aria-current={active ? 'page' : undefined}
              aria-label={unreadLabel}
              title={unreadLabel}
              className={`relative flex h-full items-center px-2.5 text-[12.5px] font-medium transition-colors duration-1 min-[1100px]:px-3.5 ${
                active
                  ? 'text-ink-primary'
                  : 'text-ink-secondary hover:bg-surface-2 hover:text-ink-primary'
              }`}
            >
              {item.label}
              {unread.hasUnread && (
                <span
                  data-testid="chat-unread-badge"
                  aria-hidden="true"
                  className={
                    badge === null
                      ? 'ml-1.5 h-1.5 w-1.5 shrink-0 rounded-pill bg-accent'
                      : 'tnum ml-1.5 inline-flex h-4 min-w-[16px] shrink-0 items-center justify-center rounded-pill bg-accent px-1 text-[10px] font-semibold leading-none text-accent-contrast'
                  }
                >
                  {badge}
                </span>
              )}
              {active && (
                <span
                  aria-hidden="true"
                  className="absolute inset-x-2 bottom-0 h-[2px] rounded-pill bg-accent"
                />
              )}
            </button>
          )
        })}
      </nav>

      {/* ── Status · busca · Mais ─────────────────────────── */}
      <div className="flex shrink-0 items-center gap-1.5">
        {/* aria-live preserva o anúncio do badge de ativos que vivia na titlebar */}
        <Badge
          tone={runningCount > 0 ? 'success' : 'neutral'}
          role="status"
          aria-live="polite"
          className="px-2 py-1 min-[1100px]:px-2.5"
        >
          <span
            aria-hidden="true"
            className={`h-1.5 w-1.5 rounded-pill ${
              runningCount > 0 ? 'bg-success' : 'bg-ink-tertiary'
            }`}
          />
          <span className="tnum">
            {runningCount} ativo{runningCount === 1 ? '' : 's'}
          </span>
        </Badge>

        {/* Suspensão por jogo: indicador discreto e focável; leva ao card em
            Configurações → Desempenho. Só aparece quando suspenso. */}
        {gameSuspended && (
          <span
            role="status"
            aria-live="polite"
            title="Hub suspenso durante o jogo. Abrir Configurações, Desempenho."
          >
            <button
              type="button"
              onClick={() => onNavigate('settings')}
              aria-label="Hub suspenso durante o jogo. Abrir Configurações, Desempenho."
              title="Hub suspenso durante o jogo. Abrir Configurações, Desempenho."
              className="flex h-9 items-center gap-1.5 rounded-control border border-[var(--border-subtle)] bg-surface-sunken px-2 text-[12.5px] font-medium text-ink-secondary transition-colors duration-1 hover:border-[var(--border-strong)] hover:text-ink-primary min-[1100px]:px-2.5"
            >
              <Gauge size={15} aria-hidden="true" />
              <span className="hidden min-[1100px]:inline">Suspenso</span>
            </button>
          </span>
        )}

        {/* Big Picture: texto escondido abaixo de 1100 px; o aria-label mantém
            o nome acessível quando só o ícone aparece. */}
        {onEnterBigPicture && (
          <button
            type="button"
            onClick={onEnterBigPicture}
            aria-label="Abrir Big Picture"
            title="Abrir Big Picture"
            className="flex h-9 items-center gap-1.5 rounded-control border border-[var(--border-subtle)] bg-surface-sunken px-2 text-[12.5px] font-medium text-ink-secondary transition-colors duration-1 hover:border-[var(--border-strong)] hover:text-ink-primary min-[1100px]:px-2.5"
          >
            <Gamepad2 size={15} aria-hidden="true" />
            <span className="hidden min-[1100px]:inline">Big Picture</span>
          </button>
        )}

        {/* Abaixo de 1100 px vira só ícone (aria-label mantém o nome acessível) */}
        <button
          type="button"
          onClick={onOpenSearch}
          aria-label="Buscar no Hub (atalho /)"
          className="flex h-9 items-center gap-1.5 rounded-control border border-[var(--border-subtle)] bg-surface-sunken px-2 text-[12.5px] text-ink-secondary transition-colors duration-1 hover:border-[var(--border-strong)] hover:text-ink-primary min-[1100px]:px-2.5"
        >
          <Search size={15} aria-hidden="true" />
          <span className="hidden min-[1100px]:inline">Buscar…</span>
          <kbd className="hidden rounded-sm border border-[var(--border-subtle)] bg-surface-2 px-1 text-[10px] font-bold text-ink-tertiary min-[1100px]:inline">
            /
          </kbd>
        </button>

        <button
          ref={menuButtonRef}
          type="button"
          onClick={() => setMenuOpen((open) => !open)}
          aria-haspopup="true"
          aria-expanded={menuOpen}
          aria-controls={MENU_ID}
          className={`flex h-9 items-center gap-1 rounded-control border px-2.5 text-[12.5px] font-medium transition-colors duration-1 ${
            menuOpen
              ? 'border-[var(--border-strong)] bg-surface-2 text-ink-primary'
              : 'border-[var(--border-subtle)] text-ink-secondary hover:border-[var(--border-strong)] hover:text-ink-primary'
          }`}
        >
          Mais
          <ChevronDown
            size={14}
            aria-hidden="true"
            className={`transition-transform duration-2 motion-reduce:transition-none ${menuOpen ? 'rotate-180' : ''}`}
          />
        </button>
      </div>

      {menuOpen && (
        <MegaMenu
          ref={menuRef}
          id={MENU_ID}
          currentPage={currentPage}
          pcName={pcName}
          runningCount={runningCount}
          toolCount={toolCount}
          chatUnread={chatUnread}
          onNavigate={onNavigate}
          onOpenSearch={onOpenSearch}
          onEnterBigPicture={onEnterBigPicture}
          onExit={onExit}
          onClose={() => closeMenu(true)}
        />
      )}
    </header>
  )
}
