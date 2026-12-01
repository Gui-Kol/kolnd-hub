import { afterEach, describe, expect, it, vi } from 'vitest'
import { createExtractWorkerPool, type ExtractWorkerHandle } from './extractClient'
import { EXTRACT_MAX_INPUT_BYTES, type ExtractRequest } from './extractProtocol'

// O módulo importa `utilityProcess` de `electron`, mas todos os casos injetam
// um `fork` falso. O mock evita carregar o Electron real no Node do vitest.
vi.mock('electron', () => ({ utilityProcess: { fork: vi.fn() } }))

const PAGE = {
  title: 'Artigo',
  text: 'Texto extraído.',
  truncated: false,
  chars: 15
}

class FakeWorker implements ExtractWorkerHandle {
  readonly sent: ExtractRequest[] = []
  killCalls = 0
  private readonly messageListeners: Array<(message: unknown) => void> = []
  private readonly exitListeners: Array<(code: number) => void> = []

  postMessage(message: unknown): void {
    this.sent.push(message as ExtractRequest)
  }

  kill(): void {
    this.killCalls += 1
  }

  on(event: 'message', listener: (message: unknown) => void): this
  on(event: 'exit', listener: (code: number) => void): this
  on(
    event: 'message' | 'exit',
    listener: ((message: unknown) => void) | ((code: number) => void)
  ): this {
    if (event === 'message') {
      this.messageListeners.push(listener as (message: unknown) => void)
    } else {
      this.exitListeners.push(listener)
    }
    return this
  }

  emitMessage(message: unknown): void {
    for (const listener of this.messageListeners) listener(message)
  }

  emitExit(code: number): void {
    for (const listener of this.exitListeners) listener(code)
  }
}

function respond(worker: FakeWorker, page = PAGE): void {
  const request = worker.sent[worker.sent.length - 1]
  worker.emitMessage({ type: 'extract-result', id: request?.id, ok: true, page })
}

afterEach(() => {
  vi.useRealTimers()
})

describe('cliente do worker de extração', () => {
  it('enviar HTML e devolver o mesmo formato de ExtractedPage', async () => {
    const worker = new FakeWorker()
    const pool = createExtractWorkerPool({ fork: () => worker })

    const pending = pool.extract('<html><body>oi</body></html>', 'https://example.test/x')
    expect(worker.sent).toHaveLength(1)
    expect(worker.sent[0]).toMatchObject({
      type: 'extract',
      html: '<html><body>oi</body></html>',
      url: 'https://example.test/x'
    })

    respond(worker)
    await expect(pending).resolves.toEqual(PAGE)
    expect(pool.running()).toBe(true)
    pool.shutdown()
  })

  it('falha limpa quando o worker não responde dentro do timeout e reinicia no próximo pedido', async () => {
    vi.useFakeTimers()
    const workers: FakeWorker[] = []
    const pool = createExtractWorkerPool({
      timeoutMs: 5_000,
      fork: () => {
        const worker = new FakeWorker()
        workers.push(worker)
        return worker
      }
    })

    const first = pool.extract('<html>travado</html>')
    const firstResult = expect(first).rejects.toMatchObject({ code: 'timeout' })
    await vi.advanceTimersByTimeAsync(5_000)
    await firstResult

    expect(workers[0]?.killCalls).toBe(1)
    expect(pool.running()).toBe(false)

    const second = pool.extract('<html>de novo</html>')
    expect(workers).toHaveLength(2)
    respond(workers[1] as FakeWorker)
    await expect(second).resolves.toEqual(PAGE)
    pool.shutdown()
  })

  it('crash do worker rejeita a requisição em voo e sobe outro processo', async () => {
    const workers: FakeWorker[] = []
    const pool = createExtractWorkerPool({
      fork: () => {
        const worker = new FakeWorker()
        workers.push(worker)
        return worker
      }
    })

    const first = pool.extract('<html>morre</html>')
    const firstResult = expect(first).rejects.toMatchObject({ code: 'worker-crashed' })
    workers[0]?.emitExit(1)
    await firstResult
    expect(pool.running()).toBe(false)

    const second = pool.extract('<html>novo processo</html>')
    expect(workers).toHaveLength(2)
    respond(workers[1] as FakeWorker)
    await expect(second).resolves.toEqual(PAGE)
    pool.shutdown()
  })

  it('rejeita HTML acima do limite sem iniciar o worker', async () => {
    const fork = vi.fn(() => new FakeWorker())
    const pool = createExtractWorkerPool({ fork })
    const huge = 'x'.repeat(EXTRACT_MAX_INPUT_BYTES + 1)

    await expect(pool.extract(huge)).rejects.toMatchObject({ code: 'too-large' })
    expect(fork).not.toHaveBeenCalled()
    pool.shutdown()
  })

  it('resposta inválida do processo vira erro e descarta o worker', async () => {
    const worker = new FakeWorker()
    const pool = createExtractWorkerPool({ fork: () => worker })

    const pending = pool.extract('<html></html>')
    const result = expect(pending).rejects.toMatchObject({ code: 'invalid-response' })
    worker.emitMessage({ id: 1, surpresa: true })
    await result
    expect(worker.killCalls).toBe(1)
    expect(pool.running()).toBe(false)
    pool.shutdown()
  })

  it('shutdown mata o processo, rejeita a fila e não aceita novos pedidos', async () => {
    const worker = new FakeWorker()
    const fork = vi.fn(() => worker)
    const pool = createExtractWorkerPool({ fork })

    const active = pool.extract('<html>ativo</html>')
    const queued = pool.extract('<html>na fila</html>')
    const activeResult = expect(active).rejects.toMatchObject({ code: 'shutdown' })
    const queuedResult = expect(queued).rejects.toMatchObject({ code: 'shutdown' })

    pool.shutdown()
    await Promise.all([activeResult, queuedResult])

    expect(worker.killCalls).toBe(1)
    expect(pool.running()).toBe(false)
    await expect(pool.extract('<html>depois</html>')).rejects.toMatchObject({ code: 'shutdown' })
    expect(fork).toHaveBeenCalledTimes(1)
  })
})
