// Overlay de opções do Big Picture (Menu/Start ou Esc): Continuar, HUD ligado/
// desligado, Configurações, banner do jogo em foco, Sair e as duas ações de
// energia. É um diálogo local do overlay (não um modal do app inteiro), com
// foco preso enquanto está aberto.
//
// "Configurações do Big Picture" NÃO sai do modo: abre um submenu interno
// (`screen`) com monitor, atalho do HUD e sons. O mesmo handle move/activate/
// back atende teclado e gamepad; Esc/B volta um nível (do submenu para o menu,
// do menu para o jogo). Os valores são aplicados pelo IPC existente
// `bigPicture:set-prefs`, sem store novo.
//
// Os itens são data-driven: cada um carrega o próprio `id` e a própria ação,
// então a lista pode crescer/encolher (o "Remover capa/banner" só existe quando
// o jogo em foco tem capa) sem nenhum índice fixo para manter em sincronia.
//
// "Remover capa/banner", "Desligar o PC" e "Fechar o Kolnd Hub" são destrutivos:
// a confirmação é um segundo passo DENTRO do próprio menu (dois itens,
// navegáveis pelas mesmas teclas, Esc/B volta), e só a confirmação chama o
// callback/IPC no shell.
//
// O teclado usa o padrão nativo dos botões (Enter/Espaço acionam o item focado);
// ↑/↓, ←/→ e A/D movem o foco e Esc volta um nível. O gamepad chega pelo ref
// imperativo — o shell traduz as ações sem conhecer a estrutura interna.

import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react'
import {
  ArrowLeft,
  Check,
  Gamepad2,
  Gauge,
  Image,
  ImageOff,
  LogOut,
  Monitor,
  Play,
  Power,
  PowerOff,
  Settings,
  Volume2,
  VolumeX,
  X
} from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import {
  normalizeBigPictureConfig,
  type BigPictureMonitor,
  type BigPicturePrefs
} from '../../../../shared/bigPicture'
import {
  describeHudShortcut,
  monitorOptions,
  nextHudButton,
  nextMonitorValue
} from '../../lib/bigPictureSettings'
import type { GamepadProfile } from '../../lib/gamepad'
import { useFocusTrap } from '../../lib/useFocusTrap'

/** Telas do overlay: menu principal ou submenu de configurações. */
export type BigPictureOptionsScreen = 'main' | 'settings'

export interface BigPictureOptionsProps {
  /** Estado atual do HUD, vindo de `hudGet`/`hudToggle`. */
  hudVisible: boolean
  /** O jogo em foco tem capa/banner (habilita "Remover capa/banner"). */
  hasCover?: boolean
  /** Tela inicial; o botão "Configurações" do canto abre direto no submenu. */
  initialScreen?: BigPictureOptionsScreen
  /** Perfil do controle para traduzir o índice do atalho do HUD. */
  profile?: GamepadProfile
  /** Fecha o overlay (Continuar, Esc, B ou clique no fundo). */
  onClose: () => void
  /** Alterna o HUD existente; o overlay permanece aberto. */
  onToggleHud: () => void
  /** Preferências aplicadas no submenu (o shell atualiza som/atalho do modo). */
  onPrefsChange?: (prefs: BigPicturePrefs) => void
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
  /** Esc/B: cancela a confirmação, volta do submenu ou fecha o overlay. */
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
  | 'settings-monitor'
  | 'settings-hud-button'
  | 'settings-sounds'
  | 'settings-back'

/** Ação destrutiva aguardando confirmação dentro do próprio menu. */
type PendingConfirmation = 'shutdown-pc' | 'close-hub' | 'remove-banner'

interface OptionItem {
  id: BigPictureOptionId
  icon: LucideIcon
  label: string
  /** Texto auxiliar discreto (ex.: o banner é a mesma capa da Biblioteca). */
  hint?: string
  /** Valor atual exibido à direita (submenu de configurações). */
  value?: string
  /** Nome acessível completo; inclui o valor atual quando existe. */
  ariaLabel?: string
  danger?: boolean
  action: () => void
}

interface SettingsMessage {
  kind: 'success' | 'error'
  text: string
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
  'close-hub': 'Fechar o Kolnd Hub? Os aplicativos abertos pelo Hub são encerrados.',
  'remove-banner': 'Remover a capa/banner? A capa da Biblioteca deste jogo também será apagada.'
}

export const BigPictureOptions = forwardRef<BigPictureOptionsHandle, BigPictureOptionsProps>(
  function BigPictureOptions(
    {
      hudVisible,
      hasCover = false,
      initialScreen = 'main',
      profile = 'xbox',
      onClose,
      onToggleHud,
      onPrefsChange,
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
    const [screen, setScreen] = useState<BigPictureOptionsScreen>(initialScreen)
    const [prefs, setPrefs] = useState<BigPicturePrefs | null>(null)
    const [monitors, setMonitors] = useState<BigPictureMonitor[]>([])
    const [settingsLoading, setSettingsLoading] = useState(false)
    const [settingsMessage, setSettingsMessage] = useState<SettingsMessage | null>(null)
    const activeRef = useRef(0)
    const pendingRef = useRef<PendingConfirmation | null>(null)
    const screenRef = useRef<BigPictureOptionsScreen>(screen)
    const prefsRef = useRef<BigPicturePrefs | null>(null)
    const mountedRef = useRef(true)
    const savingRef = useRef(false)
    const settingsLoadStartedRef = useRef(false)
    // O "Voltar" restaura o item que abriu o submenu em vez de "Continuar".
    const mainActiveRef = useRef(0)
    const itemRefs = useRef<Array<HTMLButtonElement | null>>([])
    const panelNodeRef = useRef<HTMLDivElement | null>(null)
    const trapRef = useFocusTrap<HTMLDivElement>({ active: true })

    pendingRef.current = pending
    screenRef.current = screen
    prefsRef.current = prefs

    // Mantém o índice atual acessível ao `activate()` imperativo: mouse,
    // teclado e gamepad passam por `select`, que grava o ref na hora.
    const select = useCallback((index: number): void => {
      activeRef.current = index
      setActive(index)
    }, [])

    // O shell também precisa saber das prefs aplicadas: som e atalho do HUD
    // vivem no estado do BigPicture, não neste submenu.
    const onPrefsChangeRef = useRef(onPrefsChange)
    onPrefsChangeRef.current = onPrefsChange

    useEffect(() => {
      mountedRef.current = true
      return (): void => {
        mountedRef.current = false
      }
    }, [])

    const applyPrefs = useCallback((next: BigPicturePrefs): void => {
      prefsRef.current = next
      setPrefs(next)
      onPrefsChangeRef.current?.(next)
    }, [])

    const loadSettings = useCallback(async (): Promise<void> => {
      const api = window.api
      if (
        !api ||
        typeof api.bigPictureGetPrefs !== 'function' ||
        typeof api.bigPictureGetMonitors !== 'function'
      ) {
        setSettingsMessage({
          kind: 'error',
          text: 'Não foi possível carregar as configurações do Big Picture.'
        })
        return
      }

      setSettingsLoading(true)
      setSettingsMessage(null)
      const [prefsResult, monitorsResult] = await Promise.allSettled([
        api.bigPictureGetPrefs(),
        api.bigPictureGetMonitors()
      ])
      if (!mountedRef.current) return

      if (prefsResult.status === 'fulfilled') {
        // O renderer não confia no main cegamente: normaliza antes de exibir.
        applyPrefs(normalizeBigPictureConfig(prefsResult.value))
      } else {
        setSettingsMessage({
          kind: 'error',
          text: 'Não foi possível carregar as preferências do Big Picture. Tente de novo.'
        })
      }

      if (monitorsResult.status === 'fulfilled' && Array.isArray(monitorsResult.value)) {
        setMonitors(monitorsResult.value)
      } else {
        // Sem a lista, o atalho e os sons continuam editáveis; o monitor cai
        // no automático, que é o fallback do main.
        setMonitors([])
        if (prefsResult.status === 'fulfilled') {
          setSettingsMessage({
            kind: 'error',
            text: 'Não foi possível listar os monitores. Você ainda pode ajustar o atalho e os sons.'
          })
        }
      }
      setSettingsLoading(false)
    }, [applyPrefs])

    const applyPref = useCallback(
      async (patch: Partial<BigPicturePrefs>): Promise<void> => {
        const current = prefsRef.current
        const api = window.api
        if (!current || savingRef.current) return
        if (!api || typeof api.bigPictureSetPrefs !== 'function') {
          setSettingsMessage({
            kind: 'error',
            text: 'Não foi possível salvar as configurações do Big Picture.'
          })
          return
        }

        savingRef.current = true
        setSettingsMessage(null)
        try {
          const result = await api.bigPictureSetPrefs(patch)
          if (!mountedRef.current) return
          if (!result?.success) {
            setSettingsMessage({
              kind: 'error',
              text: result?.error ?? 'Não foi possível salvar. Tente de novo.'
            })
            return
          }
          // O main devolve o retrato completo normalizado; se ele faltar, o
          // patch local mantém a UI coerente com o que foi pedido.
          const next = normalizeBigPictureConfig(result.prefs ?? { ...current, ...patch })
          applyPrefs(next)
          setSettingsMessage({ kind: 'success', text: 'Ajuste salvo.' })
        } catch {
          if (mountedRef.current) {
            setSettingsMessage({
              kind: 'error',
              text: 'Não foi possível salvar. Tente de novo.'
            })
          }
        } finally {
          savingRef.current = false
        }
      },
      [applyPrefs]
    )

    // Carrega ao entrar no submenu (e recarrega numa nova visita, caso algo
    // tenha mudado). O ref evita a dupla execução do StrictMode.
    useEffect(() => {
      if (screen !== 'settings') {
        settingsLoadStartedRef.current = false
        return
      }
      if (settingsLoadStartedRef.current) return
      settingsLoadStartedRef.current = true
      void loadSettings()
    }, [screen, loadSettings])

    // Sucesso some sozinho; erro permanece até a próxima ação.
    useEffect(() => {
      if (!settingsMessage || settingsMessage.kind !== 'success') return undefined
      const timer = window.setTimeout(() => setSettingsMessage(null), 2500)
      return (): void => window.clearTimeout(timer)
    }, [settingsMessage])

    const monitorChoice = monitorOptions(monitors, prefs?.monitorId ?? null)
    const currentMonitorValue = prefs?.monitorId ?? ''
    const monitorValue = prefs
      ? (monitorChoice.options.find((option) => option.value === currentMonitorValue)?.label ??
        'Monitor principal (automático)')
      : 'Carregando…'
    const hudButtonValue = prefs ? describeHudShortcut(prefs.hudButton, profile) : 'Carregando…'
    const soundsValue = prefs ? (prefs.sounds ? 'Ligados' : 'Desligados') : 'Carregando…'

    const settingsItems: OptionItem[] = [
      {
        id: 'settings-monitor',
        icon: Monitor,
        label: 'Monitor',
        value: monitorValue,
        ariaLabel: `Monitor: ${monitorValue}. Enter ou A cicla.`,
        action: () => {
          if (!prefs) return
          const next = nextMonitorValue(monitorChoice.options, currentMonitorValue)
          if (next === currentMonitorValue) return
          void applyPref({ monitorId: next === '' ? null : next })
        }
      },
      {
        id: 'settings-hud-button',
        icon: Gamepad2,
        label: 'Botão do HUD',
        value: hudButtonValue,
        ariaLabel: `Botão do HUD: ${hudButtonValue}. Enter ou A cicla entre 0 e 15.`,
        action: () => {
          if (!prefs) return
          void applyPref({ hudButton: nextHudButton(prefs.hudButton) })
        }
      },
      {
        id: 'settings-sounds',
        icon: prefs?.sounds === false ? VolumeX : Volume2,
        label: 'Sons',
        value: soundsValue,
        ariaLabel: `Sons: ${soundsValue}. Enter ou A alterna.`,
        action: () => {
          if (!prefs) return
          void applyPref({ sounds: !prefs.sounds })
        }
      },
      {
        id: 'settings-back',
        icon: ArrowLeft,
        label: 'Voltar',
        action: () => {
          settingsLoadStartedRef.current = false
          setSettingsMessage(null)
          select(mainActiveRef.current)
          setScreen('main')
        }
      }
    ]

    const items: OptionItem[] =
      screen === 'settings'
        ? settingsItems
        : pending
          ? [
              {
                id: 'confirm',
                icon: Check,
                label:
                  pending === 'shutdown-pc'
                    ? 'Sim, desligar o PC'
                    : pending === 'close-hub'
                      ? 'Sim, fechar o Kolnd Hub'
                      : 'Sim, remover capa/banner',
                danger: true,
                action: () => {
                  const target = pendingRef.current
                  setPending(null)
                  if (target === 'shutdown-pc') onShutdownPc?.()
                  else if (target === 'close-hub') onCloseHub?.()
                  else if (target === 'remove-banner') onRemoveBanner?.()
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
                // Submenu interno: nada de fechar o overlay nem sair do modo.
                action: () => {
                  mainActiveRef.current = activeRef.current
                  setSettingsMessage(null)
                  select(0)
                  setScreen('settings')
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
                      label: 'Remover capa/banner',
                      hint: 'Remove também a capa da Biblioteca',
                      action: () => setPending('remove-banner')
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
      if (screenRef.current === 'settings') {
        settingsLoadStartedRef.current = false
        setSettingsMessage(null)
        select(mainActiveRef.current)
        setScreen('main')
        return
      }
      onClose()
    }, [onClose, select])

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
    // `screen` entra na dependência mesmo quando o índice coincide entre as
    // telas: o botão antigo desmontou e o foco precisa voltar ao novo item.
    useEffect(() => {
      itemRefs.current[active]?.focus({ preventScroll: true })
    }, [active, screen])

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

    const statusText = settingsLoading ? 'Carregando configurações…' : (settingsMessage?.text ?? '')
    const heading = pending ? 'Confirmar' : screen === 'settings' ? 'Configurações' : 'Opções'
    const subtitle = pending
      ? CONFIRM_QUESTION[pending]
      : screen === 'settings'
        ? 'Enter ou A aplica · Esc ou B volta'
        : 'Esc ou B fecha · Menu alterna'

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
          aria-label={screen === 'settings' ? 'Voltar ao menu de opções' : 'Fechar opções'}
          onClick={back}
          className="absolute inset-0 cursor-default"
        />

        <div
          ref={setPanelRef}
          className="relative w-[30rem] max-w-[90vw] space-y-3 rounded-card border border-[var(--border-strong)] bg-surface-sunken p-6 shadow-elevation-3"
        >
          <div className="px-1 pb-1">
            <h2 className="text-xs font-bold uppercase tracking-[0.3em] text-ink-tertiary">
              {heading}
            </h2>
            <p className="mt-1 text-[11px] text-ink-secondary">{subtitle}</p>
            {screen === 'settings' && statusText && (
              <p
                role="status"
                aria-live="polite"
                className={`mt-2 text-[11px] font-semibold ${
                  settingsMessage?.kind === 'error' ? 'text-danger' : 'text-ink-tertiary'
                }`}
              >
                {statusText}
              </p>
            )}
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
                aria-label={item.ariaLabel}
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
                {item.value && (
                  <span
                    title={item.value}
                    className="max-w-[55%] shrink-0 truncate text-right text-[11px] font-medium text-ink-tertiary"
                  >
                    {item.value}
                  </span>
                )}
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
