import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { RamCleanupEntry, RamOptimizeResult } from '../shared/ram'

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  getRamCleanupHistory: vi.fn(),
  setRamCleanupHistory: vi.fn(),
  warn: vi.fn()
}))

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, handler: (...args: unknown[]) => unknown) => {
      mocks.handlers.set(channel, handler)
    }
  }
}))
vi.mock('./store', () => ({
  getRamCleanupHistory: mocks.getRamCleanupHistory,
  setRamCleanupHistory: mocks.setRamCleanupHistory
}))
vi.mock('./logger', () => ({
  logger: { info: vi.fn(), warn: mocks.warn, error: vi.fn() }
}))

import { buildRamCleanupEntry, recordRamCleanup, registerRamHistoryIpc } from './ramHistory'

function trimResult(overrides: Partial<RamOptimizeResult> = {}): RamOptimizeResult {
  return {
    ok: true,
    mode: 'trim',
    freedBytes: 200,
    beforeAvailableBytes: 1_000,
    afterAvailableBytes: 1_200,
    skipped: 0,
    errors: 0,
    ...overrides
  }
}

function oldEntry(id: string, at: string): RamCleanupEntry {
  return {
    id,
    at,
    origin: 'auto',
    mode: 'trim',
    trigger: 'automatica',
    ok: true,
    freedBytes: 0,
    beforeAvailableBytes: null,
    afterAvailableBytes: null,
    freedPercent: null
  }
}

beforeEach(() => {
  mocks.handlers.clear()
  mocks.getRamCleanupHistory.mockReset()
  mocks.setRamCleanupHistory.mockReset()
  mocks.warn.mockReset()
  mocks.getRamCleanupHistory.mockReturnValue([])
  mocks.setRamCleanupHistory.mockReturnValue(true)
})

describe('buildRamCleanupEntry', () => {
  it('monta a entrada manual com métricas e percentual', () => {
    const entry = buildRamCleanupEntry(trimResult(), 'manual')

    expect(entry).toMatchObject({
      origin: 'manual',
      trigger: 'manual',
      mode: 'trim',
      ok: true,
      freedBytes: 200,
      beforeAvailableBytes: 1_000,
      afterAvailableBytes: 1_200,
      freedPercent: 20
    })
    expect(entry.id).toBeTruthy()
    expect(Number.isNaN(Date.parse(entry.at))).toBe(false)
    expect(entry.cancelled).toBeUndefined()
    expect(entry.error).toBeUndefined()
  })

  it('usa o rótulo "automatica" para a origem automática', () => {
    const entry = buildRamCleanupEntry(trimResult(), 'auto')
    expect(entry.origin).toBe('auto')
    expect(entry.trigger).toBe('automatica')
  })

  it('freedPercent é null sem leitura antes ou com antes = 0', () => {
    expect(
      buildRamCleanupEntry(trimResult({ beforeAvailableBytes: null }), 'manual').freedPercent
    ).toBeNull()
    expect(
      buildRamCleanupEntry(trimResult({ beforeAvailableBytes: 0 }), 'manual').freedPercent
    ).toBeNull()
    expect(buildRamCleanupEntry(trimResult({ freedBytes: 0 }), 'manual').freedPercent).toBe(0)
  })

  it('preserva falha/cancelamento e corta o erro em 120 caracteres', () => {
    const entry = buildRamCleanupEntry(
      trimResult({
        ok: false,
        cancelled: true,
        mode: 'purge',
        freedBytes: 0,
        afterAvailableBytes: null,
        error: 'x'.repeat(500)
      }),
      'manual'
    )

    expect(entry.ok).toBe(false)
    expect(entry.cancelled).toBe(true)
    expect(entry.mode).toBe('purge')
    expect(entry.afterAvailableBytes).toBeNull()
    expect(entry.error).toHaveLength(120)
  })
})

describe('recordRamCleanup', () => {
  it('prepende a entrada no histórico persistido', () => {
    mocks.getRamCleanupHistory.mockReturnValue([oldEntry('old-1', '2020-01-01T00:00:00.000Z')])

    recordRamCleanup(trimResult(), 'manual')

    expect(mocks.setRamCleanupHistory).toHaveBeenCalledTimes(1)
    const saved = mocks.setRamCleanupHistory.mock.calls[0][0] as RamCleanupEntry[]
    expect(saved).toHaveLength(2)
    expect(saved[1].id).toBe('old-1')
    expect(saved[0].origin).toBe('manual')
    expect(saved[0].at > saved[1].at).toBe(true)
  })

  it('mantém no máximo 5 entradas, descartando a mais antiga', () => {
    mocks.getRamCleanupHistory.mockReturnValue([
      oldEntry('old-0', '2020-01-05T00:00:00.000Z'),
      oldEntry('old-1', '2020-01-04T00:00:00.000Z'),
      oldEntry('old-2', '2020-01-03T00:00:00.000Z'),
      oldEntry('old-3', '2020-01-02T00:00:00.000Z'),
      oldEntry('old-4', '2020-01-01T00:00:00.000Z')
    ])

    recordRamCleanup(trimResult(), 'auto')

    const saved = mocks.setRamCleanupHistory.mock.calls[0][0] as RamCleanupEntry[]
    expect(saved).toHaveLength(5)
    expect(saved[0].origin).toBe('auto')
    expect(saved[4].id).toBe('old-3')
    expect(saved.some((entry) => entry.id === 'old-4')).toBe(false)
  })

  it('nunca lança quando o store falha (best-effort)', () => {
    mocks.getRamCleanupHistory.mockImplementation(() => {
      throw new Error('disco cheio')
    })

    expect(() => recordRamCleanup(trimResult(), 'manual')).not.toThrow()
    expect(mocks.warn).toHaveBeenCalled()
    expect(mocks.setRamCleanupHistory).not.toHaveBeenCalled()
  })

  it('avisa quando o setter devolve false', () => {
    mocks.setRamCleanupHistory.mockReturnValue(false)

    expect(() => recordRamCleanup(trimResult(), 'manual')).not.toThrow()
    expect(mocks.warn).toHaveBeenCalled()
  })
})

describe('registerRamHistoryIpc', () => {
  it('expõe ram:cleanup-history e devolve o histórico do store', () => {
    const history = [oldEntry('old-1', '2020-01-01T00:00:00.000Z')]
    mocks.getRamCleanupHistory.mockReturnValue(history)
    registerRamHistoryIpc()

    const handler = mocks.handlers.get('ram:cleanup-history')
    expect(handler).toBeTypeOf('function')
    expect(handler?.()).toEqual(history)
  })

  it('ignora argumentos extras e registra aviso', () => {
    registerRamHistoryIpc()

    const handler = mocks.handlers.get('ram:cleanup-history')
    expect(handler?.({}, 'extra', 42)).toEqual([])
    expect(mocks.warn).toHaveBeenCalled()
  })
})
