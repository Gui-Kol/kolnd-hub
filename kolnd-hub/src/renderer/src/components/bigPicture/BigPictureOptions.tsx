// Overlay de opções do Big Picture (Menu/Start ou Esc): Continuar, HUD ligado/
// desligado, Configurações, banner do jogo em foco, Sair e as duas ações de
// energia. É um diálogo local do overlay (não um modal do app inteiro), com
// foco preso enquanto está aberto.
//
// Os itens são data-driven: cada um carrega o próprio `id` e a própria ação,
// então a lista pode crescer/encolher (o "Remover banner" só existe quando o
// jogo em foco tem capa) sem nenhum índice fixo para manter em sincronia.
//
// "Desligar o PC" e "Fechar o Kolnd Hub" são destrutivos: a confirmação é um
// segundo passo DENTRO do próprio menu (dois itens, navegáveis pelas mesmas
// teclas, Esc/B volta), e só a confirmação chama o IPC no shell.
//
// O teclado usa o padrão nativo dos botões (Enter/Espaço acionam o item focado);
// ↑/↓, ←/→ e A/D movem o foco e Esc volta um nível. O gamepad chega pelo ref
// imperativo — o shell traduz as ações sem conhecer a estrutura interna.

import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react'
import {
  Check,
  Gauge,
  Image,
  ImageOff,
  LogOut,
  Play,
  Power,
  PowerOff,
  Settings,
  X
} from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import { useFocusTrap } from '../../lib/useFocusTrap'

export interface BigPictureOptionsProps {
  /** Estado atual do HUD, vindo de `hudGet`/`hudToggle`. */
  hudVisible: boolean
  /** O jogo em foco tem capa/banner (habilita "Remover banner"). */
  hasCover?: boolean
  /** Fecha o overlay (Continuar, Esc, B ou clique no fundo). */
  onClose: () => void
  /** Alterna o HUD existente; o overlay permanece aberto. */
  onToggleHud: () => void
  /** Sai do modo e abre Configurações (o App conduz a saída). */
  onOpenSettings: () => void
  /** Troca o banner do jogo em foco pelo pipeline de capa da Biblioteca. */
  onDefineBanner?: () => void
  /** Remove o banner do jogo em foco. */
  onRemoveBanner?: () => void
  /** Sai do Big Picture; o App conduz a transição. */
  onRequestExit: () => void
  /** Desliga o PC (só chamado depois da confirmação na própria UI do menu). */
  onShutdownPc?: () => void
  /** Fecha o Kolnd Hub (só chamado depois da confirmação na própria UI). */
  onCloseHub?: () => void
}

/** Comandos que o shell (gamepad/teclado global) envia ao overlay. */
export interface BigPictureOptionsHandle {
  move: (delta: -1 | 1) => void
  activate: () => void
  /** Esc/B: cancela a confirmação pendente ou fecha o overlay. */
  back: () => void
}

export type BigPictureOptionId =
  | 'continue'
  | 'hud'
  | 'settings'
  | 'define-banner'
  | 'remove-banner'
  | 'exit'
  | 'shutdown-pc'
  | 'close-hub'
  | 'confirm'
  | 'cancel'

/** Ação destrutiva aguardando confirmação dentro do próprio menu. */
type PendingConfirmation = 'shutdown-pc' | 'close-hub'

interface OptionItem {
  id: BigPictureOptionId
  icon: LucideIcon
  label: string
  /** Texto auxiliar discreto (ex.: o banner é a mesma capa da Biblioteca). */
  hint?: string
  danger?: boolean
  action: () => void
}

const ITEM_BASE =
  'flex w-full items-center gap-3 rounded-control border px-4 py-3 text-left text-sm font-semibold tracking-tight transition-colors duration-1 focus:outline-none'
const ITEM_ACTIVE = 'border-accent-border bg-accent-muted text-accent'
const ITEM_IDLE =
  'border-[var(--border-subtle)] bg-transparent text-ink-secondary hover:border-[var(--border-strong)] hover:text-ink-primary'
const ITEM_ACTIVE_DANGER = 'border-danger-border bg-danger-bg text-danger'
const ITEM_IDLE_DANGER =
  'border-[var(--border-subtle)] bg-transparent text-danger hover:border-danger-border'

const CONFIRM_QUESTION: Record<PendingConfirmation, string> = {
  'shutdown-pc': 'Desligar o PC agora? O Windows fecha os aplicativos abertos.',
  'close-hub': 'Fechar o Kolnd Hub? Os aplicativos abertos pelo Hub são encerrados.'
}

export const BigPictureOptions = forwardRef<BigPictureOptionsHandle, BigPictureOptionsProps>(
  function BigPictureOptions(
    {
      hudVisible,
      hasCover = false,
      onClose,
      onToggleHud,
      onOpenSettings,
      onDefineBanner,
      onRemoveBanner,
      onRequestExit,
      onShutdownPc,
      onCloseHub
    },
    ref
  ): JSX.Element {
    const [active, setActive] = useState(0)
    const [pending, setPending] = useState<PendingConfirmation | null>(null)
    const activeRef = useRef(0)
    const pendingRef = useRef<PendingConfirmation | null>(null)
    const itemRefs = useRef<Array<HTMLButtonElement | null>>([])
    const panelNodeRef = useRef<HTMLDivElement | null>(null)
    const trapRef = useFocusTrap<HTMLDivElement>({ active: true })

    pendingRef.current = pending

    const items: OptionItem[] = pending
      ? [
          {
            id: 'confirm',
            icon: Check,
            label: pending === 'shutdown-pc' ? 'Sim, desligar o PC' : 'Sim, fechar o Kolnd Hub',
            danger: true,
            action: () => {
              const target = pendingRef.current
              setPending(null)
              if (target === 'shutdown-pc') onShutdownPc?.()
              else if (target === 'close-hub') onCloseHub?.()
            }
          },
          { id: 'cancel', icon: X, label: 'Não, voltar', action: () => setPending(null) }
        ]
      : [
          { id: 'continue', icon: Play, label: 'Continuar', action: onClose },
          {
            id: 'hud',
            icon: Gauge,
            label: hudVisible ? 'HUD: ligado' : 'HUD: desligado',
            action: onToggleHud
          },
          {
            id: 'settings',
            icon: Settings,
            label: 'Configurações do Big Picture',
            // Fecha antes de sair: o App só navega depois de restaurar a janela.
            action: () => {
              onClose()
              onOpenSettings()
            }
          },
          {
            id: 'define-banner',
            icon: Image,
            label: 'Definir banner…',
            hint: 'É a mesma capa da Biblioteca',
            action: () => onDefineBanner?.()
          },
          ...(hasCover
            ? [
                {
                  id: 'remove-banner' as const,
                  icon: ImageOff,
                  label: 'Remover banner',
                  action: () => onRemoveBanner?.()
                }
              ]
            : []),
          {
            id: 'exit',
            icon: LogOut,
            label: 'Sair do Big Picture',
            danger: true,
            action: () => {
              onClose()
              onRequestExit()
            }
          },
          {
            id: 'shutdown-pc',
            icon: Power,
            label: 'Desligar o PC',
            danger: true,
            action: () => setPending('shutdown-pc')
          },
          {
            id: 'close-hub',
            icon: PowerOff,
            label: 'Fechar o Kolnd Hub',
            danger: true,
            action: () => setPending('close-hub')
          }
        ]

    // A lista muda de tamanho (capa, confirmação); o ref mantém `move`/
    // `activate`/`back` estáveis sem closures obsoletas.
    const itemsRef = useRef<OptionItem[]>(items)
    itemsRef.current = items
    const itemCount = items.length

    // Mantém o índice atual acessível ao `activate()` imperativo: mouse,
    // teclado e gamepad passam por `select`, que grava o ref na hora.
    const select = useCallback((index: number): void => {
      activeRef.current = index
      setActive(index)
    }, [])

    // Lista encolheu (capa removida, confirmação): o item ativo pode ter
    // deixado de existir.
    useEffect(() => {
      if (activeRef.current > itemCount - 1) select(Math.max(0, itemCount - 1))
    }, [itemCount, select])

    const move = useCallback(
      (delta: -1 | 1): void => {
        const count = itemsRef.current.length
        if (count === 0) return
        select((activeRef.current + delta + count) % count)
      },
      [select]
    )

    const run = useCallback((index: number): void => {
      itemsRef.current[index]?.action()
    }, [])

    const back = useCallback((): void => {
      if (pendingRef.current) {
        setPending(null)
        return
      }
      onClose()
    }, [onClose])

    useImperativeHandle(
      ref,
      () => ({
        move,
        activate: (): void => run(activeRef.current),
        back
      }),
      [move, run, back]
    )

    // Leva o foco junto com o item ativo (mouse, setas e gamepad convergem).
    useEffect(() => {
      itemRefs.current[active]?.focus({ preventScroll: true })
    }, [active])

    // Entrar na confirmação nasce no "Não, voltar" (opção segura); sair dela
    // volta para o topo da lista. Declarado depois do clamp para prevalecer.
    const previousPending = useRef<PendingConfirmation | null>(null)
    useEffect(() => {
      if (previousPending.current === pending) return
      const entering = pending !== null
      previousPending.current = pending
      select(entering ? 1 : 0)
    }, [pending, select])

    const handleKeyDown = useCallback(
      (event: KeyboardEvent): void => {
        const key = event.key
        if (key === 'ArrowUp' || key === 'ArrowLeft' || key === 'a' || key === 'A') {
          event.preventDefault()
          move(-1)
          return
        }
        if (key === 'ArrowDown' || key === 'ArrowRight' || key === 'd' || key === 'D') {
          event.preventDefault()
          move(1)
          return
        }
        if (key === 'Escape') {
          event.preventDefault()
          back()
        }
      },
      [move, back]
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
          onClick={back}
          className="absolute inset-0 cursor-default"
        />

        <div
          ref={setPanelRef}
          className="relative w-[30rem] max-w-[90vw] space-y-3 rounded-card border border-[var(--border-strong)] bg-surface-sunken p-6 shadow-elevation-3"
        >
          <div className="px-1 pb-1">
            <h2 className="text-xs font-bold uppercase tracking-[0.3em] text-ink-tertiary">
              {pending ? 'Confirmar' : 'Opções'}
            </h2>
            <p className="mt-1 text-[11px] text-ink-secondary">
              {pending ? CONFIRM_QUESTION[pending] : 'Esc ou B fecha · Menu alterna'}
            </p>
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
                data-option-id={item.id}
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
                <span className="min-w-0 flex-1">
                  {item.label}
                  {item.hint && (
                    <span className="block text-[11px] font-normal text-ink-tertiary">
                      {item.hint}
                    </span>
                  )}
                </span>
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
