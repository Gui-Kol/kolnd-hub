import { describe, expect, it } from 'vitest'
import {
  PROFILE_REFERENCES,
  PROFILE_WEIGHTS,
  computeBenchmarkProfiles,
  isBenchmarkProfileId,
  normalizeBenchmarkProfiles,
  type BenchmarkProfilesInput
} from './benchmarkProfiles'

/** Execução com todos os componentes exatamente na referência (= 1.000 cada). */
function atReference(overrides: Partial<BenchmarkProfilesInput> = {}): BenchmarkProfilesInput {
  return {
    single: PROFILE_REFERENCES.single,
    multi: PROFILE_REFERENCES.multi,
    tests: [
      { id: 'memory', multi: PROFILE_REFERENCES.memory },
      { id: 'aes', multi: PROFILE_REFERENCES.crypto },
      { id: 'sha', multi: PROFILE_REFERENCES.crypto }
    ],
    gpu: { score: PROFILE_REFERENCES.gpu },
    ...overrides
  }
}

describe('pesos dos perfis', () => {
  it('Games e IA local somam 1', () => {
    for (const weights of Object.values(PROFILE_WEIGHTS)) {
      const total = Object.values(weights).reduce((sum, weight) => sum + (weight ?? 0), 0)
      expect(total).toBeCloseTo(1, 10)
    }
  })

  it('expõe apenas componentes conhecidos, com peso positivo', () => {
    const known = new Set(Object.keys(PROFILE_REFERENCES))
    for (const weights of Object.values(PROFILE_WEIGHTS)) {
      for (const [id, weight] of Object.entries(weights)) {
        expect(known.has(id)).toBe(true)
        expect(weight).toBeGreaterThan(0)
      }
    }
  })
})

describe('computeBenchmarkProfiles', () => {
  it('sem nenhum componente a nota é 0 e todos ficam faltantes', () => {
    const profiles = computeBenchmarkProfiles({ single: 0, multi: 0, tests: [], gpu: null })
    expect(profiles.games).toBe(0)
    expect(profiles.ia).toBe(0)
    expect(profiles.geral).toBe(0)
    expect(profiles.components).toEqual({
      single: null,
      multi: null,
      memory: null,
      crypto: null,
      gpu: null
    })
    expect(profiles.missing).toEqual(['single', 'multi', 'memory', 'crypto', 'gpu'])
  })

  it('todos os componentes na referência valem 1.000 nos três perfis', () => {
    const profiles = computeBenchmarkProfiles(atReference())
    expect(profiles.components).toEqual({
      single: 1000,
      multi: 1000,
      memory: 1000,
      crypto: 1000,
      gpu: 1000
    })
    expect(profiles.games).toBe(1000)
    expect(profiles.ia).toBe(1000)
    expect(profiles.geral).toBe(1000)
    expect(profiles.missing).toEqual([])
  })

  it('limita cada componente (e a nota) em 1.000 mesmo com valores absurdos', () => {
    const profiles = computeBenchmarkProfiles({
      single: PROFILE_REFERENCES.single * 100,
      multi: PROFILE_REFERENCES.multi * 100,
      tests: [
        { id: 'memory', multi: PROFILE_REFERENCES.memory * 100 },
        { id: 'aes', multi: PROFILE_REFERENCES.crypto * 100 },
        { id: 'sha', multi: PROFILE_REFERENCES.crypto * 100 }
      ],
      gpu: { score: PROFILE_REFERENCES.gpu * 100 }
    })
    expect(profiles.components.single).toBe(1000)
    expect(profiles.components.gpu).toBe(1000)
    expect(profiles.games).toBe(1000)
    expect(profiles.ia).toBe(1000)
    expect(profiles.geral).toBe(1000)
  })

  it('metade da referência em todos os componentes vale 500', () => {
    const profiles = computeBenchmarkProfiles({
      single: PROFILE_REFERENCES.single / 2,
      multi: PROFILE_REFERENCES.multi / 2,
      tests: [
        { id: 'memory', multi: PROFILE_REFERENCES.memory / 2 },
        { id: 'aes', multi: PROFILE_REFERENCES.crypto / 2 },
        { id: 'sha', multi: PROFILE_REFERENCES.crypto / 2 }
      ],
      gpu: { score: PROFILE_REFERENCES.gpu / 2 }
    })
    expect(profiles.games).toBe(500)
    expect(profiles.ia).toBe(500)
    expect(profiles.geral).toBe(500)
  })

  it('aplica os pesos documentados de Games e IA', () => {
    // single/multi/memory na referência (1.000), GPU na metade (500), sem crypto.
    const profiles = computeBenchmarkProfiles({
      single: PROFILE_REFERENCES.single,
      multi: PROFILE_REFERENCES.multi,
      tests: [{ id: 'memory', multi: PROFILE_REFERENCES.memory }],
      gpu: { score: PROFILE_REFERENCES.gpu / 2 }
    })
    expect(profiles.components.crypto).toBeNull()
    expect(profiles.missing).toEqual(['crypto'])
    // Games = 0,30×1000 + 0,15×1000 + 0,10×1000 + 0,45×500 = 775.
    expect(profiles.games).toBe(775)
    // IA = (0,35×1000 + 0,25×1000 + 0,15×500 + 0,10×1000) / 0,85 = 912.
    expect(profiles.ia).toBe(912)
    // Geral é sempre a média arredondada dos dois.
    expect(profiles.geral).toBe(Math.round((profiles.games + profiles.ia) / 2))
  })

  it('renormaliza sem GPU (não zera a nota de CPU)', () => {
    const profiles = computeBenchmarkProfiles(atReference({ gpu: null }))
    expect(profiles.components.gpu).toBeNull()
    expect(profiles.missing).toEqual(['gpu'])
    expect(profiles.games).toBe(1000)
    expect(profiles.ia).toBe(1000)
    expect(profiles.geral).toBe(1000)
  })

  it('renormaliza sem memória e sem crypto', () => {
    const profiles = computeBenchmarkProfiles({
      single: PROFILE_REFERENCES.single,
      multi: PROFILE_REFERENCES.multi,
      tests: [],
      gpu: { score: PROFILE_REFERENCES.gpu }
    })
    expect(profiles.components.memory).toBeNull()
    expect(profiles.components.crypto).toBeNull()
    expect(profiles.missing).toEqual(['memory', 'crypto'])
    expect(profiles.games).toBe(1000)
    expect(profiles.ia).toBe(1000)
  })

  it('crypto usa AES e SHA; com só um presente usa o outro', () => {
    const both = computeBenchmarkProfiles({
      single: PROFILE_REFERENCES.single,
      multi: PROFILE_REFERENCES.multi,
      tests: [
        { id: 'aes', multi: PROFILE_REFERENCES.crypto / 2 },
        { id: 'sha', multi: PROFILE_REFERENCES.crypto }
      ],
      gpu: { score: PROFILE_REFERENCES.gpu }
    })
    // Média de 500 e 1.000 → 750.
    expect(both.components.crypto).toBe(750)

    const onlySha = computeBenchmarkProfiles({
      single: PROFILE_REFERENCES.single,
      multi: PROFILE_REFERENCES.multi,
      tests: [{ id: 'sha', multi: PROFILE_REFERENCES.crypto }],
      gpu: { score: PROFILE_REFERENCES.gpu }
    })
    expect(onlySha.components.crypto).toBe(1000)
    expect(onlySha.missing).toEqual(['memory'])
  })

  it('componentes com valor ≤ 0 ou NaN ficam null e entram em missing', () => {
    const profiles = computeBenchmarkProfiles({
      single: Number.NaN,
      multi: -1,
      tests: [
        { id: 'memory', multi: 0 },
        { id: 'aes', multi: Number.NaN },
        { id: 'sha', multi: -5 }
      ],
      gpu: { score: 0 }
    })
    expect(profiles.components).toEqual({
      single: null,
      multi: null,
      memory: null,
      crypto: null,
      gpu: null
    })
    expect(profiles.games).toBe(0)
  })
})

describe('normalizeBenchmarkProfiles', () => {
  const valid = {
    games: 842,
    ia: 613,
    geral: 728,
    components: { single: 900.5, multi: 1000, memory: null, crypto: 54.2, gpu: 700 },
    missing: ['memory']
  }

  it('aceita perfis válidos e preserva componentes decimais/null', () => {
    expect(normalizeBenchmarkProfiles(valid)).toEqual(valid)
  })

  it('recusa notas não inteiras ou fora de 0–1000', () => {
    expect(normalizeBenchmarkProfiles({ ...valid, games: 842.5 })).toBeNull()
    expect(normalizeBenchmarkProfiles({ ...valid, ia: -1 })).toBeNull()
    expect(normalizeBenchmarkProfiles({ ...valid, geral: 1001 })).toBeNull()
    expect(normalizeBenchmarkProfiles({ ...valid, geral: '728' })).toBeNull()
  })

  it('recusa componentes inválidos e estruturas incompletas', () => {
    expect(normalizeBenchmarkProfiles(null)).toBeNull()
    expect(normalizeBenchmarkProfiles('perfis')).toBeNull()
    expect(normalizeBenchmarkProfiles({ ...valid, components: null })).toBeNull()
    expect(
      normalizeBenchmarkProfiles({ ...valid, components: { ...valid.components, gpu: 1001 } })
    ).toBeNull()
    expect(
      normalizeBenchmarkProfiles({ ...valid, components: { ...valid.components, gpu: undefined } })
    ).toBeNull()
    expect(normalizeBenchmarkProfiles({ ...valid, missing: 'gpu' })).toBeNull()
    expect(normalizeBenchmarkProfiles({ ...valid, missing: [123] })).toBeNull()
  })

  it('corta itens longos de missing', () => {
    const normalized = normalizeBenchmarkProfiles({ ...valid, missing: [`  ${'g'.repeat(80)}  `] })
    expect(normalized?.missing[0]).toHaveLength(40)
  })
})

describe('isBenchmarkProfileId', () => {
  it('aceita só games, ia e geral', () => {
    expect(isBenchmarkProfileId('games')).toBe(true)
    expect(isBenchmarkProfileId('ia')).toBe(true)
    expect(isBenchmarkProfileId('geral')).toBe(true)
    expect(isBenchmarkProfileId('cpu')).toBe(false)
    expect(isBenchmarkProfileId(null)).toBe(false)
  })
})
