import { describe, expect, it } from 'vitest'
import {
  FPS_FALLBACK_THRESHOLD,
  FPS_LOW_THRESHOLD,
  FPS_SAMPLE_COUNT,
  LOW_PARTICLE_FACTOR,
  MAX_CANVAS_DPR,
  resolveCanvasDpr,
  resolveParticleLimit,
  resolveRenderQuality,
  shouldDegrade,
  trailAlpha
} from './bigPictureRender'
import { PARTICLE_MAX_PARTICLES } from './bigPictureParticles'

function samples(fps: number, count: number = FPS_SAMPLE_COUNT): number[] {
  return Array.from({ length: count }, () => fps)
}

describe('resolveCanvasDpr', () => {
  it('mantém DPR fracionário dentro da faixa e limita o teto em 2', () => {
    expect(MAX_CANVAS_DPR).toBe(2)
    expect(resolveCanvasDpr(1)).toBe(1)
    expect(resolveCanvasDpr(1.5)).toBe(1.5)
    expect(resolveCanvasDpr(2)).toBe(2)
    expect(resolveCanvasDpr(3)).toBe(2)
  })

  it('valores inválidos (zero, negativo, NaN, Infinity) caem em 1', () => {
    expect(resolveCanvasDpr(0)).toBe(1)
    expect(resolveCanvasDpr(-2)).toBe(1)
    expect(resolveCanvasDpr(Number.NaN)).toBe(1)
    expect(resolveCanvasDpr(Number.POSITIVE_INFINITY)).toBe(1)
  })
})

describe('resolveParticleLimit', () => {
  it('orça ~1 partícula por célula de 37 px em 1080p', () => {
    // 1920×1080 / 37² = 1514,7 → 1515 (o grid arredonda para 52×29 = 1508).
    expect(resolveParticleLimit(1920, 1080)).toBe(1515)
  })

  it('nunca passa de PARTICLE_MAX_PARTICLES (4K bate no teto 1800)', () => {
    expect(PARTICLE_MAX_PARTICLES).toBe(1800)
    expect(resolveParticleLimit(3840, 2160)).toBe(PARTICLE_MAX_PARTICLES)
    expect(resolveParticleLimit(7680, 4320)).toBe(PARTICLE_MAX_PARTICLES)
  })

  it('dimensões inválidas usam 1920×1080 e telas minúsculas ficam em 1', () => {
    expect(resolveParticleLimit(0, Number.NaN)).toBe(1515)
    expect(resolveParticleLimit(1, 1)).toBe(1)
    expect(resolveParticleLimit(-100, 0)).toBe(1515)
  })
})

describe('shouldDegrade', () => {
  it('não decide antes de 12 amostras válidas (warm-up)', () => {
    expect(shouldDegrade([])).toBeNull()
    expect(shouldDegrade(samples(10, FPS_SAMPLE_COUNT - 1))).toBeNull()
    expect(shouldDegrade([...samples(10, FPS_SAMPLE_COUNT - 1), Number.NaN])).toBeNull()
  })

  it('média >= 48 mantém high, entre 30 e 48 cai para low', () => {
    expect(FPS_LOW_THRESHOLD).toBe(48)
    expect(shouldDegrade(samples(60))).toBeNull()
    expect(shouldDegrade(samples(48))).toBeNull()
    expect(shouldDegrade(samples(47.9))).toBe('low')
    expect(shouldDegrade(samples(30))).toBe('low')
  })

  it('média < 30 cai para fallback', () => {
    expect(FPS_FALLBACK_THRESHOLD).toBe(30)
    expect(shouldDegrade(samples(29.9))).toBe('fallback')
    expect(shouldDegrade(samples(20))).toBe('fallback')
  })

  it('ignora amostras inválidas na média', () => {
    const withNoise = [...samples(60), Number.NaN, 0, -10, Number.POSITIVE_INFINITY]
    expect(shouldDegrade(withNoise)).toBeNull()
    expect(shouldDegrade([...samples(20), Number.NaN, 0])).toBe('fallback')
  })
})

describe('resolveRenderQuality', () => {
  it('sem captura, com reduce ou sem partículas desliga o canvas', () => {
    expect(
      resolveRenderQuality({
        fpsSamples: samples(60),
        particleCount: 1500,
        reduced: false,
        hasCapture: false
      })
    ).toBe('fallback')
    expect(
      resolveRenderQuality({
        fpsSamples: samples(60),
        particleCount: 1500,
        reduced: true,
        hasCapture: true
      })
    ).toBe('fallback')
    expect(
      resolveRenderQuality({
        fpsSamples: samples(60),
        particleCount: 0,
        reduced: false,
        hasCapture: true
      })
    ).toBe('fallback')
    expect(
      resolveRenderQuality({
        fpsSamples: samples(60),
        particleCount: Number.NaN,
        reduced: false,
        hasCapture: true
      })
    ).toBe('fallback')
  })

  it('antes das amostras fica em high; com FPS bom mantém high', () => {
    expect(
      resolveRenderQuality({
        fpsSamples: [],
        particleCount: 1500,
        reduced: false,
        hasCapture: true
      })
    ).toBe('high')
    expect(
      resolveRenderQuality({
        fpsSamples: samples(60),
        particleCount: 1500,
        reduced: false,
        hasCapture: true
      })
    ).toBe('high')
  })

  it('aplica a degradação decidida pelo guard', () => {
    expect(
      resolveRenderQuality({
        fpsSamples: samples(45),
        particleCount: 1500,
        reduced: false,
        hasCapture: true
      })
    ).toBe('low')
    expect(
      resolveRenderQuality({
        fpsSamples: samples(25),
        particleCount: 1500,
        reduced: false,
        hasCapture: true
      })
    ).toBe('fallback')
  })
})

describe('trailAlpha', () => {
  it('só existe na desintegração em high, dentro de 0,10–0,18', () => {
    const alpha = trailAlpha('disintegrate', 'high')
    expect(alpha).toBeGreaterThanOrEqual(0.1)
    expect(alpha).toBeLessThanOrEqual(0.18)
    expect(LOW_PARTICLE_FACTOR).toBe(0.7)
  })

  it('outras fases/qualidades limpam normalmente (alpha 0)', () => {
    expect(trailAlpha('focus', 'high')).toBe(0)
    expect(trailAlpha('vortex', 'high')).toBe(0)
    expect(trailAlpha('seal', 'high')).toBe(0)
    expect(trailAlpha('disintegrate', 'low')).toBe(0)
    expect(trailAlpha('disintegrate', 'fallback')).toBe(0)
  })
})
