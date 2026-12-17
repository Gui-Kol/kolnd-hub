import { afterEach, describe, expect, it, vi } from 'vitest'

const loggerMock = vi.hoisted(() => ({
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  debug: vi.fn()
}))

vi.mock('./logger', () => ({ logger: loggerMock }))

import {
  cancelSpeedTest,
  isSpeedTestRunning,
  resetSpeedTestForTests,
  startSpeedTest,
  type SpeedTestDeps,
  type SpeedTestRequest,
  type SpeedTestRequestHandlers
} from './speedTest'
import { SPEED_TEST_PROGRESS_THROTTLE_MS, type SpeedTestProgress } from '../shared/speedTest'

interface FakeClock {
  t: number
}

interface FakeTimers {
  disparar: () => void
  pendentes: () => number
}

function criarDeps(
  fabricarRequest: (clock: FakeClock) => SpeedTestRequest,
  onProgress: (progress: SpeedTestProgress) => void = vi.fn()
): { deps: SpeedTestDeps; clock: FakeClock; timers: FakeTimers } {
  const clock: FakeClock = { t: 0 }
  const pendentes = new Map<number, { fn: () => void; ms: number }>()
  let sequencia = 1

  const deps: SpeedTestDeps = {
    request: fabricarRequest(clock),
    now: () => clock.t,
    setTimeout: (fn, ms) => {
      const id = sequencia++
      pendentes.set(id, { fn, ms })
      return id
    },
    clearTimeout: (id) => {
      pendentes.delete(Number(id))
    },
    onProgress
  }

  return {
    deps,
    clock,
    timers: {
      disparar: () => {
        for (const [id, timer] of [...pendentes]) {
          pendentes.delete(id)
          clock.t += timer.ms
          timer.fn()
        }
      },
      pendentes: () => pendentes.size
    }
  }
}

/** Requisição fake: entrega `chunks` blocos e termina; nunca usa rede. */
function requisicaoFake(clock: FakeClock, chunks = 10, passoMs = 100): SpeedTestRequest {
  return (options, handlers) => {
    const bytes =
      options.method === 'POST'
        ? options.bodyBytes
        : Number(new URL(options.url).searchParams.get('bytes'))
    if (options.method === 'GET') {
      clock.t += 10
      handlers.onHead?.()
    }
    for (let i = 0; i < chunks; i += 1) {
      clock.t += passoMs
      handlers.onBytes(bytes / chunks)
    }
    handlers.onDone()
    return { abort: () => undefined }
  }
}

afterEach(() => {
  cancelSpeedTest()
  resetSpeedTestForTests()
  vi.clearAllMocks()
})

describe('medição de velocidade (sem rede real)', () => {
  it('mede download e upload em Mbps descartando o aquecimento', async () => {
    const onProgress = vi.fn()
    const { deps } = criarDeps((clock) => requisicaoFake(clock), onProgress)
    const resultado = await startSpeedTest(deps)

    expect(resultado.ok).toBe(true)
    expect(resultado.cancelled).toBeUndefined()
    // A fase roda por 5 s (download) e 4 s (upload), repetindo blocos. O fake
    // entrega 25 MiB a cada 1.010 ms e 10 MiB a cada 1.000 ms; o primeiro ~20%
    // do tempo é descartado.
    expect(resultado.downloadMbps).toBe(207.6)
    expect(resultado.uploadMbps).toBe(83.9)
    expect(resultado.downloadBytes).toBe(104_857_600)
    expect(resultado.uploadBytes).toBe(33_554_432)
    expect(resultado.downloadMs).toBe(4_040)
    expect(resultado.uploadMs).toBe(3_200)
    expect(resultado.at).not.toBeNull()
    expect(onProgress).toHaveBeenCalled()
    expect(onProgress.mock.calls.at(-1)?.[0]).toMatchObject({ phase: 'upload', percent: 100 })
  })

  it('aplica throttle no progresso (~200 ms)', async () => {
    const onProgress = vi.fn()
    const { deps } = criarDeps((clock) => requisicaoFake(clock, 40, 5), onProgress)

    const resultado = await startSpeedTest(deps)
    expect(resultado.ok).toBe(true)
    expect(onProgress.mock.calls.length).toBeGreaterThan(0)
    // ~9 s de teste a cada ~200 ms, não um evento por bloco (dezenas por fase).
    expect(onProgress.mock.calls.length).toBeLessThan(60)

    const doDownload = onProgress.mock.calls
      .map(([progress]) => progress)
      .filter((progress) => progress.phase === 'download')
      .slice(0, -1)
    for (let i = 1; i < doDownload.length; i += 1) {
      expect(doDownload[i].elapsedMs - doDownload[i - 1].elapsedMs).toBeGreaterThanOrEqual(
        SPEED_TEST_PROGRESS_THROTTLE_MS
      )
    }
  })

  it('encerra a fase no teto de tempo e reporta erro honesto sem bytes', async () => {
    const abort = vi.fn()
    const request: SpeedTestRequest = (_options, handlers: SpeedTestRequestHandlers) => {
      handlers.onHead?.()
      return { abort }
    }
    const { deps, timers } = criarDeps(() => request)

    const promessa = startSpeedTest(deps)
    expect(isSpeedTestRunning()).toBe(true)
    timers.disparar()
    const resultado = await promessa

    expect(resultado.ok).toBe(false)
    expect(resultado.error).toContain('download')
    expect(abort).toHaveBeenCalledTimes(1)
    expect(isSpeedTestRunning()).toBe(false)
  })

  it('cancelar interrompe e não reporta valores medidos', async () => {
    const request: SpeedTestRequest = (_options, handlers) => {
      handlers.onBytes(1_000_000)
      return {
        abort: () => handlers.onError(new Error('socket hang up speed.cloudflare.com'))
      }
    }
    const { deps } = criarDeps(() => request)

    const promessa = startSpeedTest(deps)
    expect(cancelSpeedTest().ok).toBe(true)
    const resultado = await promessa

    expect(resultado.cancelled).toBe(true)
    expect(resultado.ok).toBe(false)
    expect(resultado.downloadMbps).toBeNull()
    expect(resultado.error).toBe('Teste de velocidade cancelado.')
  })

  it('recusa um segundo teste enquanto o primeiro está em andamento', async () => {
    const request: SpeedTestRequest = (_options, handlers) => ({
      abort: () => handlers.onError(new Error('aborted'))
    })
    const { deps } = criarDeps(() => request)

    const primeiro = startSpeedTest(deps)
    const segundo = await startSpeedTest(deps)
    expect(segundo.ok).toBe(false)
    expect(segundo.error).toContain('andamento')

    cancelSpeedTest()
    await primeiro
  })

  it('não vaza host/URL no erro devolvido nem no log', async () => {
    const request: SpeedTestRequest = (_options, handlers) => {
      const erro = new Error('getaddrinfo ENOTFOUND speed.cloudflare.com') as Error & {
        code?: string
      }
      erro.code = 'ENOTFOUND'
      queueMicrotask(() => handlers.onError(erro))
      return { abort: () => undefined }
    }
    const { deps } = criarDeps(() => request)

    const resultado = await startSpeedTest(deps)
    expect(resultado.ok).toBe(false)
    expect(resultado.error).not.toContain('cloudflare')
    expect(resultado.error).not.toContain('speed.')
    const logs = JSON.stringify([...loggerMock.info.mock.calls, ...loggerMock.warn.mock.calls])
    expect(logs).not.toContain('cloudflare')
    expect(logs).not.toContain('ENOTFOUND speed')
  })

  it('não executa nada quando não há chamada (sem timer em background)', () => {
    const request = vi.fn() as unknown as SpeedTestRequest
    criarDeps(() => request)
    expect(request).not.toHaveBeenCalled()
    expect(isSpeedTestRunning()).toBe(false)
  })
})
