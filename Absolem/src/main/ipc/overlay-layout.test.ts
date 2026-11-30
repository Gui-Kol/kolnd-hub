import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { OverlayLayout } from '../../shared/config'
import { IPC } from '../../shared/ipc'
import { DEFAULT_OVERLAY_LAYOUT, OVERLAY_MARGIN, OVERLAY_WIDTH_MAX } from '../../shared/overlay'
import { computeOverlayBounds } from '../overlay/geometry'

type Handler = (event: unknown, payload: unknown) => unknown

const state = vi.hoisted(() => ({
  handlers: new Map<string, Handler>(),
  layout: {} as OverlayLayout,
  bounds: { x: 16, y: 704, width: 320, height: 360 },
  config: { overlay: {} as OverlayLayout },
  cursor: null as { x: number; y: number } | null,
  sent: [] as Array<{ channel: string; payload: unknown }>
}))

const window = {
  isDestroyed: () => false,
  getBounds: () => ({ ...state.bounds }),
  setBounds: (next: { x: number; y: number; width: number; height: number }) => {
    state.bounds = { ...next }
    return state.bounds
  },
  webContents: {
    send: (channel: string, payload: unknown) => {
      state.sent.push({ channel, payload })
    }
  }
}

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, handler: Handler) => {
      state.handlers.set(channel, handler)
    },
    on: (channel: string, handler: Handler) => {
      state.handlers.set(channel, handler)
    }
  },
  app: { once: vi.fn() },
  screen: {
    getDisplayMatching: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }),
    getDisplayNearestPoint: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }),
    on: vi.fn(),
    removeListener: vi.fn()
  }
}))

vi.mock('../overlay/overlayWindow', () => ({
  getOverlayWindow: () => window,
  showOverlayWindow: () => window,
  hideOverlayWindow: vi.fn(),
  isOverlayVisible: () => false,
  setOverlayLayout: (input: OverlayLayout) => {
    state.layout = input
    return state.layout
  },
  getOverlayLayout: () => state.layout,
  moveOverlayWindowTo: (next: { x: number; y: number; width: number; height: number }) => {
    state.bounds = { ...next }
    return state.bounds
  },
  reapplyOverlayBounds: vi.fn(),
  destroyOverlayWindow: vi.fn()
}))

vi.mock('../overlay/shortcut', () => ({
  registerOverlayShortcut: vi.fn(),
  getShortcutStatus: () => ({ registered: true, accelerator: 'Control+Alt+A' }),
  unregisterOverlayShortcut: vi.fn()
}))

vi.mock('../overlay/displays', () => ({
  currentScreen: () => {
    const screenApi: {
      getDisplayNearestPoint: () => {
        workArea: { x: number; y: number; width: number; height: number }
      }
      getCursorScreenPoint?: () => { x: number; y: number }
    } = {
      getDisplayNearestPoint: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } })
    }
    // Só expõe a leitura do cursor quando o teste opta (mocks antigos não têm).
    if (state.cursor) screenApi.getCursorScreenPoint = () => ({ ...state.cursor! })
    return screenApi
  },
  watchDisplayChanges: () => vi.fn()
}))

vi.mock('../overlay/foreground', () => ({
  getForegroundWindow: async () => null,
  shouldHideForFullscreen: () => false
}))

vi.mock('../store', () => ({
  getStoreValue: () => state.config.overlay,
  setStoreValue: (_key: string, value: unknown) => {
    state.config.overlay = value as OverlayLayout
    return { success: true }
  }
}))

vi.mock('../shutdown', () => ({ registerShutdownHook: vi.fn() }))
vi.mock('../logger', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }
}))

type IpcModule = typeof import('./overlay')

let ipc: IpcModule

function handlerFor(channel: string): Handler {
  const handler = state.handlers.get(channel)
  if (!handler) throw new Error(`handler ausente para ${channel}`)
  return handler
}

function applyLayout(payload: unknown): unknown {
  return handlerFor(IPC.overlaySetLayout)(undefined, payload)
}

beforeEach(async () => {
  vi.resetModules()
  state.handlers.clear()
  state.sent = []
  state.layout = { ...DEFAULT_OVERLAY_LAYOUT }
  state.bounds = { x: 16, y: 704, width: 320, height: 360 }
  state.config.overlay = { ...DEFAULT_OVERLAY_LAYOUT }
  state.cursor = null
  ipc = await import('./overlay')
  ipc.registerOverlayIpc()
})

describe('IPC overlay:set-layout', () => {
  it('posição do usuário é persistida', () => {
    const result = applyLayout({ position: 'top-right', offsetX: 8, offsetY: -8 })

    expect(result).toMatchObject({
      ok: true,
      status: { layout: { position: 'top-right', offsetX: 8, offsetY: -8 } }
    })
    expect(state.config.overlay).toMatchObject({
      position: 'top-right',
      offsetX: 8,
      offsetY: -8
    })
    expect(state.sent).toContainEqual({
      channel: IPC.overlayStatusChanged,
      payload: expect.objectContaining({
        layout: expect.objectContaining({ position: 'top-right' })
      })
    })
  })

  it('restaurar padrão volta para bottom-left com margem 16', () => {
    applyLayout({ position: 'top-right', offsetX: 24, offsetY: 16 })
    const result = applyLayout({ ...DEFAULT_OVERLAY_LAYOUT })

    expect(result).toMatchObject({
      ok: true,
      status: {
        layout: {
          position: 'bottom-left',
          offsetX: 0,
          offsetY: 0,
          width: DEFAULT_OVERLAY_LAYOUT.width,
          height: DEFAULT_OVERLAY_LAYOUT.height
        }
      }
    })
    expect(state.config.overlay.position).toBe('bottom-left')

    const bounds = computeOverlayBounds(
      { x: 0, y: 0, width: 1920, height: 1080 },
      { width: state.config.overlay.width, height: state.config.overlay.height },
      state.config.overlay.position,
      OVERLAY_MARGIN,
      { offsetX: state.config.overlay.offsetX, offsetY: state.config.overlay.offsetY }
    )
    expect(bounds.x).toBe(16)
    expect(bounds.y).toBe(1080 - DEFAULT_OVERLAY_LAYOUT.height - 16)
  })

  it('tamanho fora da faixa é recusado', () => {
    const tooWide = applyLayout({ width: OVERLAY_WIDTH_MAX + 1 })

    expect(tooWide).toMatchObject({ ok: false })
    expect(state.config.overlay.width).toBe(DEFAULT_OVERLAY_LAYOUT.width)
    expect(state.layout.width).toBe(DEFAULT_OVERLAY_LAYOUT.width)

    const tooTall = applyLayout({ height: 9999 })
    expect(tooTall).toMatchObject({ ok: false })
    expect(state.config.overlay.height).toBe(DEFAULT_OVERLAY_LAYOUT.height)
  })
})

describe('IPC overlay:drag', () => {
  function drag(channel: string, point: unknown): unknown {
    return handlerFor(channel)(undefined, point)
  }

  it('arrasta e persiste a posição final dentro da tela', () => {
    // Janela em 16,704 (320x360). Agarra em 100,800 e solta em 400,500.
    expect(drag(IPC.overlayDragStart, { x: 100, y: 800 })).toEqual({ ok: true })
    expect(state.bounds).toEqual({ x: 16, y: 704, width: 320, height: 360 })

    drag(IPC.overlayDragMove, { x: 400, y: 500 })
    expect(state.bounds).toEqual({ x: 316, y: 404, width: 320, height: 360 })

    const result = drag(IPC.overlayDragEnd, { x: 400, y: 500 })
    expect(result).toMatchObject({ ok: true })
    expect(state.config.overlay.offsetX).toBe(300)
    expect(state.config.overlay.offsetY).toBe(-300)
    expect(state.sent).toContainEqual({
      channel: IPC.overlayStatusChanged,
      payload: expect.objectContaining({
        layout: expect.objectContaining({ offsetX: 300, offsetY: -300 })
      })
    })
  })

  it('deixa no máximo metade da janela fora da área de trabalho', () => {
    drag(IPC.overlayDragStart, { x: 100, y: 800 })
    drag(IPC.overlayDragMove, { x: 9999, y: -9999 })

    expect(state.bounds).toEqual({ x: 1760, y: -180, width: 320, height: 360 })

    drag(IPC.overlayDragMove, { x: -9999, y: 9999 })
    expect(state.bounds).toEqual({ x: -160, y: 900, width: 320, height: 360 })
  })

  it('move/end sem start não mexem na janela', () => {
    drag(IPC.overlayDragMove, { x: 500, y: 500 })
    expect(state.bounds).toEqual({ x: 16, y: 704, width: 320, height: 360 })

    expect(drag(IPC.overlayDragEnd, { x: 500, y: 500 })).toMatchObject({ ok: true })
    expect(state.config.overlay.offsetX).toBe(0)
  })

  it('cursor real do main vence o ponto enviado pelo renderer', () => {
    // Cursor do main disponível: a âncora e os moves usam o cursor real, mesmo
    // que o input do renderer esteja errado.
    state.cursor = { x: 600, y: 400 }
    expect(drag(IPC.overlayDragStart, { x: 0, y: 0 })).toEqual({ ok: true })
    expect(state.bounds).toEqual({ x: 16, y: 704, width: 320, height: 360 })

    state.cursor = { x: 700, y: 500 }
    drag(IPC.overlayDragMove, { x: 0, y: 0 })
    expect(state.bounds).toEqual({ x: 116, y: 804, width: 320, height: 360 })

    // Encerrar solta o loop de acompanhamento e persiste onde o cursor estava.
    const result = drag(IPC.overlayDragEnd, { x: 0, y: 0 })
    expect(result).toMatchObject({ ok: true })
    expect(state.bounds).toEqual({ x: 116, y: 804, width: 320, height: 360 })
    expect(state.config.overlay.offsetX).toBe(100)
    expect(state.config.overlay.offsetY).toBe(100)
  })

  it('payload inválido é recusado no start/end', () => {
    expect(drag(IPC.overlayDragStart, { x: 'a', y: 1 })).toMatchObject({ ok: false })
    expect(drag(IPC.overlayDragEnd, null)).toMatchObject({ ok: true })
  })
})
