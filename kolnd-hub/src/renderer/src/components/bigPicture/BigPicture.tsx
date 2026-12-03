// Shell do modo Big Picture: máquina de estados (entrando/ativo/saindo),
// carrossel da Biblioteca, transição cinematográfica, foco preso e saída.
//
// O App é o dono da fase (`phase`) e da tela cheia; este componente só desenha
// e avisa quando a transição terminou (`onEntered`/`onExited`) ou quando o
// usuário pediu para sair (`onRequestExit`). O carrossel fica montado atrás da
// transição nas três fases — nenhuma tela é desmontada no meio.
//
// Nesta task só há teclado/mouse (gamepad/HUD/opções completas são a task 05).

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Gamepad2, LogOut, Settings } from 'lucide-react'
import type { Game } from '../../types'
import { clampIndex, prefetchRange } from '../../lib/bigPicture'
import { useFocusTrap } from '../../lib/useFocusTrap'
import { useBigPictureLibrary } from '../../hooks/useBigPictureLibrary'
import { Toast } from '../ui'
import { BigPictureCarousel } from './BigPictureCarousel'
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
  /** Abre Configurações (a task 05 troca por um overlay de opções). */
  onOpenSettings: () => void
}

interface LocalToast {
  id: number
  text: string
  kind: 'info' | 'error'
}

/** Janela de prefetch de capas ao redor do foco (mesma do carrossel). */
const PREFETCH_RADIUS = 2

/** Dicas estáticas de rodapé (os rótulos reais do gamepad chegam na task 05). */
const HINTS: ReadonlyArray<{ key: string; label: string }> = [
  { key: 'A', label: 'Jogar' },
  { key: 'B', label: 'Sair' },
  { key: 'Menu', label: 'Opções' },
  { key: 'R3', label: 'HUD' }
]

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

  // `safeIndex` já prende o índice à lista atual (lista encolheu = foco no fim);
  // o estado só é regravado quando o usuário navega.
  const safeIndex = clampIndex(index, games.length)
  const focused = games.length > 0 ? games[safeIndex] : undefined

  const handleIndexChange = useCallback(
    (next: number): void => {
      setIndex(clampIndex(next, games.length))
    },
    [games.length]
  )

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

  // Teclado: Esc sai; qualquer tecla pula a entrada; B é o atalho de cortesia.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault()
        requestExit()
        return
      }
      if (phase === 'entering') {
        if (event.key === 'Shift' || event.key === 'Control' || event.key === 'Alt') return
        completeEntering()
        return
      }
      if (event.key === 'b' || event.key === 'B') {
        event.preventDefault()
        requestExit()
      }
    }
    window.addEventListener('keydown', onKeyDown, true)
    return (): void => window.removeEventListener('keydown', onKeyDown, true)
  }, [phase, completeEntering, requestExit])

  // Primeiro clique/toque durante a entrada pula a transição (sem acionar o
  // carrossel, que fica com pointer-events desligado nessa fase).
  useEffect(() => {
    if (phase !== 'entering') return
    const onPointerDown = (): void => completeEntering()
    window.addEventListener('pointerdown', onPointerDown, true)
    return (): void => window.removeEventListener('pointerdown', onPointerDown, true)
  }, [phase, completeEntering])

  const trapRef = useFocusTrap<HTMLDivElement>({ active: true, watch: phase })

  const showToast = useCallback((text: string, kind: LocalToast['kind'] = 'info'): void => {
    setToast({ id: Date.now(), text, kind })
  }, [])
  const closeToast = useCallback((): void => setToast(null), [])

  const handleLaunch = useCallback(
    async (game: Game): Promise<void> => {
      try {
        const result = await window.api.launchGame(game.id)
        if (!result.ok) {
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
            onClick={onOpenSettings}
            className="flex h-9 items-center gap-1.5 rounded-control border border-[var(--border-subtle)] bg-surface-2 px-3 text-[12.5px] font-medium text-ink-secondary transition-colors duration-1 hover:border-[var(--border-strong)] hover:text-ink-primary"
          >
            <Settings size={15} aria-hidden="true" />
            Configurações
          </button>
          <button
            type="button"
            onClick={requestExit}
            className="flex h-9 items-center gap-1.5 rounded-control border border-[var(--border-subtle)] bg-surface-2 px-3 text-[12.5px] font-medium text-ink-secondary transition-colors duration-1 hover:border-[var(--border-strong)] hover:text-ink-primary"
          >
            <LogOut size={15} aria-hidden="true" />
            Sair
          </button>
        </div>
      )}

      {interactive && (
        <footer className="pointer-events-none absolute inset-x-0 bottom-6 z-30 flex justify-center px-4">
          <div className="flex flex-wrap items-center justify-center gap-x-5 gap-y-1 rounded-pill border border-[var(--border-subtle)] bg-surface-sunken px-5 py-2 text-[11px] text-ink-secondary backdrop-blur-sm">
            {HINTS.map((hint) => (
              <span key={hint.key} className="inline-flex items-center gap-1.5">
                <kbd className="rounded-sm border border-[var(--border-subtle)] bg-surface-2 px-1.5 py-0.5 text-[10px] font-bold text-ink-tertiary">
                  {hint.key}
                </kbd>
                {hint.label}
              </span>
            ))}
          </div>
        </footer>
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

      {/* Toast local do lançamento: fica acima da transição e não fecha o modo. */}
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
