// Carrossel horizontal do Big Picture: um jogo em foco por vez, vizinhos
// menores e fundo desfocado com a capa (ou ícone) do foco.
//
// Esta peça é só apresentação/controle local: os dados chegam prontos pelo
// `useBigPictureLibrary`. Quem integra deve pedir o prefetch do foco ±2 com
// `ensureIcons`/`ensureCovers` (o hook expõe as funções idempotentes).
//
// O item focado recebe `aria-activedescendant` no container `role="listbox"`;
// o teclado fica no container (setas, Home/End, Enter), não em cada botão.

import { useCallback, useRef } from 'react'
import type { KeyboardEvent as ReactKeyboardEvent, WheelEvent as ReactWheelEvent } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import { Gamepad2, Play } from 'lucide-react'
import type { Game } from '../../types'
import {
  BIG_PICTURE_FAR_SCALE,
  BIG_PICTURE_FAR_Y,
  BIG_PICTURE_FOCUS_SIZE,
  BIG_PICTURE_NEIGHBOR_SCALE,
  BIG_PICTURE_NEIGHBOR_Y,
  BIG_PICTURE_SLOT_WIDTH,
  clampIndex,
  formatGameMeta,
  gameInitials,
  stepIndex
} from '../../lib/bigPicture'
import { useReducedMotion } from '../../lib/motion'
import { Badge, Button, EmptyState, ErrorState, Skeleton } from '../ui'

/** Quantos itens de cada lado ficam montados (prefetch/foco ±2). */
const WINDOW_RADIUS = 2
/** Debounce da roda horizontal para não pular vários itens por gesto. */
const WHEEL_DEBOUNCE_MS = 180

const SPRING = { type: 'spring' as const, stiffness: 260, damping: 30 }

export interface BigPictureCarouselProps {
  games: Game[]
  icons: Record<string, string | null>
  covers: Record<string, string | null>
  /**
   * Banner online do jogo (hoje: arte da Steam por appid, T6). Entra na
   * prioridade do fundo DEPOIS da capa escolhida à mão e ANTES do ícone.
   */
  banners?: Record<string, string | null>
  runningIds: ReadonlySet<string>
  index: number
  onIndexChange: (index: number) => void
  onLaunch: (game: Game) => void
  loading: boolean
  error: string | null
  onRetry: () => void
  /** Chamado quando o usuário tenta sair sem jogos etc. */
  onRequestExit?: () => void
}

function optionId(index: number): string {
  return `big-picture-option-${index}`
}

/** Ícone em destaque; sem ícone, iniciais do nome sobre um bloco tonal. */
function GameArt({ game, icon }: { game: Game; icon: string | null | undefined }): JSX.Element {
  if (icon) {
    return (
      <div className="flex h-full w-full items-center justify-center overflow-hidden rounded-card bg-surface-2 p-5">
        <img
          src={icon}
          alt=""
          draggable={false}
          loading="lazy"
          decoding="async"
          className="h-full w-full object-contain"
        />
      </div>
    )
  }
  return (
    <div className="flex h-full w-full items-center justify-center overflow-hidden rounded-card border border-[var(--border-subtle)] bg-[linear-gradient(160deg,var(--surface-3),var(--surface-1))]">
      <span
        aria-hidden="true"
        className="select-none text-5xl font-black tracking-tight text-ink-secondary"
      >
        {gameInitials(game.name)}
      </span>
    </div>
  )
}

export function BigPictureCarousel({
  games,
  icons,
  covers,
  banners = {},
  runningIds,
  index,
  onIndexChange,
  onLaunch,
  loading,
  error,
  onRetry,
  onRequestExit
}: BigPictureCarouselProps): JSX.Element {
  const reduced = useReducedMotion()
  const listboxRef = useRef<HTMLDivElement>(null)
  const lastWheelAt = useRef(0)

  const safeIndex = games.length > 0 ? clampIndex(index, games.length) : 0
  const focused = games.length > 0 ? games[safeIndex] : undefined

  const move = useCallback(
    (delta: number): void => {
      const next = stepIndex(index, delta, games.length)
      if (next !== clampIndex(index, games.length)) onIndexChange(next)
    },
    [index, games.length, onIndexChange]
  )

  const handleKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLDivElement>): void => {
      if (games.length === 0) return
      switch (event.key) {
        case 'ArrowLeft':
          event.preventDefault()
          move(-1)
          break
        case 'ArrowRight':
          event.preventDefault()
          move(1)
          break
        case 'Home':
          event.preventDefault()
          if (safeIndex !== 0) onIndexChange(0)
          break
        case 'End':
          event.preventDefault()
          if (safeIndex !== games.length - 1) onIndexChange(games.length - 1)
          break
        case 'Enter':
          event.preventDefault()
          if (focused) onLaunch(focused)
          break
        default:
          break
      }
    },
    [games.length, move, safeIndex, onIndexChange, focused, onLaunch]
  )

  // Roda: usa o eixo dominante (mouses sem roda horizontal mandam deltaY) e
  // ignora repetições dentro da janela de debounce.
  const handleWheel = useCallback(
    (event: ReactWheelEvent<HTMLDivElement>): void => {
      if (games.length === 0) return
      const delta = Math.abs(event.deltaX) >= Math.abs(event.deltaY) ? event.deltaX : event.deltaY
      if (Math.abs(delta) < 8) return
      const now = Date.now()
      if (now - lastWheelAt.current < WHEEL_DEBOUNCE_MS) return
      lastWheelAt.current = now
      move(delta > 0 ? 1 : -1)
    },
    [games.length, move]
  )

  const select = useCallback(
    (gameIndex: number): void => {
      if (gameIndex === safeIndex) {
        const game = games[safeIndex]
        if (game) onLaunch(game)
      } else {
        onIndexChange(gameIndex)
      }
      // Devolve o foco ao listbox: o teclado continua navegando após um clique.
      listboxRef.current?.focus({ preventScroll: true })
    },
    [games, safeIndex, onLaunch, onIndexChange]
  )

  const start = Math.max(0, safeIndex - WINDOW_RADIUS)
  const end = Math.min(games.length - 1, safeIndex + WINDOW_RADIUS)
  const windowed = games.slice(start, end + 1).map((game, offset) => ({
    game,
    gameIndex: start + offset
  }))

  const meta = focused ? formatGameMeta(focused) : []
  // Prioridade do fundo: capa escolhida à mão → banner online → ícone. Sem
  // capa e sem banner o visual fica EXATAMENTE como antes (ícone desfocado).
  const artSrc = focused ? (covers[focused.id] ?? banners[focused.id] ?? null) : null
  const backgroundSrc = artSrc ?? (focused ? (icons[focused.id] ?? null) : null)
  // Capa/banner são arte de tela cheia: merecem aparecer de verdade, então o
  // blur é leve (2 px) e a opacidade alta (85%). O ícone (arte pequena) continua
  // com o blur forte (34 px). Sem capa e sem banner o visual fica EXATAMENTE
  // como antes (ícone desfocado).
  // Com apenas 2 px de blur não precisa da ampliação 1,15× que escondia a borda,
  // então a imagem fica mais nítida (scale 1,02).
  const backgroundClass = artSrc
    ? 'h-full w-full scale-[1.02] object-cover opacity-85 blur-[2px]'
    : 'h-full w-full scale-[1.15] object-cover opacity-35 blur-[34px]'
  const announcement = focused ? `${focused.name}, jogo ${safeIndex + 1} de ${games.length}` : ''

  return (
    <div
      // O carrossel também nega o arrasto: o `dragstart` borbulha a partir de
      // qualquer arte (fundo, ícones) e o preventDefault mata o fantasma antes
      // de o Chromium desenhar qualquer coisa.
      onDragStart={(event) => event.preventDefault()}
      className="relative flex h-full min-h-[560px] w-full flex-col overflow-hidden bg-surface-base text-ink-primary"
    >
      {/* ── Fundo: capa/ícone do foco desfocado + gradiente de leitura ── */}
      {focused && (
        <>
          <AnimatePresence>
            <motion.div
              key={`background-${focused.id}`}
              initial={reduced ? false : { opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: reduced ? 0 : 0.4 }}
              aria-hidden="true"
              className="pointer-events-none absolute inset-0"
            >
              {backgroundSrc ? (
                <img
                  src={backgroundSrc}
                  alt=""
                  draggable={false}
                  loading="lazy"
                  decoding="async"
                  data-testid="big-picture-background"
                  className={backgroundClass}
                />
              ) : (
                <div className="h-full w-full bg-[linear-gradient(160deg,var(--surface-3),var(--bg-base))]" />
              )}
            </motion.div>
          </AnimatePresence>
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 bg-[linear-gradient(to_top,var(--bg-base)_5%,transparent_60%,var(--bg-base)_100%)]"
          />
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_at_center,transparent_15%,var(--bg-base)_85%)]"
          />
        </>
      )}

      {loading ? (
        <div
          aria-busy="true"
          className="relative z-10 flex flex-1 flex-col items-center justify-center gap-6 px-6"
        >
          <div aria-hidden="true" className="flex items-center justify-center gap-6">
            {Array.from({ length: 5 }, (_, item) => (
              <Skeleton
                key={item}
                rounded="card"
                className={
                  item === 2
                    ? 'h-[264px] w-[264px]'
                    : 'h-[165px] w-[165px] opacity-60 sm:opacity-100'
                }
              />
            ))}
          </div>
          <p role="status" className="text-sm text-ink-secondary">
            Carregando sua biblioteca…
          </p>
        </div>
      ) : error ? (
        <div className="relative z-10 flex flex-1 items-center justify-center p-8">
          <ErrorState
            title="Não foi possível carregar sua biblioteca."
            message={error}
            onRetry={onRetry}
            retryLabel="Tentar de novo"
            className="w-full max-w-xl"
          />
        </div>
      ) : games.length === 0 ? (
        <div className="relative z-10 flex flex-1 items-center justify-center p-8">
          <EmptyState
            icon={Gamepad2}
            tone="accent"
            title="Sua biblioteca está vazia"
            hint="Adicione jogos na Biblioteca"
            action={
              onRequestExit ? (
                <Button variant="secondary" onClick={onRequestExit}>
                  Sair
                </Button>
              ) : undefined
            }
            className="w-full max-w-xl p-12"
          />
        </div>
      ) : (
        <div className="relative z-10 flex flex-1 flex-col justify-center">
          <p aria-live="polite" aria-atomic="true" className="sr-only">
            {announcement}
          </p>

          {/* ── Faixa: só o foco ±2 fica montado; cada item desliza em x ── */}
          <div
            ref={listboxRef}
            role="listbox"
            aria-label="Jogos da sua biblioteca"
            aria-activedescendant={focused ? optionId(safeIndex) : undefined}
            tabIndex={0}
            onKeyDown={handleKeyDown}
            onWheel={handleWheel}
            onDragStart={(event) => event.preventDefault()}
            data-testid="big-picture-carousel"
            className="relative h-[330px] w-full shrink-0 select-none focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
          >
            {windowed.map(({ game, gameIndex }) => {
              const distance = Math.abs(gameIndex - safeIndex)
              const isFocused = distance === 0
              const isNeighbor = distance === 1
              const scale = isFocused
                ? 1
                : isNeighbor
                  ? BIG_PICTURE_NEIGHBOR_SCALE
                  : BIG_PICTURE_FAR_SCALE
              const y = isFocused ? 0 : isNeighbor ? BIG_PICTURE_NEIGHBOR_Y : BIG_PICTURE_FAR_Y
              const opacity = isFocused ? 1 : isNeighbor ? 0.55 : 0.2

              return (
                <motion.div
                  key={game.id}
                  initial={false}
                  animate={{
                    x: (gameIndex - safeIndex) * BIG_PICTURE_SLOT_WIDTH,
                    y,
                    scale,
                    opacity
                  }}
                  transition={reduced ? { duration: 0 } : SPRING}
                  className="absolute left-1/2 top-1/2"
                  style={{
                    width: BIG_PICTURE_FOCUS_SIZE,
                    height: BIG_PICTURE_FOCUS_SIZE,
                    marginLeft: -BIG_PICTURE_FOCUS_SIZE / 2,
                    marginTop: -BIG_PICTURE_FOCUS_SIZE / 2,
                    zIndex: 10 - distance
                  }}
                >
                  <button
                    type="button"
                    role="option"
                    id={optionId(gameIndex)}
                    aria-selected={isFocused}
                    aria-label={game.name}
                    tabIndex={-1}
                    onClick={() => select(gameIndex)}
                    className={`block h-full w-full cursor-pointer rounded-card border-2 text-left transition-colors duration-2 ease-standard focus:outline-none ${
                      isFocused
                        ? 'border-[var(--accent-border)] shadow-elevation-3'
                        : 'border-[var(--border-subtle)] hover:border-[var(--border-strong)]'
                    }`}
                  >
                    <GameArt game={game} icon={icons[game.id]} />
                  </button>
                </motion.div>
              )
            })}
          </div>

          {/* ── Título, metadados e dica de ação ── */}
          {focused && (
            <div className="relative z-10 mt-6 px-6 text-center">
              <div className="flex flex-wrap items-center justify-center gap-3">
                <h2 className="max-w-3xl text-3xl font-black leading-tight tracking-tight text-ink-primary md:text-4xl">
                  {focused.name}
                </h2>
                {runningIds.has(focused.id) && <Badge tone="success">Em execução</Badge>}
              </div>

              {meta.length > 0 && (
                <p className="mt-3 flex flex-wrap items-center justify-center gap-x-3 gap-y-1 text-sm text-ink-secondary">
                  {meta.map((item, itemIndex) => (
                    <span key={`${item}-${itemIndex}`} className="inline-flex items-center gap-3">
                      {itemIndex > 0 && (
                        <span aria-hidden="true" className="text-ink-tertiary">
                          ·
                        </span>
                      )}
                      {item}
                    </span>
                  ))}
                </p>
              )}

              <div className="mt-5 flex justify-center">
                <span
                  title="Enter ou clique no centro para jogar"
                  className="inline-flex items-center gap-2 rounded-pill border border-accent-border bg-accent-muted px-4 py-1.5 text-xs font-bold uppercase tracking-wider text-accent"
                >
                  <Play size={13} aria-hidden="true" />A Jogar
                </span>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
