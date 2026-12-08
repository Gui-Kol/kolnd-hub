// Transição cinematográfica de entrada/saída do Big Picture.
//
// A camada é puramente decorativa (aria-hidden, pointer-events-none): quem
// controla o modo escuta o primeiro input e chama `onComplete` (skip). Mesmo
// sem skip, o timer encerra a transição em `PARTICLE_TOTAL_MS` (~1,7 s) na
// entrada com captura e 1100 ms na saída com captura (a coreografia antiga da
// saída sem captura continua em 500 ms), então ela nunca bloqueia a interação
// por mais que isso.
//
// As duas direções usam o mesmo alvo medido do Big Picture: a entrada mostra a
// captura e remonta o alvo (A→B); a saída parte do alvo montado e remonta a
// captura da tela do app (B→A), sem crossfade para o Big Picture. O WebGL2
// (bigPictureWebgl) quebra as texturas na grade de tela cheia, sem moldura.
// Qualquer impossibilidade (sem WebGL, FPS baixo, contexto perdido, alvo/
// captura falhando) cai num fade curto; captura inválida mantém a coreografia
// antiga (barras/anéis) e reduced usa o fade de 150 ms.
//
// O áudio v2 continua dono do whoosh/impacto de cada direção e é encerrado no
// fim/unmount.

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
  PARTICLE_DISINTEGRATE_END_MS,
  PARTICLE_FOCUS_END_MS,
  PARTICLE_TOTAL_MS,
  PARTICLE_VORTEX_END_MS
} from '../../lib/bigPictureParticles'
import { FPS_SAMPLE_COUNT, resolveCanvasDpr, shouldDegrade } from '../../lib/bigPictureRender'
import { playBigPictureTransition, stopBigPictureTransition } from '../../lib/bigPictureSfx'
import {
  buildTargetSpecFromConstants,
  measureBigPictureTarget,
  renderBigPictureTarget,
  type BigPictureTargetSpec
} from '../../lib/bigPictureTarget'
import {
  createWebglTransition,
  isWebgl2Available,
  type V3Direction,
  type WebglTransition
} from '../../lib/bigPictureWebgl'
import { useReducedMotion } from '../../lib/motion'

export type BigPictureTransitionPhase = 'entering' | 'exiting'

/** Qualidade exposta em `data-quality` (v3 nunca mostra a moldura v2). */
export type BigPictureTransitionQuality = 'high' | 'low' | 'fade'
/** Fases do relógio compartilhado com o renderer WebGL. */
export type BigPictureTransitionStep = 'focus' | 'disintegrate' | 'vortex' | 'seal' | 'fade'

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
  /** Captura PNG/JPEG da janela (data URL) feita pelo main antes do fullscreen. */
  captureDataUrl?: string | null
}

/** Duração da coreografia antiga de entrada (sem captura/reduced), em ms. */
const ENTER_DURATION_MS = 1180
/** Entrada com captura: duração do modelo para o overlay nunca atrasar a UI. */
const CAPTURE_ENTER_DURATION_MS = PARTICLE_TOTAL_MS
/** Saída com captura: B→A no relógio comprimido de 1100 ms. */
const CAPTURE_EXIT_DURATION_MS = 1100
/** Coreografia antiga da saída (sem captura), como hoje. */
const EXIT_DURATION_MS = 500
/** Fade único quando `prefers-reduced-motion` está ativo. */
const REDUCED_DURATION_MS = 150
/** Fade limpo quando o WebGL/o alvo não estão disponíveis. */
const FADE_DURATION_MS = 250
/** Crossfade final (overlay → UI real) dentro dos 1700 ms do modelo. */
const CROSSFADE_DURATION_MS = 150
/**
 * Quadros ignorados antes de medir FPS: os primeiros frames incluem o decode
 * da captura/commit do React e não representam o custo do desenho.
 */
const FPS_WARMUP_FRAMES = 3
/** Teto do decode da captura: uma imagem corrompida nunca prende a entrada. */
const CAPTURE_DECODE_TIMEOUT_MS = 3000

const ENTER_DURATION_S = ENTER_DURATION_MS / 1000
const EXIT_DURATION_S = EXIT_DURATION_MS / 1000
const CAPTURE_EXIT_DURATION_S = CAPTURE_EXIT_DURATION_MS / 1000
const REDUCED_DURATION_S = REDUCED_DURATION_MS / 1000
const FADE_DURATION_S = FADE_DURATION_MS / 1000
const CROSSFADE_DURATION_S = CROSSFADE_DURATION_MS / 1000
/**
 * No selo da saída o alpha das partículas já cai enquanto elas mostram A. A
 * captura A por baixo do canvas sobe no mesmo intervalo: o fim é a própria tela
 * do app, nunca um buraco preto antes do unmount.
 */
const EXIT_SEAL_FADE_S =
  ((PARTICLE_TOTAL_MS - PARTICLE_VORTEX_END_MS) / PARTICLE_TOTAL_MS) * CAPTURE_EXIT_DURATION_S
/** Reveal rápido do canvas B sobre o Big Picture real no primeiro quadro. */
const EXIT_REVEAL_DURATION_S = 0.08

/** Converte um instante absoluto (ms) para o `times` normalizado do framer. */
function enterAt(ms: number): number {
  return ms / ENTER_DURATION_MS
}

/** Fase do relógio v3 no instante `elapsed` (mesmas janelas do renderer). */
function stepAt(elapsed: number): Exclude<BigPictureTransitionStep, 'fade'> {
  if (elapsed < PARTICLE_FOCUS_END_MS) return 'focus'
  if (elapsed < PARTICLE_DISINTEGRATE_END_MS) return 'disintegrate'
  if (elapsed < PARTICLE_VORTEX_END_MS) return 'vortex'
  return 'seal'
}

function clampElapsed(ms: number, durationMs: number = PARTICLE_TOTAL_MS): number {
  if (!Number.isFinite(ms)) return 0
  return Math.min(Math.max(ms, 0), durationMs)
}

/**
 * Instante nominal (relógio de 1700 ms do modelo) para o tempo real de uma
 * direção. A entrada usa a duração cheia; a saída comprime a mesma linha do
 * tempo em 1100 ms, então as janelas por instância continuam válidas.
 */
function nominalAt(elapsedMs: number, durationMs: number): number {
  if (!(durationMs > 0)) return 0
  return (clampElapsed(elapsedMs, durationMs) / durationMs) * PARTICLE_TOTAL_MS
}

/**
 * Decodifica a captura como textura A. O decode é assíncrono e tem teto: uma
 * data URL corrompida devolve `null` (o chamador cai no fade) em vez de
 * segurar a transição.
 */
function decodeCapture(
  src: string,
  onImage: (image: HTMLImageElement) => void,
  onTimer: (timer: number) => void
): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    if (typeof Image === 'undefined') {
      resolve(null)
      return
    }
    let settled = false
    const image = new Image()
    image.decoding = 'async'
    onImage(image)
    let timer = 0
    const finish = (value: HTMLImageElement | null): void => {
      if (settled) return
      settled = true
      window.clearTimeout(timer)
      image.onload = null
      image.onerror = null
      resolve(value)
    }
    timer = window.setTimeout(() => finish(null), CAPTURE_DECODE_TIMEOUT_MS)
    onTimer(timer)
    image.onload = () => finish(image)
    image.onerror = () => finish(null)
    image.src = src
  })
}

/** Mede o Big Picture montado; DOM parcial devolve `null` para o fallback. */
function measureTarget(root: ParentNode | null): BigPictureTargetSpec | null {
  try {
    return root ? measureBigPictureTarget(root) : null
  } catch {
    return null
  }
}

/**
 * Alvo determinístico quando a medição falha. Usa só o que a transição
 * recebeu (foco/vizinhos/nome): nenhum texto de jogo é inventado.
 */
function targetFromConstants(assets: {
  icon: string | null | undefined
  gameName: string | undefined
  neighborIcons: ReadonlyArray<string | null>
}): BigPictureTargetSpec {
  const viewport = {
    width: typeof window !== 'undefined' && window.innerWidth > 0 ? window.innerWidth : 1920,
    height: typeof window !== 'undefined' && window.innerHeight > 0 ? window.innerHeight : 1080
  }
  const icons = [
    assets.neighborIcons[0] ?? null,
    assets.icon ?? null,
    assets.neighborIcons[1] ?? null
  ]
  const names = ['', assets.gameName ?? '', '']
  return buildTargetSpecFromConstants(viewport, {
    icons,
    names,
    focusIndex: 1,
    title: assets.gameName
  })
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
  const direction: V3Direction = entering ? 'enter' : 'exit'
  const onCompleteRef = useRef(onComplete)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const neighbors = neighborIcons.slice(0, 2)
  // As duas direções usam o WebGL quando há captura válida; reduced e captura
  // inválida continuam no caminho antigo (fade/cinematográfico), sem bloquear.
  // `hasCaptureIntent` ignora a qualidade: mesmo que o WebGL caia, a transição
  // mantém a duração da direção (nunca é cortada no meio).
  const hasCaptureIntent = !reduced && isValidBigPictureCapture(captureDataUrl)
  const particleDurationMs = entering ? CAPTURE_ENTER_DURATION_MS : CAPTURE_EXIT_DURATION_MS
  // A saída começa no alvo B já opaco: o fade-in do alpha do modelo (0–140 ms
  // nominais) revelaria o backdrop preto por um instante. Pular o foco mantém
  // o primeiro quadro idêntico ao Big Picture real (match cut).
  const minVisibleElapsed = entering
    ? 0
    : (PARTICLE_FOCUS_END_MS / PARTICLE_TOTAL_MS) * particleDurationMs
  const captureKey = captureDataUrl ?? null

  // Os assets do fallback vêm das props; o ref evita reiniciar o efeito do
  // WebGL quando o pai re-renderiza por causa da fase exposta em `data-phase`.
  const targetAssets = useRef({ icon, gameName, neighborIcons })
  useEffect(() => {
    targetAssets.current = { icon, gameName, neighborIcons }
  }, [icon, gameName, neighborIcons])

  // A qualidade é vinculada à captura: uma nova execução/captura volta ao
  // `high` sem precisar de setState dentro de efeito (que cascatearia).
  const [qualityState, setQualityState] = useState<{
    capture: string | null
    quality: BigPictureTransitionQuality
  }>(() => ({ capture: captureKey, quality: 'high' }))
  const quality: BigPictureTransitionQuality = !hasCaptureIntent
    ? 'fade'
    : qualityState.capture === captureKey
      ? qualityState.quality
      : 'high'

  // `capture` = captura visível durante o decode/medição; `webgl` = texturas
  // prontas; `fade` = fallback limpo. A imagem fica por cima do canvas até a
  // GPU assumir, então o primeiro frame nunca some antes de A/B estarem prontas.
  const [layerState, setLayerState] = useState<{
    capture: string | null
    layer: 'capture' | 'webgl' | 'fade'
  }>(() => ({ capture: captureKey, layer: 'capture' }))
  const layer = layerState.capture === captureKey ? layerState.layer : 'capture'

  // A fase exposta só muda quatro vezes por entrada; o estado é vinculado à
  // captura para uma nova execução voltar ao foco sem reiniciar o efeito.
  const [phaseState, setPhaseState] = useState<{
    capture: string | null
    phase: BigPictureTransitionStep
  }>(() => ({ capture: captureKey, phase: 'focus' }))
  const canvasPhase = phaseState.capture === captureKey ? phaseState.phase : 'focus'
  const exposedPhase: BigPictureTransitionStep = quality === 'fade' ? 'fade' : canvasPhase

  // Duração do overlay: modelo cheio (entrada 1700 / saída 1100) quando há
  // captura; fade curto se a captura existia mas o WebGL/alvo caiu (inclusive
  // no meio da animação); coreografia antiga sem captura; fade único em reduced.
  // Sem captura a qualidade também é `fade`, mas aí vale a coreografia antiga.
  const captureFaded = hasCaptureIntent && quality === 'fade'
  const duration = reduced
    ? REDUCED_DURATION_MS
    : captureFaded
      ? FADE_DURATION_MS
      : entering
        ? hasCaptureIntent
          ? CAPTURE_ENTER_DURATION_MS
          : ENTER_DURATION_MS
        : hasCaptureIntent
          ? CAPTURE_EXIT_DURATION_MS
          : EXIT_DURATION_MS

  // O áudio não acompanha a degradação para fade: se o guard de FPS derrubar a
  // animação, ele continua com a duração da direção e não reinicia no meio.
  const audioDuration = reduced
    ? REDUCED_DURATION_MS
    : entering
      ? hasCaptureIntent
        ? CAPTURE_ENTER_DURATION_MS
        : ENTER_DURATION_MS
      : hasCaptureIntent
        ? CAPTURE_EXIT_DURATION_MS
        : EXIT_DURATION_MS

  // O callback sempre fresco não pode reiniciar o timer a cada render.
  useEffect(() => {
    onCompleteRef.current = onComplete
  }, [onComplete])

  // Áudio da direção: whoosh/impacto da entrada ou o whoosh reverso da saída.
  // O módulo consulta o espelho de “Sons” (`isSfxEnabled`) e ignora reduced para
  // o whoosh. O cleanup garante que pular a animação não deixe som/contexto vivo.
  useEffect(() => {
    playBigPictureTransition(
      entering
        ? { reduced, totalMs: audioDuration }
        : { direction: 'exit', reduced, totalMs: audioDuration }
    )
    return (): void => stopBigPictureTransition()
  }, [entering, reduced, audioDuration])

  useEffect(() => {
    const timer = window.setTimeout(() => {
      // Fim natural: encerra o áudio mesmo antes do unmount que o pai fará.
      stopBigPictureTransition()
      onCompleteRef.current()
    }, duration)
    return (): void => window.clearTimeout(timer)
  }, [duration])

  // Fonte v3: mede o Big Picture já montado atrás (rAF garante o layout), desenha
  // o alvo 2D e sobe as texturas A/B no WebGL. Na entrada A→B; na saída B→A.
  // O timer de `onComplete` acima é independente: nenhuma falha de GPU/alvo/
  // imagem prende a interface.
  useEffect(() => {
    if (!hasCaptureIntent || !isValidBigPictureCapture(captureDataUrl)) return
    const canvas = canvasRef.current
    if (!canvas) return
    const capture = captureDataUrl
    const mountedAt = performance.now()

    let stopped = false
    let setupFrame = 0
    let raf = 0
    let captureTimer = 0
    let imageA: HTMLImageElement | null = null
    let pendingImage: HTMLImageElement | null = null
    let targetCanvas: HTMLCanvasElement | null = null
    let transition: WebglTransition | null = null
    let currentQuality: 'high' | 'low' = 'high'
    let qualityDecided = false
    let warmupFrames = 0
    let lastFrameAt: number | null = null
    let exposedStep: BigPictureTransitionStep = 'focus'
    const fpsSamples: number[] = []

    const goFade = (): void => {
      if (stopped) return
      if (raf) {
        window.cancelAnimationFrame(raf)
        raf = 0
      }
      transition?.dispose()
      transition = null
      setQualityState({ capture, quality: 'fade' })
      setLayerState({ capture, layer: 'fade' })
    }

    const buildRenderer = (quality: 'high' | 'low'): WebglTransition | null => {
      if (!imageA || !targetCanvas) return null
      return createWebglTransition(canvas, {
        imageA,
        canvasB: targetCanvas,
        quality,
        direction,
        durationMs: particleDurationMs,
        dpr: resolveCanvasDpr(window.devicePixelRatio)
      })
    }

    const drawAt = (elapsed: number): void => {
      if (!transition) return
      if (transition.lost) {
        goFade()
        return
      }
      const visual = Math.max(clampElapsed(elapsed, particleDurationMs), minVisibleElapsed)
      transition.draw(visual)
      const step = stepAt(nominalAt(visual, particleDurationMs))
      if (step !== exposedStep) {
        exposedStep = step
        setPhaseState({ capture, phase: step })
      }
    }

    const decideQuality = (elapsed: number): void => {
      qualityDecided = true
      const degradation = shouldDegrade(fpsSamples)
      if (!degradation) return
      if (degradation === 'fallback') {
        goFade()
        return
      }

      // `low`: recria o renderer com a grade de ~8k. A troca acontece uma
      // única vez, no mesmo canvas, e segue do instante atual (sem reiniciar).
      currentQuality = 'low'
      transition?.dispose()
      transition = null
      const next = buildRenderer('low')
      if (!next) {
        goFade()
        return
      }
      transition = next
      setQualityState({ capture, quality: 'low' })
      drawAt(elapsed)
    }

    const tick = (now: number): void => {
      if (stopped) return
      raf = 0
      if (!transition) return
      const elapsed = clampElapsed(now - mountedAt, particleDurationMs)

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
          if (fpsSamples.length >= FPS_SAMPLE_COUNT) decideQuality(elapsed)
        }
      }

      if (!transition) return
      drawAt(elapsed)
      if (elapsed < particleDurationMs) raf = window.requestAnimationFrame(tick)
    }

    const setup = async (): Promise<void> => {
      if (stopped) return
      // Sonda própria (nunca no canvas real, para não congelar os atributos que
      // o renderer pede). Sem WebGL2 a entrada vira um fade limpo.
      if (!isWebgl2Available()) {
        goFade()
        return
      }

      const root =
        typeof document !== 'undefined'
          ? document.querySelector<HTMLElement>('[data-testid="big-picture"]')
          : null
      let spec = measureTarget(root ?? (typeof document !== 'undefined' ? document : null))
      // A saída exige o alvo real do Big Picture ainda montado; sem ele, o fade
      // é mais honesto que inventar uma composição por constantes.
      if (!spec && entering) {
        try {
          spec = targetFromConstants(targetAssets.current)
        } catch {
          spec = null
        }
      }
      if (!spec) {
        goFade()
        return
      }

      targetCanvas = document.createElement('canvas')
      const dpr = resolveCanvasDpr(window.devicePixelRatio)
      let rendered: boolean
      try {
        rendered = await renderBigPictureTarget(spec, targetCanvas, { dpr })
      } catch {
        rendered = false
      }
      if (stopped) return
      if (!rendered || !targetCanvas) {
        goFade()
        return
      }

      const decoded = await decodeCapture(
        capture,
        (image) => {
          pendingImage = image
        },
        (timer) => {
          captureTimer = timer
        }
      )
      if (stopped) return
      if (!decoded) {
        goFade()
        return
      }
      imageA = decoded
      pendingImage = null

      const renderer = buildRenderer(currentQuality)
      if (!renderer) {
        goFade()
        return
      }
      transition = renderer
      setLayerState({ capture, layer: 'webgl' })
      // A tela antiga fica visível até aqui; o primeiro quadro já usa o relógio
      // desde o mount para nunca cortar o fim do modelo.
      drawAt(clampElapsed(performance.now() - mountedAt, particleDurationMs))
      raf = window.requestAnimationFrame(tick)
    }

    // Medir/desenhar só depois do layout do Big Picture (um rAF), nunca durante
    // o commit do React em que o carrossel ainda pode estar no tamanho inicial.
    setupFrame = window.requestAnimationFrame(() => {
      void setup()
    })

    return (): void => {
      stopped = true
      if (setupFrame) window.cancelAnimationFrame(setupFrame)
      if (raf) window.cancelAnimationFrame(raf)
      if (captureTimer) window.clearTimeout(captureTimer)
      transition?.dispose()
      transition = null
      if (pendingImage) {
        pendingImage.onload = null
        pendingImage.onerror = null
        pendingImage.src = ''
        pendingImage = null
      }
      if (imageA) {
        imageA.onload = null
        imageA.onerror = null
        imageA.src = ''
        imageA = null
      }
      if (targetCanvas) {
        targetCanvas.width = 0
        targetCanvas.height = 0
        targetCanvas = null
      }
      canvas.width = 0
      canvas.height = 0
    }
  }, [hasCaptureIntent, captureDataUrl, entering, direction, particleDurationMs, minVisibleElapsed])

  // Geometria compartilhada do foco/vizinhos (idêntica ao carrossel).
  const focusStyle = {
    width: BIG_PICTURE_FOCUS_SIZE,
    height: BIG_PICTURE_FOCUS_SIZE,
    marginLeft: -BIG_PICTURE_FOCUS_SIZE / 2,
    marginTop: -BIG_PICTURE_FOCUS_SIZE / 2
  }

  // Entrada com captura válida: a própria captura (A) se desintegra e remonta
  // a tela do Big Picture (B). O desenho é decorativo e não altera o texto do
  // diálogo; `data-quality`/`data-phase` expõem a decisão e a fase para testes.
  if (hasCaptureIntent && entering) {
    return (
      <div
        aria-hidden="true"
        data-testid="big-picture-transition"
        data-quality={quality}
        data-phase={exposedPhase}
        className="pointer-events-none absolute inset-0 z-40 overflow-hidden"
      >
        {/* No fim do modelo (selo) o overlay faz o crossfade para a UI real, que
            já está montada e é idêntica ao alvo. O fallback usa o mesmo wrapper
            para um fade limpo de 250 ms assim que a GPU/alvo falha. */}
        <motion.div
          data-testid="bp-transition-crossfade"
          initial={{ opacity: 1 }}
          animate={{
            opacity: quality === 'fade' ? 0 : exposedPhase === 'seal' ? 0 : 1
          }}
          transition={{
            duration: quality === 'fade' ? FADE_DURATION_S : CROSSFADE_DURATION_S,
            ease: 'easeInOut'
          }}
          className="absolute inset-0"
        >
          {/* Fundo preto atrás dos blocos: os vãos nunca mostram a UI real antes
              do crossfade (a tela antiga não pode "vazar" entre as partículas). */}
          <div className="absolute inset-0 bg-black" />
          {quality !== 'fade' && (
            <canvas
              ref={canvasRef}
              aria-hidden="true"
              data-testid="bp-transition-particles"
              className="absolute inset-0 h-full w-full"
            />
          )}
          {/* Captura A imediatamente: evita o flash preto/layout enquanto o alvo
              é medido/decodificado. No foco ela faz o crossfade com os blocos
              (que nascem transparentes) e some antes da explosão. */}
          <motion.img
            data-testid="bp-transition-capture"
            src={captureDataUrl ?? undefined}
            alt=""
            draggable={false}
            initial={{ opacity: 1 }}
            animate={{
              opacity: quality === 'fade' ? 1 : layer === 'webgl' ? 0 : 1
            }}
            transition={{
              duration: layer === 'webgl' ? PARTICLE_FOCUS_END_MS / 1000 : FADE_DURATION_S,
              ease: 'easeInOut'
            }}
            className="absolute inset-0 h-full w-full object-fill"
          />
        </motion.div>
      </div>
    )
  }

  // Saída com captura válida: o alvo do Big Picture (B) se desintegra e remonta
  // a captura do app (A). O wrapper só fica visível quando o primeiro quadro B
  // está pronto; a captura sob o canvas assume no selo, então a última frame é
  // o próprio app (nunca um fade para o BP). Sem WebGL/alvo/decode, A entra num
  // fade limpo de 250 ms.
  if (hasCaptureIntent && !entering) {
    const fading = quality === 'fade'
    return (
      <div
        aria-hidden="true"
        data-testid="big-picture-transition"
        data-quality={quality}
        data-phase={exposedPhase}
        className="pointer-events-none absolute inset-0 z-40 overflow-hidden"
      >
        <motion.div
          data-testid="bp-transition-crossfade"
          initial={{ opacity: fading ? 1 : 0 }}
          animate={{ opacity: fading || layer === 'webgl' ? 1 : 0 }}
          transition={{
            duration: fading ? 0 : EXIT_REVEAL_DURATION_S,
            ease: 'easeInOut'
          }}
          className="absolute inset-0"
        >
          {/* Backdrop preto: os vãos entre os blocos nunca mostram o BP vivo. */}
          {!fading && <div className="absolute inset-0 bg-black" />}
          {/* Captura A por baixo do canvas: cobre o fade final do alpha das
              partículas com a própria tela do app (sem buraco preto). */}
          <motion.img
            data-testid="bp-transition-capture"
            src={captureDataUrl ?? undefined}
            alt=""
            draggable={false}
            initial={{ opacity: 0 }}
            animate={{ opacity: fading || exposedPhase === 'seal' ? 1 : 0 }}
            transition={{
              duration: fading ? FADE_DURATION_S : EXIT_SEAL_FADE_S,
              ease: 'easeInOut'
            }}
            className="absolute inset-0 h-full w-full object-fill"
          />
          {!fading && (
            <canvas
              ref={canvasRef}
              aria-hidden="true"
              data-testid="bp-transition-particles"
              className="absolute inset-0 h-full w-full"
            />
          )}
        </motion.div>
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
