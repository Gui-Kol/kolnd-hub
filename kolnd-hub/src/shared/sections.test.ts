import { describe, expect, it } from 'vitest'
import {
  MAX_APP_SECTIONS,
  MAX_SECTION_NAME_LENGTH,
  SECTION_ICON_KEYS,
  isCustomSectionId,
  normalizeAppSection,
  normalizeAppSections
} from './sections'

describe('isCustomSectionId', () => {
  it('aceita ids custom-<base36> e rejeita grupos fixos/formatos errados', () => {
    expect(isCustomSectionId('custom-abc')).toBe(true)
    expect(isCustomSectionId('custom-a1b2c3')).toBe(true)
    expect(isCustomSectionId('custom-' + 'a'.repeat(24))).toBe(true)
    expect(isCustomSectionId('custom-')).toBe(false)
    expect(isCustomSectionId('custom-' + 'a'.repeat(25))).toBe(false)
    expect(isCustomSectionId('custom-ABC')).toBe(false)
    expect(isCustomSectionId('custom-abc_1')).toBe(false)
    expect(isCustomSectionId('ai')).toBe(false)
    expect(isCustomSectionId(42)).toBe(false)
    expect(isCustomSectionId(null)).toBe(false)
  })
})

describe('normalizeAppSection', () => {
  it('normaliza nome com trim e mantém id/ícone válidos', () => {
    expect(
      normalizeAppSection({ id: 'custom-jogos', name: '  Meus Jogos  ', icon: 'gamepad' })
    ).toEqual({ id: 'custom-jogos', name: 'Meus Jogos', icon: 'gamepad' })
  })

  it('ícone desconhecido cai em layers sem descartar a tabela', () => {
    expect(normalizeAppSection({ id: 'custom-x', name: 'X', icon: 'nao-existe' })).toEqual({
      id: 'custom-x',
      name: 'X',
      icon: 'layers'
    })
  })

  it('id inválido, nome vazio/longo ou entrada não-objeto → null', () => {
    expect(normalizeAppSection({ id: 'ai', name: 'IA', icon: 'cpu' })).toBeNull()
    expect(normalizeAppSection({ id: 'custom-x', name: '   ', icon: 'cpu' })).toBeNull()
    expect(
      normalizeAppSection({
        id: 'custom-x',
        name: 'a'.repeat(MAX_SECTION_NAME_LENGTH + 1),
        icon: 'cpu'
      })
    ).toBeNull()
    expect(normalizeAppSection(null)).toBeNull()
    expect(normalizeAppSection([1, 2])).toBeNull()
  })

  it('nome no limite é aceito', () => {
    const name = 'a'.repeat(MAX_SECTION_NAME_LENGTH)
    expect(normalizeAppSection({ id: 'custom-x', name, icon: 'cpu' })?.name).toBe(name)
  })

  it('todas as chaves de ícone conhecidas são aceitas', () => {
    for (const icon of SECTION_ICON_KEYS) {
      expect(normalizeAppSection({ id: 'custom-x', name: 'X', icon })?.icon).toBe(icon)
    }
  })
})

describe('normalizeAppSections', () => {
  it('não-array → []', () => {
    expect(normalizeAppSections(null)).toEqual([])
    expect(normalizeAppSections('x')).toEqual([])
  })

  it('descarta inválidas e deduplica por id (primeira vence)', () => {
    const out = normalizeAppSections([
      { id: 'custom-a', name: 'A', icon: 'star' },
      { id: 'custom-a', name: 'A2', icon: 'zap' },
      { id: 'ai', name: 'IA', icon: 'cpu' },
      { id: 'custom-b', name: 'B', icon: 'nao-existe' }
    ])
    expect(out).toEqual([
      { id: 'custom-a', name: 'A', icon: 'star' },
      { id: 'custom-b', name: 'B', icon: 'layers' }
    ])
  })

  it('aplica o cap de MAX_APP_SECTIONS mantendo a ordem de entrada', () => {
    const input = Array.from({ length: MAX_APP_SECTIONS + 5 }, (_, i) => ({
      id: `custom-s${i}`,
      name: `Tabela ${i}`,
      icon: 'layers'
    }))
    const out = normalizeAppSections(input)
    expect(out).toHaveLength(MAX_APP_SECTIONS)
    expect(out[0].id).toBe('custom-s0')
    expect(out[MAX_APP_SECTIONS - 1].id).toBe(`custom-s${MAX_APP_SECTIONS - 1}`)
  })
})
