import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { GameSuspensionStatus } from '../../shared/gameSuspension'

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  setPrefs: vi.fn(),
  getStatus: vi.fn(),
  apply: vi.fn()
}))

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, handler: (...args: unknown[]) => unknown) => {
      mocks.handlers.set(channel, handler)
    }
  }
}))
vi.mock('../store', () => ({ setGameSuspensionPrefs: mocks.setPrefs }))
vi.mock('../gameSuspension', () => ({
  applyGameSuspensionPrefs: mocks.apply,
  getGameSuspensionStatus: mocks.getStatus
}))

import { registerGameSuspensionIpc } from './gameSuspension'

const STATUS: GameSuspensionStatus = {
  prefs: { enabled: false, notifyOnEnter: false },
  suspended: false,
  since: null,
  gameCount: 0,
  skipped: { 'ram-auto': 0, saude: 0 },
  lastSession: null
}

beforeEach(() => {
  mocks.handlers.clear()
  mocks.setPrefs.mockReset()
  mocks.getStatus.mockReset()
  mocks.apply.mockReset()
  mocks.setPrefs.mockReturnValue({ success: true })
  mocks.getStatus.mockReturnValue(STATUS)
})

describe('registerGameSuspensionIpc', () => {
  it('registra game-suspension:get/set', () => {
    registerGameSuspensionIpc()
    expect(mocks.handlers.has('game-suspension:get')).toBe(true)
    expect(mocks.handlers.has('game-suspension:set')).toBe(true)
  })

  it('get sem argumentos devolve o status; argumento extra é erro claro', () => {
    registerGameSuspensionIpc()
    const handler = mocks.handlers.get('game-suspension:get')
    expect(handler?.({})).toEqual(STATUS)
    expect(() => handler?.({}, 'extra')).toThrow('Requisição inválida.')
  })

  it('set aceita apenas enabled+notifyOnEnter booleanos', () => {
    registerGameSuspensionIpc()
    const handler = mocks.handlers.get('game-suspension:set')

    expect(() => handler?.({}, { enabled: true, notifyOnEnter: false }, 'extra')).toThrow(
      'Requisição inválida.'
    )
    expect(() => handler?.({}, null)).toThrow('Preferências da suspensão inválidas.')
    expect(() => handler?.({}, ['enabled'])).toThrow('Preferências da suspensão inválidas.')
    expect(() => handler?.({}, { enabled: true })).toThrow('Preferências da suspensão inválidas.')
    expect(() => handler?.({}, { enabled: true, notifyOnEnter: false, extra: true })).toThrow(
      'Preferências da suspensão inválidas.'
    )
    expect(() => handler?.({}, { enabled: 'sim', notifyOnEnter: false })).toThrow(
      'Preferências da suspensão inválidas.'
    )
    expect(mocks.setPrefs).not.toHaveBeenCalled()
    expect(mocks.apply).not.toHaveBeenCalled()
  })

  it('set válido grava, aplica a preferência e devolve o status', () => {
    registerGameSuspensionIpc()
    const handler = mocks.handlers.get('game-suspension:set')
    const result = handler?.({}, { enabled: true, notifyOnEnter: true })

    expect(mocks.setPrefs).toHaveBeenCalledWith({ enabled: true, notifyOnEnter: true })
    expect(mocks.apply).toHaveBeenCalledTimes(1)
    expect(result).toEqual({ success: true, status: STATUS })
  })

  it('set com falha do store não aplica nem esconde o erro', () => {
    mocks.setPrefs.mockReturnValue({ success: false, error: 'disco cheio' })
    registerGameSuspensionIpc()
    const handler = mocks.handlers.get('game-suspension:set')
    const result = handler?.({}, { enabled: true, notifyOnEnter: false })

    expect(mocks.apply).not.toHaveBeenCalled()
    expect(result).toEqual({ success: false, error: 'disco cheio', status: STATUS })
  })
})
