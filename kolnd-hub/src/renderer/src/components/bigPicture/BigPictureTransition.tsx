// Transição cinematográfica de entrada/saída do Big Picture.
//
// A camada é puramente decorativa (aria-hidden, pointer-events-none): quem
// controla o modo escuta o primeiro input e chama `onComplete` (skip). Mesmo
// sem skip, o timer encerra a transição em ~1,1 s na entrada e ~500 ms na
// saída, então ela nunca bloqueia a interação por mais que isso.
//
// Visual: o shell escurece/desfoca, barras pretas fecham (letterbox), um brilho
// radial do acento abre no centro, o ícone do jogo focado entra com zoom/spring
// e os vizinhos deslizam das laterais em cascata. A saída é o inverso, curta.
// Com `prefers-reduced-motion`, tudo vira um fade de 150 ms sem zoom/deslocamento.

import { useEffect, useRef } from 'react'
import { motion } from 'framer-motion'
import { Gamepad2 } from 'lucide-react'
import { useReducedMotion } from '../../lib/motion'

export type BigPictureTransitionPhase = 'entering' | 'exiting'

export interface BigPictureTransitionProps {
  phase: BigPictureTransitionPhase
  /** Fim da animação (natural ou pulada por quem escuta o primeiro input). */
  onComplete: () => void
  /** Ícone do jogo em foco (data URL); sem ele, usa um Gamepad2 tonal. */
  icon?: string | null
  /** Nome do jogo em foco, exibido sob o ícone. */
  gameName?: string
  /** Ícones dos vizinhos (±1), na ordem esquerda/direita. */
  neighborIcons?: ReadonlyArray<string | null>
}

/** Duração da entrada/saída em ms (antes do reduce). */
const ENTER_DURATION_MS = 1100
const EXIT_DURATION_MS = 500
/** Fade único quando `prefers-reduced-motion` está ativo. */
const REDUCED_DURATION_MS = 150

function NeighborArt({ icon }: { icon: string | null | undefined }): JSX.Element {
  if (icon) {
    return (
      <img
        src={icon}
        alt=""
        draggable={false}
        className="h-full w-full rounded-card object-contain p-4"
      />
    )
  }
  return (
    <div className="flex h-full w-full items-center justify-center rounded-card border border-[var(--border-subtle)] bg-surface-2">
      <Gamepad2 size={44} aria-hidden="true" className="text-ink-tertiary" />
    </div>
  )
}

export function BigPictureTransition({
  phase,
  onComplete,
  icon,
  gameName,
  neighborIcons = []
}: BigPictureTransitionProps): JSX.Element {
  const reduced = useReducedMotion() === true
  const entering = phase === 'entering'
  const onCompleteRef = useRef(onComplete)
  const neighbors = neighborIcons.slice(0, 2)

  // O callback sempre fresco não pode reiniciar o timer a cada render.
  useEffect(() => {
    onCompleteRef.current = onComplete
  }, [onComplete])

  useEffect(() => {
    const duration = reduced ? REDUCED_DURATION_MS : entering ? ENTER_DURATION_MS : EXIT_DURATION_MS
    const timer = window.setTimeout(() => onCompleteRef.current(), duration)
    return (): void => window.clearTimeout(timer)
  }, [entering, reduced])

  // Com reduce não há zoom/deslocamento: só o fade de 150 ms.
  const iconTransition = reduced
    ? { duration: REDUCED_DURATION_MS / 1000, ease: 'easeOut' as const }
    : entering
      ? { type: 'spring' as const, stiffness: 180, damping: 18 }
      : { duration: 0.4, ease: 'easeIn' as const }

  return (
    <div
      aria-hidden="true"
      data-testid="big-picture-transition"
      className="pointer-events-none absolute inset-0 z-40 overflow-hidden"
    >
      {/* Escurece/desfoca o carrossel que já está montado atrás. */}
      <motion.div
        initial={{ opacity: entering ? 0 : 1 }}
        animate={{ opacity: entering ? 1 : 0 }}
        transition={{ duration: reduced ? 0.15 : entering ? 0.9 : 0.45, ease: 'easeOut' }}
        className="absolute inset-0 bg-black/75 backdrop-blur-md"
      />

      {/* Letterbox: barras pretas fecham de cima e de baixo. */}
      <motion.div
        initial={{ scaleY: entering ? 0 : 1 }}
        animate={{ scaleY: entering ? 1 : 0 }}
        transition={{ duration: reduced ? 0.15 : entering ? 0.8 : 0.45, ease: 'easeOut' }}
        style={{ transformOrigin: 'top' }}
        className="absolute inset-x-0 top-0 z-10 h-[12%] bg-black"
      />
      <motion.div
        initial={{ scaleY: entering ? 0 : 1 }}
        animate={{ scaleY: entering ? 1 : 0 }}
        transition={{ duration: reduced ? 0.15 : entering ? 0.8 : 0.45, ease: 'easeOut' }}
        style={{ transformOrigin: 'bottom' }}
        className="absolute inset-x-0 bottom-0 z-10 h-[12%] bg-black"
      />

      {/* Brilho radial do acento abre no centro. */}
      <motion.div
        initial={{ opacity: 0, scale: entering ? 0.6 : 1.2 }}
        animate={{ opacity: entering ? 0.9 : 0, scale: entering ? 1.1 : 1.4 }}
        transition={{ duration: reduced ? 0.15 : entering ? 0.9 : 0.4, ease: 'easeOut' }}
        style={{
          background: 'radial-gradient(circle at 50% 50%, var(--accent-muted) 0%, transparent 62%)'
        }}
        className="absolute inset-0 z-10"
      />

      {/* Vizinhos em cascata (esquerda/direita). */}
      {neighbors.map((neighborIcon, index) => {
        const side = index === 0 ? -1 : 1
        return (
          <motion.div
            key={`neighbor-${index}`}
            initial={
              reduced
                ? { opacity: 0 }
                : {
                    opacity: 0,
                    x: side * 150,
                    scale: 0.55
                  }
            }
            animate={
              reduced
                ? { opacity: entering ? 0.4 : 0 }
                : {
                    opacity: entering ? 0.45 : 0,
                    x: entering ? side * 190 : side * 240,
                    scale: entering ? 0.6 : 0.5
                  }
            }
            transition={{
              duration: reduced ? 0.15 : entering ? 0.55 : 0.4,
              ease: 'easeOut',
              delay: reduced ? 0 : entering ? 0.2 + index * 0.08 : 0
            }}
            className="absolute top-1/2 z-20 h-[165px] w-[165px] -translate-y-1/2"
            style={{
              // 30 px de folga para a caixa do foco (264 px) — mesma folga de antes
              // do aumento de 10%, então os vizinhos nunca encostam no ícone central.
              left: side < 0 ? 'calc(50% - 327px)' : 'calc(50% + 162px)'
            }}
          >
            <NeighborArt icon={neighborIcon} />
          </motion.div>
        )
      })}

      {/* Ícone em foco com zoom/spring + nome do jogo. */}
      <motion.div
        initial={reduced ? { opacity: 0 } : entering ? { opacity: 0, scale: 0.55, y: 24 } : {}}
        animate={
          reduced
            ? { opacity: entering ? 1 : 0 }
            : entering
              ? { opacity: 1, scale: 1, y: 0 }
              : { opacity: 0, scale: 1.12, y: -12 }
        }
        transition={iconTransition}
        className="absolute left-1/2 top-1/2 z-20 flex w-[320px] max-w-[80vw] -translate-x-1/2 -translate-y-1/2 flex-col items-center"
      >
        <div className="h-[264px] w-[264px] overflow-hidden rounded-card border border-accent-border bg-surface-2 shadow-elevation-3">
          {icon ? (
            <img src={icon} alt="" draggable={false} className="h-full w-full object-contain p-5" />
          ) : (
            <div className="flex h-full w-full items-center justify-center">
              <Gamepad2 size={112} aria-hidden="true" className="text-ink-secondary" />
            </div>
          )}
        </div>
        {gameName && (
          <p className="mt-5 max-w-full truncate text-center text-2xl font-black tracking-tight text-ink-primary">
            {gameName}
          </p>
        )}
      </motion.div>
    </div>
  )
}
