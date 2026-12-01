import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { MemoryConfig } from '../../shared/config'
import { IPC } from '../../shared/ipc'
import { trustedEvent } from './testing'

const emptyMemory = (): MemoryConfig => ({
  enabled: true,
  autoExtract: true,
  lastConsolidationAt: null,
  note: ''
})

const state = vi.hoisted(() => {
  const memory: MemoryConfig = {
    enabled: true,
    autoExtract: true,
    lastConsolidationAt: null,
    note: ''
  }
  const setResult: { success: boolean; error?: string } = { success: true }
  return {
    handlers: new Map<string, (event: unknown, payload: unknown) => unknown>(),
    memory,
    audit: vi.fn(),
    snapshotThrows: false,
    setResult
  }
})

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, handler: (event: unknown, payload: unknown) => unknown) => {
      state.handlers.set(channel, handler)
    }
  }
}))

vi.mock('../store', () => ({
  isStoreKey: (value: unknown) => value === 'memory',
  getStoreSnapshot: () => {
    if (state.snapshotThrows) throw new Error('store indisponível')
    return { memory: state.memory }
  },
  setStoreValue: (_key: string, value: unknown) => {
    if (state.setResult.success) state.memory = value as MemoryConfig
    return state.setResult
  }
}))

vi.mock('../memory/instance', () => ({
  getMemoryRuntime: () => ({ auditConfigChange: state.audit })
}))

const { registerStoreIpc } = await import('./store')

function handler(channel: string): (payload: unknown) => unknown {
  const found = state.handlers.get(channel)
  if (!found) throw new Error(`handler ausente: ${channel}`)
  return (payload) => found(trustedEvent(), payload)
}

beforeEach(() => {
  state.handlers.clear()
  state.audit.mockReset()
  state.snapshotThrows = false
  state.setResult = { success: true }
  state.memory = emptyMemory()
  registerStoreIpc()
})

describe('IPC do store', () => {
  it('store:get devolve a chave normalizada', () => {
    expect(handler(IPC.storeGet)({ key: 'memory' })).toEqual({
      ok: true,
      key: 'memory',
      value: emptyMemory()
    })
    expect(handler(IPC.storeGet)({ key: 'nope' })).toMatchObject({ ok: false })
    expect(handler(IPC.storeGet)(undefined)).toMatchObject({ ok: false })
    expect(handler(IPC.storeGet)(['memory'])).toMatchObject({ ok: false })
  })

  it('store:get converte falha do snapshot em erro', () => {
    state.snapshotThrows = true
    expect(handler(IPC.storeGet)({ key: 'memory' })).toEqual({
      ok: false,
      error: 'store indisponível'
    })
  })

  it('store:set de memory persiste e audita pausa', () => {
    const result = handler(IPC.storeSet)({
      key: 'memory',
      value: { ...emptyMemory(), enabled: false }
    })

    expect(result).toEqual({ ok: true })
    expect(state.memory.enabled).toBe(false)
    expect(state.audit).toHaveBeenCalledWith(emptyMemory(), { ...emptyMemory(), enabled: false })
  })

  it('store:set recusa payload e propaga falha de gravação', () => {
    expect(handler(IPC.storeSet)({ key: 'theme', value: {} })).toMatchObject({ ok: false })
    expect(handler(IPC.storeSet)(null)).toMatchObject({ ok: false })

    state.setResult = { success: false, error: 'disco cheio' }
    expect(handler(IPC.storeSet)({ key: 'memory', value: state.memory })).toEqual({
      ok: false,
      error: 'disco cheio'
    })

    state.setResult = { success: false }
    expect(handler(IPC.storeSet)({ key: 'memory', value: state.memory })).toEqual({
      ok: false,
      error: 'Falha ao salvar a configuração.'
    })
    expect(state.audit).not.toHaveBeenCalled()
  })

  it('falha da auditoria não derruba a resposta', () => {
    state.audit.mockImplementation(() => {
      throw new Error('auditoria quebrada')
    })

    expect(
      handler(IPC.storeSet)({
        key: 'memory',
        value: { enabled: false, autoExtract: false, lastConsolidationAt: null, note: '' }
      })
    ).toEqual({ ok: true })
  })
})
