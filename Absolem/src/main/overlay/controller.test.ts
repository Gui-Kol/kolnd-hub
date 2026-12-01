import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AbsolemConfig } from '../../shared/config'

interface ProbeBounds {
  x: number
  y: number
  width: number
  height: number
}

interface ProbeWindow {
  title: string
  processName: string
  pid: number
  bounds: ProbeBounds
  zoomed?: boolean
}

/**
 * Estado compartilhado dos mocks. `probe` permite segurar a leitura em
 * andamento para simular um PowerShell lento; `fullscreen` é o veredito de
 * `shouldHideForFullscreen` (a regra em si é testada em `foreground.test.ts`).
 */
const state = vi.hoisted(() => {
  const config: Record<string, unknown> = {}
  return {
    visible: false,
    foreground: null as ProbeWindow | null,
    probe: null as null | (() => Promise<ProbeWindow | null>),
    foregroundCalls: 0,
    fullscreen: false,
    config
  }
})

const overlayWindow = {
  isDestroyed: () => false,
  isVisible: () => state.visible,
  on: () => undefined,
  once: () => undefined,
  webContents: { send: () => undefined }
}

vi.mock('electron', () => ({
  screen: {
    getDisplayMatching: () => ({ bounds: { x: 0, y: 0, width: 1280, height: 720 } })
  }
}))

vi.mock('./overlayWindow', () => ({
  getOverlayWindow: () => overlayWindow,
  showOverlayWindow: () => {
    state.visible = true
    return overlayWindow
  },
  hideOverlayWindow: () => {
    state.visible = false
  },
  isOverlayVisible: () => state.visible,
  getOverlayLayout: () => ({
    position: 'bottom-left',
    offsetX: 0,
    offsetY: 0,
    width: 320,
    height: 360
  }),
  setOverlayLayout: (input: unknown) => input,
  reapplyOverlayBounds: () => undefined,
  moveOverlayWindowTo: (bounds: unknown) => bounds,
  destroyOverlayWindow: () => {
    state.visible = false
  }
}))

vi.mock('./shortcut', () => ({
  registerOverlayShortcut: (accelerator: string) => ({ registered: true, accelerator }),
  getShortcutStatus: () => ({ registered: true, accelerator: 'Control+Alt+A' })
}))

vi.mock('./displays', () => ({
  currentScreen: () => ({
    getCursorScreenPoint: () => ({ x: 0, y: 0 }),
    getDisplayNearestPoint: () => ({
      bounds: { x: 0, y: 0, width: 1280, height: 720 },
      workArea: { x: 0, y: 0, width: 1280, height: 672 },
      scaleFactor: 1
    }),
    getDisplayMatching: () => ({
      bounds: { x: 0, y: 0, width: 1280, height: 720 },
      workArea: { x: 0, y: 0, width: 1280, height: 672 },
      scaleFactor: 1
    }),
    getAllDisplays: () => [],
    getPrimaryDisplay: () => ({
      bounds: { x: 0, y: 0, width: 1280, height: 720 },
      workArea: { x: 0, y: 0, width: 1280, height: 672 },
      scaleFactor: 1
    }),
    on: () => undefined,
    removeListener: () => undefined
  }),
  watchDisplayChanges: () => () => undefined
}))

vi.mock('./foreground', () => ({
  getForegroundWindow: async () => {
    state.foregroundCalls += 1
    return state.probe ? await state.probe() : state.foreground
  },
  shouldHideForFullscreen: () => state.fullscreen
}))

vi.mock('../store', () => ({
  getStoreValue: () => state.config.overlay,
  setStoreValue: () => ({ success: true })
}))

vi.mock('../shutdown', () => ({
  registerShutdownHook: () => undefined
}))

vi.mock('../logger', () => ({
  logger: {
    debug: () => undefined,
    info: () => undefined,
    warn: () => undefined,
    error: () => undefined
  }
}))

vi.mock('../voice/overlayEvents', () => ({
  emitOverlayShown: () => undefined,
  emitOverlayHidden: () => undefined
}))

type ControllerModule = typeof import('./controller')

let controller: ControllerModule

function makeContext() {
  return {
    getMainWindow: () => null,
    getOverlayWindow: () => overlayWindow as never,
    getStoreSnapshot: () => state.config as unknown as AbsolemConfig,
    isQuitting: () => false
  }
}

function foregroundWindow(): ProbeWindow {
  return {
    title: 'Jogo',
    processName: 'game',
    pid: 999,
    bounds: { x: 0, y: 0, width: 1280, height: 720 }
  }
}

beforeEach(async () => {
  vi.resetModules()
  state.visible = false
  state.foreground = null
  state.probe = null
  state.foregroundCalls = 0
  state.fullscreen = false
  state.config = {
    overlay: {
      visible: false,
      position: 'bottom-left',
      offsetX: 0,
      offsetY: 0,
      width: 320,
      height: 360,
      shortcut: 'Control+Alt+A',
      hideOnFullscreen: true
    }
  }

  controller = await import('./controller')
  controller.resetOverlayControllerForTests()
})

afterEach(() => {
  try {
    controller.shutdownOverlay()
  } catch {
    // Timers já zerados ou módulo em estado parcial: nada a desfazer.
  }
  vi.useRealTimers()
})

describe('overlay / sonda de tela cheia', () => {
  it('usa 5 s como intervalo padrão', () => {
    expect(controller.FULLSCREEN_POLL_MS).toBe(5000)
  })

  it('sonda a cada 5 s enquanto o overlay está visível', async () => {
    vi.useFakeTimers()
    controller.initializeOverlay(makeContext(), { hideOnFullscreen: true })
    controller.showOverlay(false)
    expect(vi.getTimerCount()).toBe(1)

    await vi.advanceTimersByTimeAsync(controller.FULLSCREEN_POLL_MS - 1)
    expect(state.foregroundCalls).toBe(0)

    await vi.advanceTimersByTimeAsync(1)
    expect(state.foregroundCalls).toBe(1)

    await vi.advanceTimersByTimeAsync(controller.FULLSCREEN_POLL_MS)
    expect(state.foregroundCalls).toBe(2)
  })

  it('não sonda com o overlay escondido e para o timer', async () => {
    vi.useFakeTimers()
    controller.initializeOverlay(makeContext(), { hideOnFullscreen: true })

    // Nunca mostrado: nenhum timer é criado.
    expect(vi.getTimerCount()).toBe(0)

    controller.showOverlay(false)
    expect(vi.getTimerCount()).toBe(1)

    controller.hideOverlay()
    expect(vi.getTimerCount()).toBe(0)

    await vi.advanceTimersByTimeAsync(controller.FULLSCREEN_POLL_MS * 3)
    expect(state.foregroundCalls).toBe(0)
  })

  it('não sonda quando hideOnFullscreen está desligado', async () => {
    vi.useFakeTimers()
    state.config = {
      overlay: { ...(state.config.overlay as Record<string, unknown>), hideOnFullscreen: false }
    }
    controller.initializeOverlay(makeContext())
    controller.showOverlay(false)

    expect(vi.getTimerCount()).toBe(0)
    await vi.advanceTimersByTimeAsync(controller.FULLSCREEN_POLL_MS * 2)
    expect(state.foregroundCalls).toBe(0)
  })

  it('mantém a sonda com o overlay auto-oculto e reexibe ao sair da tela cheia', async () => {
    vi.useFakeTimers()
    state.foreground = foregroundWindow()
    state.fullscreen = true
    controller.initializeOverlay(makeContext(), { hideOnFullscreen: true })
    controller.showOverlay(false)

    await vi.advanceTimersByTimeAsync(controller.FULLSCREEN_POLL_MS)
    expect(state.visible).toBe(false)
    expect(controller.getOverlayStatus().autoHidden).toBe(true)
    // Ainda há muito o que vigiar: o fim da tela cheia.
    expect(vi.getTimerCount()).toBe(1)

    state.fullscreen = false
    await vi.advanceTimersByTimeAsync(controller.FULLSCREEN_POLL_MS)
    expect(state.visible).toBe(true)
    expect(controller.getOverlayStatus().autoHidden).toBe(false)
  })

  it('descarta a leitura em andamento quando o usuário esconde o overlay', async () => {
    vi.useFakeTimers()
    state.fullscreen = true
    let resolveProbe: (value: ProbeWindow | null) => void = () => undefined
    state.probe = () =>
      new Promise((resolve) => {
        resolveProbe = resolve
      })

    controller.initializeOverlay(makeContext(), { hideOnFullscreen: true })
    controller.showOverlay(false)

    await vi.advanceTimersByTimeAsync(controller.FULLSCREEN_POLL_MS)
    expect(state.foregroundCalls).toBe(1)

    controller.hideOverlay()
    expect(vi.getTimerCount()).toBe(0)

    resolveProbe(foregroundWindow())
    await vi.advanceTimersByTimeAsync(0)

    // A resposta atrasada não pode marcar auto-hidden nem religar a sonda.
    expect(controller.getOverlayStatus().autoHidden).toBe(false)
    expect(state.visible).toBe(false)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('limpa o timer no shutdown (dispose)', async () => {
    vi.useFakeTimers()
    controller.initializeOverlay(makeContext(), { hideOnFullscreen: true })
    controller.showOverlay(false)
    expect(vi.getTimerCount()).toBe(1)

    controller.shutdownOverlay()
    expect(vi.getTimerCount()).toBe(0)

    await vi.advanceTimersByTimeAsync(controller.FULLSCREEN_POLL_MS * 2)
    expect(state.foregroundCalls).toBe(0)
  })

  it('leitura em andamento não reagenda depois do shutdown', async () => {
    vi.useFakeTimers()
    state.fullscreen = true
    let resolveProbe: (value: ProbeWindow | null) => void = () => undefined
    state.probe = () =>
      new Promise((resolve) => {
        resolveProbe = resolve
      })

    controller.initializeOverlay(makeContext(), { hideOnFullscreen: true })
    controller.showOverlay(false)
    await vi.advanceTimersByTimeAsync(controller.FULLSCREEN_POLL_MS)

    controller.shutdownOverlay()
    resolveProbe(foregroundWindow())
    await vi.advanceTimersByTimeAsync(0)

    expect(vi.getTimerCount()).toBe(0)
    expect(state.foregroundCalls).toBe(1)
  })

  it('limpa o timer no reset de testes', () => {
    vi.useFakeTimers()
    controller.initializeOverlay(makeContext(), { hideOnFullscreen: true })
    controller.showOverlay(false)
    expect(vi.getTimerCount()).toBe(1)

    controller.resetOverlayControllerForTests()
    expect(vi.getTimerCount()).toBe(0)
  })
})
