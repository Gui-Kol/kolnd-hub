import { describe, expect, it } from 'vitest'
import { formatBytes } from './formatBytes'

describe('formatBytes', () => {
  it('devolve o fallback padrão para valores inválidos', () => {
    expect(formatBytes(0)).toBe('0 MB')
    expect(formatBytes(null)).toBe('0 MB')
    expect(formatBytes(undefined)).toBe('0 MB')
    expect(formatBytes(Number.NaN)).toBe('0 MB')
    expect(formatBytes(Number.POSITIVE_INFINITY)).toBe('0 MB')
  })

  it('respeita o fallback customizado para valores inválidos', () => {
    expect(formatBytes(null, '—')).toBe('—')
    expect(formatBytes(undefined, '—')).toBe('—')
    expect(formatBytes(0, '—')).toBe('—')
    expect(formatBytes(Number.NaN, '—')).toBe('—')
  })

  it('devolve o fallback para valores negativos', () => {
    expect(formatBytes(-1)).toBe('0 MB')
    expect(formatBytes(-(1024 ** 3), '—')).toBe('—')
  })

  it('formata KB inteiro (mínimo 1) abaixo de 1 MiB', () => {
    expect(formatBytes(1024)).toBe('1 KB')
    expect(formatBytes(1536)).toBe('2 KB')
    expect(formatBytes(1024 ** 2 - 1)).toBe('1.024 KB')
  })

  it('formata MB com 1 casa decimal', () => {
    expect(formatBytes(1024 ** 2)).toBe('1,0 MB')
    expect(formatBytes(1.5 * 1024 ** 2)).toBe('1,5 MB')
    expect(formatBytes(512 * 1024 ** 2)).toBe('512,0 MB')
  })

  it('formata GB com 2 casas decimais', () => {
    expect(formatBytes(1024 ** 3)).toBe('1,00 GB')
    expect(formatBytes(1.5 * 1024 ** 3)).toBe('1,50 GB')
  })

  it('não introduz unidade TB — 1 TB continua em GB', () => {
    expect(formatBytes(1024 ** 4)).toBe('1.024,00 GB')
  })

  it('usa vírgula como separador decimal', () => {
    expect(formatBytes(1.5 * 1024 ** 3)).toBe('1,50 GB')
    expect(formatBytes(1.5 * 1024 ** 2)).toBe('1,5 MB')
  })
})
