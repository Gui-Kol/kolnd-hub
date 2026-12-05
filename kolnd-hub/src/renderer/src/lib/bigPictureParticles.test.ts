import { describe, expect, it } from 'vitest'
import {
  PARTICLE_CONVERGE_MS,
  PARTICLE_DISINTEGRATE_MS,
  PARTICLE_TOTAL_MS,
  createParticles,
  particleAlphaTotal,
  particleStateAt,
  resolveParticleFrame,
  resolveParticleGrid
} from './bigPictureParticles'

describe('fases', () => {
  it('mantém a desintegração em ~600 ms e a convergência em ~700 ms', () => {
    expect(PARTICLE_DISINTEGRATE_MS).toBe(600)
    expect(PARTICLE_CONVERGE_MS).toBe(700)
    expect(PARTICLE_TOTAL_MS).toBe(1300)
  })
})

describe('resolveParticleGrid', () => {
  it('usa a grade 48×27 (1296 partículas) em 1920×1080', () => {
    const grid = resolveParticleGrid(1920, 1080)
    expect(grid.columns).toBe(48)
    expect(grid.rows).toBe(27)
    expect(grid.count).toBe(1296)
    expect(grid.cellWidth).toBeCloseTo(40, 5)
    expect(grid.cellHeight).toBeCloseTo(40, 5)
  })

  it('é adaptativa ao tamanho e respeita o teto de partículas', () => {
    const hd = resolveParticleGrid(1280, 720)
    expect(hd.count).toBeLessThan(1296)
    expect(hd.columns / hd.rows).toBeCloseTo(16 / 9, 1)

    const capped = resolveParticleGrid(3840, 2160, 200)
    expect(capped.count).toBeLessThanOrEqual(200)
    expect(capped.columns).toBeGreaterThan(1)
    expect(capped.rows).toBeGreaterThan(1)
  })

  it('dimensões inválidas caem no 1080p e nunca geram grade vazia', () => {
    expect(resolveParticleGrid(0, -10).count).toBe(1296)
    const tiny = resolveParticleGrid(10, 10, 1)
    expect(tiny.columns).toBe(1)
    expect(tiny.rows).toBe(1)
    expect(tiny.count).toBe(1)
  })
})

describe('createParticles', () => {
  const grid = resolveParticleGrid(1920, 1080)
  const frame = resolveParticleFrame(1920, 1080)

  it('é determinístico para a mesma seed e muda com outra seed', () => {
    expect(createParticles(grid, frame, 7)).toEqual(createParticles(grid, frame, 7))
    expect(createParticles(grid, frame, 7)).not.toEqual(createParticles(grid, frame, 8))
  })

  it('cria uma partícula por célula, com origem dentro da captura', () => {
    const particles = createParticles(grid, frame)
    expect(particles).toHaveLength(grid.count)
    expect(new Set(particles.map((particle) => particle.index)).size).toBe(grid.count)

    for (const particle of particles) {
      expect(particle.sourceX).toBeGreaterThanOrEqual(0)
      expect(particle.sourceY).toBeGreaterThanOrEqual(0)
      expect(particle.sourceX + particle.sourceWidth).toBeLessThanOrEqual(grid.width + 0.001)
      expect(particle.sourceY + particle.sourceHeight).toBeLessThanOrEqual(grid.height + 0.001)
    }
  })

  it('distribui os destinos no perímetro da moldura', () => {
    const particles = createParticles(grid, frame)
    const epsilon = 0.001
    for (const particle of particles) {
      const insideX =
        particle.targetX >= frame.x - epsilon && particle.targetX <= frame.x + frame.width + epsilon
      const insideY =
        particle.targetY >= frame.y - epsilon &&
        particle.targetY <= frame.y + frame.height + epsilon
      const onBorder =
        Math.abs(particle.targetX - frame.x) <= epsilon ||
        Math.abs(particle.targetX - (frame.x + frame.width)) <= epsilon ||
        Math.abs(particle.targetY - frame.y) <= epsilon ||
        Math.abs(particle.targetY - (frame.y + frame.height)) <= epsilon
      expect(insideX).toBe(true)
      expect(insideY).toBe(true)
      expect(onBorder).toBe(true)
    }
  })
})

describe('particleStateAt', () => {
  const grid = resolveParticleGrid(1920, 1080)
  const frame = resolveParticleFrame(1920, 1080)
  const particle = createParticles(grid, frame, 3)[0]

  it('faz o alpha 0 → 1 → 0 ao longo da animação', () => {
    expect(particleStateAt(particle, 0).alpha).toBe(0)
    expect(particleStateAt(particle, 140).alpha).toBe(1)
    expect(particleStateAt(particle, PARTICLE_DISINTEGRATE_MS).alpha).toBe(1)
    expect(particleStateAt(particle, PARTICLE_TOTAL_MS).alpha).toBe(0)
    expect(particleStateAt(particle, PARTICLE_TOTAL_MS + 500).alpha).toBe(0)
  })

  it('mantém o estado contínuo na virada das duas fases', () => {
    const before = particleStateAt(particle, PARTICLE_DISINTEGRATE_MS)
    const after = particleStateAt(particle, PARTICLE_DISINTEGRATE_MS + 0.001)
    expect(after.x).toBeCloseTo(before.x, 1)
    expect(after.y).toBeCloseTo(before.y, 1)
    expect(after.scale).toBeCloseTo(before.scale, 5)
  })

  it('converge para o destino, encolhe e acende o acento no fim da fase 2', () => {
    const nearEnd = particleStateAt(particle, PARTICLE_TOTAL_MS - 1)
    expect(nearEnd.x).toBeCloseTo(particle.targetX, 0)
    expect(nearEnd.y).toBeCloseTo(particle.targetY, 0)
    expect(nearEnd.scale).toBeLessThan(0.5)
    expect(nearEnd.accentMix).toBeGreaterThan(0.9)

    const half = particleStateAt(particle, PARTICLE_DISINTEGRATE_MS + PARTICLE_CONVERGE_MS / 2)
    expect(half.accentMix).toBeGreaterThan(0)
    expect(half.accentMix).toBeLessThan(1)
  })

  it('trava elapsed inválido e não passa do fim', () => {
    expect(particleStateAt(particle, Number.NaN)).toEqual(particleStateAt(particle, 0))
    expect(particleStateAt(particle, -100)).toEqual(particleStateAt(particle, 0))
    expect(particleStateAt(particle, PARTICLE_TOTAL_MS * 10)).toEqual(
      particleStateAt(particle, PARTICLE_TOTAL_MS)
    )
  })

  it('soma de alpha cai a zero no fim (o desenho pode parar cedo)', () => {
    const particles = createParticles(grid, frame)
    expect(particleAlphaTotal(particles, 140)).toBeGreaterThan(0)
    expect(particleAlphaTotal(particles, PARTICLE_TOTAL_MS)).toBe(0)
  })
})
