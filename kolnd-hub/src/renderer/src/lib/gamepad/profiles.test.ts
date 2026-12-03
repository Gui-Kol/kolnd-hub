import { describe, it, expect } from 'vitest'
import { AXIS_DEADZONE, GAMEPAD_PROFILES, STANDARD_MAPPING } from './profiles'
import type { GamepadAction, GamepadProfile } from './types'

const PROFILES = Object.keys(GAMEPAD_PROFILES) as GamepadProfile[]

const EXPECTED_MAPPING: Record<GamepadAction, number> = {
  confirm: 0,
  back: 1,
  tab_prev: 4,
  tab_next: 5,
  options: 8,
  menu: 9,
  stick_left: 10,
  stick_right: 11,
  up: 12,
  down: 13,
  left: 14,
  right: 15
}

describe('STANDARD_MAPPING', () => {
  it('usa os índices do mapeamento standard da Gamepad API', () => {
    expect(STANDARD_MAPPING).toEqual(EXPECTED_MAPPING)
  })

  it('todos os índices ficam entre 0 e 15 (Guide/16 é proibido)', () => {
    for (const index of Object.values(STANDARD_MAPPING)) {
      expect(index).toBeGreaterThanOrEqual(0)
      expect(index).toBeLessThanOrEqual(15)
    }
  })

  it('mapeia as 12 ações', () => {
    expect(Object.keys(STANDARD_MAPPING)).toHaveLength(12)
  })
})

describe('GAMEPAD_PROFILES', () => {
  it('cobre os quatro perfis', () => {
    expect(PROFILES.sort()).toEqual(['generic', 'playstation', 'switch', 'xbox'])
  })

  it('todos os perfis reutilizam o mapeamento padrão', () => {
    for (const profile of PROFILES) {
      expect(GAMEPAD_PROFILES[profile].mapping).toEqual(STANDARD_MAPPING)
      expect(GAMEPAD_PROFILES[profile].label).toBeTruthy()
    }
  })

  it('mutação do mapping de um perfil não vaza para os outros', () => {
    expect(GAMEPAD_PROFILES.xbox.mapping).not.toBe(GAMEPAD_PROFILES.playstation.mapping)
    expect(GAMEPAD_PROFILES.xbox.mapping).not.toBe(STANDARD_MAPPING)
  })

  it('expõe a deadzone fixa de 0,5', () => {
    expect(AXIS_DEADZONE).toBe(0.5)
  })
})
