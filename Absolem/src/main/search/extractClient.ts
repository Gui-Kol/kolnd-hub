import { join } from 'node:path'
import { utilityProcess } from 'electron'
import type { ExtractedPage } from './extract'
import {
  EXTRACT_MAX_INPUT_BYTES,
  EXTRACT_WORKER_TIMEOUT_MS,
  isExtractResponse,
  type ExtractRequest
} from './extractProtocol'

/**
 * Cliente do processo de extração (task 10, item 10).
 *
 * O `linkedom` é caro em páginas grandes; rodá-lo na main atrasava IPC e voz.
 * Aqui mantemos UM `utilityProcess` sob demanda (pool de 1) e uma fila curta:
 * - a main só serializa HTML e recebe `ExtractedPage`, sem tocar no parser;
 * - timeout por requisição (padrão 8 s) MATA o processo e falha a chamada;
 * - crash/exit inesperado rejeita a requisição em voo e a próxima já sobe um
 *   worker novo;
 * - `shutdown()` rejeita o que estiver na fila e mata o processo, sem deixar
 *   filho órfão no encerramento do app.
 *
 * A API pública é assíncrona, mas o formato do resultado é exatamente o do
 * `extractReadable` síncrono (`extract.ts`), que continua existindo para o
 * smoke de desenvolvimento e para os testes que rodam sem Electron.
 */

export const EXTRACT_WORKER_SERVICE_NAME = 'absolem-extract'

export type ExtractWorkerFailureCode =
  | 'invalid-input'
  | 'too-large'
  | 'timeout'
  | 'worker-crashed'
  | 'spawn-failed'
  | 'invalid-response'
  | 'extraction-failed'
  | 'shutdown'

/** Falha limpa da extração; nunca deixa a chamada pendurada. */
export class ExtractWorkerError extends Error {
  readonly code: ExtractWorkerFailureCode

  constructor(code: ExtractWorkerFailureCode, message: string) {
    super(message)
    this.name = 'ExtractWorkerError'
    this.code = code
  }
}

/** Superfície mínima do `UtilityProcess` usada pelo pool (facilita stub). */
export interface ExtractWorkerHandle {
  postMessage(message: unknown): void
  kill(): void
  on(event: 'message', listener: (message: unknown) => void): unknown
  on(event: 'exit', listener: (code: number) => void): unknown
}

export interface ExtractWorkerPoolOptions {
  /** Injetado nos testes; em produção usa `utilityProcess.fork`. */
  fork?: (workerPath: string) => ExtractWorkerHandle
  workerPath?: string
  timeoutMs?: number
  maxInputBytes?: number
}

export interface ExtractWorkerPool {
  /** Mesmo contrato do `extractReadable`, agora fora da main thread. */
  extract(html: string, url?: string): Promise<ExtractedPage>
  /** `true` enquanto existe processo filho vivo (ou que ainda não saiu). */
  running(): boolean
  /** Mata o worker e rejeita fila/requisição em voo. Idempotente. */
  shutdown(): void
}

interface ExtractJob {
  id: number
  html: string
  url?: string
  resolve: (page: ExtractedPage) => void
  reject: (error: Error) => void
  timer: ReturnType<typeof setTimeout> | null
}

/** Caminho do entry emitido pelo segundo input do build do main. */
export function defaultExtractWorkerPath(): string {
  return join(__dirname, 'extractWorker.js')
}

function forkUtilityProcess(workerPath: string): ExtractWorkerHandle {
  return utilityProcess.fork(workerPath, [], {
    serviceName: EXTRACT_WORKER_SERVICE_NAME,
    // stdout/stderr vão para o processo pai; o protocolo usa parentPort.
    stdio: 'inherit'
  })
}

export function createExtractWorkerPool(options: ExtractWorkerPoolOptions = {}): ExtractWorkerPool {
  const workerPath = options.workerPath ?? defaultExtractWorkerPath()
  const timeoutMs = options.timeoutMs ?? EXTRACT_WORKER_TIMEOUT_MS
  const maxInputBytes = options.maxInputBytes ?? EXTRACT_MAX_INPUT_BYTES
  const fork = options.fork ?? forkUtilityProcess

  let child: ExtractWorkerHandle | null = null
  let active: ExtractJob | null = null
  let disposed = false
  let nextId = 1
  let pumping = false
  const queue: ExtractJob[] = []

  function clearTimer(job: ExtractJob): void {
    if (!job.timer) return
    clearTimeout(job.timer)
    job.timer = null
  }

  function killChild(): void {
    const handle = child
    child = null
    if (!handle) return
    try {
      handle.kill()
    } catch {
      // Processo já saiu entre o evento e o kill: nada a fazer.
    }
  }

  function rejectJob(job: ExtractJob, code: ExtractWorkerFailureCode, message: string): void {
    if (active === job) active = null
    clearTimer(job)
    job.reject(new ExtractWorkerError(code, message))
  }

  function onMessage(handle: ExtractWorkerHandle, message: unknown): void {
    // Evento de um worker já descartado (timeout/shutdown): ignora.
    if (child !== handle) return
    if (!isExtractResponse(message)) {
      const job = active
      if (job) rejectJob(job, 'invalid-response', 'Resposta inválida do processo de extração.')
      killChild()
      pump()
      return
    }
    const job = active
    if (!job || job.id !== message.id) return
    active = null
    clearTimer(job)
    if (message.ok) job.resolve(message.page)
    else job.reject(new ExtractWorkerError('extraction-failed', message.error.message))
    pump()
  }

  function onExit(handle: ExtractWorkerHandle, code: number): void {
    if (child !== handle) return
    child = null
    const job = active
    if (job) {
      rejectJob(job, 'worker-crashed', `Processo de extração encerrou (código ${code}).`)
    }
    pump()
  }

  function ensureChild(): ExtractWorkerHandle | null {
    if (child) return child
    try {
      const handle = fork(workerPath)
      child = handle
      handle.on('message', (message) => onMessage(handle, message))
      handle.on('exit', (code) => onExit(handle, code))
      return handle
    } catch {
      return null
    }
  }

  function onTimeout(job: ExtractJob): void {
    if (active !== job) return
    rejectJob(job, 'timeout', `Extração excedeu ${timeoutMs} ms.`)
    // Um parser travado não é confiável: descarta o processo e reinicia no
    // próximo pedido da fila.
    killChild()
    pump()
  }

  function pump(): void {
    if (pumping) return
    pumping = true
    try {
      while (!disposed && active === null && queue.length > 0) {
        const job = queue.shift() as ExtractJob
        active = job
        const handle = ensureChild()
        if (!handle) {
          rejectJob(job, 'spawn-failed', 'Não foi possível iniciar o processo de extração.')
          continue
        }
        const request: ExtractRequest = {
          type: 'extract',
          id: job.id,
          html: job.html,
          ...(job.url !== undefined ? { url: job.url } : {})
        }
        try {
          handle.postMessage(request)
        } catch {
          rejectJob(job, 'spawn-failed', 'Não foi possível enviar HTML ao processo de extração.')
          killChild()
          continue
        }
        job.timer = setTimeout(() => onTimeout(job), timeoutMs)
        // Não segura o event loop só pelo timeout: o app encerra via shutdown().
        ;(job.timer as { unref?: () => void }).unref?.()
      }
    } finally {
      pumping = false
    }
  }

  function extract(html: string, url?: string): Promise<ExtractedPage> {
    if (disposed) {
      return Promise.reject(new ExtractWorkerError('shutdown', 'Extração encerrada com o app.'))
    }
    if (typeof html !== 'string') {
      return Promise.reject(new ExtractWorkerError('invalid-input', 'HTML inválido.'))
    }
    if (Buffer.byteLength(html, 'utf8') > maxInputBytes) {
      return Promise.reject(
        new ExtractWorkerError('too-large', 'HTML acima do limite de extração.')
      )
    }
    return new Promise<ExtractedPage>((resolve, reject) => {
      const job: ExtractJob = {
        id: nextId,
        html,
        ...(url !== undefined ? { url } : {}),
        resolve,
        reject,
        timer: null
      }
      nextId += 1
      queue.push(job)
      pump()
    })
  }

  function shutdown(): void {
    if (disposed) return
    disposed = true
    const pending: ExtractJob[] = active ? [active, ...queue.splice(0)] : queue.splice(0)
    active = null
    for (const job of pending) {
      clearTimer(job)
      job.reject(new ExtractWorkerError('shutdown', 'Extração encerrada com o app.'))
    }
    killChild()
  }

  return {
    extract,
    running: () => child !== null,
    shutdown
  }
}
