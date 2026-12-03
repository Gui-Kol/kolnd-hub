// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HTMLAttributes, ReactNode } from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { BigPicture } from './BigPicture'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const reducedMotion = vi.hoisted(() => ({ value: false }))

const library = vi.hoisted(() => ({
  games: [
    {
      id: 'a',
      name: 'Hades',
      exePath: 'C:\\jogos\\a.exe',
      iconPath: null,
      origin: 'custom',
      addedAt: '2026-01-01T00:00:00.000Z'
    },
    {
      id: 'b',
      name: 'Celeste',
      exePath: 'C:\\jogos\\b.exe',
      iconPath: null,
      origin: 'custom',
      addedAt: '2026-01-01T00:00:00.000Z'
    }
  ],
  ensureIcons: vi.fn(),
  ensureCovers: vi.fn(),
  reload: vi.fn(async () => undefined)
}))

// O framer-motion real anima via rAF; o teste controla o tempo e só precisa da
// árvore. O reduce vem do mock de lib/motion abaixo.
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

vi.mock('../../hooks/useBigPictureLibrary', () => ({
  useBigPictureLibrary: () => ({
    games: library.games,
    icons: {},
    covers: {},
    runningIds: new Set<string>(),
    loading: false,
    error: null,
    reload: library.reload,
    ensureIcons: library.ensureIcons,
    ensureCovers: library.ensureCovers
  })
}))

const launchGame = vi.fn(
  async (): Promise<{
    ok: boolean
    error?: string
    focused?: boolean
    alreadyRunning?: boolean
  }> => ({
    ok: true
  })
)

let container: HTMLDivElement
let root: Root

function render(overrides: Partial<Parameters<typeof BigPicture>[0]> = {}): void {
  act(() => {
    root.render(
      <BigPicture
        phase="active"
        onEntered={vi.fn()}
        onExited={vi.fn()}
        onRequestExit={vi.fn()}
        onOpenSettings={vi.fn()}
        {...overrides}
      />
    )
  })
}

function press(key: string): void {
  act(() => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }))
  })
}

/** Dispara a tecla no elemento focado (o carrossel escuta no próprio listbox). */
function pressOn(element: Element, key: string): void {
  act(() => {
    element.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
  })
}

beforeEach(() => {
  reducedMotion.value = false
  library.ensureIcons.mockClear()
  library.ensureCovers.mockClear()
  launchGame.mockClear()
  ;(window as unknown as { api: Record<string, unknown> }).api = { launchGame }
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  delete (window as unknown as { api?: unknown }).api
  vi.useRealTimers()
  reducedMotion.value = false
})

describe('BigPicture', () => {
  it('renderiza o carrossel e pede o prefetch do foco', () => {
    render()

    expect(container.querySelector('[data-testid="big-picture"]')).not.toBeNull()
    expect(container.querySelector('[role="listbox"]')).not.toBeNull()
    expect(container.textContent).toContain('Hades')
    expect(container.textContent).toContain('Jogar')
    expect(container.textContent).toContain('R3')
    expect(library.ensureIcons).toHaveBeenCalled()
    expect(library.ensureCovers).toHaveBeenCalled()
  })

  it('M abre as opções e Esc fecha o overlay antes de sair, devolvendo o foco', () => {
    const onRequestExit = vi.fn()
    render({ onRequestExit })

    press('m')
    expect(container.querySelector('[data-testid="big-picture-options"]')).not.toBeNull()

    press('Escape')
    expect(container.querySelector('[data-testid="big-picture-options"]')).toBeNull()
    expect(onRequestExit).not.toHaveBeenCalled()
    expect(container.contains(document.activeElement)).toBe(true)
    expect(document.activeElement?.getAttribute('role')).toBe('listbox')
  })

  it('B fecha as opções primeiro; o segundo B pede a saída', () => {
    const onRequestExit = vi.fn()
    render({ onRequestExit })

    press('m')
    expect(container.querySelector('[data-testid="big-picture-options"]')).not.toBeNull()

    press('b')
    expect(container.querySelector('[data-testid="big-picture-options"]')).toBeNull()
    expect(onRequestExit).not.toHaveBeenCalled()

    press('b')
    expect(onRequestExit).toHaveBeenCalledTimes(1)
  })

  it('H alterna o HUD e confirma com toast', async () => {
    const hudToggle = vi.fn(async () => ({ config: { visible: true }, registered: true }))
    ;(window as unknown as { api: Record<string, unknown> }).api = { launchGame, hudToggle }
    render()

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'h', bubbles: true }))
    })

    expect(hudToggle).toHaveBeenCalledTimes(1)
    expect(container.textContent).toContain('Sobreposição ativada')
  })

  it('Escape chama onRequestExit', () => {
    const onRequestExit = vi.fn()
    render({ onRequestExit })

    press('Escape')

    expect(onRequestExit).toHaveBeenCalledTimes(1)
  })

  it('B também pede para sair', () => {
    const onRequestExit = vi.fn()
    render({ onRequestExit })

    press('b')

    expect(onRequestExit).toHaveBeenCalledTimes(1)
  })

  it('onEntered dispara ao fim da transição de entrada', () => {
    vi.useFakeTimers()
    const onEntered = vi.fn()
    render({ phase: 'entering', onEntered })

    expect(onEntered).not.toHaveBeenCalled()
    act(() => vi.advanceTimersByTime(1100))
    expect(onEntered).toHaveBeenCalledTimes(1)
  })

  it('qualquer tecla pula a entrada sem esperar a animação', () => {
    const onEntered = vi.fn()
    render({ phase: 'entering', onEntered })

    press('x')

    expect(onEntered).toHaveBeenCalledTimes(1)
  })

  it('Enter durante a entrada só pula a transição e não lança o jogo', () => {
    const onEntered = vi.fn()
    render({ phase: 'entering', onEntered })
    const listbox = container.querySelector<HTMLElement>('[role="listbox"]')

    expect(listbox).not.toBeNull()
    pressOn(listbox as HTMLElement, 'Enter')

    expect(onEntered).toHaveBeenCalledTimes(1)
    expect(launchGame).not.toHaveBeenCalled()
  })

  it('seta durante a entrada não move o carrossel', () => {
    const onEntered = vi.fn()
    render({ phase: 'entering', onEntered })
    const listbox = container.querySelector<HTMLElement>('[role="listbox"]') as HTMLElement
    const before = listbox.getAttribute('aria-activedescendant')

    pressOn(listbox, 'ArrowRight')

    expect(onEntered).toHaveBeenCalledTimes(1)
    expect(listbox.getAttribute('aria-activedescendant')).toBe(before)
    expect(launchGame).not.toHaveBeenCalled()
  })

  it('onExited dispara ao fim da transição de saída', () => {
    vi.useFakeTimers()
    const onExited = vi.fn()
    render({ phase: 'exiting', onExited })

    act(() => vi.advanceTimersByTime(500))
    expect(onExited).toHaveBeenCalledTimes(1)
  })

  it('com reduce a entrada termina no fade curto de 150 ms', () => {
    vi.useFakeTimers()
    reducedMotion.value = true
    const onEntered = vi.fn()
    render({ phase: 'entering', onEntered })

    act(() => vi.advanceTimersByTime(149))
    expect(onEntered).not.toHaveBeenCalled()
    act(() => vi.advanceTimersByTime(1))
    expect(onEntered).toHaveBeenCalledTimes(1)
  })

  it('erro ao lançar vira toast local e o modo continua aberto', async () => {
    launchGame.mockResolvedValueOnce({ ok: false, error: 'exe sumiu' })
    render()

    const listbox = container.querySelector<HTMLElement>('[role="listbox"]')
    await act(async () => {
      listbox?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })

    expect(container.textContent).toContain('Não foi possível iniciar Hades')
    expect(container.querySelector('[data-testid="big-picture"]')).not.toBeNull()
  })
})
