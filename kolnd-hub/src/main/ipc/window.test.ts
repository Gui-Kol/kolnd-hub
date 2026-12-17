import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  isAnyUninstallInProgress: vi.fn(() => false),
  logWarn: vi.fn()
}))

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, handler: (...args: unknown[]) => unknown) => {
      mocks.handlers.set(channel, handler)
    }
  }
}))
vi.mock('../uninstaller', () => ({
  isAnyUninstallInProgress: mocks.isAnyUninstallInProgress
}))
vi.mock('../logger', () => ({
  logger: { info: vi.fn(), warn: mocks.logWarn, error: vi.fn(), debug: vi.fn() }
}))

import { registerWindowIpc } from './window'
import type { IpcContext } from './lifecycle'

const methods = {
  minimize: vi.fn(),
  maximize: vi.fn(),
  unmaximize: vi.fn(),
  isMaximized: vi.fn(() => false),
  isFullScreen: vi.fn(() => false),
  hide: vi.fn(),
  setFullScreen: vi.fn()
}

let mainWindow: typeof methods | null = methods
const ctx = { getMainWindow: () => mainWindow as never } as unknown as IpcContext

function call(channel: string, ...args: unknown[]): unknown {
  const handler = mocks.handlers.get(channel)
  if (!handler) throw new Error(`Handler ausente: ${channel}`)
  return handler({}, ...args)
}

beforeEach(() => {
  mocks.handlers.clear()
  vi.clearAllMocks()
  mainWindow = methods
  mocks.isAnyUninstallInProgress.mockReturnValue(false)
  methods.isMaximized.mockReturnValue(false)
  methods.isFullScreen.mockReturnValue(false)
  registerWindowIpc(ctx)
})

describe('window:minimize / window:maximize', () => {
  it('minimiza a janela principal', () => {
    call('window:minimize')
    expect(methods.minimize).toHaveBeenCalledTimes(1)
  })

  it('sem janela não lança', () => {
    mainWindow = null
    expect(() => call('window:minimize')).not.toThrow()
    expect(() => call('window:maximize')).not.toThrow()
  })

  it('maximize alterna entre maximizar e restaurar', () => {
    call('window:maximize')
    expect(methods.maximize).toHaveBeenCalledTimes(1)

    methods.isMaximized.mockReturnValue(true)
    call('window:maximize')
    expect(methods.unmaximize).toHaveBeenCalledTimes(1)
  })
})

describe('window:set-full-screen', () => {
  it('entra e sai da tela cheia com booleano', () => {
    methods.isFullScreen.mockReturnValue(false)
    call('window:set-full-screen', true)
    expect(methods.setFullScreen).toHaveBeenLastCalledWith(true)

    methods.isFullScreen.mockReturnValue(true)
    call('window:set-full-screen', false)
    expect(methods.setFullScreen).toHaveBeenLastCalledWith(false)
    expect(methods.setFullScreen).toHaveBeenCalledTimes(2)
  })

  it('estado já igual ao pedido não chama de novo (idempotente)', () => {
    methods.isFullScreen.mockReturnValue(true)
    call('window:set-full-screen', true)
    expect(methods.setFullScreen).not.toHaveBeenCalled()

    methods.isFullScreen.mockReturnValue(false)
    call('window:set-full-screen', false)
    expect(methods.setFullScreen).not.toHaveBeenCalled()
  })

  it('ignora valores que não são booleano', () => {
    for (const value of ['true', 'false', 1, 0, {}, [], null, undefined]) {
      call('window:set-full-screen', value)
    }
    expect(methods.setFullScreen).not.toHaveBeenCalled()
  })

  it('durante desinstalação é inerte', () => {
    mocks.isAnyUninstallInProgress.mockReturnValue(true)
    call('window:set-full-screen', true)
    expect(methods.setFullScreen).not.toHaveBeenCalled()
  })

  it('sem janela não lança', () => {
    mainWindow = null
    expect(() => call('window:set-full-screen', true)).not.toThrow()
    expect(methods.setFullScreen).not.toHaveBeenCalled()
  })
})

describe('window:close', () => {
  it('durante desinstalação é inerte', () => {
    mocks.isAnyUninstallInProgress.mockReturnValue(true)
    call('window:close')
    expect(methods.hide).not.toHaveBeenCalled()
  })

  it('sem janela não lança', () => {
    mainWindow = null
    expect(() => call('window:close')).not.toThrow()
  })

  it('oculta para a bandeja no fluxo normal', () => {
    call('window:close')
    expect(methods.hide).toHaveBeenCalledTimes(1)
  })
})
