import { describe, it, expect } from 'vitest'
import { APP_WARNINGS, appWarning } from './appWarnings'

describe('appWarning', () => {
  it('não tem aviso para o Absolem (app já funcional)', () => {
    expect(appWarning('absolem')).toBeNull()
  })

  it('retorna null para apps sem aviso e para id desconhecido', () => {
    expect(appWarning('kloud-games')).toBeNull()
    expect(appWarning('app-inexistente')).toBeNull()
  })

  it('mantém o mapa de avisos vazio', () => {
    expect(Object.keys(APP_WARNINGS)).toEqual([])
  })
})
