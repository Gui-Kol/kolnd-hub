import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  listStartupItems: vi.fn(),
  removeStartupItem: vi.fn(),
  addStartupItem: vi.fn(),
  removeStartupItemsBatch: vi.fn(),
  addStartupItemsBatch: vi.fn(),
  toggleStartupItem: vi.fn()
}))

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, handler: (...args: unknown[]) => unknown) => {
      mocks.handlers.set(channel, handler)
    }
  }
}))
vi.mock('../startupManager', () => ({
  listStartupItems: mocks.listStartupItems,
  removeStartupItem: mocks.removeStartupItem,
  addStartupItem: mocks.addStartupItem,
  removeStartupItemsBatch: mocks.removeStartupItemsBatch,
  addStartupItemsBatch: mocks.addStartupItemsBatch,
  toggleStartupItem: mocks.toggleStartupItem
}))

import { registerStartupIpc } from './startup'
import type { IpcContext } from './lifecycle'

const ctx = {} as IpcContext

function call(channel: string, payload?: unknown): unknown {
  const handler = mocks.handlers.get(channel)
  if (!handler) throw new Error(`Handler ausente: ${channel}`)
  return payload === undefined ? handler({}) : handler({}, payload)
}

beforeEach(() => {
  mocks.handlers.clear()
  vi.clearAllMocks()
  registerStartupIpc(ctx)
})

describe('startup IPC', () => {
  it('startup:list devolve os itens', () => {
    mocks.listStartupItems.mockReturnValue([{ name: 'A' }])
    expect(call('startup:list')).toEqual([{ name: 'A' }])
  })

  it('startup:toggle valida o payload e encaminha ao main', () => {
    mocks.toggleStartupItem.mockReturnValue({ success: true, status: 'disabled' })
    expect(call('startup:toggle', { id: 'registro:usuario:App', enabled: false })).toEqual({
      success: true,
      status: 'disabled'
    })
    expect(mocks.toggleStartupItem).toHaveBeenCalledWith({
      id: 'registro:usuario:App',
      enabled: false
    })
  })

  it('startup:toggle recusa chaves extras sem chamar o main', () => {
    const result = call('startup:toggle', {
      id: 'registro:usuario:App',
      enabled: false,
      extra: 1
    })
    expect(result).toMatchObject({ success: false })
    expect(mocks.toggleStartupItem).not.toHaveBeenCalled()
  })

  it('startup:toggle recusa argumentos extras no IPC', () => {
    const handler = mocks.handlers.get('startup:toggle')
    if (!handler) throw new Error('Handler ausente: startup:toggle')
    expect(handler({}, { id: 'registro:usuario:App', enabled: true }, 'extra')).toMatchObject({
      success: false
    })
    expect(mocks.toggleStartupItem).not.toHaveBeenCalled()
  })

  it('startup:toggle recusa UWP e id inválido', () => {
    expect(call('startup:toggle', { id: 'uwp:Pacote:Task', enabled: true })).toMatchObject({
      success: false
    })
    expect(call('startup:toggle', { id: '', enabled: true })).toMatchObject({ success: false })
    expect(mocks.toggleStartupItem).not.toHaveBeenCalled()
  })

  it('startup:remove encaminha o item', () => {
    const item = { location: 'registry', scope: 'user', name: 'App' }
    mocks.removeStartupItem.mockReturnValue({ success: true })
    expect(call('startup:remove', item)).toEqual({ success: true })
    expect(mocks.removeStartupItem).toHaveBeenCalledWith(item)
  })

  it('startup:add encaminha o item', () => {
    const item = { name: 'App', path: 'C:\\app.exe' }
    mocks.addStartupItem.mockReturnValue({ success: true })
    expect(call('startup:add', item)).toEqual({ success: true })
    expect(mocks.addStartupItem).toHaveBeenCalledWith(item)
  })

  it('startup:removeBatch encaminha a lista', () => {
    const items = [{ location: 'l', scope: 's', name: 'n' }]
    mocks.removeStartupItemsBatch.mockReturnValue({ success: true, removed: 1 })
    expect(call('startup:removeBatch', items)).toEqual({ success: true, removed: 1 })
    expect(mocks.removeStartupItemsBatch).toHaveBeenCalledWith(items)
  })

  it('startup:addBatch encaminha a lista', () => {
    const items = [{ name: 'n', path: 'p' }]
    mocks.addStartupItemsBatch.mockReturnValue({ success: true, added: 1 })
    expect(call('startup:addBatch', items)).toEqual({ success: true, added: 1 })
    expect(mocks.addStartupItemsBatch).toHaveBeenCalledWith(items)
  })
})
