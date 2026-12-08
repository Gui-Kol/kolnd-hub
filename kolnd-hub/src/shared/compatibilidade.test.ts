import { describe, expect, it } from 'vitest'
import {
  COMPATIBILITY_PRESETS,
  cpuTier,
  evaluateCompatibility,
  gpuTier,
  inferCpuTierFromBenchmark,
  inferGpuTierFromBenchmark,
  matchGames,
  normalizeGameName,
  type CompatibilidadeHardware,
  type JogoRequisitos,
  type JogosRequisitosDb
} from './compatibilidade'

function game(overrides: Partial<JogoRequisitos> = {}): JogoRequisitos {
  return {
    id: 'teste',
    nome: 'Jogo de Teste',
    aliases: [],
    minimo: {
      cpu: { tier: 4, cores: 4 },
      gpu: { tier: 4, vramGb: 4 },
      ramGb: 8,
      storageGb: 50
    },
    recomendado: {
      cpu: { tier: 6, cores: 6 },
      gpu: { tier: 6, vramGb: 8 },
      ramGb: 16,
      storageGb: 50
    },
    ...overrides
  }
}

/** Hardware que atende exatamente o recomendado (nível `recomendado`). */
function recommendedHardware(
  overrides: Partial<CompatibilidadeHardware> = {}
): CompatibilidadeHardware {
  return {
    cpuModel: 'AMD Ryzen 5 5600',
    cpuCores: 6,
    gpuModel: 'NVIDIA GeForce RTX 4060',
    vramGb: 8,
    ramGb: 16,
    storageGb: 100,
    ...overrides
  }
}

describe('normalizeGameName', () => {
  it('remove acentos, marcas e pontuação', () => {
    expect(normalizeGameName('Pokémon')).toBe('pokemon')
    expect(normalizeGameName('Cyberpunk 2077™')).toBe('cyberpunk 2077')
    expect(normalizeGameName('  The   Witcher 3: Wild Hunt® ')).toBe('the witcher 3 wild hunt')
    expect(normalizeGameName("Baldur's Gate 3")).toBe('baldur s gate 3')
    expect(normalizeGameName('Grand Theft Auto V © 2013')).toBe('grand theft auto v 2013')
  })

  it('texto vazio ou só pontuação vira string vazia', () => {
    expect(normalizeGameName('   ')).toBe('')
    expect(normalizeGameName('™®©')).toBe('')
  })
})

describe('matchGames', () => {
  const db: readonly JogoRequisitos[] = [
    game({ id: 'gta-v', nome: 'Grand Theft Auto V', aliases: ['GTA V', 'GTA 5'] }),
    game({ id: 'gta-iv', nome: 'Grand Theft Auto IV', aliases: ['GTA IV', 'GTA 4'] }),
    game({ id: 'witcher', nome: 'The Witcher 3: Wild Hunt', aliases: ['Witcher 3'] }),
    game({ id: 'cyberpunk', nome: 'Cyberpunk 2077', aliases: ['CP2077'] })
  ]

  it('prioriza o nome exato', () => {
    expect(matchGames('Cyberpunk 2077', db).map((item) => item.id)).toEqual(['cyberpunk'])
    expect(matchGames('the witcher 3 wild hunt', db).map((item) => item.id)).toEqual(['witcher'])
  })

  it('encontra por alias exato, ignorando caixa/acento', () => {
    expect(matchGames('cp2077', db).map((item) => item.id)).toEqual(['cyberpunk'])
    expect(matchGames('GTA V', db)[0]?.id).toBe('gta-v')
    expect(matchGames('witcher 3', db)[0]?.id).toBe('witcher')
  })

  it('encontra por trecho e ordena pelo nome mais próximo', () => {
    const matches = matchGames('grand theft auto', db)
    expect(matches.map((item) => item.id)).toEqual(['gta-v', 'gta-iv'])
    expect(matchGames('witcher', db)[0]?.id).toBe('witcher')
  })

  it('limita a três candidatos', () => {
    const many: JogoRequisitos[] = Array.from({ length: 6 }, (_, index) =>
      game({ id: `game-${index}`, nome: `Game ${index}` })
    )
    expect(matchGames('game', many)).toHaveLength(3)
  })

  it('sem consulta ou sem dados devolve lista vazia', () => {
    expect(matchGames('', db)).toEqual([])
    expect(matchGames('   ', db)).toEqual([])
    expect(matchGames('jogo inexistente', db)).toEqual([])
    expect(matchGames('cyberpunk', [])).toEqual([])
  })

  it('aceita o formato versionado da base', () => {
    const versioned: JogosRequisitosDb = { version: 1, jogos: [...db] }
    expect(matchGames('cp2077', versioned).map((item) => item.id)).toEqual(['cyberpunk'])
  })
})

describe('gpuTier', () => {
  it('reconhece NVIDIA, AMD e Intel por palavra-chave', () => {
    expect(gpuTier('NVIDIA GeForce RTX 4090')).toBe(10)
    expect(gpuTier('NVIDIA GeForce RTX 4060 Laptop GPU')).toBe(6)
    expect(gpuTier('NVIDIA GeForce GTX 1050 Ti')).toBe(2)
    expect(gpuTier('AMD Radeon RX 6600')).toBe(5)
    expect(gpuTier('AMD Radeon RX 7900 XTX')).toBe(9)
    expect(gpuTier('Intel(R) UHD Graphics 630')).toBe(1)
    expect(gpuTier('Intel Iris Xe Graphics')).toBe(2)
    expect(gpuTier('Intel Arc A770')).toBe(6)
  })

  it('modelo desconhecido ou ausente devolve null (sem palpite)', () => {
    expect(gpuTier('Matrox Mystique')).toBeNull()
    expect(gpuTier('')).toBeNull()
    expect(gpuTier(null)).toBeNull()
    expect(gpuTier(undefined)).toBeNull()
  })
})

describe('cpuTier', () => {
  it('reconhece Intel Core por família e geração', () => {
    expect(cpuTier('Intel Core i5-12400', 6)).toBe(6)
    expect(cpuTier('Intel Core i7-8700K', 6)).toBe(7)
    expect(cpuTier('Intel Core i3-8100', 4)).toBe(3)
    expect(cpuTier('Intel Core i9-9900K', 8)).toBe(8)
  })

  it('reconhece AMD Ryzen por família e série', () => {
    expect(cpuTier('AMD Ryzen 5 5600', 6)).toBe(6)
    expect(cpuTier('AMD Ryzen 7 5800X', 8)).toBe(8)
    expect(cpuTier('AMD Ryzen 9 7950X', 16)).toBe(10)
    expect(cpuTier('AMD Ryzen 3 3200G', 4)).toBe(4)
  })

  it('reconhece CPUs antigas e usa núcleos só como refinamento', () => {
    expect(cpuTier('AMD FX-8350', 8)).toBe(3)
    expect(cpuTier('Intel Celeron N4020', 2)).toBe(1)
    // 16 núcleos sobem um tier, mas não transformam um modelo desconhecido em CPU.
    expect(cpuTier('AMD Ryzen 5 5600', 16)).toBe(7)
    expect(cpuTier('Processador Genérico', 16)).toBeNull()
  })

  it('modelo desconhecido ou ausente devolve null', () => {
    expect(cpuTier('', 8)).toBeNull()
    expect(cpuTier(null, 8)).toBeNull()
    expect(cpuTier(undefined, 8)).toBeNull()
  })
})

describe('evaluateCompatibility — níveis e preset', () => {
  it('falha no mínimo → nao-roda, sem preset', () => {
    const result = evaluateCompatibility({
      game: game(),
      hardware: recommendedHardware({ gpuModel: 'NVIDIA GeForce GTX 1050', vramGb: 4 })
    })
    expect(result.level).toBe('nao-roda')
    expect(result.preset).toBe('—')
    expect(result.bottleneck).toBe('gpu')
    expect(result.indeterminate).toBe(false)
    expect(result.components.find((item) => item.id === 'gpu')?.meetsMin).toBe(false)
  })

  it('atende o mínimo mas não o recomendado → minimo', () => {
    const result = evaluateCompatibility({
      game: game(),
      hardware: recommendedHardware({
        gpuModel: 'NVIDIA GeForce GTX 1060',
        vramGb: 6,
        ramGb: 8
      })
    })
    expect(result.level).toBe('minimo')
    expect(result.preset).toBe('720p baixo')
    expect(result.bottleneck).toBe('gpu')
    expect(result.indeterminate).toBe(false)
  })

  it('atende o recomendado → recomendado (1080p alto)', () => {
    const result = evaluateCompatibility({ game: game(), hardware: recommendedHardware() })
    expect(result.level).toBe('recomendado')
    expect(result.preset).toBe('1080p alto')
    expect(result.indeterminate).toBe(false)
  })

  it('GPU ≥ recomendado + 1, CPU ≥ recomendado e VRAM ≥ rec → ultra', () => {
    const result = evaluateCompatibility({
      game: game(),
      hardware: recommendedHardware({
        cpuModel: 'AMD Ryzen 9 7950X',
        cpuCores: 16,
        gpuModel: 'NVIDIA GeForce RTX 4080',
        vramGb: 16,
        ramGb: 32
      })
    })
    expect(result.level).toBe('ultra')
    expect(result.preset).toBe('1440p/4K alto')
    expect(result.indeterminate).toBe(false)
  })

  it('ultra exige GPU um tier acima do recomendado (CPU no tier rec já basta)', () => {
    const noUltra = evaluateCompatibility({
      game: game(),
      hardware: recommendedHardware({
        cpuModel: 'AMD Ryzen 7 5800X',
        cpuCores: 8,
        gpuModel: 'NVIDIA GeForce RTX 4060',
        vramGb: 8,
        ramGb: 16
      })
    })
    expect(noUltra.level).toBe('recomendado')

    const ultra = evaluateCompatibility({
      game: game(),
      hardware: recommendedHardware({
        cpuModel: 'AMD Ryzen 7 5800X',
        cpuCores: 8,
        gpuModel: 'NVIDIA GeForce RTX 3070',
        vramGb: 8,
        ramGb: 16
      })
    })
    expect(ultra.level).toBe('ultra')
  })

  it('presets cobrem todos os níveis', () => {
    expect(COMPATIBILITY_PRESETS).toEqual({
      'nao-roda': '—',
      minimo: '720p baixo',
      recomendado: '1080p alto',
      ultra: '1440p/4K alto'
    })
  })
})

describe('evaluateCompatibility — gargalo', () => {
  it('aponta o primeiro componente que falha no mínimo', () => {
    const result = evaluateCompatibility({
      game: game(),
      hardware: recommendedHardware({ ramGb: 4 })
    })
    expect(result.level).toBe('nao-roda')
    expect(result.bottleneck).toBe('ram')
  })

  it('aponta o primeiro componente que falha no recomendado', () => {
    const result = evaluateCompatibility({
      game: game(),
      hardware: recommendedHardware({ vramGb: 6 })
    })
    expect(result.level).toBe('minimo')
    expect(result.bottleneck).toBe('vram')
  })

  it('quando tudo passa, aponta a menor folga relativa', () => {
    const result = evaluateCompatibility({
      game: game(),
      hardware: recommendedHardware({
        cpuModel: 'AMD Ryzen 9 7950X',
        cpuCores: 16,
        gpuModel: 'NVIDIA GeForce RTX 4080',
        vramGb: 9,
        ramGb: 32
      })
    })
    expect(result.level).toBe('ultra')
    expect(result.bottleneck).toBe('vram')
  })
})

describe('evaluateCompatibility — hardware desconhecido', () => {
  it('GPU não identificada fica desconhecida e o nível é conservador (nunca nao-roda)', () => {
    const result = evaluateCompatibility({
      game: game(),
      hardware: recommendedHardware({ gpuModel: null, vramGb: 8 })
    })
    const gpu = result.components.find((item) => item.id === 'gpu')
    expect(gpu?.unknown).toBe(true)
    expect(gpu?.meetsMin).toBeNull()
    expect(gpu?.actual).toContain('GPU não identificada')
    expect(result.level).toBe('minimo')
    expect(result.indeterminate).toBe(true)
    expect(result.confidence).toBe('baixa')
    // Sem GPU identificada não há gargalo definitivo: apontar um seria inventar.
    expect(result.bottleneck).toBeNull()
  })

  it('VRAM indisponível também não vira palpite', () => {
    const result = evaluateCompatibility({
      game: game(),
      hardware: recommendedHardware({ vramGb: null })
    })
    const vram = result.components.find((item) => item.id === 'vram')
    expect(vram?.unknown).toBe(true)
    expect(vram?.actual).toBe('VRAM indisponível')
    expect(result.level).toBe('minimo')
    expect(result.indeterminate).toBe(true)
    expect(result.bottleneck).toBeNull()
  })

  it('RAM indisponível impede confirmar o mínimo sem rebaixar para nao-roda', () => {
    const result = evaluateCompatibility({
      game: game(),
      hardware: recommendedHardware({ ramGb: null })
    })
    const ram = result.components.find((item) => item.id === 'ram')
    expect(ram?.actual).toBe('RAM indisponível')
    expect(result.level).toBe('minimo')
    expect(result.indeterminate).toBe(true)
    expect(result.bottleneck).toBeNull()
  })

  it('núcleos ausentes (0) não reprovam a CPU sozinhos', () => {
    const result = evaluateCompatibility({
      game: game(),
      hardware: recommendedHardware({ cpuCores: 0 })
    })
    const cpu = result.components.find((item) => item.id === 'cpu')
    expect(cpu?.meetsMin).toBe(true)
    expect(result.level).toBe('recomendado')
  })

  it('armazenamento desconhecido é informativo e não bloqueia o desempenho', () => {
    const result = evaluateCompatibility({
      game: game(),
      hardware: recommendedHardware({ storageGb: null })
    })
    const storage = result.components.find((item) => item.id === 'storage')
    expect(storage?.unknown).toBe(true)
    expect(storage?.meetsMin).toBeNull()
    expect(storage?.actual).toBe('Não verificado')
    expect(result.level).toBe('recomendado')
    expect(result.indeterminate).toBe(false)
    expect(result.confidence).toBe('alta')
  })
})

/**
 * Números de Forza Horizon 5 na base local (`jogosRequisitos.ts`). O teste vive
 * em `shared/`, que não pode importar o renderer no tsconfig.node; mantenha
 * estes valores sincronizados com a entrada real.
 */
function forzaLike(): JogoRequisitos {
  return game({
    id: 'forza-horizon-5',
    nome: 'Forza Horizon 5',
    aliases: ['FH5'],
    minimo: {
      cpu: { tier: 5, cores: 4 },
      gpu: { tier: 5, vramGb: 4 },
      ramGb: 8,
      storageGb: 110
    },
    recomendado: {
      cpu: { tier: 7, cores: 8 },
      gpu: { tier: 7, vramGb: 8 },
      ramGb: 16,
      storageGb: 110
    }
  })
}

describe('evaluateCompatibility — Forza Horizon 5 (números da base local)', () => {
  it('PC forte (8 núcleos, 16 GB, GPU tier 8, 8 GB VRAM) não cai em 720p baixo', () => {
    const result = evaluateCompatibility({
      game: forzaLike(),
      hardware: {
        cpuModel: 'AMD Ryzen 7 5800X',
        cpuCores: 8,
        gpuModel: 'NVIDIA GeForce RTX 4070',
        vramGb: 8,
        ramGb: 16,
        storageGb: null
      }
    })
    expect(result.level).not.toBe('minimo')
    expect(result.level).toBe('ultra')
    expect(result.preset).toBe('1440p/4K alto')
    expect(result.indeterminate).toBe(false)
    expect(result.confidence).toBe('alta')
  })

  it('PC fraco que atende só o mínimo fica em 720p baixo, sem falso desconhecido', () => {
    const result = evaluateCompatibility({
      game: forzaLike(),
      hardware: {
        cpuModel: 'Intel Core i5-9400',
        cpuCores: 6,
        gpuModel: 'NVIDIA GeForce GTX 1080',
        vramGb: 4,
        ramGb: 8,
        storageGb: 110
      }
    })
    expect(result.level).toBe('minimo')
    expect(result.preset).toBe('720p baixo')
    expect(result.indeterminate).toBe(false)
    expect(result.bottleneck).toBe('cpu')
  })
})

describe('inferência pelo benchmark', () => {
  it('mapeia os cortes documentados de CPU e GPU', () => {
    expect(inferCpuTierFromBenchmark({ single: 600, multi: 5000 })).toBe(8)
    expect(inferCpuTierFromBenchmark({ single: 300 })).toBe(5)
    expect(inferCpuTierFromBenchmark({ multi: 9000 })).toBe(10)
    expect(inferGpuTierFromBenchmark({ gpuScore: 3000 })).toBe(6)
    expect(inferGpuTierFromBenchmark({ gpuScore: 7000 })).toBe(9)
    expect(inferCpuTierFromBenchmark({})).toBeNull()
    expect(inferGpuTierFromBenchmark({ gpuScore: 0 })).toBeNull()
  })

  it('usa o benchmark quando CPU e GPU são modelos desconhecidos', () => {
    const result = evaluateCompatibility({
      game: forzaLike(),
      hardware: {
        cpuModel: 'Processador Genérico',
        cpuCores: null,
        gpuModel: 'Placa Genérica',
        vramGb: 8,
        ramGb: 16,
        storageGb: null
      },
      benchmark: {
        at: '2026-12-01T10:00:00.000Z',
        single: 700,
        multi: 9000,
        cores: 8,
        gpuScore: 7000
      }
    })
    expect(result.level).toBe('ultra')
    expect(result.indeterminate).toBe(false)
    expect(result.confidence).toBe('media')
    expect(result.benchmark).toEqual({
      at: '2026-12-01T10:00:00.000Z',
      cpu: true,
      gpu: true,
      cores: true
    })
    expect(result.components.find((item) => item.id === 'cpu')?.actual).toContain('benchmark')
    expect(result.components.find((item) => item.id === 'gpu')?.actual).toContain('benchmark')
    expect(result.components.find((item) => item.id === 'gpu')?.unknown).toBe(false)
  })

  it('núcleos do benchmark são só fallback quando o hardware não informa', () => {
    const result = evaluateCompatibility({
      game: forzaLike(),
      hardware: {
        cpuModel: 'AMD Ryzen 7 5800X',
        cpuCores: null,
        gpuModel: 'NVIDIA GeForce RTX 4070',
        vramGb: 8,
        ramGb: 16,
        storageGb: null
      },
      benchmark: { at: '2026-12-01T10:00:00.000Z', cores: 8 }
    })
    expect(result.components.find((item) => item.id === 'cpu')?.actual).toContain('8 núcleos')
    expect(result.benchmark).toEqual({
      at: '2026-12-01T10:00:00.000Z',
      cpu: false,
      gpu: false,
      cores: true
    })
    expect(result.level).toBe('ultra')
  })

  it('benchmark desempata quando discorda do modelo em ≥ 2 tiers', () => {
    // RTX 3070 = tier 7; gpuScore 7.500 infere tier 9 → ajusta +1 para 8 (ultra).
    const result = evaluateCompatibility({
      game: forzaLike(),
      hardware: {
        cpuModel: 'AMD Ryzen 7 5800X',
        cpuCores: 8,
        gpuModel: 'NVIDIA GeForce RTX 3070',
        vramGb: 8,
        ramGb: 16,
        storageGb: null
      },
      benchmark: { at: '2026-12-01T10:00:00.000Z', gpuScore: 7500 }
    })
    expect(result.level).toBe('ultra')
    expect(result.confidence).toBe('media')
    expect(result.benchmark?.gpu).toBe(true)
    expect(result.components.find((item) => item.id === 'gpu')?.actual).toContain(
      'ajuste benchmark'
    )
  })
})
