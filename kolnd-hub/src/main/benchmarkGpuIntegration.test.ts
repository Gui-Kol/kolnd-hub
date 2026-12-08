import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GpuBenchmarkInput } from '../shared/benchmarkGpu'

/**
 * Integração do resultado de GPU ao `runBenchmark` sem spawn real.
 *
 * O runner de CPU é mockado (o objetivo aqui é o contrato do resultado e da
 * persistência, não a medição). A nota de GPU chega como payload validado e o
 * main recalcula o score a partir das métricas.
 */
const state = vi.hoisted(() => ({
  queue: [] as Array<Array<{ id: string; ops: number[]; ms: number[] }>>
}))

vi.mock('./benchmarkRunner', () => ({
  startRunner: vi.fn(() => {
    const next = state.queue.shift()
    return {
      child: { kill: vi.fn(), once: vi.fn() },
      ready: Promise.resolve(),
      result: next
        ? Promise.resolve(next.map((load) => ({ ...load, guard: 'teste' })))
        : Promise.reject(new Error('fila de resultados do teste esgotada')),
      sendGo: vi.fn(),
      kill: vi.fn()
    }
  }),
  startStressRunner: vi.fn(() => {
    throw new Error('o teste de integração não usa o estresse')
  })
}))

vi.mock('./logger', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }
}))
vi.mock('electron', () => ({
  app: { once: vi.fn(), getPath: vi.fn(() => 'C:/tmp') },
  ipcMain: { handle: vi.fn() }
}))
vi.mock('./store', () => ({
  addBenchmarkEntry: vi.fn(() => true),
  clearBenchmarkHistory: vi.fn(() => true),
  getBenchmarkHistory: vi.fn(() => [])
}))

import { runBenchmark } from './benchmark'
import { addBenchmarkEntry } from './store'

const RUNNER = 'C:/tmp/kolnd-bench-runner.js'
const INTEGERS = [{ id: 'integers', ops: [1_000_000], ms: [100] }]

function gpuInput(overrides: Partial<GpuBenchmarkInput> = {}): GpuBenchmarkInput {
  return {
    supported: true,
    renderer: 'ANGLE (NVIDIA GeForce RTX 3060 Direct3D11)',
    vendor: 'Google Inc. (NVIDIA)',
    metrics: {
      fillPixelsPerMs: 250_000,
      texelsPerMs: 1_000_000,
      trianglesPerMs: 1_500_000,
      drawCallsPerMs: 8_000
    },
    samples: 3,
    durationMs: 4_200,
    ...overrides
  }
}

beforeEach(() => {
  state.queue = []
  vi.clearAllMocks()
})

afterEach(() => {
  vi.clearAllMocks()
})

describe('benchmark com GPU', () => {
  it('inclui a GPU no resultado e no histórico, recalculando a nota no main', async () => {
    state.queue = [INTEGERS, INTEGERS]

    const result = await runBenchmark({
      tests: [{ id: 'integers', label: 'Inteiros' }],
      threads: 1,
      repeats: 1,
      runnerScriptPath: RUNNER,
      gpu: gpuInput()
    })

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.gpu?.supported).toBe(true)
    expect(result.gpu?.score).toBe(1_000)
    expect(result.gpu?.renderer).toContain('RTX 3060')
    // A medição de CPU continua exatamente como antes (1M ops / 100 ms).
    expect(result.tests[0].single).toBe(10)
    expect(result.tests[0].multi).toBe(10)
    expect(result.single).toBe(5.84)
    expect(result.multi).toBe(5.84)

    expect(vi.mocked(addBenchmarkEntry)).toHaveBeenCalledTimes(1)
    const saved = vi.mocked(addBenchmarkEntry).mock.calls[0][0] as { gpu?: { score: number } }
    expect(saved.gpu?.score).toBe(1_000)
  })

  it('preserva a recusa de GPU sem afetar a nota de CPU', async () => {
    state.queue = [INTEGERS, INTEGERS]

    const result = await runBenchmark({
      tests: [{ id: 'integers', label: 'Inteiros' }],
      threads: 1,
      repeats: 1,
      runnerScriptPath: RUNNER,
      gpu: gpuInput({
        supported: false,
        reason: 'Renderizador de software detectado.',
        metrics: {
          fillPixelsPerMs: 0,
          texelsPerMs: 0,
          trianglesPerMs: 0,
          drawCallsPerMs: 0
        }
      })
    })

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.gpu?.supported).toBe(false)
    expect(result.gpu?.score).toBe(0)
    expect(result.gpu?.reason).toBe('Renderizador de software detectado.')
    expect(result.tests[0].single).toBe(10)
  })

  it('payload de GPU inválido não derruba o run: vira gpu null', async () => {
    state.queue = [INTEGERS, INTEGERS]

    const result = await runBenchmark({
      tests: [{ id: 'integers', label: 'Inteiros' }],
      threads: 1,
      repeats: 1,
      runnerScriptPath: RUNNER,
      gpu: { supported: true } as unknown as GpuBenchmarkInput
    })

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.gpu).toBeNull()
    expect(result.tests[0].single).toBe(10)
  })
})
