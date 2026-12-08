import { afterEach, describe, expect, it } from 'vitest'
import {
  clampVolume,
  isSfxEnabled,
  playSfx,
  playWhatsAppNotification,
  primeNotificationAudio,
  setSfxEnabled,
  shouldPlaySfx
} from './sfx'

afterEach(() => {
  setSfxEnabled(true)
})

describe('sfx', () => {
  it('respeita a preferência de sons', () => {
    expect(shouldPlaySfx(true, 'focus')).toBe(true)
    expect(shouldPlaySfx(false, 'focus')).toBe(false)
    expect(shouldPlaySfx(false, 'confirm')).toBe(false)
  })

  it('rejeita um tipo desconhecido vindo de JS não tipado', () => {
    expect(shouldPlaySfx(true, 'launch' as never)).toBe(false)
  })

  it('mantém o volume entre 0 e 1', () => {
    expect(clampVolume(-1)).toBe(0)
    expect(clampVolume(0.05)).toBe(0.05)
    expect(clampVolume(2)).toBe(1)
    expect(clampVolume(Number.NaN)).toBe(0)
    expect(clampVolume(Number.POSITIVE_INFINITY)).toBe(0)
  })

  it('expõe o espelho da preferência', () => {
    setSfxEnabled(false)
    expect(isSfxEnabled()).toBe(false)
    setSfxEnabled(true)
    expect(isSfxEnabled()).toBe(true)
  })

  it('som do WhatsApp não lança sem áudio e ignora o flag do Big Picture', () => {
    // Ambiente node não tem AudioContext: a função precisa falhar em silêncio.
    setSfxEnabled(false)
    expect(() => playWhatsAppNotification()).not.toThrow()
    expect(() => primeNotificationAudio()).not.toThrow()
    setSfxEnabled(true)
    expect(() => playWhatsAppNotification()).not.toThrow()
    // O som do Big Picture continua respeitando o próprio flag.
    expect(() => playSfx('confirm')).not.toThrow()
  })
})
