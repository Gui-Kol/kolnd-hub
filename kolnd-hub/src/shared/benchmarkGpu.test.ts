import { describe, expect, it } from 'vitest'
import {
  GPU_REFERENCES,
  GPU_WEIGHTS,
  buildGpuBenchmarkResult,
  computeGpuScore,
  isSoftwareRenderer,
  normalizeGpuInput,
  type GpuBenchmarkInput
} from './benchmarkGpu'

const atReference = {
  fillPixelsPerMs: GPU_REFERENCES.fillPixelsPerMs,
  texelsPerMs: GPU_REFERENCES.texelsPerMs,
  trianglesPerMs: GPU_REFERENCES.trianglesPerMs,
  drawCallsPerMs: GPU_REFERENCES.drawCallsPerMs
}

function validInput(overrides: Partial<GpuBenchmarkInput> = {}): GpuBenchmarkInput {
  return {
    supported: true,
    renderer: 'ANGLE (NVIDIA GeForce RTX 3060 Direct3D11)',
    vendor: 'Google Inc. (NVIDIA)',
    metrics: { ...atReference },
    samples: 3,
    durationMs: 4200,
    ...overrides
  }
}

describe('nota de GPU', () => {
  it('a referência em todas as métricas vale 1.000 pontos', () => {
    expect(computeGpuScore(atReference)).toBe(1_000)
  })

  it('os pesos somam 1 e cada métrica contribui na proporção documentada', () => {
    const totalWeight = Object.values(GPU_WEIGHTS).reduce((sum, weight) => sum + weight, 0)
    expect(totalWeight).toBeCloseTo(1, 10)

    // Só preenchimento na referência: 35 % da nota total.
    expect(
      computeGpuScore({
        fillPixelsPerMs: GPU_REFERENCES.fillPixelsPerMs,
        texelsPerMs: 0,
        trianglesPerMs: 0,
        drawCallsPerMs: 0
      })
    ).toBe(350)
    // Metade da referência em tudo: metade da nota.
    expect(
      computeGpuScore({
        fillPixelsPerMs: GPU_REFERENCES.fillPixelsPerMs / 2,
        texelsPerMs: GPU_REFERENCES.texelsPerMs / 2,
        trianglesPerMs: GPU_REFERENCES.trianglesPerMs / 2,
        drawCallsPerMs: GPU_REFERENCES.drawCallsPerMs / 2
      })
    ).toBe(500)
  })

  it('cada métrica é limitada a 10× a referência (teto de 10.000 pontos)', () => {
    expect(
      computeGpuScore({
        fillPixelsPerMs: GPU_REFERENCES.fillPixelsPerMs * 10,
        texelsPerMs: GPU_REFERENCES.texelsPerMs * 10,
        trianglesPerMs: GPU_REFERENCES.trianglesPerMs * 10,
        drawCallsPerMs: GPU_REFERENCES.drawCallsPerMs * 10
      })
    ).toBe(10_000)
    // Acima de 10× não passa do teto: só o peso do preenchimento.
    expect(
      computeGpuScore({
        fillPixelsPerMs: GPU_REFERENCES.fillPixelsPerMs * 100,
        texelsPerMs: 0,
        trianglesPerMs: 0,
        drawCallsPerMs: 0
      })
    ).toBe(3_500)
  })

  it('métrica ausente, NaN ou negativa vale 0; sem métricas a nota é 0', () => {
    expect(computeGpuScore(null)).toBe(0)
    expect(computeGpuScore({})).toBe(0)
    expect(
      computeGpuScore({
        fillPixelsPerMs: Number.NaN,
        texelsPerMs: -1,
        trianglesPerMs: Number.POSITIVE_INFINITY,
        drawCallsPerMs: 0
      })
    ).toBe(0)
  })
})

describe('detecção de renderizador de software', () => {
  it('reconhece SwiftShader, llvmpipe e o adaptador básico do Windows', () => {
    expect(
      isSoftwareRenderer('ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device))', 'Google Inc.')
    ).toBe(true)
    expect(isSoftwareRenderer('llvmpipe (LLVM 15.0.7, 256 bits)', 'Mesa')).toBe(true)
    expect(isSoftwareRenderer('Microsoft Basic Render Driver', 'Microsoft')).toBe(true)
    expect(isSoftwareRenderer('Software Rasterizer', '')).toBe(true)
  })

  it('não confunde uma GPU real (inclusive via ANGLE) com software', () => {
    expect(
      isSoftwareRenderer('ANGLE (NVIDIA GeForce RTX 3060 Direct3D11)', 'Google Inc. (NVIDIA)')
    ).toBe(false)
    expect(isSoftwareRenderer('AMD Radeon RX 6600', 'ATI Technologies Inc.')).toBe(false)
    expect(isSoftwareRenderer('', '')).toBe(false)
  })
})

describe('normalizeGpuInput', () => {
  it('aceita payload válido, corta textos e preserva as métricas', () => {
    const normalized = normalizeGpuInput(
      validInput({ renderer: `  ${'r'.repeat(200)}  `, reason: '  motivo  ' })
    )
    expect(normalized).not.toBeNull()
    expect(normalized?.supported).toBe(true)
    expect(normalized?.renderer).toHaveLength(120)
    expect(normalized?.reason).toBe('motivo')
    expect(normalized?.metrics).toEqual(atReference)
    expect(normalized?.samples).toBe(3)
    expect(normalized?.durationMs).toBe(4200)
  })

  it('normaliza métricas inválidas para 0 e limita samples/duração', () => {
    const normalized = normalizeGpuInput({
      supported: true,
      renderer: 'GPU',
      vendor: 'Fabricante',
      metrics: {
        fillPixelsPerMs: -5,
        texelsPerMs: Number.NaN,
        trianglesPerMs: 'muito',
        drawCallsPerMs: 10
      },
      samples: 99,
      durationMs: 999_999
    })
    expect(normalized?.metrics).toEqual({
      fillPixelsPerMs: 0,
      texelsPerMs: 0,
      trianglesPerMs: 0,
      drawCallsPerMs: 10
    })
    expect(normalized?.samples).toBe(10)
    expect(normalized?.durationMs).toBe(120_000)
  })

  it('recusa payload estruturalmente inválido', () => {
    expect(normalizeGpuInput(null)).toBeNull()
    expect(normalizeGpuInput('gpu')).toBeNull()
    expect(normalizeGpuInput([])).toBeNull()
    expect(normalizeGpuInput({ metrics: atReference })).toBeNull()
    expect(normalizeGpuInput({ supported: true })).toBeNull()
    expect(normalizeGpuInput({ supported: true, metrics: 'nada' })).toBeNull()
    expect(normalizeGpuInput({ ...validInput(), renderer: 123 as unknown as string })).toBeNull()
    expect(normalizeGpuInput({ ...validInput(), reason: 123 as unknown as string })).toBeNull()
  })
})

describe('buildGpuBenchmarkResult', () => {
  it('recalcula a nota a partir das métricas (nunca confia em nota do renderer)', () => {
    const result = buildGpuBenchmarkResult(validInput())
    expect(result.supported).toBe(true)
    expect(result.score).toBe(1_000)
    expect(result.metrics).toEqual(atReference)
    expect(result.reason).toBeUndefined()
  })

  it('sem métricas positivas vira não suportado com nota 0', () => {
    const result = buildGpuBenchmarkResult(
      validInput({
        metrics: {
          fillPixelsPerMs: 0,
          texelsPerMs: 0,
          trianglesPerMs: 0,
          drawCallsPerMs: 0
        }
      })
    )
    expect(result.supported).toBe(false)
    expect(result.score).toBe(0)
    expect(result.reason).toBe('Sem métricas de GPU.')
  })

  it('mantém o motivo de uma recusa e zera a nota', () => {
    const result = buildGpuBenchmarkResult(
      validInput({ supported: false, reason: 'Renderizador de software detectado.' })
    )
    expect(result.supported).toBe(false)
    expect(result.score).toBe(0)
    expect(result.reason).toBe('Renderizador de software detectado.')
  })
})
