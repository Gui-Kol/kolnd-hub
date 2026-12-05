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
  // Arte configurável: os testes de arrasto precisam de <img> reais na árvore.
  icons: {} as Record<string, string | null>,
  covers: {} as Record<string, string | null>,
  banners: {} as Record<string, string | null>,
  ensureIcons: vi.fn(),
  ensureCovers: vi.fn(),
  ensureBanners: vi.fn(),
  refreshCover: vi.fn(),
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
    icons: library.icons,
    covers: library.covers,
    banners: library.banners,
    runningIds: new Set<string>(),
    loading: false,
    error: null,
    reload: library.reload,
    ensureIcons: library.ensureIcons,
    ensureCovers: library.ensureCovers,
    ensureBanners: library.ensureBanners,
    refreshCover: library.refreshCover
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

/** Clica num item do menu de opções pelo texto do rótulo. */
function clickOption(label: string): void {
  const button = Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find((item) =>
    item.textContent?.includes(label)
  )
  if (!button) throw new Error(`Item "${label}" não encontrado`)
  act(() => {
    button.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  })
}

/** Id do item que está com o foco do menu de opções. */
function activeOptionId(): string | null {
  const active = container.querySelector<HTMLElement>('[data-option-id]:focus')
  return active?.getAttribute('data-option-id') ?? null
}

beforeEach(() => {
  reducedMotion.value = false
  library.ensureIcons.mockClear()
  library.ensureCovers.mockClear()
  library.ensureBanners.mockClear()
  library.refreshCover.mockClear()
  library.icons = {}
  library.covers = {}
  library.banners = {}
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
    expect(library.ensureBanners).toHaveBeenCalled()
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

  it('Escape abre o menu de opções e não pede a saída', () => {
    const onRequestExit = vi.fn()
    render({ onRequestExit })

    press('Escape')

    expect(onRequestExit).not.toHaveBeenCalled()
    expect(container.querySelector('[data-testid="big-picture-options"]')).not.toBeNull()
  })

  it('Esc com o menu aberto fecha; o segundo Esc abre de novo', () => {
    const onRequestExit = vi.fn()
    render({ onRequestExit })

    press('Escape')
    expect(container.querySelector('[data-testid="big-picture-options"]')).not.toBeNull()

    press('Escape')
    expect(container.querySelector('[data-testid="big-picture-options"]')).toBeNull()
    expect(onRequestExit).not.toHaveBeenCalled()

    press('Escape')
    expect(container.querySelector('[data-testid="big-picture-options"]')).not.toBeNull()
  })

  it('Configurações do menu abre o submenu interno sem sair do modo', () => {
    const onRequestExit = vi.fn()
    render({ onRequestExit })
    press('Escape')

    clickOption('Configurações do Big Picture')

    expect(container.querySelector('[data-testid="big-picture-options"]')).not.toBeNull()
    expect(container.textContent).toContain('Botão do HUD')
    expect(container.querySelector('[data-testid="big-picture"]')).not.toBeNull()
    expect(onRequestExit).not.toHaveBeenCalled()

    // Esc no submenu volta ao menu; o modo continua aberto.
    pressOn(document.activeElement as Element, 'Escape')
    expect(container.textContent).toContain('Continuar')
    expect(onRequestExit).not.toHaveBeenCalled()
  })

  it('botão Configurações do canto abre o submenu direto, sem sair do modo', () => {
    const onRequestExit = vi.fn()
    render({ onRequestExit })

    clickOption('Configurações')

    expect(container.querySelector('[data-testid="big-picture-options"]')).not.toBeNull()
    expect(container.textContent).toContain('Botão do HUD')
    expect(onRequestExit).not.toHaveBeenCalled()
  })

  it('Esc durante a entrada só pula a transição (não abre menu, não sai)', () => {
    const onEntered = vi.fn()
    const onRequestExit = vi.fn()
    render({ phase: 'entering', onEntered, onRequestExit })

    press('Escape')

    expect(onEntered).toHaveBeenCalledTimes(1)
    expect(onRequestExit).not.toHaveBeenCalled()
    expect(container.querySelector('[data-testid="big-picture-options"]')).toBeNull()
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
    act(() => vi.advanceTimersByTime(1180))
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

  it('cancela o dragstart no overlay (nada de fantasma de arrasto)', () => {
    render()
    const overlay = container.querySelector<HTMLElement>('[data-testid="big-picture"]')
    expect(overlay).not.toBeNull()

    const event = new Event('dragstart', { bubbles: true, cancelable: true })
    act(() => {
      overlay?.dispatchEvent(event)
    })

    expect(event.defaultPrevented).toBe(true)
  })

  it('toda <img> do overlay tem draggable="false" e o overlay nega seleção', () => {
    library.icons = { a: 'data:image/png;base64,a', b: 'data:image/png;base64,b' }
    library.covers = { a: 'data:image/png;base64,capa' }
    render()

    const images = Array.from(container.querySelectorAll('img'))
    expect(images.length).toBeGreaterThan(0)
    for (const image of images) {
      expect(image.getAttribute('draggable')).toBe('false')
    }

    const overlay = container.querySelector<HTMLElement>('[data-testid="big-picture"]')
    expect(overlay?.className).toContain('select-none')
  })

  it('a caixa do ícone da transição acompanha o foco (264 px)', () => {
    library.icons = { a: 'data:image/png;base64,a' }
    render({ phase: 'entering' })

    const focus = container.querySelector<HTMLElement>('[data-testid="bp-transition-focus"]')
    expect(focus).not.toBeNull()
    expect(focus?.style.width).toBe('264px')
    expect(focus?.style.height).toBe('264px')
    expect(focus?.style.marginLeft).toBe('-132px')
    expect(focus?.style.marginTop).toBe('-132px')
  })

  it('Definir banner usa o pipeline de capa e atualiza o fundo na hora', async () => {
    const pickGameCover = vi.fn(async () => ({
      success: true,
      dataUrl: 'data:image/png;base64,nova'
    }))
    const setGameCover = vi.fn(async () => ({
      success: true,
      coverPath: 'C:\\capas\\a.png'
    }))
    const updateGame = vi.fn(async () => ({ success: true }))
    ;(window as unknown as { api: Record<string, unknown> }).api = {
      launchGame,
      pickGameCover,
      setGameCover,
      updateGame
    }
    render()
    press('m')

    await act(async () => {
      clickOption('Definir banner…')
    })

    expect(pickGameCover).toHaveBeenCalledTimes(1)
    expect(setGameCover).toHaveBeenCalledWith('a', 'data:image/png;base64,nova')
    expect(updateGame).toHaveBeenCalledWith('a', { coverPath: 'C:\\capas\\a.png' })
    expect(library.refreshCover).toHaveBeenCalledWith('a')
    expect(container.textContent).toContain('Banner de Hades atualizado')
    // O menu continua aberto para o usuário ver o novo item "Remover capa/banner".
    expect(container.querySelector('[data-testid="big-picture-options"]')).not.toBeNull()
  })

  it('cancelar o seletor de imagem não muda nada', async () => {
    const pickGameCover = vi.fn(async () => ({ success: false, canceled: true }))
    const setGameCover = vi.fn()
    const updateGame = vi.fn()
    ;(window as unknown as { api: Record<string, unknown> }).api = {
      launchGame,
      pickGameCover,
      setGameCover,
      updateGame
    }
    render()
    press('m')

    await act(async () => {
      clickOption('Definir banner…')
    })

    expect(pickGameCover).toHaveBeenCalledTimes(1)
    expect(setGameCover).not.toHaveBeenCalled()
    expect(updateGame).not.toHaveBeenCalled()
    expect(library.refreshCover).not.toHaveBeenCalled()
  })

  it('falha ao salvar o banner vira toast de erro e o menu continua aberto', async () => {
    const pickGameCover = vi.fn(async () => ({
      success: true,
      dataUrl: 'data:image/png;base64,nova'
    }))
    const setGameCover = vi.fn(async () => ({ success: false, error: 'disco cheio' }))
    const updateGame = vi.fn()
    ;(window as unknown as { api: Record<string, unknown> }).api = {
      launchGame,
      pickGameCover,
      setGameCover,
      updateGame
    }
    render()
    press('m')

    await act(async () => {
      clickOption('Definir banner…')
    })

    expect(updateGame).not.toHaveBeenCalled()
    expect(library.refreshCover).not.toHaveBeenCalled()
    expect(container.textContent).toContain('disco cheio')
    expect(container.querySelector('[data-testid="big-picture-options"]')).not.toBeNull()
  })

  it('Remover capa/banner só aparece com capa, confirma e limpa o coverPath', async () => {
    const pickGameCover = vi.fn(async () => ({
      success: true,
      dataUrl: 'data:image/png;base64,nova'
    }))
    const setGameCover = vi.fn(async () => ({
      success: true,
      coverPath: 'C:\\capas\\a.png'
    }))
    const updateGame = vi.fn(async () => ({ success: true }))
    ;(window as unknown as { api: Record<string, unknown> }).api = {
      launchGame,
      pickGameCover,
      setGameCover,
      updateGame
    }
    render()
    press('m')

    expect(container.textContent).not.toContain('Remover capa/banner')

    await act(async () => {
      clickOption('Definir banner…')
    })
    expect(container.textContent).toContain('Remover capa/banner')
    expect(container.textContent).toContain('Remove também a capa da Biblioteca')

    library.refreshCover.mockClear()
    await act(async () => {
      clickOption('Remover capa/banner')
    })

    // Aviso de alcance + confirmação: nada é apagado antes do "Sim".
    expect(container.textContent).toContain('A capa da Biblioteca deste jogo também será apagada')
    expect(updateGame).not.toHaveBeenCalledWith('a', { coverPath: null })

    await act(async () => {
      clickOption('Sim, remover capa/banner')
    })

    expect(updateGame).toHaveBeenLastCalledWith('a', { coverPath: null })
    expect(library.refreshCover).toHaveBeenCalledWith('a')
    expect(container.textContent).toContain('Banner de Hades removido')
  })

  it('setas e A/D movem o item ativo do menu; com o menu fechado não fazem nada', () => {
    render()

    // Menu fechado: A/D não navegam o carrossel nem abrem nada.
    press('a')
    press('d')
    expect(container.querySelector('[data-testid="big-picture-options"]')).toBeNull()

    press('Escape')
    expect(activeOptionId()).toBe('continue')

    // As teclas do menu chegam pelo painel (listener no próprio painel).
    pressOn(document.activeElement as Element, 'd')
    expect(activeOptionId()).toBe('hud')
    pressOn(document.activeElement as Element, 'D')
    expect(activeOptionId()).toBe('settings')
    pressOn(document.activeElement as Element, 'a')
    expect(activeOptionId()).toBe('hud')
    pressOn(document.activeElement as Element, 'ArrowDown')
    expect(activeOptionId()).toBe('settings')
    pressOn(document.activeElement as Element, 'ArrowRight')
    expect(activeOptionId()).toBe('define-banner')
    pressOn(document.activeElement as Element, 'ArrowLeft')
    expect(activeOptionId()).toBe('settings')
    pressOn(document.activeElement as Element, 'ArrowUp')
    expect(activeOptionId()).toBe('hud')
  })

  it('Desligar o PC só chama o IPC depois de confirmar; cancelar não chama', async () => {
    const shutdownPcNow = vi.fn(async () => ({
      ok: true,
      status: { active: false, shutdownAt: null, secondsRemaining: null }
    }))
    ;(window as unknown as { api: Record<string, unknown> }).api = { launchGame, shutdownPcNow }
    render()
    press('Escape')

    await act(async () => {
      clickOption('Desligar o PC')
    })
    // Confirmação na própria UI do menu — nada de IPC ainda.
    expect(shutdownPcNow).not.toHaveBeenCalled()
    expect(container.textContent).toContain('Desligar o PC agora?')

    // Esc cancela a confirmação e devolve a lista, sem chamar o IPC.
    press('Escape')
    expect(container.textContent).not.toContain('Desligar o PC agora?')
    expect(shutdownPcNow).not.toHaveBeenCalled()

    await act(async () => {
      clickOption('Desligar o PC')
    })
    await act(async () => {
      clickOption('Sim, desligar o PC')
    })

    expect(shutdownPcNow).toHaveBeenCalledTimes(1)
    expect(container.querySelector('[data-testid="big-picture-options"]')).toBeNull()
    expect(container.textContent).toContain('Desligando o PC…')
  })

  it('erro do desligamento vira toast e o menu continua aberto', async () => {
    const shutdownPcNow = vi.fn(async () => ({
      ok: false,
      error: 'Uma desinstalação está em andamento — aguarde o término.',
      status: { active: false, shutdownAt: null, secondsRemaining: null }
    }))
    ;(window as unknown as { api: Record<string, unknown> }).api = { launchGame, shutdownPcNow }
    render()
    press('Escape')

    await act(async () => {
      clickOption('Desligar o PC')
    })
    await act(async () => {
      clickOption('Sim, desligar o PC')
    })

    expect(shutdownPcNow).toHaveBeenCalledTimes(1)
    expect(container.textContent).toContain('Uma desinstalação está em andamento')
    expect(container.querySelector('[data-testid="big-picture-options"]')).not.toBeNull()
  })

  it('Fechar o Kolnd Hub só chama o IPC depois de confirmar', async () => {
    const shutdownHub = vi.fn(async () => ({ success: false, error: 'desinstalação em curso' }))
    ;(window as unknown as { api: Record<string, unknown> }).api = { launchGame, shutdownHub }
    render()
    press('Escape')

    await act(async () => {
      clickOption('Fechar o Kolnd Hub')
    })
    expect(shutdownHub).not.toHaveBeenCalled()
    expect(container.textContent).toContain('Fechar o Kolnd Hub?')

    // B cancela a confirmação (um nível), sem fechar o menu.
    press('b')
    expect(container.textContent).not.toContain('Fechar o Kolnd Hub?')
    expect(container.querySelector('[data-testid="big-picture-options"]')).not.toBeNull()
    expect(shutdownHub).not.toHaveBeenCalled()

    await act(async () => {
      clickOption('Fechar o Kolnd Hub')
    })
    await act(async () => {
      clickOption('Sim, fechar o Kolnd Hub')
    })

    expect(shutdownHub).toHaveBeenCalledTimes(1)
    expect(container.textContent).toContain('desinstalação em curso')
  })
})
