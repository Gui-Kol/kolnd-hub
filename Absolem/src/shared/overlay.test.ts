import { describe, expect, it } from 'vitest'
import {
  normalizeAccelerator,
  normalizeOverlayConfig,
  normalizeOverlayHeight,
  normalizeOverlaySize,
  normalizeOverlayWidth,
  OVERLAY_DEFAULT_SHORTCUT,
  OVERLAY_SIZE_MAX,
  OVERLAY_SIZE_MIN,
  overlayFrameForSize,
  overlaySizeForFrame
} from './overlay'

describe('normalizadores do overlay', () => {
  it('normaliza posição desconhecida', () => {
    const config = normalizeOverlayConfig({ position: 'middle' })
    expect(config.position).toBe('bottom-left')
  })

  it('largura fora da faixa é corrigida', () => {
    expect(normalizeOverlayWidth(9999)).toBe(480)
    expect(normalizeOverlayWidth(1)).toBe(240)
    expect(normalizeOverlayHeight(9999)).toBe(560)
    expect(normalizeOverlayHeight(1)).toBe(260)
  })

  it('atalho inválido cai no default', () => {
    expect(normalizeOverlayConfig({ shortcut: 'x' }).shortcut).toBe(OVERLAY_DEFAULT_SHORTCUT)
    expect(normalizeAccelerator('ctrl+alt+k')).toBe('Control+Alt+K')
    expect(normalizeAccelerator('tecla-solta')).toBeNull()
  })

  it('tamanho do Absolem respeita a faixa e mantém a proporção', () => {
    expect(normalizeOverlaySize(0.1)).toBe(OVERLAY_SIZE_MIN)
    expect(normalizeOverlaySize(9)).toBe(OVERLAY_SIZE_MAX)
    expect(normalizeOverlaySize('grande')).toBe(1)

    expect(overlayFrameForSize(0.75)).toEqual({ width: 240, height: 270 })
    expect(overlayFrameForSize(1)).toEqual({ width: 320, height: 360 })
    expect(overlayFrameForSize(1.5)).toEqual({ width: 480, height: 540 })
  })

  it('controle deslizante reflete a largura atual', () => {
    expect(overlaySizeForFrame({ width: 320 })).toBe(1)
    expect(overlaySizeForFrame({ width: 240 })).toBe(OVERLAY_SIZE_MIN)
    expect(overlaySizeForFrame(400)).toBe(1.25)
  })
})
