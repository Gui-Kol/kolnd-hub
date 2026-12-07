// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HTMLAttributes, ReactNode } from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { BigPictureTransition } from './BigPictureTransition'
import type { BigPictureTransitionProps } from './BigPictureTransition'
import {
  PARTICLE_DISINTEGRATE_MS,
  PARTICLE_FOCUS_MS,
  PARTICLE_SEAL_MS,
  PARTICLE_TOTAL_MS,
  PARTICLE_VORTEX_END_MS
} from '../../lib/bigPictureParticles'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const CAPTURE_DATA_URL = 'data:image/png;base64,Y2FwdHVyYQ=='
const reducedMotion = vi.hoisted(() => ({ value: false }))
const transitionSfx = vi.hoisted(() => ({
  play: vi.fn(),
  stop: vi.fn()
}))

// O áudio real tem teste próprio; aqui só interessa se o componente inicia e
// encerra o som no momento certo (entrada, fim natural e unmount).
vi.mock('../../lib/bigPictureSfx', () => ({
  playBigPictureTransition: transitionSfx.play,
  stopBigPictureTransition: transitionSfx.stop
}))

// jsdom não carrega data URLs nem implementa canvas 2D. O mock devolve um
// contexto que registra as chamadas de interesse (ghosting/glow/drawImage) e
// uma imagem já "decodificada" — o teste não depende de bitmap real.
class FakeImage {
  static instances: FakeImage[] = []
  decoding = 'auto'
  src = ''
  complete = true
  naturalWidth = 1920
  naturalHeight = 1080
  onload: (() => void) | null = null
  onerror: (() => void) | null = null

  constructor() {
    FakeImage.instances.push(this)
  }
}

interface FillCall {
  args: number[]
  alpha: number
  fillStyle: string
  composite: string
}

interface DrawCall {
  args: unknown[]
  alpha: number
}

interface StrokeCall {
  args: number[]
  alpha: number
  strokeStyle: string
  lineWidth: number
  shadowBlur: number
}

interface CanvasContextMock {
  globalAlpha: number
  globalCompositeOperation: string
  fillStyle: string
  strokeStyle: string
  lineWidth: number
  shadowBlur: number
  shadowColor: string
  lineDashOffset: number
  imageSmoothingEnabled: boolean
  clearCalls: Array<{ width: number; height: number }>
  fillCalls: FillCall[]
  drawCalls: DrawCall[]
  strokeCalls: StrokeCall[]
  clearRect: ReturnType<typeof vi.fn>
  fillRect: ReturnType<typeof vi.fn>
  drawImage: ReturnType<typeof vi.fn>
  strokeRect: ReturnType<typeof vi.fn>
  setLineDash: ReturnType<typeof vi.fn>
  save: ReturnType<typeof vi.fn>
  restore: ReturnType<typeof vi.fn>
  translate: ReturnType<typeof vi.fn>
  rotate: ReturnType<typeof vi.fn>
  setTransform: ReturnType<typeof vi.fn>
}

function createContextMock(): CanvasContextMock {
  const ctx: CanvasContextMock = {
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    fillStyle: '#000',
    strokeStyle: '#000',
    lineWidth: 1,
    shadowBlur: 0,
    shadowColor: '',
    lineDashOffset: 0,
    imageSmoothingEnabled: false,
    clearCalls: [],
    fillCalls: [],
    drawCalls: [],
    strokeCalls: [],
    clearRect: vi.fn((_x: number, _y: number, width: number, height: number) => {
      ctx.clearCalls.push({ width, height })
    }),
    fillRect: vi.fn((x: number, y: number, width: number, height: number) => {
      ctx.fillCalls.push({
        args: [x, y, width, height],
        alpha: ctx.globalAlpha,
        fillStyle: String(ctx.fillStyle),
        composite: ctx.globalCompositeOperation
      })
    }),
    drawImage: vi.fn((...args: unknown[]) => {
      ctx.drawCalls.push({ args, alpha: ctx.globalAlpha })
    }),
    strokeRect: vi.fn((x: number, y: number, width: number, height: number) => {
      ctx.strokeCalls.push({
        args: [x, y, width, height],
        alpha: ctx.globalAlpha,
        strokeStyle: String(ctx.strokeStyle),
        lineWidth: ctx.lineWidth,
        shadowBlur: ctx.shadowBlur
      })
    }),
    setLineDash: vi.fn(),
    save: vi.fn(),
    restore: vi.fn(),
    translate: vi.fn(),
    rotate: vi.fn(),
    setTransform: vi.fn()
  }
  return ctx
}

// Mesmo mock de framer-motion dos outros testes de Big Picture: mantém a
// árvore (sem rAF) e expõe o `animate` como `data-animate` para ler a
// geometria final que o componente pede ao framer.
vi.mock('framer-motion', async () => {
  const React = await import('react')
  type MotionProps = { children?: ReactNode } & Record<string, unknown>
  const motionOnly = new Set([
    'initial',
    'animate',
    'exit',
    'transition',
    'variants',
    'whileHover',
    'whileTap',
    'whileFocus',
    'whileDrag',
    'layout',
    'layoutId',
    'custom',
    'onAnimationComplete',
    'onUpdate'
  ])
  const cache = new Map<string, (props: MotionProps) => ReactNode>()
  const make = (tag: string) => {
    return function MotionMock({ children, ...props }: MotionProps): ReactNode {
      const cleaned: Record<string, unknown> = {}
      for (const [key, value] of Object.entries(props)) {
        if (!motionOnly.has(key)) cleaned[key] = value
      }
      if (props.animate && typeof props.animate === 'object') {
        cleaned['data-animate'] = JSON.stringify(props.animate)
      }
      return React.createElement(tag, cleaned as HTMLAttributes<HTMLElement>, children)
    }
  }
  return {
    motion: new Proxy({} as Record<string, (props: MotionProps) => ReactNode>, {
      get: (_target, tag) => {
        if (typeof tag !== 'string') return undefined
        let component = cache.get(tag)
        if (!component) {
          component = make(tag)
          cache.set(tag, component)
        }
        return component
      }
    }),
    AnimatePresence: ({ children }: { children?: ReactNode }) =>
      React.createElement(React.Fragment, null, children),
    useReducedMotion: () => reducedMotion.value
  }
})

vi.mock('../../lib/motion', () => ({
  useReducedMotion: () => reducedMotion.value,
  fadeOnlyTransition: { duration: 0.2 },
  entranceProps: () => ({ initial: {}, animate: {}, transition: undefined }),
  exitProps: () => ({})
}))

let container: HTMLDivElement
let root: Root
let originalGetContext: typeof HTMLCanvasElement.prototype.getContext
let canvasContext: CanvasContextMock | null
let cancelRafMock: ReturnType<typeof vi.fn>
let requestRafMock: ReturnType<typeof vi.fn>
let rafCallbacks: Map<number, FrameRequestCallback>
let nextRafId: number
let mounted: boolean

function render(overrides: Partial<BigPictureTransitionProps> = {}): BigPictureTransitionProps {
  const props: BigPictureTransitionProps = {
    phase: 'entering',
    onComplete: vi.fn(),
    icon: 'data:image/png;base64,foco',
    gameName: 'Hades',
    neighborIcons: ['data:image/png;base64,esquerda', 'data:image/png;base64,direita'],
    ...overrides
  }
  mounted = true
  act(() => {
    root.render(<BigPictureTransition {...props} />)
  })
  return props
}

/** Executa os callbacks de rAF pendentes com o timestamp informado. */
function runFrame(now: number): void {
  const callbacks = Array.from(rafCallbacks.values())
  rafCallbacks.clear()
  act(() => {
    for (const callback of callbacks) callback(now)
  })
}

/** Quadros espaçados (ms): usado para alimentar o guard de FPS. */
function runFrames(start: number, count: number, deltaMs: number): void {
  for (let index = 0; index < count; index += 1) {
    runFrame(start + index * deltaMs)
  }
}

function animateOf(testId: string): { x?: number; y?: number; scale?: number } {
  const node = container.querySelector<HTMLElement>(`[data-testid="${testId}"]`)
  return JSON.parse(node?.getAttribute('data-animate') ?? '{}') as {
    x?: number
    y?: number
    scale?: number
  }
}

beforeEach(() => {
  reducedMotion.value = false
  mounted = false
  transitionSfx.play.mockClear()
  transitionSfx.stop.mockClear()
  canvasContext = null
  // jsdom não implementa canvas 2D: por padrão o caminho de partículas só
  // monta o canvas e o timer conclui. Testes de desenho trocam o contexto.
  originalGetContext = HTMLCanvasElement.prototype.getContext
  HTMLCanvasElement.prototype.getContext = vi.fn(() => canvasContext) as never
  FakeImage.instances = []
  vi.stubGlobal('Image', FakeImage)
  rafCallbacks = new Map()
  nextRafId = 1
  requestRafMock = vi.fn((callback: FrameRequestCallback) => {
    const id = nextRafId
    nextRafId += 1
    rafCallbacks.set(id, callback)
    return id
  })
  cancelRafMock = vi.fn((id: number) => {
    rafCallbacks.delete(id)
  })
  vi.stubGlobal('requestAnimationFrame', requestRafMock)
  vi.stubGlobal('cancelAnimationFrame', cancelRafMock)
  Object.defineProperty(window, 'innerWidth', { value: 1920, configurable: true })
  Object.defineProperty(window, 'innerHeight', { value: 1080, configurable: true })
  Object.defineProperty(window, 'devicePixelRatio', { value: 1, configurable: true })
  Object.defineProperty(document, 'hidden', { value: false, configurable: true })
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  if (mounted) act(() => root.unmount())
  mounted = false
  container.remove()
  HTMLCanvasElement.prototype.getContext = originalGetContext
  Object.defineProperty(document, 'hidden', { value: false, configurable: true })
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
  reducedMotion.value = false
})

describe('BigPictureTransition', () => {
  it('sem captura, renderiza o fallback cinematográfico com os testids estáveis', () => {
    render()

    const transition = container.querySelector('[data-testid="big-picture-transition"]')
    expect(transition?.getAttribute('data-quality')).toBe('fallback')
    expect(transition?.getAttribute('data-phase')).toBe('entering')

    for (const testId of [
      'big-picture-transition',
      'bp-transition-backdrop',
      'bp-transition-bar-top',
      'bp-transition-bar-bottom',
      'bp-transition-beam',
      'bp-transition-ring-0',
      'bp-transition-ring-1',
      'bp-transition-focus',
      'bp-transition-neighbor-0',
      'bp-transition-neighbor-1',
      'bp-transition-title'
    ]) {
      expect(container.querySelector(`[data-testid="${testId}"]`)).not.toBeNull()
    }
  })

  // A captura válida troca a coreografia antiga pelo canvas de partículas.
  // Sem captura, o fallback abaixo continua idêntico (justificativa: falha de
  // captura nunca pode bloquear/alterar a entrada).
  it('com captura válida desenha as partículas num canvas acessível', () => {
    render({ captureDataUrl: CAPTURE_DATA_URL })

    const canvas = container.querySelector<HTMLCanvasElement>(
      '[data-testid="bp-transition-particles"]'
    )
    expect(canvas).not.toBeNull()
    expect(canvas?.getAttribute('aria-hidden')).toBe('true')
    const transition = container.querySelector('[data-testid="big-picture-transition"]')
    expect(transition?.getAttribute('data-quality')).toBe('high')
    expect(transition?.getAttribute('data-phase')).toBe('focus')
    expect(container.querySelector('[data-testid="bp-transition-bar-top"]')).toBeNull()
    expect(container.querySelector('[data-testid="bp-transition-ring-0"]')).toBeNull()
  })

  it('a entrada com partículas completa em PARTICLE_TOTAL_MS (~1700 ms)', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const props = render({ phase: 'entering', captureDataUrl: CAPTURE_DATA_URL })

    act(() => vi.advanceTimersByTime(PARTICLE_TOTAL_MS - 1))
    expect(props.onComplete).not.toHaveBeenCalled()
    act(() => vi.advanceTimersByTime(1))
    expect(props.onComplete).toHaveBeenCalledTimes(1)
  })

  it('expõe data-phase com as 4 fases do modelo durante a entrada', () => {
    canvasContext = createContextMock()
    render({ captureDataUrl: CAPTURE_DATA_URL })
    const transitionPhase = (): string | null =>
      container
        .querySelector('[data-testid="big-picture-transition"]')
        ?.getAttribute('data-phase') ?? null

    expect(transitionPhase()).toBe('focus')
    runFrame(1000)
    expect(transitionPhase()).toBe('focus')
    runFrame(1000 + PARTICLE_FOCUS_MS + 1)
    expect(transitionPhase()).toBe('disintegrate')
    runFrame(1000 + PARTICLE_DISINTEGRATE_MS + 1)
    expect(transitionPhase()).toBe('vortex')
    runFrame(1000 + PARTICLE_VORTEX_END_MS + 1)
    expect(transitionPhase()).toBe('seal')
  })

  it('no selo desenha flash, varredura de borda e scanline discretos', () => {
    canvasContext = createContextMock()
    render({ captureDataUrl: CAPTURE_DATA_URL })
    const width = window.innerWidth
    const height = window.innerHeight

    runFrame(1000)
    canvasContext.fillCalls.splice(0)
    canvasContext.strokeCalls.splice(0)
    runFrame(1000 + PARTICLE_VORTEX_END_MS + PARTICLE_SEAL_MS * 0.1)

    const flash = canvasContext.fillCalls.find(
      (call) =>
        call.args[0] === 0 &&
        call.args[1] === 0 &&
        call.args[2] === width &&
        call.args[3] === height &&
        call.fillStyle === '#fff' &&
        call.alpha > 0 &&
        call.alpha <= 0.12
    )
    expect(flash).toBeDefined()

    expect(canvasContext.strokeCalls.length).toBeGreaterThan(0)
    const sweep = canvasContext.strokeCalls[0]
    expect(sweep.alpha).toBeGreaterThan(0)
    expect(sweep.alpha).toBeLessThanOrEqual(0.7)
    expect(sweep.shadowBlur).toBeGreaterThan(0)

    const scanline = canvasContext.fillCalls.find(
      (call) =>
        call.args[3] === 1 &&
        call.fillStyle === sweep.strokeStyle &&
        call.alpha > 0 &&
        call.alpha <= 0.14
    )
    expect(scanline).toBeDefined()
  })

  it('aplica DPR com teto 2 e liga o imageSmoothing', () => {
    canvasContext = createContextMock()
    Object.defineProperty(window, 'devicePixelRatio', { value: 3, configurable: true })
    render({ captureDataUrl: CAPTURE_DATA_URL })

    const canvas = container.querySelector<HTMLCanvasElement>(
      '[data-testid="bp-transition-particles"]'
    )
    expect(canvas?.width).toBe(Math.round(window.innerWidth * 2))
    expect(canvas?.height).toBe(Math.round(window.innerHeight * 2))
    expect(canvasContext?.setTransform).toHaveBeenCalledWith(2, 0, 0, 2, 0, 0)
    expect(canvasContext?.imageSmoothingEnabled).toBe(true)
  })

  it('desenha a captura e só deixa ghosting na desintegração em high', () => {
    canvasContext = createContextMock()
    render({ captureDataUrl: CAPTURE_DATA_URL })
    const width = window.innerWidth
    const height = window.innerHeight

    runFrame(1000)
    canvasContext?.clearCalls.splice(0)
    runFrame(1000 + PARTICLE_DISINTEGRATE_MS / 2)
    expect(canvasContext?.drawCalls.length).toBeGreaterThan(0)
    expect(canvasContext?.clearCalls).toHaveLength(0)
    const ghost = canvasContext?.fillCalls.find(
      (call) =>
        call.args[0] === 0 &&
        call.args[1] === 0 &&
        call.args[2] === width &&
        call.args[3] === height &&
        call.fillStyle === '#000' &&
        call.alpha >= 0.1 &&
        call.alpha <= 0.18
    )
    expect(ghost).toBeDefined()
    // Brilho aditivo (`lighter`) só em high; sem shadowBlur por partícula.
    expect(canvasContext?.fillCalls.some((call) => call.composite === 'lighter')).toBe(true)

    // No vórtice a remontagem limpa normalmente (sem lama do rastro).
    canvasContext?.clearCalls.splice(0)
    canvasContext?.fillCalls.splice(0)
    runFrame(1000 + PARTICLE_DISINTEGRATE_MS)
    expect(canvasContext?.clearCalls.length).toBeGreaterThan(0)
    const ghostAfter = canvasContext?.fillCalls.find(
      (call) =>
        call.args[0] === 0 &&
        call.args[1] === 0 &&
        call.args[2] === width &&
        call.args[3] === height &&
        call.alpha >= 0.1 &&
        call.alpha <= 0.18
    )
    expect(ghostAfter).toBeUndefined()
  })

  it('guarda de FPS em low mantém o mesmo canvas e desliga ghosting/limita partículas', () => {
    canvasContext = createContextMock()
    render({ captureDataUrl: CAPTURE_DATA_URL })
    const canvas = container.querySelector<HTMLCanvasElement>(
      '[data-testid="bp-transition-particles"]'
    )

    // 3 frames de warm-up + 12 amostras a 40 fps (25 ms).
    runFrames(1000, 15, 25)
    expect(
      container
        .querySelector('[data-testid="big-picture-transition"]')
        ?.getAttribute('data-quality')
    ).toBe('low')
    // Decisão única, sem recriar o canvas.
    expect(container.querySelector('[data-testid="bp-transition-particles"]')).toBe(canvas)

    canvasContext.clearCalls.splice(0)
    canvasContext.fillCalls.splice(0)
    canvasContext.drawCalls.splice(0)
    runFrame(1000 + 14 * 25 + 25)
    expect(canvasContext.clearCalls.length).toBeGreaterThan(0)
    const ghost = canvasContext.fillCalls.find(
      (call) =>
        call.args[0] === 0 &&
        call.args[1] === 0 &&
        call.fillStyle === '#000' &&
        call.alpha >= 0.1 &&
        call.alpha <= 0.18
    )
    expect(ghost).toBeUndefined()
    expect(canvasContext.fillCalls.some((call) => call.composite === 'lighter')).toBe(false)
    // Re-grid ×0,7: ~1032 partículas em 1080p, bem abaixo das ~1508 em high.
    expect(canvasContext.drawCalls.length).toBeGreaterThan(800)
    expect(canvasContext.drawCalls.length).toBeLessThan(1200)

    // No selo em low: flash reduzido (≤ 0,05), contorno sem brilho e sem
    // scanline — os efeitos caros ficam só em high.
    canvasContext.fillCalls.splice(0)
    canvasContext.strokeCalls.splice(0)
    runFrame(1000 + PARTICLE_VORTEX_END_MS + PARTICLE_SEAL_MS * 0.1)
    const flash = canvasContext.fillCalls.find(
      (call) =>
        call.args[0] === 0 &&
        call.args[1] === 0 &&
        call.args[2] === window.innerWidth &&
        call.args[3] === window.innerHeight &&
        call.fillStyle === '#fff'
    )
    expect(flash).toBeDefined()
    expect(flash?.alpha).toBeLessThanOrEqual(0.05)
    expect(canvasContext.strokeCalls[0]?.shadowBlur).toBe(0)
    expect(
      canvasContext.fillCalls.some((call) => call.args[3] === 1 && call.composite === 'lighter')
    ).toBe(false)
  })

  it('guarda de FPS em fallback desliga o canvas e ainda conclui em 1700 ms', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    canvasContext = createContextMock()
    const props = render({ phase: 'entering', captureDataUrl: CAPTURE_DATA_URL })

    // 3 frames de warm-up + 12 amostras a 20 fps (50 ms).
    runFrames(1000, 15, 50)
    expect(container.querySelector('[data-testid="bp-transition-particles"]')).toBeNull()
    expect(container.querySelector('[data-testid="bp-transition-bar-top"]')).not.toBeNull()
    const transition = container.querySelector('[data-testid="big-picture-transition"]')
    expect(transition?.getAttribute('data-quality')).toBe('fallback')
    expect(transition?.getAttribute('data-phase')).toBe('entering')

    act(() => vi.advanceTimersByTime(PARTICLE_TOTAL_MS - 1))
    expect(props.onComplete).not.toHaveBeenCalled()
    act(() => vi.advanceTimersByTime(1))
    expect(props.onComplete).toHaveBeenCalledTimes(1)
  })

  it('limpa rAF, listeners, imagem e canvas no unmount', () => {
    canvasContext = createContextMock()
    const windowRemove = vi.spyOn(window, 'removeEventListener')
    const documentRemove = vi.spyOn(document, 'removeEventListener')
    render({ captureDataUrl: CAPTURE_DATA_URL })
    const canvas = container.querySelector<HTMLCanvasElement>(
      '[data-testid="bp-transition-particles"]'
    )
    const image = FakeImage.instances.at(-1)

    act(() => root.unmount())
    mounted = false

    expect(cancelRafMock).toHaveBeenCalled()
    expect(windowRemove).toHaveBeenCalledWith('resize', expect.any(Function))
    expect(documentRemove).toHaveBeenCalledWith('visibilitychange', expect.any(Function))
    expect(image?.src).toBe('')
    expect(canvas?.width).toBe(0)
    expect(canvas?.height).toBe(0)
  })

  it('pausa em hidden e retoma o rAF sem contar o tempo oculto', () => {
    canvasContext = createContextMock()
    render({ captureDataUrl: CAPTURE_DATA_URL })
    expect(rafCallbacks.size).toBe(1)

    Object.defineProperty(document, 'hidden', { value: true, configurable: true })
    act(() => document.dispatchEvent(new Event('visibilitychange')))
    expect(cancelRafMock).toHaveBeenCalled()
    expect(rafCallbacks.size).toBe(0)

    Object.defineProperty(document, 'hidden', { value: false, configurable: true })
    act(() => document.dispatchEvent(new Event('visibilitychange')))
    expect(rafCallbacks.size).toBe(1)

    runFrame(5000)
    expect(canvasContext?.drawCalls).toHaveLength(0)
    runFrame(5200)
    expect(canvasContext?.drawCalls.length).toBeGreaterThan(0)
  })

  it('captura inválida mantém o fallback cinematográfico', () => {
    // JPEG/PNG são válidos no contrato da captura; webp fica fora da whitelist.
    render({ captureDataUrl: 'data:image/webp;base64,YWJj' })

    expect(container.querySelector('[data-testid="bp-transition-particles"]')).toBeNull()
    expect(container.querySelector('[data-testid="bp-transition-bar-top"]')).not.toBeNull()
  })

  it('reduce com captura continua no fade de 150 ms, sem canvas', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    reducedMotion.value = true
    const props = render({ phase: 'entering', captureDataUrl: CAPTURE_DATA_URL })

    expect(container.querySelector('[data-testid="bp-transition-particles"]')).toBeNull()
    const transition = container.querySelector('[data-testid="big-picture-transition"]')
    expect(transition?.getAttribute('data-quality')).toBe('fallback')
    expect(transition?.getAttribute('data-phase')).toBe('entering')
    act(() => vi.advanceTimersByTime(149))
    expect(props.onComplete).not.toHaveBeenCalled()
    act(() => vi.advanceTimersByTime(1))
    expect(props.onComplete).toHaveBeenCalledTimes(1)
  })

  // A coreografia antiga (barras/anéis) mantém a duração curta original:
  // 1180 ms, sem a cauda parada de 1700 ms do caminho com captura.
  it('o fallback sem captura completa em 1180 ms', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const props = render({ phase: 'entering' })

    act(() => vi.advanceTimersByTime(1179))
    expect(props.onComplete).not.toHaveBeenCalled()
    act(() => vi.advanceTimersByTime(1))
    expect(props.onComplete).toHaveBeenCalledTimes(1)
  })

  it('com reduce termina no fade curto de 150 ms', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    reducedMotion.value = true
    const props = render({ phase: 'entering' })

    act(() => vi.advanceTimersByTime(149))
    expect(props.onComplete).not.toHaveBeenCalled()
    act(() => vi.advanceTimersByTime(1))
    expect(props.onComplete).toHaveBeenCalledTimes(1)
  })

  it('a saída mantém a duração de 500 ms', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const props = render({ phase: 'exiting' })

    const transition = container.querySelector('[data-testid="big-picture-transition"]')
    expect(transition?.getAttribute('data-quality')).toBe('fallback')
    expect(transition?.getAttribute('data-phase')).toBe('exiting')
    act(() => vi.advanceTimersByTime(499))
    expect(props.onComplete).not.toHaveBeenCalled()
    act(() => vi.advanceTimersByTime(1))
    expect(props.onComplete).toHaveBeenCalledTimes(1)
  })

  it('o foco termina na geometria do carrossel (264×264, escala 1, y 0)', () => {
    render()

    const focus = container.querySelector<HTMLElement>('[data-testid="bp-transition-focus"]')
    expect(focus?.style.width).toBe('264px')
    expect(focus?.style.height).toBe('264px')
    expect(focus?.style.marginLeft).toBe('-132px')
    expect(focus?.style.marginTop).toBe('-132px')

    const animate = animateOf('bp-transition-focus')
    expect(animate.scale).toBe(1)
    expect(animate.y).toBe(0)
  })

  it('os vizinhos terminam em ±356 px, escala 0,625 e y 18', () => {
    render()

    const left = animateOf('bp-transition-neighbor-0')
    const right = animateOf('bp-transition-neighbor-1')
    expect(left).toMatchObject({ x: -356, scale: 0.625, y: 18 })
    expect(right).toMatchObject({ x: 356, scale: 0.625, y: 18 })
  })

  it('sem nome não renderiza o título (nada duplicado no reveal)', () => {
    render({ gameName: undefined })

    expect(container.querySelector('[data-testid="bp-transition-title"]')).toBeNull()
  })

  it('inicia o áudio da entrada com a duração da captura', () => {
    render({ captureDataUrl: CAPTURE_DATA_URL })

    expect(transitionSfx.play).toHaveBeenCalledTimes(1)
    expect(transitionSfx.play).toHaveBeenCalledWith({
      reduced: false,
      totalMs: PARTICLE_TOTAL_MS
    })
  })

  it('inicia o áudio da entrada no fallback de 1180 ms', () => {
    render()

    expect(transitionSfx.play).toHaveBeenCalledWith({ reduced: false, totalMs: 1180 })
  })

  it('não inicia áudio na saída', () => {
    render({ phase: 'exiting' })

    expect(transitionSfx.play).not.toHaveBeenCalled()
  })

  it('em reduced pede só o impacto curto do áudio', () => {
    reducedMotion.value = true
    render({ captureDataUrl: CAPTURE_DATA_URL })

    expect(transitionSfx.play).toHaveBeenCalledWith({ reduced: true, totalMs: 150 })
  })

  it('para o áudio no fim natural da entrada', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const props = render({ captureDataUrl: CAPTURE_DATA_URL })

    act(() => vi.advanceTimersByTime(PARTICLE_TOTAL_MS))
    expect(props.onComplete).toHaveBeenCalledTimes(1)
    expect(transitionSfx.stop).toHaveBeenCalled()
  })

  it('para o áudio no unmount', () => {
    render({ captureDataUrl: CAPTURE_DATA_URL })

    act(() => root.unmount())
    mounted = false

    expect(transitionSfx.stop).toHaveBeenCalled()
  })
})
