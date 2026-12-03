import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('./logger', () => ({ logger: { warn: vi.fn() } }))

import {
  computeEventLoopDrift,
  isEventLoopWatchdogEnabled,
  startEventLoopWatchdog
} from './eventLoopWatchdog'

afterEach(() => {
  vi.useRealTimers()
})

describe('computeEventLoopDrift', () => {
  it('mede apenas o atraso além do intervalo', () => {
    expect(computeEventLoopDrift(1000, 900, 100)).toBe(0)
    expect(computeEventLoopDrift(1100, 1000, 100)).toBe(0)
    expect(computeEventLoopDrift(2000, 1000, 100)).toBe(900)
    expect(computeEventLoopDrift(1000, 950, 100)).toBe(0) // adiantado nunca é negativo
  })

  it('usa 100 ms como intervalo padrão', () => {
    expect(computeEventLoopDrift(500, 300)).toBe(100)
  })
})

describe('isEventLoopWatchdogEnabled', () => {
  it('liga em dev e com log em debug; desliga em produção com log info', () => {
    expect(isEventLoopWatchdogEnabled(false, 'info')).toBe(true)
    expect(isEventLoopWatchdogEnabled(true, 'debug')).toBe(true)
    expect(isEventLoopWatchdogEnabled(true, ' DEBUG ')).toBe(true)
    expect(isEventLoopWatchdogEnabled(true, 'info')).toBe(false)
    expect(isEventLoopWatchdogEnabled(true, undefined)).toBe(false)
  })
})

describe('startEventLoopWatchdog', () => {
  it('não cria timer quando desabilitado', () => {
    vi.useFakeTimers()
    const warn = vi.fn()
    const stop = startEventLoopWatchdog({ enabled: false, logger: { warn } })
    vi.advanceTimersByTime(1000)
    expect(warn).not.toHaveBeenCalled()
    expect(() => stop()).not.toThrow()
  })

  it('loga stalls acima de 100 ms com throttle de 1 por segundo', () => {
    vi.useFakeTimers()
    let now = 0
    const warn = vi.fn()
    const stop = startEventLoopWatchdog({
      enabled: true,
      logger: { warn },
      now: () => now
    })

    // Tick normal: sem stall.
    vi.advanceTimersByTime(100)
    expect(warn).not.toHaveBeenCalled()

    // Main travado por ~900 ms → primeiro aviso.
    now = 1000
    vi.advanceTimersByTime(100)
    expect(warn).toHaveBeenCalledTimes(1)
    expect(warn).toHaveBeenCalledWith('perf', 'event loop travado por 900 ms')

    // Novo stall 500 ms depois do aviso → suprimido pelo throttle.
    now = 1100
    vi.advanceTimersByTime(100)
    now = 1500
    vi.advanceTimersByTime(100)
    expect(warn).toHaveBeenCalledTimes(1)

    // Passado mais de 1 s desde o último aviso → loga de novo.
    now = 1600
    vi.advanceTimersByTime(100)
    now = 2600
    vi.advanceTimersByTime(100)
    expect(warn).toHaveBeenCalledTimes(2)

    stop()
  })
})
