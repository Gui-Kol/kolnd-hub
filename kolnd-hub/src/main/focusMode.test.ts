import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { IpcContext } from './ipc/lifecycle'

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  getFocusModeConfig: vi.fn(),
  setFocusModeActive: vi.fn(),
  setFocusAutoExit: vi.fn(),
  send: vi.fn(),
  logWarn: vi.fn()
}))

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, handler: (...args: unknown[]) => unknown) => {
      mocks.handlers.set(channel, handler)
    }
  }
}))
vi.mock('./store', () => ({
  getFocusModeConfig: mocks.getFocusModeConfig,
  setFocusModeActive: mocks.setFocusModeActive,
  setFocusAutoExit: mocks.setFocusAutoExit
}))
vi.mock('./logger', () => ({
  logger: { info: vi.fn(), warn: mocks.logWarn, error: vi.fn(), debug: vi.fn() }
}))

import {
  applyFocusAutoExit,
  applyFocusModeActive,
  getFocusModeStatus,
  isFocusModeActive,
  registerFocusModeIpc,
  resetFocusModeForTests,
  shouldSuppressHubNotification,
  toggleFocusMode
} from './focusMode'

const ctx = {
  getMainWindow: () => ({ isDestroyed: () => false, webContents: { send: mocks.send } })
} as unknown as IpcContext

function call(channel: string, ...args: unknown[]): unknown {
  const handler = mocks.handlers.get(channel)
  if (!handler) throw new Error(`Handler ausente: ${channel}`)
  return handler({}, ...args)
}

beforeEach(() => {
  resetFocusModeForTests()
  mocks.handlers.clear()
  vi.clearAllMocks()
  mocks.getFocusModeConfig.mockReturnValue({ ativo: false, sairNoFimDoJogo: true })
  mocks.setFocusModeActive.mockReturnValue({ success: true })
  mocks.setFocusAutoExit.mockReturnValue({ success: true })
})

describe('registerFocusModeIpc', () => {
  it('começa desligado por padrão e registra os três canais', () => {
    registerFocusModeIpc(ctx)
    expect(getFocusModeStatus()).toEqual({ ativo: false, sairNoFimDoJogo: true })
    expect([...mocks.handlers.keys()].sort()).toEqual([
      'focus:get',
      'focus:set-active',
      'focus:set-auto-exit'
    ])
  })

  it('restaura o estado persistido ao registrar', () => {
    mocks.getFocusModeConfig.mockReturnValue({ ativo: true, sairNoFimDoJogo: false })
    registerFocusModeIpc(ctx)
    expect(getFocusModeStatus()).toEqual({ ativo: true, sairNoFimDoJogo: false })
  })

  it('focus:get rejeita argumentos', () => {
    registerFocusModeIpc(ctx)
    expect(call('focus:get')).toEqual({ ativo: false, sairNoFimDoJogo: true })
    expect(() => call('focus:get', 'extra')).toThrow('Requisição inválida.')
  })
})

describe('estado e persistência', () => {
  it('toggle persiste, emite focus:changed e reflete no gate', () => {
    registerFocusModeIpc(ctx)
    const next = toggleFocusMode()

    expect(next).toEqual({ ativo: true, sairNoFimDoJogo: true })
    expect(mocks.setFocusModeActive).toHaveBeenCalledWith(true)
    expect(mocks.send).toHaveBeenCalledWith('focus:changed', {
      ativo: true,
      sairNoFimDoJogo: true
    })
    expect(isFocusModeActive()).toBe(true)
    expect(shouldSuppressHubNotification()).toBe(true)
  })

  it('auto-saída persiste preservando o estado ativo', () => {
    registerFocusModeIpc(ctx)
    applyFocusModeActive(true)
    const next = applyFocusAutoExit(false)

    expect(next).toEqual({ ativo: true, sairNoFimDoJogo: false })
    expect(mocks.setFocusAutoExit).toHaveBeenCalledWith(false)
    expect(mocks.send).toHaveBeenLastCalledWith('focus:changed', {
      ativo: true,
      sairNoFimDoJogo: false
    })
  })

  it('IPC set-active/set-auto-exit exigem boolean estrito', () => {
    registerFocusModeIpc(ctx)
    expect(() => call('focus:set-active', 'sim')).toThrow('Requisição inválida.')
    expect(() => call('focus:set-auto-exit', 1)).toThrow('Requisição inválida.')
    expect(() => call('focus:set-active', true, 'extra')).toThrow('Requisição inválida.')
    expect(getFocusModeStatus()).toEqual({ ativo: false, sairNoFimDoJogo: true })
  })

  it('falha do store não derruba a sessão: estado vale na sessão e só loga', () => {
    registerFocusModeIpc(ctx)
    mocks.setFocusModeActive.mockReturnValue({ success: false, error: 'disco cheio' })

    expect(() => applyFocusModeActive(true)).not.toThrow()
    expect(getFocusModeStatus().ativo).toBe(true)
    expect(mocks.logWarn).toHaveBeenCalled()
  })

  it('resetFocusModeForTests volta ao default e encerra o contexto', () => {
    registerFocusModeIpc(ctx)
    applyFocusModeActive(true)
    resetFocusModeForTests()
    expect(getFocusModeStatus()).toEqual({ ativo: false, sairNoFimDoJogo: true })
    expect(shouldSuppressHubNotification()).toBe(false)
  })
})
