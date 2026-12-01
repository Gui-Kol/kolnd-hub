import { app } from 'electron'
import { createWriteStream, existsSync, mkdirSync, renameSync, statSync, unlinkSync } from 'fs'
import type { WriteStream } from 'fs'
import { stat } from 'fs/promises'
import { basename, dirname, extname, join } from 'path'

/** Níveis de log do processo main. */
export type LogLevel = 'debug' | 'info' | 'warn' | 'error'

const LEVEL_VALUE: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 }
const DEFAULT_MAX_BYTES = 5 * 1024 * 1024
// absolem.1.log e absolem.2.log: total de 3 arquivos, cerca de 15 MB.
const DEFAULT_KEEP = 2
// Confere a rotação a cada N escritas (sem `statSync` por linha).
const ROTATE_CHECK_EVERY = 200
// Depois de uma falha de disco, só tenta reabrir após N escritas: evita
// tempestade de syscalls/erros se o disco continuar indisponível.
const OPEN_RETRY_WRITES = 200
const REDACTED = '[redigido]'

// Segredos nunca vão para o arquivo, inclusive quando debug está habilitado.
// `authorization` é tratado antes para engolir o esquema Bearer/Basic junto.
// O `"?` cobre o formato JSON (`{"authorization":"..."}`) emitido ao logar um
// objeto de métrica/diagnóstico.
const AUTH_RE = /(authorization)"?(\s*[=:]\s*)"?(?:(?:bearer|basic)\s+)?\S+/gi
// Credencial: o valor é um token (ou texto entre aspas).
const CREDENTIAL_RE =
  /(api[-_]?key|token|password|passwd|pwd|senha|chave)"?(\s*[=:]\s*)(?:"[^"]*"|'[^']*'|\S+)/gi
// Conteúdo livre (transcrição, prompt, resposta): redige até o fim da linha,
// inclusive quando o valor não está entre aspas nem é uma única palavra.
const CONTENT_RE =
  /(transcript|transcription|transcri[cç][aã]o|prompt(?:\s+do\s+sistema)?|resposta|response)"?(\s*[=:]\s*)(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\r\n]*)/gi
const URL_RE = /\bhttps?:\/\/[^\s"'<>]+/gi
// URL de arquivo do Windows: o caminho pessoal fica no meio (`file:///C:/Users`).
const FILE_URL_RE = /\bfile:\/\/[^\s"'<>]+/gi
// Caminho do perfil do Windows: mantém a unidade e `\Users\`, troca o nome.
// Aceita barra invertida (mensagens do SO) e barra normal (URLs/erros).
const USER_PATH_RE = /\b([A-Za-z]):[\\/]Users[\\/][^\\/\s"']+/gi

/** Redação aplicada a todos os níveis; debug também não pode expor conteúdo. */
export function redactForLevel(level: LogLevel, text: string): string {
  void level
  return text
    .replace(AUTH_RE, `$1$2${REDACTED}`)
    .replace(CONTENT_RE, `$1$2${REDACTED}`)
    .replace(CREDENTIAL_RE, `$1$2${REDACTED}`)
    .replace(URL_RE, REDACTED)
    .replace(FILE_URL_RE, REDACTED)
    .replace(USER_PATH_RE, '$1:\\Users\\[usuario]')
}

/** Formata a linha `[ISO] [NÍVEL] [escopo] mensagem`. */
export function formatLogLine(
  level: LogLevel,
  scope: string,
  message: string,
  now: Date = new Date()
): string {
  return `[${now.toISOString()}] [${level.toUpperCase()}] [${scope}] ${message}`
}

function numberedLogPath(logPath: string, index: number): string {
  const ext = extname(logPath)
  return join(dirname(logPath), `${basename(logPath, ext)}.${index}${ext}`)
}

/**
 * Rotação por tamanho: se `logPath` atingiu `maxBytes`, descarta o mais antigo,
 * renomeia os demais (.1 vira .2, ...) e `logPath` vira .1. Nunca lança.
 */
export function rotateIfNeeded(
  logPath: string,
  maxBytes: number = DEFAULT_MAX_BYTES,
  keep: number = DEFAULT_KEEP
): void {
  let size: number
  try {
    size = statSync(logPath).size
  } catch {
    return
  }
  if (size < maxBytes) return
  try {
    const oldest = numberedLogPath(logPath, keep)
    if (existsSync(oldest)) unlinkSync(oldest)
  } catch {
    // best-effort: segue mesmo sem descartar o mais antigo
  }
  for (let i = keep - 1; i >= 1; i -= 1) {
    try {
      const from = numberedLogPath(logPath, i)
      if (existsSync(from)) renameSync(from, numberedLogPath(logPath, i + 1))
    } catch {
      // best-effort: segue para os demais arquivos
    }
  }
  try {
    renameSync(logPath, numberedLogPath(logPath, 1))
  } catch {
    // best-effort: a escrita seguinte recria absolem.log
  }
}

/** Serializa argumentos extras: Error com stack indentado; objetos em JSON. */
function serializeArg(arg: unknown): string {
  if (arg instanceof Error) {
    const text = arg.stack ?? `${arg.name}: ${arg.message}`
    return `\n    ${text.split('\n').join('\n    ')}`
  }
  if (typeof arg === 'string') return arg
  try {
    return JSON.stringify(arg) ?? String(arg)
  } catch {
    return String(arg)
  }
}

/** Nível mínimo: `info` por padrão; `debug` só via ABSOLEM_LOG_LEVEL=debug. */
function minLevel(): LogLevel {
  const raw = (process.env.ABSOLEM_LOG_LEVEL ?? '').trim().toLowerCase()
  if (raw === 'debug' || raw === 'info' || raw === 'warn' || raw === 'error') return raw
  return 'info'
}

/** Hook exclusivo para testes: força o caminho do arquivo (null = padrão). */
let testLogPath: string | null = null
export function setLogPathForTests(path: string | null): void {
  testLogPath = path
  // O contador/stream pertence ao caminho anterior; zera para o próximo teste.
  currentBytes = 0
  checksSinceCheck = 0
  totalWrites = 0
  retryWritesAt = 0
  reportedDiskError = false
}

/** Hook exclusivo para testes: reduz o limite de rotação (null = padrão). */
let testMaxBytes: number | null = null
export function setLogMaxBytesForTests(maxBytes: number | null): void {
  testMaxBytes = maxBytes
}

function limitBytes(): number {
  return testMaxBytes ?? DEFAULT_MAX_BYTES
}

/** Resolve `userData/logs/absolem.log` de forma preguiçosa (seguro antes do app pronto). */
function resolveLogPath(): string | null {
  if (testLogPath) return testLogPath
  try {
    return join(app.getPath('userData'), 'logs', 'absolem.log')
  } catch {
    return null
  }
}

// --- Escrita assíncrona -----------------------------------------------------
// A main thread só formata e enfileira. Um único pump escreve no stream e
// respeita o backpressure (`drain`), sem `appendFileSync`/`statSync` por linha:
// voz e streaming podem logar em volume sem travar o event loop.

const queue: string[] = []
let pumping = false
let idleWaiters: Array<() => void> = []

let stream: WriteStream | null = null
let streamPath: string | null = null
let currentBytes = 0
let checksSinceCheck = 0
let totalWrites = 0
let retryWritesAt = 0
let reportedDiskError = false

/** Erro de disco: reporta uma vez e degrada para console (nunca lança). */
function reportDiskError(err: unknown): void {
  if (reportedDiskError) return
  reportedDiskError = true
  try {
    console.error('[logger] Falha ao gravar log em disco (degrade para console):', err)
  } catch {
    // nada mais a fazer
  }
}

/** Stream inválido: descarta a referência e adia a reabertura. */
function onStreamError(err: unknown): void {
  const failed = stream
  stream = null
  reportDiskError(err)
  retryWritesAt = totalWrites + OPEN_RETRY_WRITES
  if (failed && !failed.destroyed) {
    try {
      failed.destroy()
    } catch {
      // nada mais a fazer
    }
  }
}

function notifyIdle(): void {
  if (pumping || queue.length > 0) return
  const waiters = idleWaiters
  idleWaiters = []
  for (const resolve of waiters) resolve()
}

/** Resolve quando não há pump ativo nem linhas pendentes na fila. */
function waitIdle(): Promise<void> {
  if (!pumping && queue.length === 0) return Promise.resolve()
  return new Promise((resolve) => {
    idleWaiters.push(resolve)
  })
}

/** Espera `drain` do backpressure (ou o fim do stream) antes de seguir. */
function waitDrain(target: WriteStream): Promise<void> {
  return new Promise((resolve) => {
    const done = (): void => {
      target.off('drain', done)
      target.off('close', done)
      target.off('error', done)
      resolve()
    }
    target.once('drain', done)
    target.once('close', done)
    target.once('error', done)
  })
}

/** Fecha o stream e espera o `close` do descritor (necessário no Windows). */
function closeStream(): Promise<void> {
  const current = stream
  stream = null
  if (!current || current.closed) return Promise.resolve()
  return new Promise((resolve) => {
    let settled = false
    const done = (): void => {
      if (settled) return
      settled = true
      current.off('close', done)
      current.off('error', done)
      resolve()
    }
    current.once('close', done)
    current.once('error', done)
    try {
      current.end()
    } catch {
      done()
    }
  })
}

/**
 * Abre (ou reaproveita) o stream em modo append. No primeiro uso confere o
 * tamanho do arquivo existente uma única vez; depois o contador em memória
 * substitui o `statSync` por linha.
 */
async function ensureStream(): Promise<WriteStream | null> {
  const path = resolveLogPath()
  if (!path) return null
  if (stream && !stream.destroyed && !stream.writableEnded && path === streamPath) return stream
  if (stream) await closeStream()

  // Falha recente: segura novas tentativas até passar N escritas.
  if (totalWrites < retryWritesAt) return null
  if (path !== streamPath) {
    streamPath = path
    currentBytes = 0
    checksSinceCheck = 0
  }

  let size = 0
  try {
    size = (await stat(path)).size
  } catch {
    // Arquivo ainda não existe: começa do zero.
  }
  if (size >= limitBytes()) {
    // Boot com arquivo acima do limite: rotaciona antes de abrir.
    rotateIfNeeded(path, limitBytes(), DEFAULT_KEEP)
    size = 0
    checksSinceCheck = 0
  }
  currentBytes = size

  try {
    mkdirSync(dirname(path), { recursive: true })
    const created = createWriteStream(path, { flags: 'a', encoding: 'utf8' })
    created.on('error', onStreamError)
    stream = created
    reportedDiskError = false
    return created
  } catch (err) {
    reportDiskError(err)
    retryWritesAt = totalWrites + OPEN_RETRY_WRITES
    return null
  }
}

/**
 * Rotação por tamanho: confere a cada `ROTATE_CHECK_EVERY` escritas usando o
 * tamanho contado em memória. Fecha o stream antes de renomear porque no
 * Windows o rename falha com o arquivo aberto; o próximo write reabre.
 */
async function maybeRotate(): Promise<void> {
  const path = streamPath
  if (!path) return
  checksSinceCheck += 1
  if (checksSinceCheck < ROTATE_CHECK_EVERY) return
  checksSinceCheck = 0
  if (currentBytes < limitBytes()) return

  await closeStream()
  let size = 0
  try {
    size = (await stat(path)).size
  } catch {
    // Arquivo sumiu entre a checagem e o fechamento: nada a rotacionar.
  }
  if (size >= limitBytes()) {
    rotateIfNeeded(path, limitBytes(), DEFAULT_KEEP)
    currentBytes = 0
  } else {
    // Arquivo menor que o contador (truncado por fora): assume o tamanho real.
    currentBytes = size
  }
}

/** Pump único: consome a fila respeitando o backpressure do stream. */
async function drainQueue(): Promise<void> {
  while (queue.length > 0) {
    const chunk = queue.shift() as string
    try {
      await maybeRotate()
      const target = await ensureStream()
      if (!target) {
        // Sem disco utilizável: descarta o restante (o console já recebeu).
        queue.length = 0
        break
      }
      totalWrites += 1
      currentBytes += Buffer.byteLength(chunk, 'utf8')
      if (!target.write(chunk)) await waitDrain(target)
    } catch (err) {
      reportDiskError(err)
      retryWritesAt = totalWrites + OPEN_RETRY_WRITES
      queue.length = 0
      break
    }
  }
}

function pump(): void {
  if (pumping) return
  pumping = true
  void drainQueue().finally(() => {
    pumping = false
    notifyIdle()
  })
}

function enqueue(line: string): void {
  queue.push(line)
  pump()
}

/**
 * Drena a fila e fecha o stream (uso no shutdown). Escritas que chegarem
 * depois reabrem o stream normalmente; o limite de tentativas evita espera
 * infinita caso algo continue logando durante a saída.
 */
export async function flushLogger(): Promise<void> {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    await waitIdle()
    await closeStream()
    if (!pumping && queue.length === 0) return
  }
  await closeStream()
}

function write(level: LogLevel, scope: string, message: unknown, args: unknown[]): void {
  if (LEVEL_VALUE[level] < LEVEL_VALUE[minLevel()]) return
  const text = [message, ...args].map(serializeArg).join(' ')
  const line = formatLogLine(level, scope, redactForLevel(level, text))

  const sink = level === 'error' ? console.error : level === 'warn' ? console.warn : console.log
  try {
    sink(line)
  } catch {
    // console indisponível: segue para o arquivo
  }

  // Sem userData (antes do app pronto) só resta o console. O disco fica para
  // o pump assíncrono: aqui apenas formata e enfileira.
  if (!resolveLogPath()) return
  enqueue(`${line}\n`)
}

/** Logger do main. Escrita em disco best-effort, nunca lança. */
export const logger = {
  debug: (scope: string, message: unknown, ...args: unknown[]) =>
    write('debug', scope, message, args),
  info: (scope: string, message: unknown, ...args: unknown[]) =>
    write('info', scope, message, args),
  warn: (scope: string, message: unknown, ...args: unknown[]) =>
    write('warn', scope, message, args),
  error: (scope: string, message: unknown, ...args: unknown[]) =>
    write('error', scope, message, args)
}
