import { describe, expect, it } from 'vitest'
import {
  PARTICLE_CONVERGE_MS,
  PARTICLE_DISINTEGRATE_END_MS,
  PARTICLE_DISINTEGRATE_MS,
  PARTICLE_DISINTEGRATION_MS,
  PARTICLE_FOCUS_END_MS,
  PARTICLE_FOCUS_MS,
  PARTICLE_MAX_PARTICLES,
  PARTICLE_SEAL_END_MS,
  PARTICLE_SEAL_MS,
  PARTICLE_TOTAL_MS,
  PARTICLE_VORTEX_END_MS,
  PARTICLE_VORTEX_MS,
  createParticles,
  particleAlphaTotal,
  particlePhaseAt,
  particleStateAt,
  resolveParticleFrame,
  resolveParticleGrid,
  type Particle,
  type ParticleFrame,
  type ParticleGrid
} from './bigPictureParticles'

const EPSILON = 0.001

function sourceCenter(particle: Particle): { x: number; y: number } {
  return {
    x: particle.sourceX + particle.sourceWidth / 2,
    y: particle.sourceY + particle.sourceHeight / 2
  }
}

// v2 trocou as duas fases de 1300 ms por quatro fases de 1700 ms. Os nomes
// legados continuam exportados como limites para o componente atual.
describe('fases', () => {
  it('tem foco 140 + desintegração 680 + vórtice 660 + selo 220 = 1700 ms', () => {
    expect(PARTICLE_FOCUS_MS).toBe(140)
    expect(PARTICLE_DISINTEGRATION_MS).toBe(680)
    expect(PARTICLE_VORTEX_MS).toBe(660)
    expect(PARTICLE_SEAL_MS).toBe(220)
    expect(PARTICLE_TOTAL_MS).toBe(1700)

    expect(PARTICLE_FOCUS_END_MS).toBe(140)
    expect(PARTICLE_DISINTEGRATE_END_MS).toBe(820)
    expect(PARTICLE_VORTEX_END_MS).toBe(1480)
    expect(PARTICLE_SEAL_END_MS).toBe(1700)
  })

  it('mantém os nomes legados coerentes com o componente atual', () => {
    expect(PARTICLE_DISINTEGRATE_MS).toBe(PARTICLE_DISINTEGRATE_END_MS)
    expect(PARTICLE_CONVERGE_MS).toBe(PARTICLE_VORTEX_MS + PARTICLE_SEAL_MS)
    expect(PARTICLE_DISINTEGRATE_MS + PARTICLE_CONVERGE_MS).toBe(PARTICLE_TOTAL_MS)
  })

  it('mapeia os limites globais sem sobreposição e satura o tempo', () => {
    expect(particlePhaseAt(0)).toBe('focus')
    expect(particlePhaseAt(139)).toBe('focus')
    expect(particlePhaseAt(140)).toBe('disintegrate')
    expect(particlePhaseAt(819)).toBe('disintegrate')
    expect(particlePhaseAt(820)).toBe('vortex')
    expect(particlePhaseAt(1479)).toBe('vortex')
    expect(particlePhaseAt(1480)).toBe('seal')
    expect(particlePhaseAt(PARTICLE_TOTAL_MS)).toBe('seal')
    expect(particlePhaseAt(Number.NaN)).toBe('focus')
    expect(particlePhaseAt(Number.POSITIVE_INFINITY)).toBe('seal')
    expect(particlePhaseAt(Number.NEGATIVE_INFINITY)).toBe('focus')
  })
})

describe('resolveParticleGrid', () => {
  it('usa ~1500 partículas em 1080p e mantém o aspecto 16:9', () => {
    const grid = resolveParticleGrid(1920, 1080)
    expect(grid.count).toBeGreaterThan(1400)
    expect(grid.count).toBeLessThan(1600)
    expect(grid.count).toBeLessThanOrEqual(PARTICLE_MAX_PARTICLES)
    expect(grid.columns / grid.rows).toBeCloseTo(16 / 9, 1)
    expect(grid.cellWidth).toBeCloseTo(37, 0)
    expect(grid.cellHeight).toBeCloseTo(37, 0)
  })

  it('bate no teto de 1800 em 4K', () => {
    const grid = resolveParticleGrid(3840, 2160)
    expect(grid.count).toBeLessThanOrEqual(PARTICLE_MAX_PARTICLES)
    expect(grid.count).toBeGreaterThan(1700)
    expect(grid.columns / grid.rows).toBeCloseTo(16 / 9, 1)
  })

  it('respeita um teto menor e continua com aspecto próximo da janela', () => {
    const capped = resolveParticleGrid(3840, 2160, 200)
    expect(capped.count).toBeLessThanOrEqual(200)
    expect(capped.columns).toBeGreaterThan(1)
    expect(capped.rows).toBeGreaterThan(1)
    expect(capped.columns / capped.rows).toBeCloseTo(16 / 9, 0)
  })

  it('dimensões/cap inválidos caem no 1080p e nunca geram grade vazia', () => {
    expect(resolveParticleGrid(0, -10).count).toBe(resolveParticleGrid(1920, 1080).count)
    expect(resolveParticleGrid(Number.NaN, Number.POSITIVE_INFINITY).count).toBe(
      resolveParticleGrid(1920, 1080).count
    )
    expect(resolveParticleGrid(1920, 1080, Number.NaN).count).toBe(
      resolveParticleGrid(1920, 1080).count
    )

    const tiny = resolveParticleGrid(10, 10, 1)
    expect(tiny.columns).toBe(1)
    expect(tiny.rows).toBe(1)
    expect(tiny.count).toBe(1)
  })
})

describe('resolveParticleFrame', () => {
  it('aplica margem de 8% em ambos os eixos', () => {
    const frame = resolveParticleFrame(1920, 1080)
    expect(frame.x).toBeCloseTo(1920 * 0.08, 5)
    expect(frame.y).toBeCloseTo(1080 * 0.08, 5)
    expect(frame.width).toBeCloseTo(1920 * 0.84, 5)
    expect(frame.height).toBeCloseTo(1080 * 0.84, 5)
    expect(frame.width / frame.height).toBeCloseTo(16 / 9, 5)
  })

  it('entradas inválidas caem no tamanho padrão e continuam finitas', () => {
    const frame = resolveParticleFrame(Number.NaN, -1)
    for (const value of [frame.x, frame.y, frame.width, frame.height]) {
      expect(Number.isFinite(value)).toBe(true)
    }
    expect(frame.width).toBeGreaterThan(0)
    expect(frame.height).toBeGreaterThan(0)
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
      expect(particle.sourceX + particle.sourceWidth).toBeLessThanOrEqual(grid.width + EPSILON)
      expect(particle.sourceY + particle.sourceHeight).toBeLessThanOrEqual(grid.height + EPSILON)
    }
  })

  it('destina cada bloco a uma célula dentro da moldura, proporcional à captura', () => {
    const particles = createParticles(grid, frame)
    const scaleX = frame.width / grid.width
    const scaleY = frame.height / grid.height

    for (const particle of particles) {
      expect(particle.targetX - particle.targetWidth / 2).toBeGreaterThanOrEqual(frame.x - EPSILON)
      expect(particle.targetX + particle.targetWidth / 2).toBeLessThanOrEqual(
        frame.x + frame.width + EPSILON
      )
      expect(particle.targetY - particle.targetHeight / 2).toBeGreaterThanOrEqual(frame.y - EPSILON)
      expect(particle.targetY + particle.targetHeight / 2).toBeLessThanOrEqual(
        frame.y + frame.height + EPSILON
      )

      // Mini-espelho: mesma posição relativa e mesma escala em toda a grade.
      const relativeSourceX = (particle.sourceX + particle.sourceWidth / 2) / grid.width
      const relativeTargetX = (particle.targetX - frame.x) / frame.width
      const relativeSourceY = (particle.sourceY + particle.sourceHeight / 2) / grid.height
      const relativeTargetY = (particle.targetY - frame.y) / frame.height
      expect(relativeTargetX).toBeCloseTo(relativeSourceX, 5)
      expect(relativeTargetY).toBeCloseTo(relativeSourceY, 5)
      expect(particle.targetWidth / particle.sourceWidth).toBeCloseTo(scaleX, 5)
      expect(particle.targetHeight / particle.sourceHeight).toBeCloseTo(scaleY, 5)
    }
  })

  it('ordena stagger e lock do centro (0) para as bordas (1)', () => {
    const particles = createParticles(grid, frame)
    const center = particles.reduce((best, particle) =>
      particle.stagger < best.stagger ? particle : best
    )
    const corner = particles.reduce((best, particle) =>
      particle.stagger > best.stagger ? particle : best
    )

    expect(center.stagger).toBeLessThan(0.1)
    expect(corner.stagger).toBeGreaterThan(0.9)
    expect(center.lockAt).toBeLessThan(corner.lockAt)

    for (const particle of particles) {
      expect(particle.stagger).toBeGreaterThanOrEqual(0)
      expect(particle.stagger).toBeLessThanOrEqual(1)
      expect(particle.lockAt).toBeGreaterThanOrEqual(0.35)
      expect(particle.lockAt).toBeLessThanOrEqual(0.85)
      expect(
        PARTICLE_DISINTEGRATE_END_MS + particle.lockAt * PARTICLE_VORTEX_MS
      ).toBeLessThanOrEqual(PARTICLE_VORTEX_END_MS)
      expect(particle.depth).toBeGreaterThanOrEqual(0.8)
      expect(particle.depth).toBeLessThanOrEqual(1.2)
      expect(Math.abs(particle.swirl)).toBeLessThanOrEqual(2.4)
      expect(particle.colorSeed).toBeGreaterThanOrEqual(0)
      expect(particle.colorSeed).toBeLessThanOrEqual(1)
    }
  })

  it('não produz NaN/Infinity para grade, moldura ou seed inválidos', () => {
    const brokenGrid = {
      width: Number.NaN,
      height: -1,
      columns: Number.NaN,
      rows: Number.POSITIVE_INFINITY,
      cellWidth: Number.NaN,
      cellHeight: Number.NaN,
      count: Number.NaN
    } as ParticleGrid
    const brokenFrame = {
      x: Number.NaN,
      y: Number.POSITIVE_INFINITY,
      width: -10,
      height: Number.NaN
    } as ParticleFrame

    const particles = createParticles(brokenGrid, brokenFrame, Number.NaN)
    expect(particles.length).toBeGreaterThan(0)

    for (const particle of particles) {
      const values = [
        particle.index,
        particle.col,
        particle.row,
        particle.sourceX,
        particle.sourceY,
        particle.sourceWidth,
        particle.sourceHeight,
        particle.driftX,
        particle.driftY,
        particle.spin,
        particle.targetX,
        particle.targetY,
        particle.targetWidth,
        particle.targetHeight,
        particle.delay,
        particle.stagger,
        particle.lockAt,
        particle.swirl,
        particle.depth,
        particle.colorSeed,
        particle.accent,
        particle.bounds.x,
        particle.bounds.y,
        particle.bounds.width,
        particle.bounds.height
      ]
      for (const value of values) expect(Number.isFinite(value)).toBe(true)
    }
  })
})

describe('particleStateAt', () => {
  const grid = resolveParticleGrid(1920, 1080)
  const frame = resolveParticleFrame(1920, 1080)
  const particles = createParticles(grid, frame, 3)
  const particle = particles[0]

  it('faz o alpha 0 → 1 → 0 ao longo da animação', () => {
    expect(particleStateAt(particle, 0).alpha).toBe(0)
    expect(particleStateAt(particle, 70).alpha).toBeGreaterThan(0)
    expect(particleStateAt(particle, PARTICLE_FOCUS_END_MS).alpha).toBe(1)
    expect(particleStateAt(particle, PARTICLE_TOTAL_MS).alpha).toBe(0)
    expect(particleStateAt(particle, PARTICLE_TOTAL_MS + 500).alpha).toBe(0)
    expect(particleStateAt(particle, Number.POSITIVE_INFINITY).alpha).toBe(0)
  })

  it('respira a captura no foco (escala 1 → 1,04)', () => {
    const start = particleStateAt(particle, 0)
    const center = sourceCenter(particle)
    expect(start.x).toBeCloseTo(center.x, 5)
    expect(start.y).toBeCloseTo(center.y, 5)
    expect(start.scale).toBeCloseTo(1, 5)
    expect(start.rotation).toBe(0)

    const focusEnd = particleStateAt(particle, PARTICLE_FOCUS_END_MS)
    expect(focusEnd.scale).toBeCloseTo(1.04, 5)
    expect(focusEnd.scaleX).toBeCloseTo(1.04, 5)
    expect(focusEnd.scaleY).toBeCloseTo(1.04, 5)
  })

  it('mantém o estado contínuo nas três viradas de fase', () => {
    const boundaries = [PARTICLE_FOCUS_END_MS, PARTICLE_DISINTEGRATE_END_MS, PARTICLE_VORTEX_END_MS]
    for (const boundary of boundaries) {
      const before = particleStateAt(particle, boundary - 0.001)
      const after = particleStateAt(particle, boundary)
      expect(after.x).toBeCloseTo(before.x, 2)
      expect(after.y).toBeCloseTo(before.y, 2)
      expect(after.alpha).toBeCloseTo(before.alpha, 5)
      expect(after.scale).toBeCloseTo(before.scale, 3)
      expect(after.accentMix).toBeCloseTo(before.accentMix, 5)
      expect(after.glow).toBeCloseTo(before.glow, 5)
      expect(after.trail).toBeCloseTo(before.trail, 5)
    }
  })

  it('desintegra com rotação/rastro e chega à célula alvo no lock', () => {
    const middle = particleStateAt(particle, 500)
    expect(middle.rotation).not.toBe(0)
    expect(middle.trail).toBeGreaterThan(0)
    expect(middle.glow).toBeGreaterThan(0)
    expect(middle.alpha).toBeGreaterThan(0)
    expect(middle.alpha).toBeLessThanOrEqual(1)

    for (const candidate of particles.slice(0, 60)) {
      const arrival = PARTICLE_DISINTEGRATE_END_MS + candidate.lockAt * PARTICLE_VORTEX_MS
      const state = particleStateAt(candidate, arrival)
      expect(state.x).toBeCloseTo(candidate.targetX, 4)
      expect(state.y).toBeCloseTo(candidate.targetY, 4)
      expect(state.scaleX).toBeCloseTo(candidate.targetWidth / candidate.sourceWidth, 5)
      expect(state.scaleY).toBeCloseTo(candidate.targetHeight / candidate.sourceHeight, 5)
      expect(state.rotation).toBeCloseTo(0, 4)
    }
  })

  it('prende o overshoot e o estado final dentro da moldura', () => {
    for (const candidate of particles) {
      const beforeLock = PARTICLE_DISINTEGRATE_END_MS
      const arrival = beforeLock + candidate.lockAt * PARTICLE_VORTEX_MS
      // Amostra a região do overshoot (logo antes do lock) e o selo.
      for (const elapsed of [
        arrival - 30,
        arrival,
        PARTICLE_VORTEX_END_MS,
        PARTICLE_TOTAL_MS - 1
      ]) {
        if (elapsed < beforeLock) continue
        const state = particleStateAt(candidate, elapsed)
        expect(state.x).toBeGreaterThanOrEqual(frame.x - EPSILON)
        expect(state.x).toBeLessThanOrEqual(frame.x + frame.width + EPSILON)
        expect(state.y).toBeGreaterThanOrEqual(frame.y - EPSILON)
        expect(state.y).toBeLessThanOrEqual(frame.y + frame.height + EPSILON)
      }
    }
  })

  it('trava no alvo no fim do vórtice e some até o selo', () => {
    const vortexEnd = particleStateAt(particle, PARTICLE_VORTEX_END_MS)
    expect(vortexEnd.x).toBeCloseTo(particle.targetX, 6)
    expect(vortexEnd.y).toBeCloseTo(particle.targetY, 6)
    expect(vortexEnd.accentMix).toBe(1)
    expect(vortexEnd.alpha).toBe(1)

    const sealMiddle = particleStateAt(particle, PARTICLE_VORTEX_END_MS + PARTICLE_SEAL_MS / 2)
    expect(sealMiddle.alpha).toBeGreaterThan(0)
    expect(sealMiddle.alpha).toBeLessThan(1)
    expect(sealMiddle.x).toBeCloseTo(particle.targetX, 6)

    expect(particleStateAt(particle, PARTICLE_SEAL_END_MS).alpha).toBe(0)
  })

  it('mantém alpha monotônico por fase', () => {
    expect(particleStateAt(particle, 0).alpha).toBeLessThan(
      particleStateAt(particle, PARTICLE_FOCUS_END_MS - 1).alpha
    )
    expect(particleStateAt(particle, PARTICLE_FOCUS_END_MS).alpha).toBeGreaterThan(
      particleStateAt(particle, PARTICLE_DISINTEGRATE_END_MS - 1).alpha
    )
    expect(particleStateAt(particle, PARTICLE_DISINTEGRATE_END_MS).alpha).toBeLessThan(
      particleStateAt(particle, PARTICLE_VORTEX_END_MS - 1).alpha
    )
    expect(particleStateAt(particle, PARTICLE_VORTEX_END_MS).alpha).toBeGreaterThan(
      particleStateAt(particle, PARTICLE_TOTAL_MS - 1).alpha
    )
  })

  it('nunca devolve NaN/Infinity e trava elapsed inválido', () => {
    expect(particleStateAt(particle, Number.NaN)).toEqual(particleStateAt(particle, 0))
    expect(particleStateAt(particle, -100)).toEqual(particleStateAt(particle, 0))
    expect(particleStateAt(particle, PARTICLE_TOTAL_MS * 10)).toEqual(
      particleStateAt(particle, PARTICLE_TOTAL_MS)
    )
    expect(particleStateAt(particle, Number.NEGATIVE_INFINITY)).toEqual(
      particleStateAt(particle, 0)
    )

    const samples = [
      0,
      70,
      PARTICLE_FOCUS_END_MS,
      500,
      PARTICLE_DISINTEGRATE_END_MS,
      1000,
      PARTICLE_VORTEX_END_MS,
      1600,
      PARTICLE_TOTAL_MS
    ]
    for (const elapsed of samples) {
      const state = particleStateAt(particle, elapsed)
      for (const value of [
        state.x,
        state.y,
        state.alpha,
        state.rotation,
        state.scale,
        state.accentMix,
        state.glow,
        state.trail,
        state.scaleX,
        state.scaleY
      ]) {
        expect(Number.isFinite(value)).toBe(true)
      }
    }
  })

  it('sobrevive a uma partícula com campos inválidos sem vazar NaN', () => {
    const broken = {
      ...particle,
      sourceX: Number.NaN,
      sourceY: Number.POSITIVE_INFINITY,
      sourceWidth: -5,
      sourceHeight: Number.NaN,
      driftX: Number.NaN,
      driftY: Number.POSITIVE_INFINITY,
      spin: Number.POSITIVE_INFINITY,
      targetX: Number.POSITIVE_INFINITY,
      targetY: Number.NaN,
      targetWidth: Number.NaN,
      targetHeight: -1,
      stagger: Number.NaN,
      lockAt: Number.NaN,
      swirl: Number.NaN,
      depth: Number.NaN,
      bounds: {
        x: Number.NaN,
        y: Number.POSITIVE_INFINITY,
        width: Number.NaN,
        height: -1
      }
    } as Particle

    for (const elapsed of [0, 140, 500, 820, 1000, 1480, 1700]) {
      const state = particleStateAt(broken, elapsed)
      for (const value of [
        state.x,
        state.y,
        state.alpha,
        state.rotation,
        state.scale,
        state.accentMix,
        state.glow,
        state.trail,
        state.scaleX,
        state.scaleY
      ]) {
        expect(Number.isFinite(value)).toBe(true)
      }
    }
  })

  it('zera a soma de alpha no início/fim e depois do total', () => {
    expect(particleAlphaTotal(particles, 0)).toBe(0)
    expect(particleAlphaTotal(particles, PARTICLE_FOCUS_END_MS)).toBeGreaterThan(0)
    expect(particleAlphaTotal(particles, PARTICLE_TOTAL_MS)).toBe(0)
    expect(particleAlphaTotal(particles, PARTICLE_TOTAL_MS + 1000)).toBe(0)
  })
})
