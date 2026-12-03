// Overlay de opções do Big Picture (Menu/Start): Continuar, HUD ligado/
// desligado, Configurações e Sair. É um diálogo local do overlay (não um modal
// do app inteiro), com foco preso enquanto está aberto.
//
// O teclado usa o padrão nativo dos botões (Enter/Espaço acionam o item focado);
// ↑/↓ movem o foco e Esc fecha. O gamepad chega pelo ref imperativo — o shell
// traduz as ações sem conhecer a estrutura interna do overlay.

import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react'
import { Gauge, LogOut, Play, Settings } from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import { useFocusTrap } from '../../lib/useFocusTrap'

const ITEM_COUNT = 4

export interface BigPictureOptionsProps {
  /** Estado atual do HUD, vindo de `hudGet`/`hudToggle`. */
  hudVisible: boolean
  /** Fecha o overlay (Continuar, Esc, B ou clique no fundo). */
  onClose: () => void
  /** Alterna o HUD existente; o overlay permanece aberto. */
  onToggleHud: () => void
  /** Sai do modo e abre Configurações (o App conduz a saída). */
  onOpenSettings: () => void
  /** Sai do Big Picture; o App conduz a transição. */
  onRequestExit: () => void
}

/** Comandos que o shell (gamepad) envia ao overlay. */
export interface BigPictureOptionsHandle {
  move: (delta: -1 | 1) => void
  activate: () => void
}

interface OptionItem {
  id: 'continue' | 'hud' | 'settings' | 'exit'
  icon: LucideIcon
  label: string
  danger?: boolean
}

const ITEM_BASE =
  'flex w-full items-center gap-3 rounded-control border px-4 py-3 text-left text-sm font-semibold tracking-tight transition-colors duration-1 focus:outline-none'
const ITEM_ACTIVE = 'border-accent-border bg-accent-muted text-accent'
const ITEM_IDLE =
  'border-[var(--border-subtle)] bg-transparent text-ink-secondary hover:border-[var(--border-strong)] hover:text-ink-primary'
const ITEM_ACTIVE_DANGER = 'border-danger-border bg-danger-bg text-danger'
const ITEM_IDLE_DANGER =
  'border-[var(--border-subtle)] bg-transparent text-danger hover:border-danger-border'

export const BigPictureOptions = forwardRef<BigPictureOptionsHandle, BigPictureOptionsProps>(
  function BigPictureOptions(
    { hudVisible, onClose, onToggleHud, onOpenSettings, onRequestExit },
    ref
  ): JSX.Element {
    const [active, setActive] = useState(0)
    const activeRef = useRef(0)
    const itemRefs = useRef<Array<HTMLButtonElement | null>>([])
    const panelNodeRef = useRef<HTMLDivElement | null>(null)
    const trapRef = useFocusTrap<HTMLDivElement>({ active: true })

    const items: OptionItem[] = [
      { id: 'continue', icon: Play, label: 'Continuar' },
      { id: 'hud', icon: Gauge, label: hudVisible ? 'HUD: ligado' : 'HUD: desligado' },
      { id: 'settings', icon: Settings, label: 'Configurações do Big Picture' },
      { id: 'exit', icon: LogOut, label: 'Sair do Big Picture', danger: true }
    ]

    // Mantém o índice atual acessível ao `activate()` imperativo: mouse,
    // teclado e gamepad passam por `select`, que grava o ref na hora.
    const select = useCallback((index: number): void => {
      activeRef.current = index
      setActive(index)
    }, [])

    const move = useCallback(
      (delta: -1 | 1): void => {
        select((activeRef.current + delta + ITEM_COUNT) % ITEM_COUNT)
      },
      [select]
    )

    const run = useCallback(
      (index: number): void => {
        switch (index) {
          case 0:
            onClose()
            break
          case 1:
            onToggleHud()
            break
          case 2:
            // Fecha antes de sair: o App só navega depois de restaurar a janela.
            onClose()
            onOpenSettings()
            break
          case 3:
            onClose()
            onRequestExit()
            break
          default:
            break
        }
      },
      [onClose, onToggleHud, onOpenSettings, onRequestExit]
    )

    useImperativeHandle(
      ref,
      () => ({
        move,
        activate: (): void => run(activeRef.current)
      }),
      [move, run]
    )

    // Leva o foco junto com o item ativo (mouse, ↑/↓ e gamepad convergem).
    useEffect(() => {
      itemRefs.current[active]?.focus({ preventScroll: true })
    }, [active])

    const handleKeyDown = useCallback(
      (event: KeyboardEvent): void => {
        if (event.key === 'ArrowUp') {
          event.preventDefault()
          move(-1)
          return
        }
        if (event.key === 'ArrowDown') {
          event.preventDefault()
          move(1)
          return
        }
        if (event.key === 'Escape') {
          event.preventDefault()
          onClose()
        }
      },
      [move, onClose]
    )

    // O listener nativo evita transformar o painel em um "elemento interativo"
    // artificial só para o jsx-a11y; o ref combina o trap com o nó do painel.
    const setPanelRef = useCallback(
      (node: HTMLDivElement | null): void => {
        panelNodeRef.current = node
        trapRef(node)
      },
      [trapRef]
    )

    useEffect(() => {
      const panel = panelNodeRef.current
      if (!panel) return undefined
      panel.addEventListener('keydown', handleKeyDown)
      return (): void => panel.removeEventListener('keydown', handleKeyDown)
    }, [handleKeyDown])

    return (
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Opções do Big Picture"
        data-testid="big-picture-options"
        className="absolute inset-0 z-[60] flex items-center justify-center bg-black/80 p-6"
      >
        <button
          type="button"
          aria-label="Fechar opções"
          onClick={onClose}
          className="absolute inset-0 cursor-default"
        />

        <div
          ref={setPanelRef}
          className="relative w-[30rem] max-w-[90vw] space-y-3 rounded-card border border-[var(--border-strong)] bg-surface-sunken p-6 shadow-elevation-3"
        >
          <div className="px-1 pb-1">
            <h2 className="text-xs font-bold uppercase tracking-[0.3em] text-ink-tertiary">
              Opções
            </h2>
            <p className="mt-1 text-[11px] text-ink-secondary">Esc ou B fecha · Menu alterna</p>
          </div>

          {items.map((item, position) => {
            const Icon = item.icon
            const isActive = position === active
            const palette = item.danger
              ? isActive
                ? ITEM_ACTIVE_DANGER
                : ITEM_IDLE_DANGER
              : isActive
                ? ITEM_ACTIVE
                : ITEM_IDLE
            return (
              <button
                key={item.id}
                ref={(node) => {
                  itemRefs.current[position] = node
                }}
                type="button"
                data-autofocus={position === 0 ? '' : undefined}
                onMouseEnter={() => select(position)}
                onFocus={() => select(position)}
                onClick={() => {
                  select(position)
                  run(position)
                }}
                className={`${ITEM_BASE} ${palette}`}
              >
                <Icon size={18} aria-hidden="true" className="shrink-0" />
                <span className="min-w-0 flex-1">{item.label}</span>
                {item.id === 'hud' && (
                  <kbd className="rounded-sm border border-[var(--border-subtle)] bg-surface-2 px-1.5 py-0.5 text-[10px] font-bold text-ink-tertiary">
                    H
                  </kbd>
                )}
              </button>
            )
          })}
        </div>
      </div>
    )
  }
)
