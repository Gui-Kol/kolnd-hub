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
      // O `animate` vira atributo de dados: o teste de layout precisa ler a
      // escala/deslocamento REAIS que o carrossel pede ao framer-motion (o mock
      // não aplica transform, então o valor não chega ao DOM de outro jeito).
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

/** Wrapper animado de um item (o `motion.div` que recebe x/y/escala). */
function slotOf(option: HTMLElement): HTMLElement {
  return option.parentElement as HTMLElement
}

function animateOf(option: HTMLElement): { x: number; y: number; scale: number; opacity: number } {
  return JSON.parse(slotOf(option).getAttribute('data-animate') ?? '{}') as {
    x: number
    y: number
    scale: number
    opacity: number
  }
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

  it('cancela o dragstart na raiz e na faixa (nada de fantasma de arrasto)', () => {
    render(props({ icons: { a: 'data:image/png;base64,a' } }))

    const rootEvent = new Event('dragstart', { bubbles: true, cancelable: true })
    act(() => {
      container.firstElementChild?.dispatchEvent(rootEvent)
    })
    expect(rootEvent.defaultPrevented).toBe(true)

    const stripEvent = new Event('dragstart', { bubbles: true, cancelable: true })
    act(() => {
      listbox()?.dispatchEvent(stripEvent)
    })
    expect(stripEvent.defaultPrevented).toBe(true)
  })

  it('toda <img> do carrossel tem draggable="false"', () => {
    render(
      props({
        icons: { a: 'data:image/png;base64,a', b: 'data:image/png;base64,b' },
        covers: { a: 'data:image/png;base64,capa' }
      })
    )

    const images = Array.from(container.querySelectorAll('img'))
    expect(images.length).toBeGreaterThan(0)
    for (const image of images) {
      expect(image.getAttribute('draggable')).toBe('false')
    }
  })

  it('ícone em foco tem 264 px e a faixa 330 px', () => {
    render(props({ index: 1 }))

    const focusedSlot = slotOf(options()[1])
    expect(focusedSlot.style.width).toBe('264px')
    expect(focusedSlot.style.height).toBe('264px')
    expect(focusedSlot.style.marginLeft).toBe('-132px')
    expect(focusedSlot.style.marginTop).toBe('-132px')
    expect(listbox()?.className).toContain('h-[330px]')
  })

  it('vizinhos ficam em 62,5% / 50% e não sobrepõem o foco nem são cortados', () => {
    render(props({ index: 1 }))

    const left = animateOf(options()[0])
    const right = animateOf(options()[2])
    expect(left.scale).toBe(0.625)
    expect(right.scale).toBe(0.625)
    expect(left.x).toBe(-356)
    expect(right.x).toBe(356)

    // Geometria: distância entre centros 356 px, foco 264 px, vizinho 165 px.
    const focusHalf = 264 / 2
    const neighborHalf = (264 * 0.625) / 2
    expect(356 - focusHalf - neighborHalf).toBeGreaterThan(0)
    // Altura: vizinho (165 px) deslocado 18 px cabe nos 330 px da faixa.
    expect(330 / 2 + 18 + neighborHalf).toBeLessThan(330)
  })

  it('skeletons de carregamento acompanham o foco (264) e os vizinhos (165)', () => {
    render(props({ loading: true }))

    const skeletons = Array.from(container.querySelectorAll<HTMLElement>('.skeleton-shimmer'))
    expect(skeletons).toHaveLength(5)
    expect(skeletons[2].className).toContain('h-[264px]')
    expect(skeletons[2].className).toContain('w-[264px]')
    expect(skeletons[0].className).toContain('h-[165px]')
    expect(skeletons[0].className).toContain('w-[165px]')
  })

  it('com capa o fundo usa blur leve e opacidade maior (sem blur-2xl)', () => {
    render(
      props({
        icons: { a: 'data:image/png;base64,icone' },
        covers: { a: 'data:image/png;base64,capa' }
      })
    )

    const background = container.querySelector<HTMLElement>(
      '[data-testid="big-picture-background"]'
    )
    expect(background?.getAttribute('src')).toBe('data:image/png;base64,capa')
    expect(background?.className).toContain('blur-[2px]')
    expect(background?.className).toContain('opacity-85')
    expect(background?.className).toContain('scale-[1.02]')
    expect(background?.className).not.toContain('blur-2xl')
  })

  it('sem capa o fundo mantém exatamente o blur forte do ícone', () => {
    render(props({ icons: { a: 'data:image/png;base64,icone' } }))

    const background = container.querySelector<HTMLElement>(
      '[data-testid="big-picture-background"]'
    )
    expect(background?.getAttribute('src')).toBe('data:image/png;base64,icone')
    expect(background?.className).toBe(
      'h-full w-full scale-[1.15] object-cover opacity-35 blur-[34px]'
    )
  })

  it('sem arte nenhuma o fundo vira o gradiente (nenhuma imagem)', () => {
    render(props())

    expect(container.querySelector('[data-testid="big-picture-background"]')).toBeNull()
  })

  it('o banner entra depois da capa e antes do ícone', () => {
    render(
      props({
        icons: { a: 'data:image/png;base64,icone' },
        covers: { a: 'data:image/png;base64,capa' },
        banners: { a: 'data:image/jpeg;base64,banner' }
      })
    )
    expect(
      container
        .querySelector<HTMLElement>('[data-testid="big-picture-background"]')
        ?.getAttribute('src')
    ).toBe('data:image/png;base64,capa')

    render(
      props({
        icons: { a: 'data:image/png;base64,icone' },
        covers: {},
        banners: { a: 'data:image/jpeg;base64,banner' }
      })
    )
    const background = container.querySelector<HTMLElement>(
      '[data-testid="big-picture-background"]'
    )
    expect(background?.getAttribute('src')).toBe('data:image/jpeg;base64,banner')
    expect(background?.className).toContain('blur-[2px]')
    expect(background?.className).toContain('opacity-85')
    expect(background?.className).toContain('scale-[1.02]')
    expect(background?.className).not.toContain('blur-2xl')
  })
})
