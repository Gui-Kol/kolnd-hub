import { describe, expect, it } from 'vitest'
import {
  BIG_PICTURE_CAPTURE_MAX_BYTES,
  BIG_PICTURE_CAPTURE_MAX_DIMENSION,
  BIG_PICTURE_DEFAULT_HUD_BUTTON,
  BIG_PICTURE_DEFAULT_PREFS,
  isValidBigPictureCapture,
  isValidBigPictureCaptureDimension,
  isValidHudButton,
  normalizeBigPictureConfig,
  resolveBigPictureMonitor
} from './bigPicture'

const DEFAULTS = {
  monitorId: null,
  hudButton: BIG_PICTURE_DEFAULT_HUD_BUTTON,
  sounds: true
}

describe('normalizeBigPictureConfig', () => {
  it('entrada não-objeto cai nos defaults', () => {
    expect(normalizeBigPictureConfig(null)).toEqual(DEFAULTS)
    expect(normalizeBigPictureConfig(undefined)).toEqual(DEFAULTS)
    expect(normalizeBigPictureConfig('lixo')).toEqual(DEFAULTS)
    expect(normalizeBigPictureConfig(42)).toEqual(DEFAULTS)
    expect(normalizeBigPictureConfig([])).toEqual(DEFAULTS)
  })

  it('formato antigo `{ sounds: false }` preserva o som e preenche o resto', () => {
    expect(normalizeBigPictureConfig({ sounds: false })).toEqual({
      monitorId: null,
      hudButton: BIG_PICTURE_DEFAULT_HUD_BUTTON,
      sounds: false
    })
  })

  it('sounds não-booleano volta a true', () => {
    expect(normalizeBigPictureConfig({ sounds: 'não' }).sounds).toBe(true)
    expect(normalizeBigPictureConfig({ sounds: 0 }).sounds).toBe(true)
    expect(normalizeBigPictureConfig({ sounds: null }).sounds).toBe(true)
  })

  it('monitorId aceita só dígitos com sinal opcional e até 32 chars', () => {
    expect(normalizeBigPictureConfig({ monitorId: '12345' }).monitorId).toBe('12345')
    expect(normalizeBigPictureConfig({ monitorId: '0' }).monitorId).toBe('0')
    expect(normalizeBigPictureConfig({ monitorId: '-9876543210' }).monitorId).toBe('-9876543210')
    expect(normalizeBigPictureConfig({ monitorId: '9'.repeat(20) }).monitorId).toBe('9'.repeat(20))

    for (const invalid of [
      '',
      ' ',
      ' 123',
      '123 ',
      'abc',
      '1.5',
      '1e3',
      '+123',
      '--1',
      '9'.repeat(21),
      123,
      null,
      undefined,
      {}
    ]) {
      expect(normalizeBigPictureConfig({ monitorId: invalid }).monitorId).toBeNull()
    }
  })

  it('hudButton aceita 0–15 e null explícito; qualquer outro valor vira 11', () => {
    expect(normalizeBigPictureConfig({ hudButton: 0 }).hudButton).toBe(0)
    expect(normalizeBigPictureConfig({ hudButton: 15 }).hudButton).toBe(15)
    expect(normalizeBigPictureConfig({ hudButton: null }).hudButton).toBeNull()

    for (const invalid of [16, -1, 1.5, Number.NaN, '11', true, {}, []]) {
      expect(normalizeBigPictureConfig({ hudButton: invalid }).hudButton).toBe(
        BIG_PICTURE_DEFAULT_HUD_BUTTON
      )
    }
    expect(normalizeBigPictureConfig({}).hudButton).toBe(BIG_PICTURE_DEFAULT_HUD_BUTTON)
  })

  it('mantém um objeto completo válido', () => {
    expect(normalizeBigPictureConfig({ monitorId: '-1', hudButton: 7, sounds: false })).toEqual({
      monitorId: '-1',
      hudButton: 7,
      sounds: false
    })
  })

  it('BIG_PICTURE_DEFAULT_PREFS é o default do normalizador', () => {
    expect(normalizeBigPictureConfig({})).toEqual(BIG_PICTURE_DEFAULT_PREFS)
  })
})

describe('isValidBigPictureCapture', () => {
  it('aceita data URL PNG e JPEG base64 dentro do teto', () => {
    expect(isValidBigPictureCapture('data:image/png;base64,YWJj')).toBe(true)
    expect(isValidBigPictureCapture('data:image/jpeg;base64,YWJj')).toBe(true)
  })

  it('recusa mime fora da whitelist, payload vazio e base64 inválido', () => {
    expect(isValidBigPictureCapture(null)).toBe(false)
    expect(isValidBigPictureCapture(undefined)).toBe(false)
    expect(isValidBigPictureCapture(42)).toBe(false)
    expect(isValidBigPictureCapture('')).toBe(false)
    expect(isValidBigPictureCapture('data:image/png;base64,')).toBe(false)
    expect(isValidBigPictureCapture('data:image/webp;base64,YWJj')).toBe(false)
    expect(isValidBigPictureCapture('data:image/png;base64,abc$')).toBe(false)
    expect(isValidBigPictureCapture('data:image/png;base64,ab c')).toBe(false)
    expect(isValidBigPictureCapture('data:image/png;base64,YWJj===')).toBe(false)
    expect(isValidBigPictureCapture('https://exemplo/imagem.png')).toBe(false)
    expect(isValidBigPictureCapture('data:image/jpeg,YWJj')).toBe(false)
  })

  it('recusa acima de 4 MB e aceita exatamente no teto', () => {
    const prefix = 'data:image/png;base64,'
    expect(isValidBigPictureCapture(prefix.padEnd(BIG_PICTURE_CAPTURE_MAX_BYTES + 1, 'A'))).toBe(
      false
    )
    expect(isValidBigPictureCapture(prefix.padEnd(BIG_PICTURE_CAPTURE_MAX_BYTES, 'A'))).toBe(true)
  })
})

describe('isValidBigPictureCaptureDimension', () => {
  it('aceita inteiros positivos dentro do teto de dimensão', () => {
    expect(isValidBigPictureCaptureDimension(1)).toBe(true)
    expect(isValidBigPictureCaptureDimension(1440)).toBe(true)
    expect(isValidBigPictureCaptureDimension(7680)).toBe(true)
    expect(isValidBigPictureCaptureDimension(BIG_PICTURE_CAPTURE_MAX_DIMENSION)).toBe(true)
  })

  it('recusa zero, negativos, frações, NaN e tipos errados', () => {
    expect(isValidBigPictureCaptureDimension(0)).toBe(false)
    expect(isValidBigPictureCaptureDimension(-1)).toBe(false)
    expect(isValidBigPictureCaptureDimension(1.5)).toBe(false)
    expect(isValidBigPictureCaptureDimension(Number.NaN)).toBe(false)
    expect(isValidBigPictureCaptureDimension(Number.POSITIVE_INFINITY)).toBe(false)
    expect(isValidBigPictureCaptureDimension(BIG_PICTURE_CAPTURE_MAX_DIMENSION + 1)).toBe(false)
    expect(isValidBigPictureCaptureDimension('1440')).toBe(false)
    expect(isValidBigPictureCaptureDimension(null)).toBe(false)
    expect(isValidBigPictureCaptureDimension(undefined)).toBe(false)
  })
})

describe('isValidHudButton', () => {
  it('aceita inteiros 0–15', () => {
    expect(isValidHudButton(0)).toBe(true)
    expect(isValidHudButton(11)).toBe(true)
    expect(isValidHudButton(15)).toBe(true)
  })

  it('recusa null, frações e fora da faixa', () => {
    expect(isValidHudButton(null)).toBe(false)
    expect(isValidHudButton(1.5)).toBe(false)
    expect(isValidHudButton(-1)).toBe(false)
    expect(isValidHudButton(16)).toBe(false)
    expect(isValidHudButton('11')).toBe(false)
  })
})

describe('resolveBigPictureMonitor', () => {
  const displays = [
    { id: 1, primary: false, label: 'esquerdo' },
    { id: 2, primary: true, label: 'principal' },
    { id: 3, primary: false, label: 'direito' }
  ]

  it('prefere o id configurado (comparação por String)', () => {
    expect(resolveBigPictureMonitor(displays, '3')).toEqual(displays[2])
    expect(resolveBigPictureMonitor(displays, '1')).toEqual(displays[0])
  })

  it('cai no primário quando o id não existe ou é null', () => {
    expect(resolveBigPictureMonitor(displays, '999')).toEqual(displays[1])
    expect(resolveBigPictureMonitor(displays, null)).toEqual(displays[1])
  })

  it('sem primário devolve o primeiro; lista vazia devolve null', () => {
    const noPrimary = displays.map((display) => ({ ...display, primary: false }))
    expect(resolveBigPictureMonitor(noPrimary, '999')).toEqual(noPrimary[0])
    expect(resolveBigPictureMonitor([], '1')).toBeNull()
  })
})
