import { describe, it, expect } from 'vitest'
import { firstPressedButton, CAPTURE_MAX_BUTTON } from './capture'

// Helper para montar um estado de botões com os índices pressionados.
const pressed = (...indices: number[]): boolean[] => {
  const states = new Array<boolean>(Math.max(...indices, 0) + 1).fill(false)
  for (const index of indices) states[index] = true
  return states
}

describe('firstPressedButton', () => {
  it('devolve o primeiro botão que passou de solto para pressionado', () => {
    expect(firstPressedButton(pressed(), pressed(0))).toBe(0)
    expect(firstPressedButton(pressed(), pressed(3))).toBe(3)
    expect(firstPressedButton(pressed(0), pressed(0, 5))).toBe(5)
  })

  it('devolve o menor índice quando vários são pressionados no mesmo frame', () => {
    expect(firstPressedButton(pressed(), pressed(7, 2, 11))).toBe(2)
  })

  it('ignora botões que já estavam pressionados ao ativar', () => {
    expect(firstPressedButton(pressed(0), pressed(0))).toBeNull()
    expect(firstPressedButton(pressed(0, 1), pressed(0, 1, 2))).toBe(2)
  })

  it('ignora o Guide/PS (índice 16)', () => {
    expect(CAPTURE_MAX_BUTTON).toBe(15)
    expect(firstPressedButton(pressed(), pressed(16))).toBeNull()
    expect(firstPressedButton(pressed(), pressed(16, 4))).toBe(4)
  })

  it('retorna null sem transição para pressionado', () => {
    expect(firstPressedButton([], [])).toBeNull()
    expect(firstPressedButton(pressed(0, 1), pressed(0, 1))).toBeNull()
  })

  it('trata índice ausente no estado anterior como solto', () => {
    expect(firstPressedButton([], pressed(9))).toBe(9)
    expect(firstPressedButton([false], [false, true])).toBe(1)
  })
})
