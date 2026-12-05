import { describe, it, expect } from 'vitest'
import { buttonLabel } from './labels'
import type { GamepadProfile } from './types'

const PROFILES: GamepadProfile[] = ['xbox', 'playstation', 'switch', 'generic']

// Índices 12–15 são o D-pad em qualquer perfil.
const DPAD: Record<number, string> = {
  12: 'D-pad ↑',
  13: 'D-pad ↓',
  14: 'D-pad ←',
  15: 'D-pad →'
}

describe('buttonLabel', () => {
  it('cobre os índices 0–16 em todos os perfis', () => {
    for (const profile of PROFILES) {
      for (let index = 0; index <= 16; index++) {
        const label = buttonLabel(index, profile)
        expect(label).toBeTruthy()
        expect(label).not.toBe('—')
        if (DPAD[index]) expect(label).toBe(DPAD[index])
      }
    }
  })

  it('rótulos do Xbox', () => {
    expect(buttonLabel(0, 'xbox')).toBe('A')
    expect(buttonLabel(1, 'xbox')).toBe('B')
    expect(buttonLabel(2, 'xbox')).toBe('X')
    expect(buttonLabel(3, 'xbox')).toBe('Y')
    expect(buttonLabel(4, 'xbox')).toBe('LB')
    expect(buttonLabel(5, 'xbox')).toBe('RB')
    expect(buttonLabel(8, 'xbox')).toBe('View')
    expect(buttonLabel(9, 'xbox')).toBe('Menu')
    expect(buttonLabel(10, 'xbox')).toBe('L3')
    expect(buttonLabel(11, 'xbox')).toBe('R3')
    expect(buttonLabel(16, 'xbox')).toBe('Guide')
  })

  it('rótulos do PlayStation', () => {
    expect(buttonLabel(0, 'playstation')).toBe('✕')
    expect(buttonLabel(1, 'playstation')).toBe('○')
    expect(buttonLabel(2, 'playstation')).toBe('□')
    expect(buttonLabel(3, 'playstation')).toBe('△')
    expect(buttonLabel(4, 'playstation')).toBe('L1')
    expect(buttonLabel(8, 'playstation')).toBe('Create')
    expect(buttonLabel(9, 'playstation')).toBe('Options')
    expect(buttonLabel(16, 'playstation')).toBe('Guide')
  })

  it('rótulos do Switch', () => {
    expect(buttonLabel(0, 'switch')).toBe('B')
    expect(buttonLabel(1, 'switch')).toBe('A')
    expect(buttonLabel(2, 'switch')).toBe('Y')
    expect(buttonLabel(3, 'switch')).toBe('X')
    expect(buttonLabel(4, 'switch')).toBe('L')
    expect(buttonLabel(5, 'switch')).toBe('R')
    expect(buttonLabel(6, 'switch')).toBe('ZL')
    expect(buttonLabel(7, 'switch')).toBe('ZR')
    expect(buttonLabel(8, 'switch')).toBe('−')
    expect(buttonLabel(9, 'switch')).toBe('+')
    expect(buttonLabel(16, 'switch')).toBe('Guide')
  })

  it('rótulos genéricos são numerados a partir de 1', () => {
    expect(buttonLabel(0, 'generic')).toBe('Botão 1')
    expect(buttonLabel(11, 'generic')).toBe('Botão 12')
    expect(buttonLabel(16, 'generic')).toBe('Guide')
  })

  it('índice inválido devolve travessão', () => {
    expect(buttonLabel(-1, 'xbox')).toBe('—')
    expect(buttonLabel(17, 'xbox')).toBe('—')
    expect(buttonLabel(1.5, 'xbox')).toBe('—')
  })
})
