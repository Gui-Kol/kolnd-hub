import { describe, expect, it } from 'vitest'
import {
  formatClockTime,
  formatRemaining,
  MAX_SHUTDOWN_MINUTES,
  MIN_SHUTDOWN_MINUTES,
  normalizeShutdownMinutes,
  remainingSeconds
} from './power'

describe('remainingSeconds', () => {
  it('arredonda para cima e nunca fica negativo', () => {
    expect(remainingSeconds(1_000_000, 999_000)).toBe(1)
    expect(remainingSeconds(1_000_000, 999_001)).toBe(1)
    expect(remainingSeconds(1_000_000, 999_999)).toBe(1)
    expect(remainingSeconds(1_000_000, 1_000_000)).toBe(0)
    expect(remainingSeconds(1_000_000, 1_005_000)).toBe(0)
  })

  it('sem deadline (ou com valores inválidos) devolve null', () => {
    expect(remainingSeconds(null, 1_000_000)).toBeNull()
    expect(remainingSeconds(Number.NaN, 1_000_000)).toBeNull()
    expect(remainingSeconds(1_000_000, Number.NaN)).toBeNull()
  })
})

describe('formatRemaining', () => {
  it('mostra horas e minutos só quando existem', () => {
    expect(formatRemaining(2 * 3600 + 59 * 60)).toBe('2 h 59 min')
    expect(formatRemaining(2 * 3600)).toBe('2 h')
    expect(formatRemaining(45 * 60)).toBe('45 min')
    expect(formatRemaining(59)).toBe('1 min')
    expect(formatRemaining(0)).toBe('0 min')
  })

  it('arredonda segundos residuais para cima em minutos', () => {
    expect(formatRemaining(61)).toBe('2 min')
    expect(formatRemaining(3601)).toBe('1 h 1 min')
    expect(formatRemaining(Number.NaN)).toBe('0 min')
  })
})

describe('formatClockTime', () => {
  it('devolve HH:MM local com zero à esquerda', () => {
    const local = new Date(2026, 10, 30, 7, 5)
    expect(formatClockTime(local.getTime())).toBe('07:05')

    const evening = new Date(2026, 10, 30, 23, 59)
    expect(formatClockTime(evening.getTime())).toBe('23:59')
  })

  it('valor inválido vira placeholder', () => {
    expect(formatClockTime(Number.NaN)).toBe('--:--')
  })
})

describe('normalizeShutdownMinutes', () => {
  it('converte horas e minutos em minutos totais', () => {
    expect(normalizeShutdownMinutes(0, 1)).toBe(MIN_SHUTDOWN_MINUTES)
    expect(normalizeShutdownMinutes(0, 45)).toBe(45)
    expect(normalizeShutdownMinutes(2, 59)).toBe(179)
    expect(normalizeShutdownMinutes(24, 0)).toBe(MAX_SHUTDOWN_MINUTES)
  })

  it('recusa campos fora da faixa, frações e tipos errados', () => {
    expect(normalizeShutdownMinutes(0, 0)).toBeNull()
    expect(normalizeShutdownMinutes(24, 1)).toBeNull()
    expect(normalizeShutdownMinutes(25, 0)).toBeNull()
    expect(normalizeShutdownMinutes(0, 60)).toBeNull()
    expect(normalizeShutdownMinutes(-1, 30)).toBeNull()
    expect(normalizeShutdownMinutes(1.5, 0)).toBeNull()
    expect(normalizeShutdownMinutes(0, 1.5)).toBeNull()
    expect(normalizeShutdownMinutes('3', 0)).toBeNull()
    expect(normalizeShutdownMinutes(0, '30')).toBeNull()
    expect(normalizeShutdownMinutes(Number.NaN, 0)).toBeNull()
  })
})
