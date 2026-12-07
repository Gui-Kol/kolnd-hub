// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HTMLAttributes, ReactNode } from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { BigPictureTransition } from './BigPictureTransition'
import type { BigPictureTransitionProps } from './BigPictureTransition'
import { PARTICLE_TOTAL_MS } from '../../lib/bigPictureParticles'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const CAPTURE_DATA_URL = 'data:image/png;base64,Y2FwdHVyYQ=='
const reducedMotion = vi.hoisted(() => ({ value: false }))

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

function render(overrides: Partial<BigPictureTransitionProps> = {}): BigPictureTransitionProps {
  const props: BigPictureTransitionProps = {
    phase: 'entering',
    onComplete: vi.fn(),
    icon: 'data:image/png;base64,foco',
    gameName: 'Hades',
    neighborIcons: ['data:image/png;base64,esquerda', 'data:image/png;base64,direita'],
    ...overrides
  }
  act(() => {
    root.render(<BigPictureTransition {...props} />)
  })
  return props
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
  // jsdom não implementa canvas 2D: o caminho de partículas só precisa montar o
  // canvas e deixar o timer independente concluir (o desenho puro é testado no
  // modelo `bigPictureParticles`).
  originalGetContext = HTMLCanvasElement.prototype.getContext
  HTMLCanvasElement.prototype.getContext = vi.fn(() => null) as never
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  HTMLCanvasElement.prototype.getContext = originalGetContext
  vi.useRealTimers()
  reducedMotion.value = false
})

describe('BigPictureTransition', () => {
  it('sem captura, renderiza o fallback cinematográfico com os testids estáveis', () => {
    render()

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
    expect(container.querySelector('[data-testid="bp-transition-bar-top"]')).toBeNull()
    expect(container.querySelector('[data-testid="bp-transition-ring-0"]')).toBeNull()
  })

  it('a entrada com partículas completa em ~1300 ms', () => {
    vi.useFakeTimers()
    const props = render({ phase: 'entering', captureDataUrl: CAPTURE_DATA_URL })

    act(() => vi.advanceTimersByTime(PARTICLE_TOTAL_MS - 1))
    expect(props.onComplete).not.toHaveBeenCalled()
    act(() => vi.advanceTimersByTime(1))
    expect(props.onComplete).toHaveBeenCalledTimes(1)
  })

  it('captura inválida mantém o fallback cinematográfico', () => {
    // JPEG/PNG são válidos no contrato da captura; webp fica fora da whitelist.
    render({ captureDataUrl: 'data:image/webp;base64,YWJj' })

    expect(container.querySelector('[data-testid="bp-transition-particles"]')).toBeNull()
    expect(container.querySelector('[data-testid="bp-transition-bar-top"]')).not.toBeNull()
  })

  it('reduce com captura continua no fade de 150 ms, sem canvas', () => {
    vi.useFakeTimers()
    reducedMotion.value = true
    const props = render({ phase: 'entering', captureDataUrl: CAPTURE_DATA_URL })

    expect(container.querySelector('[data-testid="bp-transition-particles"]')).toBeNull()
    act(() => vi.advanceTimersByTime(149))
    expect(props.onComplete).not.toHaveBeenCalled()
    act(() => vi.advanceTimersByTime(1))
    expect(props.onComplete).toHaveBeenCalledTimes(1)
  })

  it('o fallback sem captura completa em 1180 ms', () => {
    vi.useFakeTimers()
    const props = render({ phase: 'entering' })

    act(() => vi.advanceTimersByTime(1179))
    expect(props.onComplete).not.toHaveBeenCalled()
    act(() => vi.advanceTimersByTime(1))
    expect(props.onComplete).toHaveBeenCalledTimes(1)
  })

  it('com reduce termina no fade curto de 150 ms', () => {
    vi.useFakeTimers()
    reducedMotion.value = true
    const props = render({ phase: 'entering' })

    act(() => vi.advanceTimersByTime(149))
    expect(props.onComplete).not.toHaveBeenCalled()
    act(() => vi.advanceTimersByTime(1))
    expect(props.onComplete).toHaveBeenCalledTimes(1)
  })

  it('a saída mantém a duração de 500 ms', () => {
    vi.useFakeTimers()
    const props = render({ phase: 'exiting' })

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
})
