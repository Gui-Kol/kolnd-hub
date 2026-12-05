import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { HwSnapshot } from '../../shared/hwmon'
import { HUD_DEFAULT_BACKGROUND_OPACITY, HUD_DEFAULT_ITEMS, type HudStatus } from '../../shared/hud'

const mocks = vi.hoisted(() => ({
  handle: vi.fn(),
  once: vi.fn(),
  register: vi.fn(),
  unregister: vi.fn(),
  unregisterAll: vi.fn(),
  getHudConfig: vi.fn(),
  getShortcutPrefs: vi.fn(),
  setHudShortcut: vi.fn(),
  setHudVisible: vi.fn(),
  setHudSize: vi.fn(),
  setHudItems: vi.fn(),
  setHudBackground: vi.fn(),
  setShortcutBinding: vi.fn(),
  toggleBigPicture: vi.fn(),
  toggleFocusMode: vi.fn(),
  acquireHwPolling: vi.fn(),
  releaseHwPolling: vi.fn(),
  setHwPollingHudVisible: vi.fn(),
  onHwSnapshot: vi.fn(),
  collectHwSnapshot: vi.fn(),
  showHudWindow: vi.fn(),
  hideHudWindow: vi.fn(),
  getHudWindow: vi.fn(),
  destroyHudWindow: vi.fn(),
  setHudWidth: vi.fn(),
  setHudHeight: vi.fn(),
  getCachedFpsReading: vi.fn(),
  refreshFpsReading: vi.fn(),
  ensureFpsActivation: vi.fn()
}))

vi.mock('electron', () => ({
  app: { once: mocks.once },
  globalShortcut: {
    register: mocks.register,
    unregister: mocks.unregister,
    unregisterAll: mocks.unregisterAll
  },
  ipcMain: { handle: mocks.handle }
}))
vi.mock('../logger', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }
}))
vi.mock('../hwmon', () => ({
  acquireHwPolling: mocks.acquireHwPolling,
  releaseHwPolling: mocks.releaseHwPolling,
  setHwPollingHudVisible: mocks.setHwPollingHudVisible,
  onHwSnapshot: mocks.onHwSnapshot,
  collectHwSnapshot: mocks.collectHwSnapshot
}))
vi.mock('../store', () => ({
  getHudConfig: mocks.getHudConfig,
  getShortcutPrefs: mocks.getShortcutPrefs,
  setHudShortcut: mocks.setHudShortcut,
  setHudVisible: mocks.setHudVisible,
  setHudSize: mocks.setHudSize,
  setHudItems: mocks.setHudItems,
  setHudBackground: mocks.setHudBackground,
  setShortcutBinding: mocks.setShortcutBinding
}))
vi.mock('../bigPicture', () => ({
  toggleBigPicture: mocks.toggleBigPicture
}))
vi.mock('../focusMode', () => ({
  toggleFocusMode: mocks.toggleFocusMode
}))
vi.mock('./overlayWindow', () => ({
  showHudWindow: mocks.showHudWindow,
  hideHudWindow: mocks.hideHudWindow,
  getHudWindow: mocks.getHudWindow,
  destroyHudWindow: mocks.destroyHudWindow,
  setHudWidth: mocks.setHudWidth,
  setHudHeight: mocks.setHudHeight
}))
vi.mock('../fps', () => ({
  getCachedFpsReading: mocks.getCachedFpsReading,
  refreshFpsReading: mocks.refreshFpsReading,
  ensureFpsActivation: mocks.ensureFpsActivation
}))

import { registerHudIpc, resetHudForTests } from './index'

type Handler = (event: unknown, ...args: unknown[]) => unknown

const handlers = new Map<string, Handler>()

interface FakeWindow {
  isDestroyed: () => boolean
  isVisible: () => boolean
  webContents: {
    send: ReturnType<typeof vi.fn>
    isLoading: () => boolean
    once: ReturnType<typeof vi.fn>
  }
}

let fakeWindow: FakeWindow

function snapshotFixture(): HwSnapshot {
  return {
    power: {
      cpuW: null,
      gpuW: 28,
      totalMeasuredW: null,
      cpuEstimatedW: 22,
      platformEstimatedW: 30,
      totalEstimatedW: 80
    },
    cpu: { model: 'CPU', usagePercent: 12, clockMhz: 3400, tempC: null, watts: null },
    ram: { installedGb: 24, speedMhz: 3200, voltageV: 1.2, usedGb: 11, usedPercent: 47 },
    gpu: {
      model: 'GPU',
      vendor: 'nvidia',
      driverVersion: '621.24',
      driverDate: '2026-11-07',
      usagePercent: 2,
      coreClockMhz: 2655,
      memClockMhz: 14001,
      vramUsedMb: 1427,
      vramTotalMb: 8151,
      sharedMb: 116,
      tempC: 41,
      fanPercent: 0,
      fanRpm: 0,
      watts: 28,
      powerLimitW: 180
    },
    specs: { cpu: null, gpu: null, ram: null, board: null },
    sources: {
      driver: 'absent',
      cpu: 'estimated',
      gpu: 'measured',
      platform: 'estimated',
      cpuTemp: 'unavailable',
      gpuUsage: 'measured',
      gpuTemp: 'measured'
    },
    capturedAt: '2026-11-17T12:00:00.000Z'
  }
}

function getHandler(channel: string): Handler {
  const handler = handlers.get(channel)
  if (!handler) throw new Error(`handler ${channel} não registrado`)
  return handler
}

// Sem janela principal nos testes de IPC: o broadcast de status vira no-op.
function register(): void {
  registerHudIpc({ getMainWindow: () => null, processManager: {} as never })
}

function willQuitHandler(): () => void {
  const call = mocks.once.mock.calls.find(([event]) => event === 'will-quit')
  if (!call) throw new Error('will-quit não registrado')
  return call[1] as () => void
}

beforeEach(() => {
  resetHudForTests()
  vi.clearAllMocks()
  handlers.clear()

  fakeWindow = {
    isDestroyed: () => false,
    isVisible: () => true,
    webContents: { send: vi.fn(), isLoading: () => false, once: vi.fn() }
  }

  mocks.handle.mockImplementation((channel: string, handler: Handler) => {
    handlers.set(channel, handler)
  })
  mocks.getHudConfig.mockReturnValue({
    shortcut: 'Control+Alt+M',
    visible: false,
    width: 300,
    scale: 'normal',
    backgroundOpacity: HUD_DEFAULT_BACKGROUND_OPACITY,
    items: { ...HUD_DEFAULT_ITEMS }
  })
  mocks.getShortcutPrefs.mockReturnValue({ bigPicture: null, modoFoco: null })
  mocks.register.mockReturnValue(true)
  mocks.setHudShortcut.mockReturnValue({ success: true })
  mocks.setShortcutBinding.mockReturnValue({ success: true })
  mocks.setHudVisible.mockReturnValue({ success: true })
  mocks.setHudSize.mockReturnValue({ success: true, size: { width: 420, scale: 'grande' } })
  mocks.setHudItems.mockReturnValue({ success: true, items: { ...HUD_DEFAULT_ITEMS } })
  mocks.setHudBackground.mockReturnValue({ success: true, opacity: 40 })
  mocks.onHwSnapshot.mockImplementation(() => vi.fn())
  mocks.collectHwSnapshot.mockResolvedValue(snapshotFixture())
  mocks.showHudWindow.mockReturnValue(fakeWindow)
  mocks.getHudWindow.mockReturnValue(fakeWindow)
  mocks.setHudWidth.mockImplementation((width: number) => width)
  mocks.setHudHeight.mockImplementation((height: number) => height)
  mocks.getCachedFpsReading.mockReturnValue({
    state: 'live',
    fps: 144,
    frametimeMs: 6.94,
    processName: 'game'
  })
  mocks.refreshFpsReading.mockResolvedValue({
    state: 'live',
    fps: 144,
    frametimeMs: 6.94,
    processName: 'game'
  })
})

describe('registerHudIpc', () => {
  it('registra os canais, o atalho persistido e a limpeza no will-quit', () => {
    register()
    expect([...handlers.keys()].sort()).toEqual([
      'hud:get',
      'hud:report-size',
      'hud:set-background',
      'hud:set-items',
      'hud:set-shortcut',
      'hud:set-size',
      'hud:set-visible',
      'hud:toggle',
      'shortcuts:get',
      'shortcuts:set'
    ])
    expect(mocks.register).toHaveBeenCalledWith('Control+Alt+M', expect.any(Function))
    expect(mocks.setHudWidth).toHaveBeenCalledWith(300)
    expect(mocks.once).toHaveBeenCalledWith('will-quit', expect.any(Function))
    // visível=false persistido: nenhuma janela aparece ao abrir o Hub.
    expect(mocks.showHudWindow).not.toHaveBeenCalled()
  })

  it('restaura visible=true sem reescrever a preferência', () => {
    mocks.getHudConfig.mockReturnValue({
      shortcut: 'Alt+Shift+F9',
      visible: true,
      width: 420,
      scale: 'grande',
      backgroundOpacity: HUD_DEFAULT_BACKGROUND_OPACITY,
      items: { ...HUD_DEFAULT_ITEMS }
    })
    register()
    expect(mocks.register).toHaveBeenCalledWith('Alt+Shift+F9', expect.any(Function))
    expect(mocks.showHudWindow).toHaveBeenCalledTimes(1)
    expect(mocks.setHudWidth).toHaveBeenCalledWith(420)
    expect(mocks.acquireHwPolling).toHaveBeenCalledWith('hud')
    expect(mocks.setHwPollingHudVisible).toHaveBeenCalledWith(true)
    expect(mocks.setHudVisible).not.toHaveBeenCalled()
  })
})

describe('hud:get / hud:set-visible / hud:toggle', () => {
  it('hud:get devolve o estado atual e rejeita argumentos', () => {
    register()
    const status = getHandler('hud:get')({}) as HudStatus
    expect(status).toEqual({
      config: {
        shortcut: 'Control+Alt+M',
        visible: false,
        width: 300,
        scale: 'normal',
        backgroundOpacity: HUD_DEFAULT_BACKGROUND_OPACITY,
        items: HUD_DEFAULT_ITEMS
      },
      registered: true
    })
    expect(() => getHandler('hud:get')({}, 'extra')).toThrow('Requisição inválida.')
  })

  it('set-visible(true) mostra, liga o polling e persiste; false esconde e solta', async () => {
    register()

    const shown = getHandler('hud:set-visible')({}, true) as HudStatus
    expect(shown.config.visible).toBe(true)
    expect(mocks.showHudWindow).toHaveBeenCalledTimes(1)
    expect(mocks.acquireHwPolling).toHaveBeenCalledWith('hud')
    expect(mocks.setHwPollingHudVisible).toHaveBeenLastCalledWith(true)
    expect(mocks.onHwSnapshot).toHaveBeenCalledTimes(1)
    expect(mocks.setHudVisible).toHaveBeenCalledWith(true)

    // Primeiro push usa a leitura imediata (não espera o tick de 1 s).
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(fakeWindow.webContents.send).toHaveBeenCalledWith(
      'hud:update',
      expect.objectContaining({
        snapshot: expect.objectContaining({ capturedAt: expect.any(String) }),
        size: { width: 300, scale: 'normal' },
        capturedAt: expect.any(String)
      })
    )

    const hidden = getHandler('hud:set-visible')({}, false) as HudStatus
    expect(hidden.config.visible).toBe(false)
    expect(mocks.hideHudWindow).toHaveBeenCalledTimes(1)
    expect(mocks.releaseHwPolling).toHaveBeenCalledWith('hud')
    expect(mocks.setHwPollingHudVisible).toHaveBeenLastCalledWith(false)
    expect(mocks.setHudVisible).toHaveBeenLastCalledWith(false)
  })

  it('push inclui a leitura de FPS (aditiva) e atualiza antes do primeiro envio', async () => {
    register()
    getHandler('hud:set-visible')({}, true)
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(mocks.refreshFpsReading).toHaveBeenCalledTimes(1)
    expect(fakeWindow.webContents.send).toHaveBeenCalledWith(
      'hud:update',
      expect.objectContaining({
        fps: { state: 'live', fps: 144, frametimeMs: 6.94, processName: 'game' }
      })
    )
  })

  it('só o atalho global tenta ativar a captura; IPC nunca pede UAC', () => {
    register()
    const shortcut = mocks.register.mock.calls[0][1] as () => void
    shortcut()
    expect(mocks.ensureFpsActivation).toHaveBeenCalledTimes(1)

    mocks.ensureFpsActivation.mockClear()
    getHandler('hud:set-visible')({}, true)
    getHandler('hud:toggle')({})
    expect(mocks.ensureFpsActivation).not.toHaveBeenCalled()
  })

  it('não abre um segundo timer: dois set-visible(true) usam o mesmo acquire', () => {
    register()
    getHandler('hud:set-visible')({}, true)
    getHandler('hud:set-visible')({}, true)
    expect(mocks.acquireHwPolling).toHaveBeenCalledTimes(1)
    expect(mocks.onHwSnapshot).toHaveBeenCalledTimes(1)
  })

  it('hud:toggle alterna e rejeita argumentos', () => {
    register()
    const on = getHandler('hud:toggle')({}) as HudStatus
    expect(on.config.visible).toBe(true)
    const off = getHandler('hud:toggle')({}) as HudStatus
    expect(off.config.visible).toBe(false)
    expect(() => getHandler('hud:toggle')({}, 1)).toThrow('Requisição inválida.')
  })

  it('rejeita valor de visibilidade que não é booleano', () => {
    register()
    expect(() => getHandler('hud:set-visible')({}, 'sim')).toThrow('Requisição inválida.')
  })
})

describe('hud:set-size / hud:report-size', () => {
  it('set-size persiste, aplica a largura na janela e devolve o estado', () => {
    register()
    const result = getHandler('hud:set-size')({}, { width: 420, scale: 'grande' }) as {
      success: boolean
      status: HudStatus
    }
    expect(mocks.setHudSize).toHaveBeenCalledWith({ width: 420, scale: 'grande' })
    expect(mocks.setHudWidth).toHaveBeenCalledWith(420)
    expect(result.success).toBe(true)
    expect(result.status.config.width).toBe(420)
    expect(result.status.config.scale).toBe('grande')
  })

  it('set-size recusa payload inválido sem tocar na janela', () => {
    mocks.setHudSize.mockReturnValue({ success: false, error: 'Largura inválida.' })
    register()
    mocks.setHudWidth.mockClear()
    const result = getHandler('hud:set-size')({}, { width: 'x' }) as {
      success: boolean
      error?: string
    }
    expect(result).toEqual({
      success: false,
      status: expect.any(Object),
      error: 'Largura inválida.'
    })
    expect(mocks.setHudWidth).not.toHaveBeenCalled()
  })

  it('report-size aplica a altura medida e só aceita a própria janela do HUD', () => {
    register()
    const result = getHandler('hud:report-size')(
      { sender: fakeWindow.webContents },
      { height: 512.4 }
    ) as { height: number }
    expect(mocks.setHudHeight).toHaveBeenCalledWith(513)
    expect(result).toEqual({ height: 513 })

    expect(() => getHandler('hud:report-size')({ sender: {} }, { height: 400 })).toThrow(
      'Requisição inválida.'
    )
    expect(() =>
      getHandler('hud:report-size')({ sender: fakeWindow.webContents }, { height: '400' })
    ).toThrow('Requisição inválida.')
  })
})

describe('hud:set-shortcut', () => {
  it('desregistra o antigo, registra o novo e persiste o canônico', () => {
    register()
    const result = getHandler('hud:set-shortcut')({}, 'ctrl+alt+k') as {
      success: boolean
      status: HudStatus
    }
    expect(result.success).toBe(true)
    expect(mocks.unregister).toHaveBeenCalledWith('Control+Alt+M')
    expect(mocks.register).toHaveBeenLastCalledWith('Control+Alt+K', expect.any(Function))
    expect(mocks.setHudShortcut).toHaveBeenCalledWith('Control+Alt+K')
    expect(result.status.config.shortcut).toBe('Control+Alt+K')
    expect(result.status.registered).toBe(true)
  })

  it('atalho inválido é recusado antes de registrar e não toca no store', () => {
    register()
    const callsBefore = mocks.register.mock.calls.length
    const result = getHandler('hud:set-shortcut')({}, 'sem-modificador') as {
      success: boolean
      error?: string
    }
    expect(result.success).toBe(false)
    expect(result.error).toContain('Atalho inválido')
    expect(mocks.register.mock.calls.length).toBe(callsBefore)
    expect(mocks.setHudShortcut).not.toHaveBeenCalled()
  })

  it('registro recusado (atalho em uso) devolve erro e re-registra o anterior', () => {
    register()
    mocks.register.mockReturnValueOnce(false).mockReturnValue(true)

    const result = getHandler('hud:set-shortcut')({}, 'Control+Alt+K') as {
      success: boolean
      status: HudStatus
      error?: string
    }

    expect(result.success).toBe(false)
    expect(result.error).toContain('em uso')
    expect(mocks.setHudShortcut).not.toHaveBeenCalled()
    // novo (recusado) + anterior de volta.
    const registrations = mocks.register.mock.calls.map(([accelerator]) => accelerator)
    expect(registrations).toEqual(['Control+Alt+M', 'Control+Alt+K', 'Control+Alt+M'])
    expect(result.status.registered).toBe(true)
    expect(result.status.config.shortcut).toBe('Control+Alt+M')
  })

  it('rejeita argumentos extras no IPC', () => {
    register()
    expect(() => getHandler('hud:set-shortcut')({}, 'Control+Alt+K', 'extra')).toThrow(
      'Requisição inválida.'
    )
  })
})

describe('hud:set-background', () => {
  it('atualiza o estado, reenvia o push com force e devolve o status', async () => {
    register()
    getHandler('hud:set-visible')({}, true)
    await new Promise((resolve) => setTimeout(resolve, 0))
    fakeWindow.webContents.send.mockClear()

    mocks.setHudBackground.mockReturnValue({ success: true, opacity: 35 })
    const result = getHandler('hud:set-background')({}, 35) as {
      success: boolean
      status: HudStatus
    }
    expect(mocks.setHudBackground).toHaveBeenCalledWith(35)
    expect(result.success).toBe(true)
    expect(result.status.config.backgroundOpacity).toBe(35)

    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(fakeWindow.webContents.send).toHaveBeenCalledWith(
      'hud:update',
      expect.objectContaining({ backgroundOpacity: 35 })
    )
  })

  it('erro do store devolve a mensagem e mantém o estado anterior', () => {
    register()
    mocks.setHudBackground.mockReturnValue({
      success: false,
      error: 'Opacidade do fundo inválida. Use um valor de 0 a 100.'
    })
    const result = getHandler('hud:set-background')({}, 'x') as {
      success: boolean
      status: HudStatus
      error?: string
    }
    expect(result.success).toBe(false)
    expect(result.error).toContain('Opacidade do fundo inválida')
    expect(result.status.config.backgroundOpacity).toBe(HUD_DEFAULT_BACKGROUND_OPACITY)
    expect(fakeWindow.webContents.send).not.toHaveBeenCalled()
  })

  it('rejeita argumentos extras no IPC', () => {
    register()
    expect(() => getHandler('hud:set-background')({}, 40, 'extra')).toThrow('Requisição inválida.')
  })
})

describe('hud:set-items', () => {
  it('atualiza o estado, reenvia o push com force e devolve o status', async () => {
    register()
    getHandler('hud:set-visible')({}, true)
    await new Promise((resolve) => setTimeout(resolve, 0))
    fakeWindow.webContents.send.mockClear()

    const nextItems = { ...HUD_DEFAULT_ITEMS, 'cpu.temp': false }
    mocks.setHudItems.mockReturnValue({ success: true, items: nextItems })
    const result = getHandler('hud:set-items')({}, { 'cpu.temp': false }) as {
      success: boolean
      status: HudStatus
    }
    expect(mocks.setHudItems).toHaveBeenCalledWith({ 'cpu.temp': false })
    expect(result.success).toBe(true)
    expect(result.status.config.items).toEqual(nextItems)

    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(fakeWindow.webContents.send).toHaveBeenCalledWith(
      'hud:update',
      expect.objectContaining({ items: nextItems })
    )
  })

  it('erro do store devolve a mensagem e mantém o estado anterior', () => {
    register()
    mocks.setHudItems.mockReturnValue({ success: false, error: 'Item desconhecido: x' })
    const result = getHandler('hud:set-items')({}, { x: false }) as {
      success: boolean
      status: HudStatus
      error?: string
    }
    expect(result.success).toBe(false)
    expect(result.error).toBe('Item desconhecido: x')
    expect(result.status.config.items).toEqual(HUD_DEFAULT_ITEMS)
    expect(fakeWindow.webContents.send).not.toHaveBeenCalled()
  })

  it('rejeita argumentos extras no IPC', () => {
    register()
    expect(() => getHandler('hud:set-items')({}, { 'cpu.temp': false }, 'extra')).toThrow(
      'Requisição inválida.'
    )
  })
})

describe('push hud:update', () => {
  it('usa o snapshot do polling com o tamanho vigente e o instante da captura', () => {
    register()
    getHandler('hud:set-visible')({}, true)
    const listener = mocks.onHwSnapshot.mock.calls[0][0] as (snapshot: HwSnapshot) => void

    listener(snapshotFixture())
    expect(fakeWindow.webContents.send).toHaveBeenLastCalledWith(
      'hud:update',
      expect.objectContaining({
        snapshot: expect.objectContaining({ capturedAt: expect.any(String) }),
        size: { width: 300, scale: 'normal' },
        capturedAt: expect.any(String)
      })
    )
  })

  it('limita o push a 1 Hz: 2 snapshots em 500 ms → 1 envio; 1 s depois → envia', async () => {
    vi.useFakeTimers({ now: new Date('2026-11-17T12:00:00.000Z') })
    try {
      register()
      getHandler('hud:set-visible')({}, true)
      // Push imediato do show (forçado) termina antes de cronometrar o throttle.
      await vi.advanceTimersByTimeAsync(0)
      const listener = mocks.onHwSnapshot.mock.calls[0][0] as (snapshot: HwSnapshot) => void

      // Passado 1 s do push do show, o snapshot do polling entra.
      await vi.advanceTimersByTimeAsync(1000)
      fakeWindow.webContents.send.mockClear()
      listener(snapshotFixture())
      expect(fakeWindow.webContents.send).toHaveBeenCalledTimes(1)

      // 500 ms depois: descartado (o HUD não precisa de 2 Hz).
      await vi.advanceTimersByTimeAsync(500)
      listener(snapshotFixture())
      expect(fakeWindow.webContents.send).toHaveBeenCalledTimes(1)

      // Mais 500 ms: 1 s desde o último envio, entra de novo.
      await vi.advanceTimersByTimeAsync(500)
      listener(snapshotFixture())
      expect(fakeWindow.webContents.send).toHaveBeenCalledTimes(2)
    } finally {
      resetHudForTests()
      vi.useRealTimers()
    }
  })

  it('não envia para janela oculta/destruída', () => {
    register()
    getHandler('hud:set-visible')({}, true)
    const listener = mocks.onHwSnapshot.mock.calls[0][0] as (snapshot: HwSnapshot) => void
    fakeWindow.isVisible = () => false
    const callsBefore = fakeWindow.webContents.send.mock.calls.length
    listener(snapshotFixture())
    expect(fakeWindow.webContents.send.mock.calls.length).toBe(callsBefore)
  })
})

describe('shortcuts:get / shortcuts:set (três ações)', () => {
  it('restaura e registra os atalhos auxiliares; callbacks acionam Big Picture e foco', () => {
    mocks.getShortcutPrefs.mockReturnValue({
      bigPicture: 'Control+Alt+B',
      modoFoco: 'Control+Alt+F'
    })
    register()

    expect(mocks.register).toHaveBeenCalledWith('Control+Alt+B', expect.any(Function))
    expect(mocks.register).toHaveBeenCalledWith('Control+Alt+F', expect.any(Function))

    const bigPictureCall = mocks.register.mock.calls.find(
      ([accelerator]) => accelerator === 'Control+Alt+B'
    )
    ;(bigPictureCall?.[1] as () => void)()
    expect(mocks.toggleBigPicture).toHaveBeenCalledTimes(1)

    const focusCall = mocks.register.mock.calls.find(
      ([accelerator]) => accelerator === 'Control+Alt+F'
    )
    ;(focusCall?.[1] as () => void)()
    expect(mocks.toggleFocusMode).toHaveBeenCalledTimes(1)
  })

  it('shortcuts:get devolve as três ações e rejeita argumentos', () => {
    register()
    const status = getHandler('shortcuts:get')({}) as Record<string, unknown>
    expect(status).toEqual({
      hud: { accelerator: 'Control+Alt+M', registered: true },
      bigPicture: { accelerator: null, registered: false },
      focus: { accelerator: null, registered: false }
    })
    expect(() => getHandler('shortcuts:get')({}, 'extra')).toThrow('Requisição inválida.')
  })

  it('shortcuts:set registra e persiste o accelerator canônico da ação auxiliar', () => {
    register()
    const result = getHandler('shortcuts:set')({}, 'bigPicture', 'ctrl+alt+b') as {
      success: boolean
      status: Record<string, { accelerator: string | null; registered: boolean }>
    }

    expect(result.success).toBe(true)
    expect(mocks.register).toHaveBeenLastCalledWith('Control+Alt+B', expect.any(Function))
    expect(mocks.setShortcutBinding).toHaveBeenCalledWith('bigPicture', 'Control+Alt+B')
    expect(result.status.bigPicture.accelerator).toBe('Control+Alt+B')
    expect(result.status.bigPicture.registered).toBe(true)
  })

  it('conflito interno compara a forma normalizada e não registra/persiste', () => {
    register()
    const registerCalls = mocks.register.mock.calls.length
    const result = getHandler('shortcuts:set')({}, 'focus', 'ctrl+alt+m') as {
      success: boolean
      error?: string
    }

    expect(result.success).toBe(false)
    expect(result.error).toContain('em uso por HUD')
    expect(mocks.register.mock.calls.length).toBe(registerCalls)
    expect(mocks.setShortcutBinding).not.toHaveBeenCalled()
  })

  it('desativar (null) desregistra e limpa o erro sem virar falha', () => {
    register()
    getHandler('shortcuts:set')({}, 'bigPicture', 'Control+Alt+B')
    mocks.unregister.mockClear()

    const result = getHandler('shortcuts:set')({}, 'bigPicture', null) as {
      success: boolean
      status: Record<string, { accelerator: string | null; registered: boolean; error?: string }>
    }

    expect(result.success).toBe(true)
    expect(mocks.unregister).toHaveBeenCalledWith('Control+Alt+B')
    expect(mocks.setShortcutBinding).toHaveBeenLastCalledWith('bigPicture', null)
    expect(result.status.bigPicture).toEqual({ accelerator: null, registered: false })
  })

  it('registro recusado devolve erro, restaura o anterior e não persiste', () => {
    register()
    mocks.register.mockReturnValueOnce(false).mockReturnValue(true)

    const result = getHandler('shortcuts:set')({}, 'bigPicture', 'Control+Alt+B') as {
      success: boolean
      status: Record<string, { accelerator: string | null; registered: boolean }>
      error?: string
    }

    expect(result.success).toBe(false)
    expect(result.error).toContain('em uso')
    expect(mocks.setShortcutBinding).not.toHaveBeenCalled()
    expect(result.status.bigPicture).toMatchObject({
      accelerator: null,
      registered: false,
      error: expect.stringContaining('em uso')
    })
  })

  it('falha de persistência desfaz o registro novo e restaura o anterior', () => {
    register()
    getHandler('shortcuts:set')({}, 'bigPicture', 'Control+Alt+B')
    mocks.setShortcutBinding.mockReturnValue({ success: false, error: 'disco cheio' })

    const result = getHandler('shortcuts:set')({}, 'bigPicture', 'Control+Alt+C') as {
      success: boolean
      status: Record<string, { accelerator: string | null; registered: boolean }>
      error?: string
    }

    expect(result.success).toBe(false)
    expect(result.error).toBe('disco cheio')
    expect(mocks.unregister).toHaveBeenLastCalledWith('Control+Alt+C')
    expect(mocks.register).toHaveBeenLastCalledWith('Control+Alt+B', expect.any(Function))
    expect(result.status.bigPicture).toEqual({
      accelerator: 'Control+Alt+B',
      registered: true
    })
  })

  it('HUD pode ser desativado por hud:set-shortcut(null) e conflita com ação auxiliar', () => {
    register()
    const off = getHandler('hud:set-shortcut')({}, null) as {
      success: boolean
      status: HudStatus
    }
    expect(off.success).toBe(true)
    expect(off.status.config.shortcut).toBeNull()
    expect(off.status.registered).toBe(false)
    expect(off.status.error).toBeUndefined()
    expect(mocks.setHudShortcut).toHaveBeenCalledWith(null)

    // Re-registra com uma ação auxiliar para o conflito interno valer.
    mocks.getShortcutPrefs.mockReturnValue({
      bigPicture: 'Control+Alt+B',
      modoFoco: null
    })
    resetHudForTests()
    handlers.clear()
    register()
    const conflict = getHandler('hud:set-shortcut')({}, 'ctrl+alt+b') as {
      success: boolean
      error?: string
    }
    expect(conflict.success).toBe(false)
    expect(conflict.error).toContain('em uso por Big Picture')
  })

  it('rejeita ação desconhecida e argumentos extras', () => {
    register()
    expect(() => getHandler('shortcuts:set')({}, 'busca', 'Control+Alt+B')).toThrow(
      'Requisição inválida.'
    )
    expect(() => getHandler('shortcuts:set')({}, 'bigPicture', 'Control+Alt+B', 'extra')).toThrow(
      'Requisição inválida.'
    )
  })
})

describe('will-quit', () => {
  it('solta o polling, destrói a janela e libera todos os atalhos', () => {
    register()
    getHandler('hud:set-visible')({}, true)

    willQuitHandler()()

    expect(mocks.releaseHwPolling).toHaveBeenCalledTimes(1)
    expect(mocks.destroyHudWindow).toHaveBeenCalledTimes(1)
    expect(mocks.unregisterAll).toHaveBeenCalledTimes(1)
    expect((getHandler('hud:get')({}) as HudStatus).registered).toBe(false)
  })
})
