// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HTMLAttributes, ReactNode } from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { BigPictureCarousel } from './BigPictureCarousel'
import type { BigPictureCarouselProps } from './BigPictureCarousel'
import type { Game } from '../../types'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const reducedMotion = vi.hoisted(() => ({ value: false }))

// O framer-motion real anima via rAF; em jsdom os testes clicam/teclam antes de
// qualquer frame. O mock mantém só a árvore (mesmo padrão de App.test.tsx) e
// deixa o teste de reduce controlar o hook.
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

function game(id: string, name: string): Game {
  return {
    id,
    name,
    exePath: `C:\\jogos\\${id}.exe`,
    iconPath: null,
    origin: 'custom',
    addedAt: '2026-01-01T00:00:00.000Z'
  }
}

const GAMES = [game('a', 'Hades'), game('b', 'Celeste'), game('c', 'Portal 2')]

let container: HTMLDivElement
let root: Root

function props(overrides: Partial<BigPictureCarouselProps> = {}): BigPictureCarouselProps {
  return {
    games: GAMES,
    icons: {},
    covers: {},
    runningIds: new Set<string>(),
    index: 0,
    onIndexChange: vi.fn(),
    onLaunch: vi.fn(),
    loading: false,
    error: null,
    onRetry: vi.fn(),
    ...overrides
  }
}

function render(current: BigPictureCarouselProps): void {
  act(() => {
    root.render(<BigPictureCarousel {...current} />)
  })
}

function listbox(): HTMLElement | null {
  return container.querySelector<HTMLElement>('[role="listbox"]')
}

function options(): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>('[role="option"]'))
}

function press(key: string): void {
  act(() => {
    listbox()?.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }))
  })
}

function click(element: Element | null): void {
  act(() => {
    element?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  })
}

beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  reducedMotion.value = false
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  reducedMotion.value = false
})

describe('BigPictureCarousel', () => {
  it('renderiza os três jogos com o primeiro em foco', () => {
    render(props())
    expect(options()).toHaveLength(3)
    expect(listbox()?.getAttribute('aria-activedescendant')).toBe('big-picture-option-0')
    expect(container.textContent).toContain('Hades')
    expect(container.textContent).toContain('A Jogar')
  })

  it('mostra o selo Em execução do jogo em foco', () => {
    render(props({ runningIds: new Set(['a']) }))
    expect(container.textContent).toContain('Em execução')
  })

  it('ArrowRight chama onIndexChange (sem wrap no fim)', () => {
    const onIndexChange = vi.fn()
    render(props({ onIndexChange }))
    press('ArrowRight')
    expect(onIndexChange).toHaveBeenLastCalledWith(1)

    render(props({ index: 2, onIndexChange }))
    press('ArrowRight')
    expect(onIndexChange).toHaveBeenLastCalledWith(1)
    expect(onIndexChange).toHaveBeenCalledTimes(1)
  })

  it('Home e End vão para as pontas', () => {
    const onIndexChange = vi.fn()
    render(props({ index: 1, onIndexChange }))
    press('End')
    expect(onIndexChange).toHaveBeenLastCalledWith(2)
    press('Home')
    expect(onIndexChange).toHaveBeenLastCalledWith(0)
  })

  it('Enter lança o jogo em foco', () => {
    const onLaunch = vi.fn()
    render(props({ index: 1, onLaunch }))
    press('Enter')
    expect(onLaunch).toHaveBeenCalledTimes(1)
    expect(onLaunch).toHaveBeenCalledWith(GAMES[1])
  })

  it('clique no vizinho foca e clique no centro lança', () => {
    const onIndexChange = vi.fn()
    const onLaunch = vi.fn()
    render(props({ onIndexChange, onLaunch }))

    click(options()[1])
    expect(onIndexChange).toHaveBeenCalledWith(1)
    expect(onLaunch).not.toHaveBeenCalled()

    click(options()[0])
    expect(onLaunch).toHaveBeenCalledWith(GAMES[0])
  })

  it('estado vazio mostra o texto, a dica e o botão Sair', () => {
    const onRequestExit = vi.fn()
    render(props({ games: [], onRequestExit }))

    expect(container.textContent).toContain('Sua biblioteca está vazia')
    expect(container.textContent).toContain('Adicione jogos na Biblioteca')
    const exit = Array.from(container.querySelectorAll('button')).find(
      (button) => button.textContent === 'Sair'
    )
    expect(exit).toBeDefined()
    click(exit ?? null)
    expect(onRequestExit).toHaveBeenCalledTimes(1)
  })

  it('estado de carregamento mostra 5 skeletons', () => {
    render(props({ loading: true }))
    expect(container.querySelector('[aria-busy="true"]')).not.toBeNull()
    expect(container.querySelectorAll('.skeleton-shimmer')).toHaveLength(5)
  })

  it('estado de erro oferece Tentar de novo', () => {
    const onRetry = vi.fn()
    render(props({ error: 'Falha ao ler os jogos', onRetry }))
    expect(container.textContent).toContain('Falha ao ler os jogos')
    const retry = Array.from(container.querySelectorAll('button')).find(
      (button) => button.textContent === 'Tentar de novo'
    )
    expect(retry).toBeDefined()
    click(retry ?? null)
    expect(onRetry).toHaveBeenCalledTimes(1)
  })

  it('não quebra com prefere-reduced-motion', () => {
    reducedMotion.value = true
    render(props({ index: 1 }))
    expect(options()).toHaveLength(3)
    expect(container.textContent).toContain('Celeste')
  })
})
