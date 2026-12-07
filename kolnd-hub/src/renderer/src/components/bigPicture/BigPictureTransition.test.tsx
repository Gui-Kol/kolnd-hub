// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HTMLAttributes, ReactNode } from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { BigPictureTransition } from './BigPictureTransition'
import type { BigPictureTransitionProps } from './BigPictureTransition'
import {
  PARTICLE_DISINTEGRATE_END_MS,
  PARTICLE_FOCUS_END_MS,
  PARTICLE_TOTAL_MS,
  PARTICLE_VORTEX_END_MS
} from '../../lib/bigPictureParticles'
import { buildTargetSpecFromConstants } from '../../lib/bigPictureTarget'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const CAPTURE_DATA_URL = 'data:image/png;base64,Y2FwdHVyYQ=='
const CAPTURE_INVALID = 'data:image/webp;base64,YWJj'
const FOCUS_ICON = 'data:image/png;base64,ZG9t'
const LEFT_ICON = 'data:image/png;base64,bGVmdA=='
const RIGHT_ICON = 'data:image/png;base64,cmlnaHQ='

const reducedMotion = vi.hoisted(() => ({ value: false }))
const transitionSfx = vi.hoisted(() => ({
  play: vi.fn(),
  stop: vi.fn()
}))

// O alvo/WebGL reais têm testes próprios (bigPictureTarget/bigPictureWebgl).
// Aqui só interessa a ORQUESTRAÇÃO: quando medir, com quais texturas criar o
// renderer, como o guard de FPS/contextlost cai no fade e o que é limpo.
const target = vi.hoisted(() => ({
  measure: vi.fn(),
  render: vi.fn()
}))
const webgl = vi.hoisted(() => ({
  available: vi.fn(),
  create: vi.fn(),
  records: [] as Array<{
    canvas: HTMLCanvasElement
    options: {
      imageA: TexImageSource
      canvasB: TexImageSource
      quality?: string
      direction?: string
      durationMs?: number
      dpr?: number
    }
    transition: FakeTransition
  }>
}))

interface FakeTransition {
  ok: true
  lost: boolean
  draw: ReturnType<typeof vi.fn>
  resize: ReturnType<typeof vi.fn>
  dispose: ReturnType<typeof vi.fn>
}

vi.mock('../../lib/bigPictureSfx', () => ({
  playBigPictureTransition: transitionSfx.play,
  stopBigPictureTransition: transitionSfx.stop
}))

vi.mock('../../lib/bigPictureTarget', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/bigPictureTarget')>()
  return {
    ...actual,
    measureBigPictureTarget: target.measure,
    renderBigPictureTarget: target.render
  }
})

vi.mock('../../lib/bigPictureWebgl', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/bigPictureWebgl')>()
  return {
    ...actual,
    isWebgl2Available: webgl.available,
    createWebglTransition: webgl.create
  }
})

// O framer-motion real anima via rAF; aqui só a árvore importa. O `animate` vira
// `data-animate` para o teste ler o crossfade pedido (mesmo padrão dos vizinhos).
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

// jsdom não decodifica data URL. O fake dispara `onload` no próximo microtask
// (ou `onerror` quando o teste pede uma captura corrompida).
class FakeImage {
  static instances: FakeImage[] = []
  static failNext = false
  decoding = 'auto'
  complete = false
  naturalWidth = 1920
  naturalHeight = 1080
  onload: (() => void) | null = null
  onerror: (() => void) | null = null
  private currentSrc = ''

  constructor() {
    FakeImage.instances.push(this)
  }

  get src(): string {
    return this.currentSrc
  }

  set src(value: string) {
    this.currentSrc = value
    if (!value) return
    this.complete = true
    const fail = FakeImage.failNext
    queueMicrotask(() => {
      if (this.currentSrc !== value) return
      if (fail) this.onerror?.()
      else this.onload?.()
    })
  }
}

let container: HTMLDivElement
let root: Root
let mounted: boolean
let rafCallbacks: Map<number, FrameRequestCallback>
let nextRafId: number
let requestRafMock: ReturnType<typeof vi.fn>
let cancelRafMock: ReturnType<typeof vi.fn>

function makeTransition(): FakeTransition {
  return {
    ok: true,
    lost: false,
    draw: vi.fn(),
    resize: vi.fn(),
    dispose: vi.fn()
  }
}

function render(overrides: Partial<BigPictureTransitionProps> = {}): BigPictureTransitionProps {
  const props: BigPictureTransitionProps = {
    phase: 'entering',
    onComplete: vi.fn(),
    icon: FOCUS_ICON,
    gameName: 'Hades',
    neighborIcons: [LEFT_ICON, RIGHT_ICON],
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

/** Deixa as promises do setup (alvo → decode → WebGL) resolverem. */
async function settle(): Promise<void> {
  for (let index = 0; index < 8; index += 1) {
    await act(async () => {
      await Promise.resolve()
    })
  }
}

/** Atalho: monta, roda o rAF de medição e espera o setup assíncrono. */
async function start(
  overrides: Partial<BigPictureTransitionProps> = {}
): Promise<BigPictureTransitionProps> {
  const props = render(overrides)
  runFrame(1000)
  await settle()
  return props
}

function transition(): HTMLElement | null {
  return container.querySelector<HTMLElement>('[data-testid="big-picture-transition"]')
}

function quality(): string | null {
  return transition()?.getAttribute('data-quality') ?? null
}

function phase(): string | null {
  return transition()?.getAttribute('data-phase') ?? null
}

function captureImage(): HTMLImageElement | null {
  return container.querySelector<HTMLImageElement>('[data-testid="bp-transition-capture"]')
}

function animateOf(testId: string): Record<string, unknown> {
  const node = container.querySelector<HTMLElement>(`[data-testid="${testId}"]`)
  return JSON.parse(node?.getAttribute('data-animate') ?? '{}') as Record<string, unknown>
}

beforeEach(() => {
  reducedMotion.value = false
  mounted = false
  transitionSfx.play.mockReset()
  transitionSfx.stop.mockReset()
  target.measure.mockReset()
  target.render.mockReset()
  webgl.available.mockReset()
  webgl.create.mockReset()
  webgl.records.length = 0
  FakeImage.instances = []
  FakeImage.failNext = false
  vi.stubGlobal('Image', FakeImage)

  // Alvo medido com sucesso por padrão; o WebGL é um fake controlável.
  target.measure.mockImplementation(() =>
    buildTargetSpecFromConstants(
      { width: 1920, height: 1080 },
      {
        icons: [LEFT_ICON, FOCUS_ICON, RIGHT_ICON],
        names: ['', 'Hades', ''],
        focusIndex: 1,
        title: 'Hades'
      }
    )
  )
  target.render.mockResolvedValue(true)
  webgl.available.mockReturnValue(true)
  webgl.create.mockImplementation(
    (canvas: HTMLCanvasElement, options: (typeof webgl.records)[number]['options']) => {
      const instance = makeTransition()
      webgl.records.push({ canvas, options, transition: instance })
      return instance
    }
  )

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
  vi.spyOn(performance, 'now').mockReturnValue(1000)

  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  if (mounted) act(() => root.unmount())
  mounted = false
  container.remove()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
  reducedMotion.value = false
})

describe('BigPictureTransition — fallback e reduced', () => {
  it('sem captura mantém a coreografia antiga com data-quality fade', () => {
    render()

    expect(quality()).toBe('fade')
    expect(phase()).toBe('entering')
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
    expect(container.querySelector('[data-testid="bp-transition-particles"]')).toBeNull()
  })

  it('captura inválida mantém barras/anéis e nunca monta o canvas v2', () => {
    render({ captureDataUrl: CAPTURE_INVALID })

    expect(quality()).toBe('fade')
    expect(container.querySelector('[data-testid="bp-transition-particles"]')).toBeNull()
    expect(container.querySelector('[data-testid="bp-transition-bar-top"]')).not.toBeNull()
    expect(target.measure).not.toHaveBeenCalled()
    expect(webgl.create).not.toHaveBeenCalled()
  })

  it('reduced com captura vira fade de 150 ms e não inicia o WebGL', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    reducedMotion.value = true
    const props = render({ captureDataUrl: CAPTURE_DATA_URL })

    expect(quality()).toBe('fade')
    expect(container.querySelector('[data-testid="bp-transition-particles"]')).toBeNull()
    expect(webgl.available).not.toHaveBeenCalled()
    act(() => vi.advanceTimersByTime(149))
    expect(props.onComplete).not.toHaveBeenCalled()
    act(() => vi.advanceTimersByTime(1))
    expect(props.onComplete).toHaveBeenCalledTimes(1)
    expect(transitionSfx.play).toHaveBeenCalledWith({ reduced: true, totalMs: 150 })
  })

  it('o fallback sem captura completa em 1180 ms', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const props = render()

    act(() => vi.advanceTimersByTime(1179))
    expect(props.onComplete).not.toHaveBeenCalled()
    act(() => vi.advanceTimersByTime(1))
    expect(props.onComplete).toHaveBeenCalledTimes(1)
  })

  it('a saída sem captura mantém barras em 500 ms e usa o som de saída', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const props = render({ phase: 'exiting', captureDataUrl: CAPTURE_INVALID })

    expect(quality()).toBe('fade')
    expect(phase()).toBe('exiting')
    expect(transitionSfx.play).toHaveBeenCalledWith({
      direction: 'exit',
      reduced: false,
      totalMs: 500
    })
    expect(webgl.create).not.toHaveBeenCalled()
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
    expect(animateOf('bp-transition-focus')).toMatchObject({ scale: 1, y: 0 })
  })

  it('os vizinhos terminam em ±356 px, escala 0,625 e y 18', () => {
    render()

    expect(animateOf('bp-transition-neighbor-0')).toMatchObject({ x: -356, scale: 0.625, y: 18 })
    expect(animateOf('bp-transition-neighbor-1')).toMatchObject({ x: 356, scale: 0.625, y: 18 })
  })

  it('sem nome não renderiza o título', () => {
    render({ gameName: undefined })

    expect(container.querySelector('[data-testid="bp-transition-title"]')).toBeNull()
  })
})

describe('BigPictureTransition — entrada v3', () => {
  it('mostra a captura imediatamente, antes de medir o alvo', () => {
    render({ captureDataUrl: CAPTURE_DATA_URL })

    expect(quality()).toBe('high')
    expect(phase()).toBe('focus')
    expect(captureImage()?.getAttribute('src')).toBe(CAPTURE_DATA_URL)
    expect(target.measure).not.toHaveBeenCalled()
    expect(container.querySelector('[data-testid="bp-transition-particles"]')).not.toBeNull()
  })

  it('mede o DOM no rAF, desenha o alvo e sobe A/B no WebGL', async () => {
    await start({ captureDataUrl: CAPTURE_DATA_URL })

    expect(target.measure).toHaveBeenCalledTimes(1)
    expect(target.measure.mock.calls[0][0]).toBe(document)
    expect(target.render).toHaveBeenCalledTimes(1)
    expect(target.render.mock.calls[0][2]).toEqual({ dpr: 1 })

    const targetCanvas = target.render.mock.calls[0][1] as HTMLCanvasElement
    expect(webgl.create).toHaveBeenCalledTimes(1)
    expect(webgl.records[0].options).toMatchObject({
      quality: 'high',
      dpr: 1,
      canvasB: targetCanvas
    })
    expect(webgl.records[0].options.imageA).toBeInstanceOf(FakeImage)
    // A captura faz o crossfade para transparente quando a GPU assume; o canvas
    // de partículas continua no lugar.
    expect(animateOf('bp-transition-capture')).toMatchObject({ opacity: 0 })
    expect(container.querySelector('[data-testid="bp-transition-particles"]')).not.toBeNull()
    expect(quality()).toBe('high')
  })

  it('usa as constantes do Big Picture quando a medição falha (sem inventar)', async () => {
    target.measure.mockReturnValue(null)
    await start({
      captureDataUrl: CAPTURE_DATA_URL,
      icon: FOCUS_ICON,
      gameName: 'Hades',
      neighborIcons: [LEFT_ICON, RIGHT_ICON]
    })

    const spec = target.render.mock.calls[0][0] as ReturnType<typeof buildTargetSpecFromConstants>
    expect(spec.viewport).toEqual({ width: 1920, height: 1080 })
    expect(spec.title?.text).toBe('Hades')
    expect(spec.cards).toHaveLength(3)
    const focus = spec.cards.find((card) => card.focused)
    expect(focus?.icon?.src).toBe(FOCUS_ICON)
    expect(spec.cards.find((card) => card.offset === -1)?.icon?.src).toBe(LEFT_ICON)
    expect(spec.cards.find((card) => card.offset === 1)?.icon?.src).toBe(RIGHT_ICON)
    expect(webgl.create).toHaveBeenCalledTimes(1)
  })

  it('animação completa em PARTICLE_TOTAL_MS (~1700 ms) e para o áudio', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const props = await start({ captureDataUrl: CAPTURE_DATA_URL })

    act(() => vi.advanceTimersByTime(PARTICLE_TOTAL_MS - 1))
    expect(props.onComplete).not.toHaveBeenCalled()
    act(() => vi.advanceTimersByTime(1))
    expect(props.onComplete).toHaveBeenCalledTimes(1)
    expect(transitionSfx.play).toHaveBeenCalledWith({
      reduced: false,
      totalMs: PARTICLE_TOTAL_MS
    })
    expect(transitionSfx.stop).toHaveBeenCalled()
  })

  it('expõe data-phase com as fases do modelo e faz o crossfade no selo', async () => {
    await start({ captureDataUrl: CAPTURE_DATA_URL })

    expect(phase()).toBe('focus')
    runFrame(1000 + PARTICLE_FOCUS_END_MS + 1)
    expect(phase()).toBe('disintegrate')
    runFrame(1000 + PARTICLE_DISINTEGRATE_END_MS + 1)
    expect(phase()).toBe('vortex')
    runFrame(1000 + PARTICLE_VORTEX_END_MS + 1)
    expect(phase()).toBe('seal')
    expect(animateOf('bp-transition-crossfade')).toMatchObject({ opacity: 0 })

    expect(webgl.records[0].transition.draw).toHaveBeenCalled()
  })

  it('guarda de FPS em low recria o renderer com a grade de ~8k', async () => {
    await start({ captureDataUrl: CAPTURE_DATA_URL })
    const particles = container.querySelector('[data-testid="bp-transition-particles"]')

    // 3 frames de warm-up + 12 amostras a 40 fps (25 ms): decide `low`.
    runFrames(1000, 15, 25)

    expect(webgl.create).toHaveBeenCalledTimes(2)
    expect(webgl.records[0].options.quality).toBe('high')
    expect(webgl.records[1].options.quality).toBe('low')
    expect(webgl.records[0].transition.dispose).toHaveBeenCalled()
    expect(quality()).toBe('low')
    // Mesmo canvas, sem remontar a árvore.
    expect(container.querySelector('[data-testid="bp-transition-particles"]')).toBe(particles)
  })

  it('guarda de FPS <30 cai no fade e conclui 250 ms depois da degradação', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const props = await start({ captureDataUrl: CAPTURE_DATA_URL })

    // 3 frames de warm-up + 12 amostras a 20 fps (50 ms): `fallback` → fade.
    runFrames(1000, 15, 50)

    expect(quality()).toBe('fade')
    expect(phase()).toBe('fade')
    expect(container.querySelector('[data-testid="bp-transition-particles"]')).toBeNull()
    expect(captureImage()).not.toBeNull()
    expect(webgl.records[0].transition.dispose).toHaveBeenCalled()
    expect(animateOf('bp-transition-crossfade')).toMatchObject({ opacity: 0 })
    // O áudio não reinicia com a degradação: mantém a duração da entrada.
    expect(transitionSfx.play).toHaveBeenCalledTimes(1)
    expect(transitionSfx.play).toHaveBeenCalledWith({ reduced: false, totalMs: PARTICLE_TOTAL_MS })

    act(() => vi.advanceTimersByTime(249))
    expect(props.onComplete).not.toHaveBeenCalled()
    act(() => vi.advanceTimersByTime(1))
    expect(props.onComplete).toHaveBeenCalledTimes(1)
  })

  it('contextlost no meio troca para fade sem manter o desenho congelado', async () => {
    await start({ captureDataUrl: CAPTURE_DATA_URL })

    webgl.records[0].transition.lost = true
    runFrame(1016)

    expect(quality()).toBe('fade')
    expect(phase()).toBe('fade')
    expect(webgl.records[0].transition.dispose).toHaveBeenCalled()
    expect(container.querySelector('[data-testid="bp-transition-particles"]')).toBeNull()
    expect(captureImage()).not.toBeNull()
  })

  it('sem WebGL2 cai no fade e conclui em 250 ms', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    webgl.available.mockReturnValue(false)
    const props = await start({ captureDataUrl: CAPTURE_DATA_URL })

    expect(webgl.available).toHaveBeenCalled()
    expect(target.render).not.toHaveBeenCalled()
    expect(webgl.create).not.toHaveBeenCalled()
    expect(quality()).toBe('fade')
    expect(captureImage()).not.toBeNull()
    act(() => vi.advanceTimersByTime(249))
    expect(props.onComplete).not.toHaveBeenCalled()
    act(() => vi.advanceTimersByTime(1))
    expect(props.onComplete).toHaveBeenCalledTimes(1)
  })

  it('alvo que falha ao renderizar cai no fade', async () => {
    target.render.mockResolvedValue(false)
    await start({ captureDataUrl: CAPTURE_DATA_URL })

    expect(webgl.create).not.toHaveBeenCalled()
    expect(quality()).toBe('fade')
    expect(captureImage()).not.toBeNull()
  })

  it('captura que não decodifica cai no fade sem prender a entrada', async () => {
    FakeImage.failNext = true
    await start({ captureDataUrl: CAPTURE_DATA_URL })

    expect(webgl.create).not.toHaveBeenCalled()
    expect(quality()).toBe('fade')
  })

  it('limpa rAF, texturas, imagens e canvas no unmount', async () => {
    await start({ captureDataUrl: CAPTURE_DATA_URL })
    const instance = webgl.records[0].transition
    const targetCanvas = target.render.mock.calls[0][1] as HTMLCanvasElement
    const image = FakeImage.instances.at(-1)
    const canvas = container.querySelector<HTMLCanvasElement>(
      '[data-testid="bp-transition-particles"]'
    )

    act(() => root.unmount())
    mounted = false

    expect(cancelRafMock).toHaveBeenCalled()
    expect(instance.dispose).toHaveBeenCalled()
    expect(image?.src).toBe('')
    expect(targetCanvas.width).toBe(0)
    expect(targetCanvas.height).toBe(0)
    expect(canvas?.width).toBe(0)
    expect(canvas?.height).toBe(0)
    expect(transitionSfx.stop).toHaveBeenCalled()
  })
})

describe('BigPictureTransition — saída v3', () => {
  it('mede o alvo do BP e sobe A/B no WebGL com direction exit em 1100 ms', async () => {
    await start({ phase: 'exiting', captureDataUrl: CAPTURE_DATA_URL })

    expect(target.measure).toHaveBeenCalledTimes(1)
    expect(target.measure.mock.calls[0][0]).toBe(document)
    expect(target.render).toHaveBeenCalledTimes(1)
    const targetCanvas = target.render.mock.calls[0][1] as HTMLCanvasElement
    expect(webgl.create).toHaveBeenCalledTimes(1)
    expect(webgl.records[0].options).toMatchObject({
      quality: 'high',
      dpr: 1,
      canvasB: targetCanvas,
      direction: 'exit',
      durationMs: 1100
    })
    expect(webgl.records[0].options.imageA).toBeInstanceOf(FakeImage)
    expect(container.querySelector('[data-testid="bp-transition-particles"]')).not.toBeNull()
    expect(container.querySelector('[data-testid="bp-transition-bar-top"]')).toBeNull()
    expect(quality()).toBe('high')
  })

  it('conclui em 1100 ms e encerra o áudio da saída', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const props = await start({ phase: 'exiting', captureDataUrl: CAPTURE_DATA_URL })

    act(() => vi.advanceTimersByTime(1099))
    expect(props.onComplete).not.toHaveBeenCalled()
    act(() => vi.advanceTimersByTime(1))
    expect(props.onComplete).toHaveBeenCalledTimes(1)
    expect(transitionSfx.play).toHaveBeenCalledWith({
      direction: 'exit',
      reduced: false,
      totalMs: 1100
    })
    expect(transitionSfx.stop).toHaveBeenCalled()
  })

  it('expõe as fases no relógio comprimido de 1100 ms', async () => {
    await start({ phase: 'exiting', captureDataUrl: CAPTURE_DATA_URL })

    // O primeiro quadro pula o foco para o alvo B já opaco (match cut).
    expect(phase()).toBe('disintegrate')
    runFrame(1000 + (PARTICLE_DISINTEGRATE_END_MS / PARTICLE_TOTAL_MS) * 1100 + 1)
    expect(phase()).toBe('vortex')
    runFrame(1000 + (PARTICLE_VORTEX_END_MS / PARTICLE_TOTAL_MS) * 1100 + 2)
    expect(phase()).toBe('seal')
    // No selo a captura A sobe por baixo do canvas: o fim é a tela do app.
    expect(animateOf('bp-transition-capture')).toMatchObject({ opacity: 1 })
    expect(webgl.records[0].transition.draw).toHaveBeenCalled()
  })

  it('sem WebGL2 na saída cai no fade e conclui em 250 ms', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    webgl.available.mockReturnValue(false)
    const props = await start({ phase: 'exiting', captureDataUrl: CAPTURE_DATA_URL })

    expect(target.render).not.toHaveBeenCalled()
    expect(webgl.create).not.toHaveBeenCalled()
    expect(quality()).toBe('fade')
    expect(phase()).toBe('fade')
    expect(container.querySelector('[data-testid="bp-transition-particles"]')).toBeNull()
    expect(captureImage()).not.toBeNull()
    expect(animateOf('bp-transition-capture')).toMatchObject({ opacity: 1 })
    act(() => vi.advanceTimersByTime(249))
    expect(props.onComplete).not.toHaveBeenCalled()
    act(() => vi.advanceTimersByTime(1))
    expect(props.onComplete).toHaveBeenCalledTimes(1)
  })

  it('alvo da saída falhando cai no fade sem inventar constantes', async () => {
    target.measure.mockReturnValue(null)
    await start({ phase: 'exiting', captureDataUrl: CAPTURE_DATA_URL })

    expect(target.render).not.toHaveBeenCalled()
    expect(webgl.create).not.toHaveBeenCalled()
    expect(quality()).toBe('fade')
    expect(captureImage()).not.toBeNull()
  })

  it('captura que não decodifica na saída cai no fade', async () => {
    FakeImage.failNext = true
    await start({ phase: 'exiting', captureDataUrl: CAPTURE_DATA_URL })

    expect(webgl.create).not.toHaveBeenCalled()
    expect(quality()).toBe('fade')
  })

  it('reduced na saída usa fade de 150 ms e som de saída', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    reducedMotion.value = true
    const props = render({ phase: 'exiting', captureDataUrl: CAPTURE_DATA_URL })

    expect(quality()).toBe('fade')
    expect(webgl.available).not.toHaveBeenCalled()
    act(() => vi.advanceTimersByTime(149))
    expect(props.onComplete).not.toHaveBeenCalled()
    act(() => vi.advanceTimersByTime(1))
    expect(props.onComplete).toHaveBeenCalledTimes(1)
    expect(transitionSfx.play).toHaveBeenCalledWith({
      direction: 'exit',
      reduced: true,
      totalMs: 150
    })
  })

  it('limpa rAF, texturas, imagens e canvas no unmount da saída', async () => {
    await start({ phase: 'exiting', captureDataUrl: CAPTURE_DATA_URL })
    const instance = webgl.records[0].transition
    const targetCanvas = target.render.mock.calls[0][1] as HTMLCanvasElement
    const image = FakeImage.instances.at(-1)
    const canvas = container.querySelector<HTMLCanvasElement>(
      '[data-testid="bp-transition-particles"]'
    )

    act(() => root.unmount())
    mounted = false

    expect(cancelRafMock).toHaveBeenCalled()
    expect(instance.dispose).toHaveBeenCalled()
    expect(image?.src).toBe('')
    expect(targetCanvas.width).toBe(0)
    expect(targetCanvas.height).toBe(0)
    expect(canvas?.width).toBe(0)
    expect(canvas?.height).toBe(0)
    expect(transitionSfx.stop).toHaveBeenCalled()
  })
})

describe('BigPictureTransition — áudio', () => {
  it('inicia o áudio da entrada com a duração do modelo v3', () => {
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

  it('inicia o áudio da saída com a direção exit em 1100 ms', () => {
    render({ phase: 'exiting', captureDataUrl: CAPTURE_DATA_URL })

    expect(transitionSfx.play).toHaveBeenCalledWith({
      direction: 'exit',
      reduced: false,
      totalMs: 1100
    })
  })

  it('para o áudio no unmount', () => {
    render({ captureDataUrl: CAPTURE_DATA_URL })

    act(() => root.unmount())
    mounted = false

    expect(transitionSfx.stop).toHaveBeenCalled()
  })
})
