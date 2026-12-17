import { createConnection, type Socket } from 'node:net'
import {
  HUB_CONTROL_CONNECT_ATTEMPTS,
  HUB_CONTROL_CONNECT_TIMEOUT_MS,
  HUB_CONTROL_ENV_KEYS,
  HUB_CONTROL_PIPE_PREFIX,
  HUB_CONTROL_PROTOCOL_VERSION,
  controlActionTimeoutMs,
  isControlAction,
  isControlHandshakeResponse,
  isControlResponse,
  type ControlAction,
  type ControlErrorCode,
  type HubControlToolResult
} from '../../shared/hubControl'

/**
 * Cliente do canal local de controle do Kolnd Hub (task v1.4.5/03).
 *
 * O Absolem só fala com o Hub quando recebeu do processo pai os dois segredos
 * (`KOLND_HUB_CONTROL_PIPE`/`KOLND_HUB_CONTROL_TOKEN`). Sem esses valores o
 * controle fica desligado e a ferramenta reporta "indisponível" — nunca tenta
 * descobrir o pipe sozinha. Token e nomes de pipe nunca vão para o log.
 *
 * Cada requisição usa uma conexão curta: handshake, uma linha de pedido e uma
 * linha de resposta. Isso evita conexão órfã depois de um crash do Hub e casa
 * com o servidor do Hub, que aceita uma conexão autenticada por vez.
 */

export interface HubControlTarget {
  pipeName: string
  token: string
}

export interface HubControlClientLogger {
  info: (scope: string, message: string) => void
  warn: (scope: string, message: string) => void
  error: (scope: string, message: string) => void
}

export interface HubControlClientOptions {
  /** Injetável nos testes; em produção `process.env`. */
  env?: Record<string, string | undefined>
  connectTimeoutMs?: number
  attempts?: number
  /** Injetável nos testes; em produção segue o timeout do contrato. */
  actionTimeoutMs?: (action: ControlAction) => number
  /** Opcional (produção injeta o logger do main); segredos nunca são registrados. */
  logger?: HubControlClientLogger
}

const NOOP_LOGGER: HubControlClientLogger = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined
}

export interface HubControlClient {
  isAvailable: () => boolean
  request: (
    action: ControlAction,
    params?: Record<string, unknown>
  ) => Promise<HubControlToolResult>
}

/**
 * Sem env neste processo: o canal nem foi entregue. Ocorre ao abrir o Absolem
 * fora do Hub — e também quando o Absolem empacotado (requireAdministrator)
 * é elevado pelo UAC, pois o broker do Windows descarta o env do lançamento.
 */
export const HUB_CONTROL_UNAVAILABLE_MESSAGE =
  'O controle local do Kolnd Hub não está disponível: as variáveis do canal (pipe/token) ' +
  'não chegaram a este processo. Feche qualquer Absolem aberto fora do Hub e inicie-o pelo ' +
  'botão Iniciar do Hub; o prompt de elevação do Windows (UAC) pode descartar o env do lançamento.'

/** Env presente, mas o pipe do Hub não respondeu (Hub fechado/reiniciado ou servidor fora do ar). */
export const HUB_CONTROL_PIPE_DOWN_MESSAGE =
  'As variáveis do canal chegaram a este Absolem, mas o servidor de controle do Kolnd Hub ' +
  'não respondeu no pipe. O Hub pode ter sido fechado ou reiniciado: reinicie o Kolnd Hub e ' +
  'abra o Absolem pelo botão Iniciar dele.'

/** Lê e valida os segredos de sessão sem expor o token a outros módulos. */
export function readHubControlTarget(
  env: Record<string, string | undefined> = process.env
): HubControlTarget | null {
  const pipeName = env[HUB_CONTROL_ENV_KEYS.hubPipe]?.trim() ?? ''
  const token = env[HUB_CONTROL_ENV_KEYS.hubToken]?.trim() ?? ''
  if (!pipeName || !token) return null
  if (!pipeName.startsWith(HUB_CONTROL_PIPE_PREFIX)) return null
  if (token.length > 256) return null
  return { pipeName, token }
}

interface PendingLine {
  resolve: (line: string) => void
  reject: (error: Error) => void
  timer: ReturnType<typeof setTimeout>
}

/** Leitor de linhas JSON por socket, com um leitor pendente por vez. */
function createLineReader(socket: Socket): { next: (timeoutMs: number) => Promise<string> } {
  let buffer = ''
  const lines: string[] = []
  let pending: PendingLine | null = null
  let terminalError: Error | null = null

  function fail(error: Error): void {
    terminalError ??= error
    if (!pending) return
    clearTimeout(pending.timer)
    const current = pending
    pending = null
    current.reject(error)
  }

  socket.setEncoding('utf8')
  socket.on('data', (chunk: string) => {
    buffer += chunk
    let newline = buffer.indexOf('\n')
    while (newline !== -1) {
      const line = buffer.slice(0, newline)
      buffer = buffer.slice(newline + 1)
      if (pending) {
        clearTimeout(pending.timer)
        const current = pending
        pending = null
        current.resolve(line)
      } else {
        lines.push(line)
      }
      newline = buffer.indexOf('\n')
    }
  })
  socket.once('error', (error) => fail(error))
  socket.once('close', () => fail(new Error('conexão encerrada')))

  return {
    next: (timeoutMs) => {
      const line = lines.shift()
      if (line !== undefined) return Promise.resolve(line)
      if (terminalError) return Promise.reject(terminalError)
      return new Promise<string>((resolve, reject) => {
        const timer = setTimeout(() => {
          if (pending?.timer !== timer) return
          pending = null
          reject(new Error('timeout'))
        }, timeoutMs)
        timer.unref?.()
        pending = { resolve, reject, timer }
      })
    }
  }
}

function connectOnce(pipeName: string, timeoutMs: number): Promise<Socket> {
  return new Promise<Socket>((resolve, reject) => {
    const socket = createConnection(pipeName)
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      socket.destroy()
      reject(new Error('connect timeout'))
    }, timeoutMs)
    timer.unref?.()

    socket.once('connect', () => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(socket)
    })
    socket.once('error', (error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      socket.destroy()
      reject(error)
    })
  })
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms)
    timer.unref?.()
  })
}

async function connectWithRetry(
  pipeName: string,
  attempts: number,
  timeoutMs: number
): Promise<Socket> {
  let lastError: unknown = new Error('conexão indisponível')
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      return await connectOnce(pipeName, timeoutMs)
    } catch (error) {
      lastError = error
      if (attempt < attempts - 1) await delay(120)
    }
  }
  throw lastError
}

function failure(
  action: ControlAction,
  code: ControlErrorCode,
  message: string
): HubControlToolResult {
  return { ok: false, action, code, message }
}

function parseJson(line: string): unknown {
  try {
    return JSON.parse(line) as unknown
  } catch {
    return undefined
  }
}

function errorCodeFrom(error: unknown): ControlErrorCode {
  if (error instanceof Error && error.message === 'timeout') return 'timeout'
  const code = (error as NodeJS.ErrnoException | undefined)?.code
  if (code === 'ENOENT' || code === 'ECONNREFUSED' || code === 'EPIPE') return 'unavailable'
  return 'failed'
}

/** Detalhe seguro para log: código errno ou mensagem curta nossa; nunca valores de env. */
function errorDetail(error: unknown): string {
  const code = (error as NodeJS.ErrnoException | undefined)?.code
  if (code) return `: ${code}`
  if (error instanceof Error && error.message) return `: ${error.message.slice(0, 120)}`
  return ''
}

function safeMessage(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error)
  if (raw === 'connect timeout' || raw === 'timeout') return 'O Hub demorou para responder.'
  if (raw === 'conexão encerrada') return 'O Hub encerrou a conexão de controle.'
  return raw.slice(0, 300) || 'Falha ao falar com o controle local do Hub.'
}

export function createHubControlClient(options: HubControlClientOptions = {}): HubControlClient {
  const env = options.env ?? process.env
  const connectTimeoutMs = options.connectTimeoutMs ?? HUB_CONTROL_CONNECT_TIMEOUT_MS
  const attempts = Math.max(1, Math.trunc(options.attempts ?? HUB_CONTROL_CONNECT_ATTEMPTS))
  const actionTimeout = options.actionTimeoutMs ?? controlActionTimeoutMs
  const logger = options.logger ?? NOOP_LOGGER
  const target = readHubControlTarget(env)

  // Diagnóstico de boot (sem valores): é a primeira pista no log do Absolem
  // para distinguir "processo sem o canal" de falha de conexão/handshake.
  if (target) {
    logger.info(
      'hubControl',
      'canal do Hub configurado neste processo (pipe/token presentes; handshake sob demanda)'
    )
  } else {
    logger.warn(
      'hubControl',
      'canal do Hub indisponível neste processo: KOLND_HUB_CONTROL_PIPE/TOKEN ausentes ' +
        '(abertura fora do Hub ou env descartado na elevação UAC do Absolem empacotado)'
    )
  }

  return {
    isAvailable: () => target !== null,
    request: async (action, params) => {
      if (!isControlAction(action)) {
        return failure(action, 'unknown_action', 'Ação desconhecida.')
      }
      if (!target) return failure(action, 'unavailable', HUB_CONTROL_UNAVAILABLE_MESSAGE)

      let socket: Socket | null = null
      try {
        socket = await connectWithRetry(target.pipeName, attempts, connectTimeoutMs)
        const reader = createLineReader(socket)

        socket.write(
          `${JSON.stringify({ v: HUB_CONTROL_PROTOCOL_VERSION, token: target.token })}\n`
        )
        const handshakeLine = await reader.next(connectTimeoutMs)
        const handshake = parseJson(handshakeLine)
        if (!isControlHandshakeResponse(handshake)) {
          logger.warn('hubControl', `handshake com o Hub inválido ao pedir ${action}`)
          return failure(
            action,
            'invalid',
            'Falha de handshake com o Kolnd Hub: resposta inválida do servidor.'
          )
        }
        if (handshake.ok === false) {
          logger.warn(
            'hubControl',
            `handshake com o Hub recusado (${handshake.code}) ao pedir ${action}`
          )
          return failure(
            action,
            handshake.code,
            `Falha de handshake com o Kolnd Hub: ${handshake.message}`
          )
        }
        if (!handshake.capabilities.includes(action)) {
          return failure(action, 'unknown_action', 'O Hub não oferece esta ação nesta versão.')
        }

        const id = `r${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`
        socket.write(
          `${JSON.stringify({
            id,
            action,
            ...(params !== undefined ? { params } : {})
          })}\n`
        )
        const responseLine = await reader.next(actionTimeout(action))
        const response = parseJson(responseLine)
        if (!isControlResponse(response) || response.id !== id) {
          return failure(action, 'failed', 'O Hub devolveu uma resposta inválida.')
        }
        if (response.ok === false) {
          return failure(action, response.code, response.message)
        }
        return { ok: true, action, message: '', data: response.result }
      } catch (error) {
        // `unavailable` aqui só ocorre com o alvo presente (o caso sem env já
        // retornou acima): é o pipe do Hub que não respondeu, não falta de env.
        const code = errorCodeFrom(error)
        logger.warn(
          'hubControl',
          `hub_control ${action} falhou na conexão (${code})${errorDetail(error)}`
        )
        return failure(
          action,
          code,
          code === 'unavailable' ? HUB_CONTROL_PIPE_DOWN_MESSAGE : safeMessage(error)
        )
      } finally {
        socket?.destroy()
      }
    }
  }
}
