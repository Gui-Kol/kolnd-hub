// Shell do modo Big Picture: máquina de estados (entrando/ativo/saindo),
// carrossel da Biblioteca, transição cinematográfica, foco preso e saída.
//
// O App é o dono da fase (`phase`) e da tela cheia; este componente só desenha
// e avisa quando a transição terminou (`onEntered`/`onExited`) ou quando o
// usuário pediu para sair (`onRequestExit`). O carrossel fica montado atrás da
// transição nas três fases — nenhuma tela é desmontada no meio.
//
// O gamepad é traduzido em intenções puras por `lib/bigPictureControls`; aqui
// só executamos a intenção (mover, lançar, abrir opções, alternar HUD). O
// overlay de opções (`BigPictureOptions`) e as dicas/desconexão
// (`BigPictureHints`) completam a camada de controle.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Gamepad2, LogOut, Settings } from 'lucide-react'
import type { Game } from '../../types'
import { BIG_PICTURE_DEFAULT_HUD_BUTTON, isValidHudButton } from '../../../../shared/bigPicture'
import { clampIndex, prefetchRange, stepIndex } from '../../lib/bigPicture'
import { actionToIntent } from '../../lib/bigPictureControls'
import type { GamepadAction, GamepadProfile } from '../../lib/gamepad'
import { detectProfile } from '../../lib/gamepad'
import { playSfx, setSfxEnabled } from '../../lib/sfx'
import { useFocusTrap } from '../../lib/useFocusTrap'
import { useBigPictureLibrary } from '../../hooks/useBigPictureLibrary'
import { useGamepad } from '../../hooks/useGamepad'
import { Toast } from '../ui'
import { BigPictureCarousel } from './BigPictureCarousel'
import { BigPictureHints } from './BigPictureHints'
import { BigPictureOptions } from './BigPictureOptions'
import type { BigPictureOptionsHandle } from './BigPictureOptions'
import { BigPictureTransition } from './BigPictureTransition'

export type BigPicturePhase = 'entering' | 'active' | 'exiting'

export interface BigPictureProps {
  phase: BigPicturePhase
  /** A transição de entrada terminou (ou foi pulada). */
  onEntered: () => void
  /** A transição de saída terminou. */
  onExited: () => void
  /** Esc/B/botão de canto: o App conduz a saída. */
  onRequestExit: () => void
  /** Abre Configurações (o overlay de opções fecha o modo antes). */
  onOpenSettings: () => void
}

interface LocalToast {
  id: number
  text: string
  kind: 'info' | 'error'
}

/** Janela de prefetch de capas ao redor do foco (mesma do carrossel). */
const PREFETCH_RADIUS = 2

export function BigPicture({
  phase,
  onEntered,
  onExited,
  onRequestExit,
  onOpenSettings
}: BigPictureProps): JSX.Element {
  const { games, icons, covers, runningIds, loading, error, reload, ensureIcons, ensureCovers } =
    useBigPictureLibrary()

  const [index, setIndex] = useState(0)
  const [toast, setToast] = useState<LocalToast | null>(null)
  const [hudButton, setHudButton] = useState<number | null>(BIG_PICTURE_DEFAULT_HUD_BUTTON)
  const [sounds, setSounds] = useState(true)
  const [hudVisible, setHudVisible] = useState(false)
  const [optionsOpen, setOptionsOpen] = useState(false)

  // O overlay de opções expõe `move`/`activate` para o gamepad; o shell não
  // conhece a estrutura interna dos itens.
  const optionsRef = useRef<BigPictureOptionsHandle | null>(null)

  // `safeIndex` já prende o índice à lista atual (lista encolheu = foco no fim);
  // o estado só é regravado quando o usuário navega.
  const safeIndex = clampIndex(index, games.length)
  const focused = games.length > 0 ? games[safeIndex] : undefined

  // Espelho síncrono do foco: decide se houve mudança real (e toca o som) sem
  // depender do próximo render.
  const indexRef = useRef(safeIndex)
  useEffect(() => {
    indexRef.current = safeIndex
  }, [safeIndex])

  const handleIndexChange = useCallback(
    (next: number): void => {
      const clamped = clampIndex(next, games.length)
      if (clamped === indexRef.current) return
      indexRef.current = clamped
      setIndex(clamped)
      playSfx('focus')
    },
    [games.length]
  )

  // Preferências do Big Picture: lidas uma vez no mount. Qualquer falha mantém
  // os defaults (R3 + som ligado), nunca trava o modo.
  useEffect(() => {
    let mounted = true
    const api = window.api
    if (!api) return undefined

    if (typeof api.bigPictureGetPrefs === 'function') {
      api
        .bigPictureGetPrefs()
        .then((prefs) => {
          if (!mounted) return
          // O renderer valida o que veio do main: null desliga o atalho, um
          // inteiro 0–15 é válido e qualquer outra coisa mantém o default.
          if (prefs?.hudButton === null) setHudButton(null)
          else if (isValidHudButton(prefs?.hudButton)) setHudButton(prefs.hudButton)
          if (typeof prefs?.sounds === 'boolean') setSounds(prefs.sounds)
        })
        .catch(() => {
          // Defaults já aplicados no estado inicial.
        })
    }

    if (typeof api.hudGet === 'function') {
      api
        .hudGet()
        .then((status) => {
          if (mounted) setHudVisible(status?.config?.visible === true)
        })
        .catch(() => {
          // Sem status inicial: o primeiro toggle corrige o estado.
        })
    }

    return (): void => {
      mounted = false
    }
  }, [])

  // Espelha a preferência no módulo de áudio (que não conhece React).
  useEffect(() => {
    setSfxEnabled(sounds)
  }, [sounds])

  // Prefetch do foco ±2: o carrossel é apresentacional e não pede arte sozinho.
  const prefetchIds = useMemo(() => {
    if (games.length === 0) return []
    return prefetchRange(safeIndex, games.length, PREFETCH_RADIUS)
      .map((position) => games[position]?.id)
      .filter((id): id is string => Boolean(id))
  }, [games, safeIndex])

  useEffect(() => {
    if (prefetchIds.length === 0) return
    ensureIcons(prefetchIds)
    ensureCovers(prefetchIds)
  }, [prefetchIds, ensureIcons, ensureCovers])

  // Ícones dos vizinhos para a cascata da transição.
  const neighborIcons = useMemo(() => {
    if (games.length === 0) return []
    return [safeIndex - 1, safeIndex + 1].map((position) => {
      const neighbor = games[position]
      return neighbor ? (icons[neighbor.id] ?? null) : null
    })
  }, [games, safeIndex, icons])

  // Fim da entrada/saída é idempotente: o timer e o skip podem correr juntos.
  const enteredRef = useRef(false)
  const exitedRef = useRef(false)

  const completeEntering = useCallback((): void => {
    if (enteredRef.current) return
    enteredRef.current = true
    onEntered()
  }, [onEntered])

  const completeExiting = useCallback((): void => {
    if (exitedRef.current) return
    exitedRef.current = true
    onExited()
  }, [onExited])

  useEffect(() => {
    if (phase !== 'entering') enteredRef.current = false
    if (phase !== 'exiting') exitedRef.current = false
  }, [phase])

  const requestExit = useCallback((): void => {
    if (exitedRef.current) return
    onRequestExit()
  }, [onRequestExit])

  // Com o overlay de opções aberto, o trap do painel de opções é o único ativo.
  // Manter os dois prendendo o Tab faria o trap pai disputar o ciclo com o dos
  // 4 itens; ao fechar, o pai reativa e o trap das opções devolve o foco.
  const trapRef = useFocusTrap<HTMLDivElement>({ active: !optionsOpen, watch: phase })

  const showToast = useCallback((text: string, kind: LocalToast['kind'] = 'info'): void => {
    setToast({ id: Date.now(), text, kind })
  }, [])
  const closeToast = useCallback((): void => setToast(null), [])

  const handleLaunch = useCallback(
    async (game: Game): Promise<void> => {
      playSfx('confirm')
      try {
        const result = await window.api.launchGame(game.id)
        if (!result.ok) {
          playSfx('error')
          showToast(
            `Não foi possível iniciar ${game.name}: ${result.error ?? 'erro desconhecido'}`,
            'error'
          )
          return
        }
        showToast(
          result.focused
            ? `${game.name} já está aberto — trazendo a janela para frente.`
            : result.alreadyRunning
              ? `${game.name} já está em execução — aguarde a janela.`
              : `Iniciando ${game.name}…`
        )
      } catch (err) {
        playSfx('error')
        showToast(
          `Não foi possível iniciar ${game.name}: ${
            err instanceof Error ? err.message : String(err)
          }`,
          'error'
        )
      }
    },
    [showToast]
  )

  // Alterna o HUD existente no monitor primário (decisão do plano). O estado
  // vem da resposta do IPC; uma falha vira toast curto e nunca trava o modo.
  const hudBusyRef = useRef(false)
  const toggleHud = useCallback(async (): Promise<void> => {
    const api = window.api
    if (hudBusyRef.current || typeof api.hudToggle !== 'function') return
    hudBusyRef.current = true
    try {
      const status = await api.hudToggle()
      const visible = status?.config?.visible === true
      setHudVisible(visible)
      playSfx('confirm')
      showToast(visible ? 'Sobreposição ativada' : 'Sobreposição desativada')
    } catch {
      playSfx('error')
      showToast('Não foi possível alternar a sobreposição.', 'error')
    } finally {
      hudBusyRef.current = false
    }
  }, [showToast])

  const closeOptions = useCallback((): void => {
    setOptionsOpen(false)
    playSfx('back')
  }, [])

  // Executa a intenção do controle. O hook já resolve D-pad + analógico no
  // mesmo lado (um disparo só); aqui não há guarda duplicada.
  const handleGamepadAction = useCallback(
    (action: GamepadAction): void => {
      if (phase === 'entering') {
        completeEntering()
        return
      }
      if (phase !== 'active') return

      const intent = actionToIntent(action, {
        optionsOpen,
        index: safeIndex,
        length: games.length
      })

      switch (intent.type) {
        case 'move':
          handleIndexChange(stepIndex(safeIndex, intent.delta, games.length))
          break
        case 'launch':
          if (focused) void handleLaunch(focused)
          break
        case 'move-option':
          optionsRef.current?.move(intent.delta)
          playSfx('focus')
          break
        case 'confirm-option':
          optionsRef.current?.activate()
          break
        case 'close-options':
          closeOptions()
          break
        case 'toggle-options':
          playSfx(optionsOpen ? 'back' : 'confirm')
          setOptionsOpen(!optionsOpen)
          break
        case 'toggle-hud':
          void toggleHud()
          break
        case 'exit':
          playSfx('back')
          requestExit()
          break
        default:
          break
      }
    },
    [
      phase,
      completeEntering,
      optionsOpen,
      safeIndex,
      games.length,
      handleIndexChange,
      focused,
      handleLaunch,
      closeOptions,
      toggleHud,
      requestExit
    ]
  )

  const { connected, controllerName, padId } = useGamepad({
    enabled: phase !== 'exiting',
    onAction: handleGamepadAction,
    hudButton,
    onHudToggle: (): void => {
      void toggleHud()
    }
  })

  const padProfile = useMemo<GamepadProfile>(
    () => (padId ? detectProfile(padId, 'standard') : 'xbox'),
    [padId]
  )

  // Teclado: ←/→/Home/End/Enter/Esc/M/H. O carrossel já trata as teclas quando
  // ele é o alvo; aqui cobrimos o resto do overlay sem disparar duas vezes.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault()
        if (optionsOpen) {
          closeOptions()
          // Não deixa o overlay (que está desmontando) tratar Esc de novo.
          event.stopPropagation()
          return
        }
        playSfx('back')
        requestExit()
        return
      }
      if (phase === 'entering') {
        if (event.key === 'Shift' || event.key === 'Control' || event.key === 'Alt') return
        // A tecla pula a transição e pertence só a ela: sem isto, o Enter
        // continuaria até o carrossel e lançaria o jogo focado durante a entrada.
        event.preventDefault()
        event.stopPropagation()
        completeEntering()
        return
      }
      if (phase !== 'active') return

      const key = event.key

      // Com opções abertas, ↑/↓/Enter pertencem ao overlay. Só os atalhos
      // globais (HUD e fechar) passam por aqui.
      if (optionsOpen) {
        if (key === 'h' || key === 'H') {
          event.preventDefault()
          void toggleHud()
        } else if (key === 'm' || key === 'M' || key === 'b' || key === 'B') {
          event.preventDefault()
          closeOptions()
        }
        return
      }

      const target = event.target
      const carouselOwnsKey =
        target instanceof Element && target.closest('[data-testid="big-picture-carousel"]') !== null
      // Enter/Espaço em um botão real (canto, erro, vazio) pertence ao botão;
      // o shell só lança quando o foco não é um controle nativo.
      const interactiveTarget =
        target instanceof Element &&
        target.closest('button, a[href], input, select, textarea, [role="button"]') !== null

      switch (key) {
        case 'ArrowLeft':
          if (carouselOwnsKey) return
          event.preventDefault()
          handleIndexChange(stepIndex(safeIndex, -1, games.length))
          break
        case 'ArrowRight':
          if (carouselOwnsKey) return
          event.preventDefault()
          handleIndexChange(stepIndex(safeIndex, 1, games.length))
          break
        case 'Home':
          if (carouselOwnsKey) return
          event.preventDefault()
          handleIndexChange(0)
          break
        case 'End':
          if (carouselOwnsKey) return
          event.preventDefault()
          handleIndexChange(games.length - 1)
          break
        case 'Enter':
          if (carouselOwnsKey || interactiveTarget) return
          event.preventDefault()
          if (focused) void handleLaunch(focused)
          break
        case 'h':
        case 'H':
          event.preventDefault()
          void toggleHud()
          break
        case 'm':
        case 'M':
          event.preventDefault()
          playSfx('confirm')
          setOptionsOpen(true)
          break
        case 'b':
        case 'B':
          event.preventDefault()
          playSfx('back')
          requestExit()
          break
        default:
          break
      }
    }
    window.addEventListener('keydown', onKeyDown, true)
    return (): void => window.removeEventListener('keydown', onKeyDown, true)
  }, [
    phase,
    optionsOpen,
    completeEntering,
    requestExit,
    toggleHud,
    closeOptions,
    handleIndexChange,
    safeIndex,
    games.length,
    focused,
    handleLaunch
  ])

  // Primeiro clique/toque durante a entrada pula a transição (sem acionar o
  // carrossel, que fica com pointer-events desligado nessa fase).
  useEffect(() => {
    if (phase !== 'entering') return
    const onPointerDown = (): void => completeEntering()
    window.addEventListener('pointerdown', onPointerDown, true)
    return (): void => window.removeEventListener('pointerdown', onPointerDown, true)
  }, [phase, completeEntering])

  const interactive = phase === 'active'

  return (
    <div
      id="big-picture-overlay"
      ref={trapRef}
      role="dialog"
      aria-label="Big Picture"
      tabIndex={-1}
      data-testid="big-picture"
      data-phase={phase}
      className="fixed inset-0 z-[300] overflow-hidden bg-surface-base text-ink-primary focus:outline-none"
    >
      {/* Carrossel montado nas três fases; clique só vale quando ativo. */}
      <div className={`h-full ${interactive ? '' : 'pointer-events-none'}`}>
        <BigPictureCarousel
          games={games}
          icons={icons}
          covers={covers}
          runningIds={runningIds}
          index={safeIndex}
          onIndexChange={handleIndexChange}
          onLaunch={(game) => void handleLaunch(game)}
          loading={loading}
          error={error}
          onRetry={() => void reload()}
          onRequestExit={requestExit}
        />
      </div>

      {interactive && (
        <div className="absolute right-6 top-6 z-30 flex items-center gap-2">
          <button
            type="button"
            onClick={() => {
              playSfx('back')
              onOpenSettings()
            }}
            className="flex h-9 items-center gap-1.5 rounded-control border border-[var(--border-subtle)] bg-surface-2 px-3 text-[12.5px] font-medium text-ink-secondary transition-colors duration-1 hover:border-[var(--border-strong)] hover:text-ink-primary"
          >
            <Settings size={15} aria-hidden="true" />
            Configurações
          </button>
          <button
            type="button"
            onClick={() => {
              playSfx('back')
              requestExit()
            }}
            className="flex h-9 items-center gap-1.5 rounded-control border border-[var(--border-subtle)] bg-surface-2 px-3 text-[12.5px] font-medium text-ink-secondary transition-colors duration-1 hover:border-[var(--border-strong)] hover:text-ink-primary"
          >
            <LogOut size={15} aria-hidden="true" />
            Sair
          </button>
        </div>
      )}

      {interactive && optionsOpen && (
        <BigPictureOptions
          ref={optionsRef}
          hudVisible={hudVisible}
          onClose={closeOptions}
          onToggleHud={() => void toggleHud()}
          onOpenSettings={onOpenSettings}
          onRequestExit={requestExit}
        />
      )}

      {/* O rodapé de dicas reais do controle e o aviso de desconexão (T3). */}
      {interactive && (
        <BigPictureHints
          connected={connected}
          controllerName={controllerName}
          hudButton={hudButton}
          profile={padProfile}
        />
      )}

      {(phase === 'entering' || phase === 'exiting') && (
        <BigPictureTransition
          phase={phase}
          onComplete={phase === 'entering' ? completeEntering : completeExiting}
          icon={focused ? (icons[focused.id] ?? null) : null}
          gameName={focused?.name}
          neighborIcons={neighborIcons}
        />
      )}

      {/* Toast local do lançamento/HUD: fica acima da transição e não fecha o modo. */}
      {toast && (
        <Toast key={toast.id} kind={toast.kind} message={toast.text} onClose={closeToast} />
      )}

      {/* Sem jogos/erro: o carrossel já mostra a dica; o ícone aqui só evita
          um overlay visualmente vazio atrás da transição de entrada. */}
      {!focused && phase !== 'active' && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center"
        >
          <Gamepad2 size={96} className="text-ink-tertiary" />
        </div>
      )}
    </div>
  )
}
