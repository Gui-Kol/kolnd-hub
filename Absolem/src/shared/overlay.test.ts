import { describe, expect, it } from 'vitest'
import {
  DEFAULT_OVERLAY_LAYOUT,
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
    expect(normalizeOverlayWidth(1)).toBe(90)
    expect(normalizeOverlayHeight(9999)).toBe(560)
    expect(normalizeOverlayHeight(1)).toBe(90)
  })

  it('atalho inválido cai no default', () => {
    expect(normalizeOverlayConfig({ shortcut: 'x' }).shortcut).toBe(OVERLAY_DEFAULT_SHORTCUT)
    expect(normalizeAccelerator('ctrl+alt+k')).toBe('Control+Alt+K')
    expect(normalizeAccelerator('tecla-solta')).toBeNull()
  })

  it('frame padrão é 120x120 e o tamanho padrão é 100%', () => {
    expect(DEFAULT_OVERLAY_LAYOUT.width).toBe(120)
    expect(DEFAULT_OVERLAY_LAYOUT.height).toBe(120)
    expect(overlaySizeForFrame(DEFAULT_OVERLAY_LAYOUT)).toBe(1)
  })

  it('tamanho do Absolem respeita a faixa e mantém a proporção', () => {
    expect(normalizeOverlaySize(0.1)).toBe(OVERLAY_SIZE_MIN)
    expect(normalizeOverlaySize(9)).toBe(OVERLAY_SIZE_MAX)
    expect(normalizeOverlaySize('grande')).toBe(1)

    expect(overlayFrameForSize(0.75)).toEqual({ width: 90, height: 90 })
    expect(overlayFrameForSize(1)).toEqual({ width: 120, height: 120 })
    expect(overlayFrameForSize(1.5)).toEqual({ width: 180, height: 180 })
    expect(overlayFrameForSize(4)).toEqual({ width: 480, height: 480 })
  })

  it('controle deslizante reflete a largura atual', () => {
    expect(overlaySizeForFrame({ width: 120 })).toBe(1)
    expect(overlaySizeForFrame({ width: 90 })).toBe(OVERLAY_SIZE_MIN)
    expect(overlaySizeForFrame(150)).toBe(1.25)
  })
})
