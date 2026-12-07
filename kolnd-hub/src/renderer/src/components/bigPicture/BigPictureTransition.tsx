// Transição cinematográfica de entrada/saída do Big Picture.
//
// A camada é puramente decorativa (aria-hidden, pointer-events-none): quem
// controla o modo escuta o primeiro input e chama `onComplete` (skip). Mesmo
// sem skip, o timer encerra a transição em `PARTICLE_TOTAL_MS` (~1,7 s) na
// entrada com partículas e ~500 ms na saída, então ela nunca bloqueia a
// interação por mais que isso.
//
// A entrada padrão captura a janela no main e desintegra a captura em uma
// grade de partículas (canvas 2D): fase 1 com ruído/rotação, fase 2 de
// convergência para a moldura do Big Picture e fade. Sem captura (ou com
// captura inválida), cai na coreografia antiga — backdrop, letterbox, feixe,
// anéis, foco e vizinhos — que termina na geometria exata do carrossel e é um
// match cut invisível. A saída continua usando a composição antiga, começando
// do lugar exato onde o carrossel está.
// Com `prefers-reduced-motion`, tudo vira um fade único de 150 ms.

import { useEffect, useRef, useState } from 'react'
import { motion } from 'framer-motion'
import { Gamepad2 } from 'lucide-react'
import { isValidBigPictureCapture } from '../../../../shared/bigPicture'
import {
  BIG_PICTURE_FOCUS_SIZE,
  BIG_PICTURE_NEIGHBOR_SCALE,
  BIG_PICTURE_NEIGHBOR_Y,
  BIG_PICTURE_SLOT_WIDTH,
  gameInitials
} from '../../lib/bigPicture'
import {
  PARTICLE_CONVERGE_MS,
  PARTICLE_DISINTEGRATE_MS,
  PARTICLE_FOCUS_MS,
  PARTICLE_SEAL_MS,
  PARTICLE_TOTAL_MS,
  PARTICLE_VORTEX_END_MS,
  createParticles,
  particlePhaseAt,
  particleStateAt,
  resolveParticleFrame,
  resolveParticleGrid,
  type Particle,
  type ParticleFrame,
  type ParticlePhase
} from '../../lib/bigPictureParticles'
import {
  FPS_SAMPLE_COUNT,
  LOW_PARTICLE_FACTOR,
  resolveCanvasDpr,
  resolveParticleLimit,
  resolveRenderQuality,
  trailAlpha,
  type RenderQuality
} from '../../lib/bigPictureRender'
import { playBigPictureTransition, stopBigPictureTransition } from '../../lib/bigPictureSfx'
import { useReducedMotion } from '../../lib/motion'

export type BigPictureTransitionPhase = 'entering' | 'exiting'

export interface BigPictureTransitionProps {
  phase: BigPictureTransitionPhase
  /** Fim da animação (natural ou pulada por quem escuta o primeiro input). */
  onComplete: () => void
  /** Ícone do jogo em foco (data URL); sem ele, usa as iniciais ou um Gamepad2. */
  icon?: string | null
  /** Nome do jogo em foco, exibido sob o ícone só durante a entrada. */
  gameName?: string
  /** Ícones dos vizinhos (±1), na ordem esquerda/direita. */
  neighborIcons?: ReadonlyArray<string | null>
  /** Captura PNG da janela (data URL) feita pelo main antes do fullscreen. */
  captureDataUrl?: string | null
}

/** Duração da coreografia antiga (sem captura/reduced), em ms. */
const ENTER_DURATION_MS = 1180
/** Entrada com captura: duração do modelo para o overlay nunca atrasar a UI. */
const CAPTURE_ENTER_DURATION_MS = PARTICLE_TOTAL_MS
const EXIT_DURATION_MS = 500
/** Fade único quando `prefers-reduced-motion` está ativo. */
const REDUCED_DURATION_MS = 150
/**
 * Quadros ignorados antes de medir FPS: os primeiros frames incluem o decode
 * da captura/commit do React e não representam o custo do desenho.
 */
const FPS_WARMUP_FRAMES = 3

const ENTER_DURATION_S = ENTER_DURATION_MS / 1000
const EXIT_DURATION_S = EXIT_DURATION_MS / 1000
const REDUCED_DURATION_S = REDUCED_DURATION_MS / 1000

/** Converte um instante absoluto (ms) para o `times` normalizado do framer. */
function enterAt(ms: number): number {
  return ms / ENTER_DURATION_MS
}

/** Progresso (0–1) do selo no instante global da animação. */
function sealProgress(elapsed: number): number {
  return Math.min(Math.max((elapsed - PARTICLE_VORTEX_END_MS) / PARTICLE_SEAL_MS, 0), 1)
}

/**
 * Brilho curto do foco (0–140 ms): a captura respira no modelo e ganha esta
 * luminosidade muito baixa por cima. Em `low` o efeito cai pela metade.
 */
function drawFocusBloom(
  ctx: CanvasRenderingContext2D,
  layout: { width: number; height: number },
  elapsed: number,
  quality: RenderQuality
): void {
  const t = Math.min(Math.max(elapsed / PARTICLE_FOCUS_MS, 0), 1)
  if (t <= 0 || t >= 1) return
  const eased = 1 - Math.pow(1 - t, 3)
  const alpha = (quality === 'low' ? 0.02 : 0.045) * eased
  if (alpha <= 0) return
  ctx.save()
  ctx.globalCompositeOperation = 'lighter'
  ctx.globalAlpha = alpha
  ctx.fillStyle = '#fff'
  ctx.fillRect(0, 0, layout.width, layout.height)
  ctx.restore()
}

/**
 * Selo (1480–1700 ms): flash curto (alpha ≤ 0,12), varredura de borda no
 * acento e scanline vertical. Em `low` só sobra o contorno sem brilho/scanline.
 * Tudo é desenhado por cima dos blocos já travados, então o fade do canvas
 * termina junto com o overlay.
 */
function drawSealEffects(
  ctx: CanvasRenderingContext2D,
  layout: { width: number; height: number; frame: ParticleFrame },
  elapsed: number,
  quality: RenderQuality,
  accent: string
): void {
  const t = sealProgress(elapsed)
  if (t <= 0 || t >= 1) return
  const reduced = quality === 'low'
  const fade = 1 - t
  const { frame } = layout

  // Flash curto no começo do selo; o teto é 0,12 (0,05 em low).
  if (t < 0.4) {
    ctx.save()
    ctx.globalAlpha = (reduced ? 0.05 : 0.12) * (1 - t / 0.4)
    ctx.fillStyle = '#fff'
    ctx.fillRect(0, 0, layout.width, layout.height)
    ctx.restore()
  }

  // Contorno do frame com um trecho de acento que percorre o perímetro.
  ctx.save()
  ctx.strokeStyle = accent
  ctx.lineWidth = reduced ? 1 : 2
  ctx.globalAlpha = (reduced ? 0.3 : 0.7) * fade
  if (!reduced) {
    // O único `shadowBlur` da transição fica nesta varredura (1 stroke/quadro).
    ctx.shadowColor = accent
    ctx.shadowBlur = 16
    const perimeter = 2 * (frame.width + frame.height)
    ctx.setLineDash([perimeter * 0.22, perimeter])
    ctx.lineDashOffset = -perimeter * t
  }
  ctx.strokeRect(frame.x + 0.5, frame.y + 0.5, frame.width - 1, frame.height - 1)
  ctx.restore()

  // Scanline horizontal descendo pela moldura (direção vertical).
  if (!reduced) {
    const lineY = frame.y + frame.height * t
    ctx.save()
    ctx.globalCompositeOperation = 'lighter'
    ctx.globalAlpha = 0.14 * fade
    ctx.fillStyle = accent
    ctx.fillRect(frame.x, lineY, frame.width, 1)
    ctx.restore()
  }
}

/** Arte do foco com a MESMA marcação do `GameArt` do carrossel (match cut). */
function FocusArt({
  icon,
  gameName
}: {
  icon: string | null | undefined
  gameName: string | undefined
}): JSX.Element {
  if (icon) {
    return (
      <div className="flex h-full w-full items-center justify-center overflow-hidden rounded-card bg-surface-2 p-5">
        <img src={icon} alt="" draggable={false} className="h-full w-full object-contain" />
      </div>
    )
  }
  const initials = gameInitials(gameName ?? '')
  if (initials) {
    return (
      <div className="flex h-full w-full items-center justify-center overflow-hidden rounded-card border border-[var(--border-subtle)] bg-[linear-gradient(160deg,var(--surface-3),var(--surface-1))]">
        <span
          aria-hidden="true"
          className="select-none text-5xl font-black tracking-tight text-ink-secondary"
        >
          {initials}
        </span>
      </div>
    )
  }
  return (
    <div className="flex h-full w-full items-center justify-center overflow-hidden rounded-card bg-surface-2">
      <Gamepad2 size={112} aria-hidden="true" className="text-ink-secondary" />
    </div>
  )
}

/** Arte do vizinho com a marcação do carrossel (borda sutil + arte contida). */
function NeighborArt({ icon }: { icon: string | null | undefined }): JSX.Element {
  if (icon) {
    return (
      <div className="flex h-full w-full items-center justify-center overflow-hidden rounded-card bg-surface-2 p-5">
        <img src={icon} alt="" draggable={false} className="h-full w-full object-contain" />
      </div>
    )
  }
  return (
    <div className="flex h-full w-full items-center justify-center overflow-hidden rounded-card bg-surface-2">
      <Gamepad2 size={72} aria-hidden="true" className="text-ink-tertiary" />
    </div>
  )
}

/**
 * Barras do letterbox com o fio accent de 1 px na borda interna. O `entering`
 * define a direção: na entrada fecham, na saída abrem.
 */
function Letterbox({ entering }: { entering: boolean }): JSX.Element {
  const transition = entering
    ? {
        duration: ENTER_DURATION_S,
        times: [0, enterAt(240), enterAt(800), enterAt(1100)],
        ease: [[0.16, 1, 0.3, 1], 'linear', 'easeInOut'] as const
      }
    : { duration: 0.4, ease: 'easeOut' as const }
  const animate = entering ? { scaleY: [0, 1, 1, 0] } : { scaleY: 0 }
  const initial = entering ? { scaleY: 0 } : { scaleY: 1 }

  return (
    <>
      <motion.div
        data-testid="bp-transition-bar-top"
        initial={initial}
        animate={animate}
        transition={transition}
        style={{ transformOrigin: 'top' }}
        className="absolute inset-x-0 top-0 z-10 h-[12%] bg-black"
      >
        <div className="absolute inset-x-0 bottom-0 h-px bg-accent" />
      </motion.div>
      <motion.div
        data-testid="bp-transition-bar-bottom"
        initial={initial}
        animate={animate}
        transition={transition}
        style={{ transformOrigin: 'bottom' }}
        className="absolute inset-x-0 bottom-0 z-10 h-[12%] bg-black"
      >
        <div className="absolute inset-x-0 top-0 h-px bg-accent" />
      </motion.div>
    </>
  )
}

/** Anéis do acento que abrem atrás do foco durante a entrada. */
function Rings(): JSX.Element {
  return (
    <>
      <motion.div
        data-testid="bp-transition-ring-0"
        initial={{ opacity: 0 }}
        animate={{ opacity: [0, 0.32, 0] }}
        transition={{ duration: 0.82, delay: 0.14, times: [0, 0.1, 1], ease: 'easeOut' }}
        className="absolute left-1/2 top-1/2 z-0 -translate-x-1/2 -translate-y-1/2"
      >
        <motion.div
          initial={{ scale: 0.45 }}
          animate={{ scale: 1.35 }}
          transition={{ duration: 0.82, delay: 0.14, ease: 'easeOut' }}
          className="h-[360px] w-[360px] rounded-full border border-[var(--accent-border)]"
        />
      </motion.div>
      <motion.div
        data-testid="bp-transition-ring-1"
        initial={{ opacity: 0 }}
        animate={{ opacity: [0, 0.22, 0] }}
        transition={{ duration: 0.9, delay: 0.23, times: [0, 0.1, 1], ease: 'easeOut' }}
        className="absolute left-1/2 top-1/2 z-0 -translate-x-1/2 -translate-y-1/2"
      >
        <motion.div
          initial={{ scale: 0.55 }}
          animate={{ scale: 1.75 }}
          transition={{ duration: 0.9, delay: 0.23, ease: 'easeOut' }}
          className="h-[360px] w-[360px] rounded-full border border-[var(--accent-border)]"
        />
      </motion.div>
    </>
  )
}

export function BigPictureTransition({
  phase,
  onComplete,
  icon,
  gameName,
  neighborIcons = [],
  captureDataUrl
}: BigPictureTransitionProps): JSX.Element {
  const reduced = useReducedMotion() === true
  const entering = phase === 'entering'
  const onCompleteRef = useRef(onComplete)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const neighbors = neighborIcons.slice(0, 2)
  // Só a entrada com captura válida usa o canvas; reduce, saída e falha de
  // captura continuam no caminho antigo (fade/cinematográfico), sem bloquear.
  // `hasCaptureIntent` ignora a qualidade: mesmo se o guard de FPS desligar o
  // canvas, a entrada mantém a duração cheia do modelo (nunca é cortada).
  const hasCaptureIntent = entering && !reduced && isValidBigPictureCapture(captureDataUrl)
  const captureKey = captureDataUrl ?? null
  const initialQuality = resolveRenderQuality({
    fpsSamples: [],
    particleCount: 1,
    reduced,
    hasCapture: hasCaptureIntent
  })
  // A qualidade é vinculada à captura: uma nova execução/captura volta ao
  // inicial sem precisar de setState dentro de efeito (que cascatearia).
  const [qualityState, setQualityState] = useState<{
    capture: string | null
    quality: RenderQuality
  }>(() => ({ capture: captureKey, quality: initialQuality }))
  const quality = qualityState.capture === captureKey ? qualityState.quality : initialQuality
  const qualityRef = useRef<RenderQuality>(quality)
  const hasCanvas = hasCaptureIntent && quality !== 'fallback'
  // Fase da coreografia exposta em `data-phase` (task 06) só muda quatro vezes
  // por entrada; o estado é vinculado à captura para uma nova execução voltar
  // ao foco sem reiniciar o efeito do canvas.
  const [phaseState, setPhaseState] = useState<{
    capture: string | null
    phase: ParticlePhase
  }>(() => ({ capture: captureKey, phase: 'focus' }))
  const canvasPhase = phaseState.capture === captureKey ? phaseState.phase : 'focus'

  // O ref acompanha o estado para o loop de rAF ler a decisão sem reiniciar o
  // efeito do canvas (que não depende de `quality`).
  useEffect(() => {
    qualityRef.current = quality
  }, [quality])

  // O callback sempre fresco não pode reiniciar o timer a cada render.
  useEffect(() => {
    onCompleteRef.current = onComplete
  }, [onComplete])

  // Áudio da entrada: whoosh na desintegração e impacto no selo. O módulo
  // consulta o espelho de “Sons” (`isSfxEnabled`) e ignora reduced para o
  // whoosh. O cleanup garante que pular a animação não deixe som/contexto vivo.
  useEffect(() => {
    if (!entering) return
    const duration = reduced
      ? REDUCED_DURATION_MS
      : hasCaptureIntent
        ? CAPTURE_ENTER_DURATION_MS
        : ENTER_DURATION_MS
    playBigPictureTransition({ reduced, totalMs: duration })
    return (): void => stopBigPictureTransition()
  }, [entering, reduced, hasCaptureIntent])

  useEffect(() => {
    // Com captura a entrada dura o total do modelo; a coreografia antiga
    // mantém os 1180 ms. Reduced e saída têm durações próprias.
    const duration = reduced
      ? REDUCED_DURATION_MS
      : entering
        ? hasCaptureIntent
          ? CAPTURE_ENTER_DURATION_MS
          : ENTER_DURATION_MS
        : EXIT_DURATION_MS
    const timer = window.setTimeout(() => {
      // Fim natural: encerra o áudio mesmo antes do unmount que o pai fará.
      stopBigPictureTransition()
      onCompleteRef.current()
    }, duration)
    return (): void => window.clearTimeout(timer)
  }, [entering, reduced, hasCaptureIntent])

  // Canvas 2D da desintegração/remontagem. O efeito só roda quando há uma
  // captura validada e o guard de FPS ainda não desligou o canvas; o timer de
  // `onComplete` acima é independente para que nenhuma falha de imagem prenda
  // a interface.
  useEffect(() => {
    if (!hasCanvas || !isValidBigPictureCapture(captureDataUrl)) return
    const canvas = canvasRef.current
    if (!canvas) return
    const capture = captureDataUrl

    let stopped = false
    let raf = 0
    let animationStart: number | null = null
    let pausedElapsed = 0
    let context: CanvasRenderingContext2D | null = null
    let layout: {
      width: number
      height: number
      particles: Particle[]
      frame: ParticleFrame
    } | null = null
    let accent = '#a78bfa'
    // Guard de FPS: warm-up + 12 amostras e decisão ÚNICA por execução. O
    // canvas não é recriado quando a qualidade muda (o efeito não depende de
    // `quality`); em `low` só refazemos o grid e em `fallback` o canvas desce.
    let warmupFrames = 0
    const fpsSamples: number[] = []
    let lastFrameAt: number | null = null
    let qualityDecided = false
    let exposedPhase: ParticlePhase = 'focus'

    const image = new Image()
    image.decoding = 'async'
    image.src = capture

    const rebuild = (): void => {
      const width = Math.max(1, canvas.clientWidth || window.innerWidth || 1920)
      const height = Math.max(1, canvas.clientHeight || window.innerHeight || 1080)
      const dpr = resolveCanvasDpr(window.devicePixelRatio)
      canvas.width = Math.round(width * dpr)
      canvas.height = Math.round(height * dpr)
      try {
        context = canvas.getContext('2d')
      } catch {
        // Canvas indisponível (driver/teste): o timer conclui a entrada sem
        // desenhar e a interface real aparece atrás.
        context = null
      }
      if (!context) return
      context.setTransform(dpr, 0, 0, dpr, 0, 0)
      context.imageSmoothingEnabled = true
      const baseLimit = resolveParticleLimit(width, height)
      // `low` reduz o orçamento em 30% via re-grid (sem tocar no modelo).
      const limit =
        qualityRef.current === 'low'
          ? Math.max(1, Math.round(baseLimit * LOW_PARTICLE_FACTOR))
          : baseLimit
      const grid = resolveParticleGrid(width, height, limit)
      const frame = resolveParticleFrame(width, height)
      layout = {
        width,
        height,
        particles: createParticles(grid, frame, 7),
        frame
      }
      try {
        const color = window
          .getComputedStyle(document.documentElement)
          .getPropertyValue('--accent')
          .trim()
        if (color) accent = color
      } catch {
        // Sem CSS computado (teste/raro): mantém o acento de fallback.
      }
    }

    const draw = (elapsed: number): void => {
      if (!context || !layout) return
      const ctx = context
      const currentQuality = qualityRef.current
      const trail = trailAlpha(particlePhaseAt(elapsed), currentQuality)

      if (trail > 0) {
        // Ghosting: escurece o quadro anterior em vez de limpar 100%. O
        // backdrop já foi estabelecido no foco; os fills repetidos mantêm a
        // interface escondida e deixam o rastro dos blocos na desintegração.
        ctx.globalAlpha = trail
        ctx.fillStyle = '#000'
        ctx.fillRect(0, 0, layout.width, layout.height)
        ctx.globalAlpha = 1
      } else {
        // Remontagem/reveal limpam normal para o rastro não virar "lama".
        ctx.clearRect(0, 0, layout.width, layout.height)
        // Backdrop preto que some na convergência: os vãos entre os blocos não
        // mostram a interface real antes da hora, e o reveal final é suave.
        const converge = Math.min(
          Math.max((elapsed - PARTICLE_DISINTEGRATE_MS) / PARTICLE_CONVERGE_MS, 0),
          1
        )
        // O preto entra junto com os primeiros blocos (sem flash) e some na
        // convergência, deixando a interface real aparecer no reveal.
        const introRaw = Math.min(Math.max(elapsed / 160, 0), 1)
        const intro = introRaw * introRaw * (3 - 2 * introRaw)
        const backdrop = 0.88 * intro * (1 - converge * converge * (3 - 2 * converge))
        ctx.globalAlpha = backdrop
        ctx.fillStyle = '#000'
        ctx.fillRect(0, 0, layout.width, layout.height)
        ctx.globalAlpha = 1
      }

      if (image.complete && image.naturalWidth > 0) {
        // A captura é da janela ANTES do fullscreen; ela pode ter outro tamanho
        // (e outro DPR) que o canvas atual. Mapeamos o retângulo de origem para
        // os pixels naturais da imagem em vez de assumir 1:1.
        const sourceScaleX = image.naturalWidth / layout.width
        const sourceScaleY = image.naturalHeight / layout.height

        for (const particle of layout.particles) {
          const state = particleStateAt(particle, elapsed)
          if (state.alpha <= 0.002) continue
          const width = particle.sourceWidth * state.scaleX
          const height = particle.sourceHeight * state.scaleY
          if (width <= 0 || height <= 0) continue
          ctx.save()
          ctx.globalAlpha = state.alpha
          ctx.translate(state.x, state.y)
          ctx.rotate(state.rotation)
          ctx.drawImage(
            image,
            particle.sourceX * sourceScaleX,
            particle.sourceY * sourceScaleY,
            particle.sourceWidth * sourceScaleX,
            particle.sourceHeight * sourceScaleY,
            -width / 2,
            -height / 2,
            width,
            height
          )
          if (state.accentMix > 0) {
            // Glow só em `high`: composite aditivo em vez de `shadowBlur` por
            // partícula; alpha limitado para o `lighter` não estourar branco.
            const glow = currentQuality === 'high' ? state.glow : 0
            ctx.globalAlpha = Math.min(
              0.82,
              state.alpha * state.accentMix * (0.35 + particle.accent * 0.45) * (0.65 + glow * 0.35)
            )
            if (glow > 0) ctx.globalCompositeOperation = 'lighter'
            ctx.fillStyle = accent
            ctx.fillRect(-width / 2, -height / 2, width, height)
            if (glow > 0) ctx.globalCompositeOperation = 'source-over'
          }
          ctx.restore()
        }
      }

      // Direção de arte por cima dos blocos: brilho do foco e selo final.
      drawFocusBloom(ctx, layout, elapsed, currentQuality)
      drawSealEffects(ctx, layout, elapsed, currentQuality, accent)
    }

    /** Decide qualidade uma vez; `low` refaz o grid, `fallback` desliga o canvas. */
    const decideQuality = (): void => {
      qualityDecided = true
      const next = resolveRenderQuality({
        fpsSamples,
        particleCount: layout?.particles.length ?? 0,
        reduced,
        hasCapture: true
      })
      if (next === qualityRef.current) return
      qualityRef.current = next
      setQualityState({ capture, quality: next })
      if (next === 'low') {
        // Mesmo canvas/efeito: só o orçamento de partículas muda.
        rebuild()
      } else if (next === 'fallback') {
        // O React troca para a coreografia antiga no próximo render; limpa já
        // para a captura não ficar congelada sobre a interface.
        if (context && layout) context.clearRect(0, 0, layout.width, layout.height)
        if (raf) window.cancelAnimationFrame(raf)
        raf = 0
      }
    }

    const tick = (now: number): void => {
      if (stopped) return
      // Janela oculta: não agenda novos quadros; o listener de visibilidade
      // retoma do ponto em que parou.
      if (document.hidden) {
        if (animationStart !== null) {
          pausedElapsed = Math.min(now - animationStart, PARTICLE_TOTAL_MS)
        }
        lastFrameAt = null
        raf = 0
        return
      }
      if (animationStart === null) animationStart = now - pausedElapsed
      const elapsed = Math.min(Math.max(now - animationStart, 0), PARTICLE_TOTAL_MS)

      // `data-phase` acompanha o modelo sem re-render por quadro: só as 3
      // viradas de fase atualizam o estado.
      const nextPhase = particlePhaseAt(elapsed)
      if (nextPhase !== exposedPhase) {
        exposedPhase = nextPhase
        setPhaseState({ capture, phase: nextPhase })
      }

      if (!qualityDecided) {
        if (warmupFrames < FPS_WARMUP_FRAMES) {
          warmupFrames += 1
          lastFrameAt = now
        } else {
          if (lastFrameAt !== null) {
            const delta = now - lastFrameAt
            if (delta > 0) fpsSamples.push(1000 / delta)
          }
          lastFrameAt = now
          if (fpsSamples.length >= FPS_SAMPLE_COUNT) decideQuality()
        }
      }

      if (qualityRef.current === 'fallback') return
      draw(elapsed)
      if (elapsed < PARTICLE_TOTAL_MS) raf = window.requestAnimationFrame(tick)
    }

    const onVisibility = (): void => {
      if (stopped) return
      // Retomar não pode contar o tempo oculto como um quadro lento.
      lastFrameAt = null
      if (document.hidden) {
        if (raf) window.cancelAnimationFrame(raf)
        raf = 0
        if (animationStart !== null) {
          pausedElapsed = Math.min(performance.now() - animationStart, PARTICLE_TOTAL_MS)
        }
        return
      }
      if (context && !raf && qualityRef.current !== 'fallback') {
        raf = window.requestAnimationFrame(tick)
      }
    }

    const onResize = (): void => {
      if (qualityRef.current === 'fallback') return
      rebuild()
      if (animationStart !== null) {
        draw(Math.min(Math.max(performance.now() - animationStart, 0), PARTICLE_TOTAL_MS))
      }
    }

    rebuild()
    // O decode da captura é assíncrono, mas o backdrop já pode começar a
    // aparecer; quando a imagem fica pronta o próximo quadro a desenha. Sem
    // contexto 2D, não agenda quadros — o timer conclui a entrada mesmo assim.
    if (context) raf = window.requestAnimationFrame(tick)
    window.addEventListener('resize', onResize)
    document.addEventListener('visibilitychange', onVisibility)

    return (): void => {
      stopped = true
      if (raf) window.cancelAnimationFrame(raf)
      window.removeEventListener('resize', onResize)
      document.removeEventListener('visibilitychange', onVisibility)
      image.onload = null
      image.onerror = null
      image.src = ''
      layout = null
      context = null
      canvas.width = 0
      canvas.height = 0
    }
  }, [hasCanvas, captureDataUrl, reduced])

  // Geometria compartilhada do foco/vizinhos (idêntica ao carrossel).
  const focusStyle = {
    width: BIG_PICTURE_FOCUS_SIZE,
    height: BIG_PICTURE_FOCUS_SIZE,
    marginLeft: -BIG_PICTURE_FOCUS_SIZE / 2,
    marginTop: -BIG_PICTURE_FOCUS_SIZE / 2
  }

  // Entrada com captura válida e canvas ativo: a própria captura se desintegra
  // e remonta a moldura. O desenho é decorativo e não altera o texto do
  // diálogo; `data-quality`/`data-phase` expõem a decisão e a fase para testes.
  if (hasCanvas) {
    return (
      <div
        aria-hidden="true"
        data-testid="big-picture-transition"
        data-quality={quality}
        data-phase={canvasPhase}
        className="pointer-events-none absolute inset-0 z-40 overflow-hidden"
      >
        {/* O selo faz o crossfade do desenho para a interface real, que já está
            montada atrás; o fim do fade coincide com o `onComplete`. */}
        <motion.div
          data-testid="bp-transition-crossfade"
          initial={{ opacity: 1 }}
          animate={{ opacity: canvasPhase === 'seal' ? 0 : 1 }}
          transition={{ duration: PARTICLE_SEAL_MS / 1000, ease: 'easeInOut' }}
          className="absolute inset-0"
        >
          <canvas
            ref={canvasRef}
            aria-hidden="true"
            data-testid="bp-transition-particles"
            className="absolute inset-0 h-full w-full"
          />
        </motion.div>
        {/* Vinheta radial fria por cima da captura; em low fica mais fraca e
            no selo some junto com o canvas. */}
        <motion.div
          data-testid="bp-transition-vignette"
          initial={{ opacity: quality === 'low' ? 0.65 : 1 }}
          animate={{ opacity: canvasPhase === 'seal' ? 0 : quality === 'low' ? 0.65 : 1 }}
          transition={{ duration: PARTICLE_SEAL_MS / 1000, ease: 'easeInOut' }}
          className="bp-transition-vignette pointer-events-none absolute inset-0"
        />
      </div>
    )
  }

  // Com reduce não há zoom/deslocamento: só o fade único de 150 ms.
  if (reduced) {
    return (
      <motion.div
        aria-hidden="true"
        data-testid="big-picture-transition"
        data-quality={quality}
        data-phase={phase}
        initial={{ opacity: entering ? 0 : 1 }}
        animate={{ opacity: entering ? 1 : 0 }}
        transition={{ duration: REDUCED_DURATION_S, ease: 'easeOut' }}
        className="pointer-events-none absolute inset-0 z-40 overflow-hidden"
      >
        <div data-testid="bp-transition-backdrop" className="absolute inset-0 bg-black" />
        <div className="absolute left-1/2 top-1/2 z-20" style={focusStyle}>
          <div className="h-full w-full rounded-card border-2 border-[var(--accent-border)] shadow-elevation-3">
            <FocusArt icon={icon} gameName={gameName} />
          </div>
        </div>
        {neighbors.map((neighborIcon, index) => {
          const side = index === 0 ? -1 : 1
          return (
            <div
              key={`neighbor-${index}`}
              data-testid={`bp-transition-neighbor-${index}`}
              className="absolute left-1/2 top-1/2 z-10"
              style={{
                ...focusStyle,
                transform: `translateX(${side * BIG_PICTURE_SLOT_WIDTH}px) translateY(${
                  BIG_PICTURE_NEIGHBOR_Y
                }px) scale(${BIG_PICTURE_NEIGHBOR_SCALE})`
              }}
            >
              <div className="h-full w-full rounded-card border-2 border-[var(--border-subtle)]">
                <NeighborArt icon={neighborIcon} />
              </div>
            </div>
          )
        })}
      </motion.div>
    )
  }

  return (
    <div
      aria-hidden="true"
      data-testid="big-picture-transition"
      data-quality={quality}
      data-phase={phase}
      className="pointer-events-none absolute inset-0 z-40 overflow-hidden"
    >
      {/* Backdrop preto: escurece o carrossel e se abre em fade no reveal. */}
      <motion.div
        data-testid="bp-transition-backdrop"
        initial={{ opacity: entering ? 0 : 0.94 }}
        animate={entering ? { opacity: [0, 0.94, 0.94, 0] } : { opacity: 0 }}
        transition={
          entering
            ? {
                duration: ENTER_DURATION_S,
                times: [0, enterAt(180), enterAt(800), enterAt(1160)],
                ease: ['easeOut', 'linear', 'easeInOut']
              }
            : { duration: EXIT_DURATION_S, ease: 'easeInOut' }
        }
        className="absolute inset-0 bg-black backdrop-blur-md"
      />

      <Letterbox entering={entering} />

      {entering && <Rings />}

      {/* Feixe horizontal accent no centro. */}
      {entering && (
        <motion.div
          data-testid="bp-transition-beam"
          initial={{ opacity: 0 }}
          animate={{ opacity: [0, 1, 1, 0] }}
          transition={{
            duration: ENTER_DURATION_S,
            times: [0, enterAt(90), enterAt(800), enterAt(1000)],
            ease: ['easeOut', 'linear', 'easeInOut']
          }}
          className="absolute inset-x-0 top-1/2 z-10 -translate-y-1/2"
        >
          <motion.div
            initial={{ scaleX: 0 }}
            animate={{ scaleX: [0, 1, 1] }}
            transition={{
              duration: ENTER_DURATION_S - 0.09,
              delay: 0.09,
              times: [0, 0.385, 1],
              ease: 'easeOut'
            }}
            className="h-0.5 w-full"
            style={{
              background: 'linear-gradient(to right, transparent, var(--accent), transparent)'
            }}
          />
        </motion.div>
      )}

      {/* Vizinhos (±1) na geometria exata do carrossel; fade no crossfade. */}
      {neighbors.map((neighborIcon, index) => {
        const side = index === 0 ? -1 : 1
        const enterDelay = (240 + index * 40) / 1000
        return (
          <motion.div
            key={`neighbor-${index}`}
            data-testid={`bp-transition-neighbor-${index}`}
            initial={
              entering
                ? {
                    x: side * BIG_PICTURE_SLOT_WIDTH * 1.45,
                    scale: 0.45,
                    y: 26
                  }
                : {
                    x: side * BIG_PICTURE_SLOT_WIDTH,
                    scale: BIG_PICTURE_NEIGHBOR_SCALE,
                    y: BIG_PICTURE_NEIGHBOR_Y
                  }
            }
            animate={
              entering
                ? {
                    x: side * BIG_PICTURE_SLOT_WIDTH,
                    scale: BIG_PICTURE_NEIGHBOR_SCALE,
                    y: BIG_PICTURE_NEIGHBOR_Y
                  }
                : { x: side * BIG_PICTURE_SLOT_WIDTH * 1.2, scale: 0.5, y: BIG_PICTURE_NEIGHBOR_Y }
            }
            transition={
              entering
                ? { duration: 0.56, delay: enterDelay, ease: 'easeOut' }
                : { duration: 0.42, ease: 'easeIn' }
            }
            className="absolute left-1/2 top-1/2 z-10"
            style={focusStyle}
          >
            <motion.div
              initial={{ opacity: entering ? 0 : 0.55 }}
              animate={
                entering
                  ? {
                      opacity: [0, 0, 0.55, 0.55, 0]
                    }
                  : { opacity: 0 }
              }
              transition={
                entering
                  ? {
                      duration: ENTER_DURATION_S,
                      times: [
                        0,
                        enterAt(240 + index * 40),
                        enterAt(360 + index * 40),
                        enterAt(900),
                        enterAt(1100)
                      ],
                      ease: ['linear', 'easeOut', 'linear', 'easeInOut']
                    }
                  : { duration: 0.4, ease: 'easeIn' }
              }
              className="h-full w-full rounded-card border-2 border-[var(--border-subtle)]"
            >
              <NeighborArt icon={neighborIcon} />
            </motion.div>
          </motion.div>
        )
      })}

      {/* Foco na geometria exata do carrossel (spring) + fade de crossfade. */}
      <motion.div
        data-testid="bp-transition-focus"
        initial={entering ? { scale: 0.86, y: 18 } : { scale: 1, y: 0 }}
        animate={entering ? { scale: 1, y: 0 } : { scale: 1.06, y: -12 }}
        transition={
          entering
            ? { type: 'spring', stiffness: 210, damping: 24, mass: 0.9, delay: 0.15 }
            : { duration: 0.42, ease: 'easeIn' }
        }
        className="absolute left-1/2 top-1/2 z-20"
        style={focusStyle}
      >
        <motion.div
          initial={{ opacity: entering ? 0 : 1 }}
          animate={entering ? { opacity: [0, 0, 1, 1, 0] } : { opacity: 0 }}
          transition={
            entering
              ? {
                  duration: ENTER_DURATION_S,
                  times: [0, enterAt(140), enterAt(320), enterAt(900), enterAt(1100)],
                  ease: ['linear', 'easeOut', 'linear', 'easeInOut']
                }
              : { duration: 0.4, ease: 'easeIn' }
          }
          className="h-full w-full rounded-card border-2 border-[var(--accent-border)] shadow-elevation-3"
        >
          <FocusArt icon={icon} gameName={gameName} />
        </motion.div>
      </motion.div>

      {/* Título só na entrada: sai antes do reveal para não duplicar o do carrossel. */}
      {entering && gameName && (
        <motion.div
          data-testid="bp-transition-title"
          initial={{ opacity: 0 }}
          animate={{ opacity: [0, 0, 1, 1, 0] }}
          transition={{
            duration: ENTER_DURATION_S,
            times: [0, enterAt(380), enterAt(560), enterAt(700), enterAt(820)],
            ease: ['linear', 'easeOut', 'linear', 'easeInOut']
          }}
          className="absolute left-1/2 top-1/2 z-20 -translate-x-1/2 text-center"
          style={{ marginTop: BIG_PICTURE_FOCUS_SIZE / 2 + 24 }}
        >
          <motion.div
            initial={{ y: 14, letterSpacing: '0.08em' }}
            animate={{ y: 0, letterSpacing: '-0.01em' }}
            transition={{ duration: 0.42, delay: 0.38, ease: 'easeOut' }}
          >
            <p className="max-w-[70vw] truncate text-2xl font-black tracking-tight text-ink-primary">
              {gameName}
            </p>
            <motion.div
              initial={{ scaleX: 0 }}
              animate={{ scaleX: 1 }}
              transition={{ duration: 0.3, delay: 0.56, ease: 'easeOut' }}
              className="mx-auto mt-3 h-0.5 w-24 origin-center"
              style={{
                background: 'linear-gradient(to right, transparent, var(--accent), transparent)'
              }}
            />
          </motion.div>
        </motion.div>
      )}
    </div>
  )
}
