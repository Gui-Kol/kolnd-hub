import { timingSafeEqual } from 'node:crypto'
import { createServer, type Server, type Socket } from 'node:net'
import {
  CONTROL_REQUEST_ID_PATTERN,
  HUB_CONTROL_ACTIONS,
  HUB_CONTROL_DEFAULT_TIMEOUT_MS as _HUB_CONTROL_DEFAULT_TIMEOUT_MS,
  HUB_CONTROL_DESTRUCTIVE_RATE_LIMIT,
  HUB_CONTROL_MAX_MESSAGE_BYTES,
  HUB_CONTROL_MAX_PENDING_REQUESTS,
  HUB_CONTROL_PROTOCOL_VERSION,
  HUB_CONTROL_RATE_WINDOW_MS,
  controlActionTimeoutMs,
  isControlAction,
  isControlErrorCode,
  isControlHandshake,
  isDestructiveControlAction,
  type ControlAction,
  type ControlErrorCode,
  type ControlHandshakeResponse
} from '../../shared/hubControl'

/**
 * Servidor local do controle do Hub (task v1.4.5/03).
 *
 * Regras de segurança aplicadas aqui, antes de qualquer ação:
 * - handshake único com token de sessão (comparação em tempo constante);
 * - uma conexão autenticada por vez (o Absolem) e fila curta de requisições;
 * - framing JSON por linha com teto de 64 KB, timeout por ação e rate limit
 *   por ação destrutiva;
 * - ações executadas em série: nunca há duas ações destrutivas concorrentes;
 * - erros devolvidos são mensagens seguras em pt-BR; detalhes internos não
 *   vazam para o cliente.
 *
 * O módulo não importa Electron: `register.ts` injeta a versão do app e o
 * executor real, e os testes usam pipes/fakes locais.
 */

export interface ControlServerLogger {
  info: (scope: string, message: string) => void
  warn: (scope: string, message: string) => void
  error: (scope: string, message: string) => void
}

export interface ControlServerLimits {
  maxMessageBytes: number
  destructiveRateLimit: number
  rateWindowMs: number
  maxPendingRequests: number
  handshakeTimeoutMs: number
}

export interface ControlServerOptions {
  pipeName: string
  token: string
  version: string
  execute: (action: ControlAction, params?: Record<string, unknown>) => Promise<unknown>
  logger?: ControlServerLogger
  now?: () => number
  limits?: Partial<ControlServerLimits>
  /** Injetável nos testes; em produção usa os timeouts do contrato. */
  actionTimeoutMs?: (action: ControlAction) => number
}

export interface ControlServerHandle {
  readonly pipeName: string
  /** Rotaciona o token sem derrubar o servidor (relançamento do Absolem). */
  updateToken: (token: string) => void
  close: () => Promise<void>
}

/** Erro seguro levantado pelo catálogo de ações; a mensagem vai ao cliente. */
export class ControlActionError extends Error {
  readonly code: ControlErrorCode

  constructor(message: string, code: ControlErrorCode = 'failed') {
    super(message)
    this.name = 'ControlActionError'
    this.code = code
  }
}

const NOOP_LOGGER: ControlServerLogger = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined
}

const DEFAULT_LIMITS: ControlServerLimits = {
  maxMessageBytes: HUB_CONTROL_MAX_MESSAGE_BYTES,
  destructiveRateLimit: HUB_CONTROL_DESTRUCTIVE_RATE_LIMIT,
  rateWindowMs: HUB_CONTROL_RATE_WINDOW_MS,
  maxPendingRequests: HUB_CONTROL_MAX_PENDING_REQUESTS,
  handshakeTimeoutMs: 5_000
}

interface QueuedRequest {
  id: string
  action: ControlAction
  params?: Record<string, unknown>
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function tokensMatch(candidate: string, expected: string): boolean {
  const a = Buffer.from(candidate, 'utf8')
  const b = Buffer.from(expected, 'utf8')
  return a.length === b.length && timingSafeEqual(a, b)
}

function safeErrorName(error: unknown): string {
  if (!error || typeof error !== 'object') return 'desconhecido'
  const code = (error as NodeJS.ErrnoException).code
  if (typeof code === 'string' && code.length > 0) return code
  return error instanceof Error ? error.name : 'desconhecido'
}

function safeActionError(error: unknown): { code: ControlErrorCode; message: string } {
  if (error instanceof ControlActionError && isControlErrorCode(error.code)) {
    return { code: error.code, message: error.message.slice(0, 300) }
  }
  return { code: 'failed', message: 'Falha ao executar a ação.' }
}

export async function startControlServer(
  options: ControlServerOptions
): Promise<ControlServerHandle | null> {
  const logger = options.logger ?? NOOP_LOGGER
  const limits: ControlServerLimits = { ...DEFAULT_LIMITS, ...options.limits }
  const now = options.now ?? Date.now
  const actionTimeout = options.actionTimeoutMs ?? controlActionTimeoutMs
  let token = options.token
  let closed = false

  const sockets = new Set<Socket>()
  let activeSocket: Socket | null = null
  let destructiveInFlight = false
  const destructiveHits = new Map<ControlAction, number[]>()

  const server: Server = createServer((socket) => {
    sockets.add(socket)
    socket.once('close', () => {
      sockets.delete(socket)
      if (activeSocket === socket) activeSocket = null
    })

    if (activeSocket && activeSocket !== socket && !activeSocket.destroyed) {
      logger.warn('control', 'conexão recusada (busy): cliente de controle já conectado.')
      writeJson(socket, {
        ok: false,
        code: 'busy',
        message: 'Já existe uma conexão de controle ativa.'
      })
      socket.end()
      return
    }

    activeSocket = socket
    attachConnection(socket)
  })

  function writeJson(target: Socket, payload: unknown): boolean {
    if (target.destroyed || !target.writable) return false
    let line: string
    try {
      line = `${JSON.stringify(payload)}\n`
    } catch {
      return false
    }
    if (Buffer.byteLength(line, 'utf8') > limits.maxMessageBytes) return false
    try {
      target.write(line)
      return true
    } catch {
      return false
    }
  }

  function attachConnection(socket: Socket): void {
    let buffered = Buffer.alloc(0)
    let authenticated = false
    let ended = false
    let processing = false
    const queue: QueuedRequest[] = []

    const handshakeTimer = setTimeout(() => {
      if (authenticated || ended) return
      ended = true
      writeJson(socket, {
        ok: false,
        code: 'timeout',
        message: 'Handshake não recebido a tempo.'
      })
      socket.end()
    }, limits.handshakeTimeoutMs)
    handshakeTimer.unref?.()

    function stop(): void {
      ended = true
      clearTimeout(handshakeTimer)
    }

    function rejectHandshake(code: ControlErrorCode, message: string): void {
      if (ended) return
      stop()
      writeJson(socket, { ok: false, code, message })
      logger.warn('control', `Handshake recusado (${code}).`)
      socket.end()
    }

    function handleHandshake(line: string): void {
      let parsed: unknown
      try {
        parsed = JSON.parse(line)
      } catch {
        rejectHandshake('invalid', 'JSON inválido.')
        return
      }
      if (!isControlHandshake(parsed)) {
        rejectHandshake('invalid', 'Handshake inválido.')
        return
      }
      if (!tokensMatch(parsed.token, token)) {
        rejectHandshake('unauthorized', 'Token inválido.')
        return
      }

      authenticated = true
      clearTimeout(handshakeTimer)
      const response: ControlHandshakeResponse = {
        ok: true,
        protocol: HUB_CONTROL_PROTOCOL_VERSION,
        version: options.version,
        capabilities: HUB_CONTROL_ACTIONS
      }
      if (!writeJson(socket, response)) {
        stop()
        socket.destroy()
      } else {
        logger.info('control', 'Handshake do Absolem aceito (canal de controle estabelecido).')
      }
    }

    function respond(id: string, code: ControlErrorCode, message: string): void {
      writeJson(socket, { id, ok: false, code, message })
    }

    function enqueue(request: QueuedRequest): void {
      if (queue.length >= limits.maxPendingRequests) {
        respond(request.id, 'busy', 'Fila de controle cheia.')
        return
      }
      queue.push(request)
      void drain()
    }

    async function runRequest(request: QueuedRequest): Promise<void> {
      const destructive = isDestructiveControlAction(request.action)
      if (destructive) {
        if (destructiveInFlight) {
          respond(request.id, 'busy', 'Outra ação destrutiva está em andamento.')
          return
        }
        const nowMs = now()
        const hits = (destructiveHits.get(request.action) ?? []).filter(
          (timestamp) => nowMs - timestamp < limits.rateWindowMs
        )
        if (hits.length >= limits.destructiveRateLimit) {
          destructiveHits.set(request.action, hits)
          respond(request.id, 'rate_limited', 'Limite de ações destrutivas atingido.')
          return
        }
        hits.push(nowMs)
        destructiveHits.set(request.action, hits)
        destructiveInFlight = true
        logger.info('control', `Ação destrutiva ${request.action} iniciada.`)
      }

      let settled = false
      const timer = setTimeout(() => {
        if (settled) return
        settled = true
        respond(request.id, 'timeout', 'Tempo esgotado ao executar a ação.')
        logger.warn('control', `Ação ${request.action} excedeu o tempo limite.`)
      }, actionTimeout(request.action))
      timer.unref?.()

      try {
        const result = await options.execute(request.action, request.params)
        if (!settled) {
          settled = true
          const sent = writeJson(socket, { id: request.id, ok: true, result })
          if (!sent) {
            respond(request.id, 'failed', 'Resposta grande demais para o protocolo.')
          } else if (destructive) {
            logger.info('control', `Ação destrutiva ${request.action} concluída.`)
          }
        }
      } catch (error) {
        if (!settled) {
          settled = true
          const safe = safeActionError(error)
          respond(request.id, safe.code, safe.message)
          logger.warn('control', `Ação ${request.action} falhou (${safe.code}).`)
        }
      } finally {
        clearTimeout(timer)
        if (destructive) destructiveInFlight = false
      }
    }

    async function drain(): Promise<void> {
      if (processing || ended || queue.length === 0) return
      const request = queue.shift()
      if (!request) return
      processing = true
      await runRequest(request)
      processing = false
      if (!ended) void drain()
    }

    function handleRequest(line: string): void {
      let parsed: unknown
      try {
        parsed = JSON.parse(line)
      } catch {
        respond('invalid', 'invalid', 'JSON inválido.')
        return
      }
      if (!isRecord(parsed)) {
        respond('invalid', 'invalid', 'Requisição inválida.')
        return
      }

      const id =
        typeof parsed.id === 'string' && CONTROL_REQUEST_ID_PATTERN.test(parsed.id)
          ? parsed.id
          : 'invalid'
      if (id === 'invalid' && parsed.id !== 'invalid') {
        respond(id, 'invalid', 'Id de requisição inválido.')
        return
      }
      if (!isControlAction(parsed.action)) {
        respond(id, 'unknown_action', 'Ação desconhecida.')
        return
      }
      if (parsed.params !== undefined && !isRecord(parsed.params)) {
        respond(id, 'invalid_params', 'Parâmetros inválidos.')
        return
      }

      enqueue({
        id,
        action: parsed.action,
        params: parsed.params as Record<string, unknown> | undefined
      })
    }

    function handleLine(line: string): void {
      if (ended) return
      if (!authenticated) {
        handleHandshake(line)
        return
      }
      handleRequest(line)
    }

    socket.on('data', (chunk: Buffer) => {
      if (ended) return
      buffered = Buffer.concat([buffered, chunk])

      let newline = buffered.indexOf(0x0a)
      while (newline !== -1) {
        if (newline > limits.maxMessageBytes) {
          stop()
          if (authenticated) {
            respond('invalid', 'invalid', 'Mensagem grande demais.')
          } else {
            writeJson(socket, { ok: false, code: 'invalid', message: 'Mensagem grande demais.' })
          }
          socket.end()
          return
        }
        const line = buffered.subarray(0, newline).toString('utf8')
        buffered = buffered.subarray(newline + 1)
        if (line.trim().length > 0) handleLine(line)
        if (ended) return
        newline = buffered.indexOf(0x0a)
      }

      if (buffered.length > limits.maxMessageBytes) {
        stop()
        if (authenticated) {
          respond('invalid', 'invalid', 'Mensagem grande demais.')
        } else {
          writeJson(socket, { ok: false, code: 'invalid', message: 'Mensagem grande demais.' })
        }
        socket.end()
      }
    })

    socket.on('error', () => {
      stop()
    })

    socket.on('close', () => {
      stop()
    })
  }

  try {
    await new Promise<void>((resolve, reject) => {
      const onError = (error: Error): void => {
        server.off('listening', onListening)
        reject(error)
      }
      const onListening = (): void => {
        server.off('error', onError)
        resolve()
      }
      server.once('error', onError)
      server.once('listening', onListening)
      server.listen(options.pipeName)
    })
  } catch (error) {
    logger.error(
      'control',
      `Falha ao iniciar o servidor de controle: ${safeErrorName(error)}. O Hub segue sem controle.`
    )
    try {
      server.close()
    } catch {
      // Servidor nunca chegou a escutar.
    }
    return null
  }

  server.on('error', (error) => {
    if (closed) return
    logger.error('control', `Erro no servidor de controle: ${safeErrorName(error)}.`)
  })

  logger.info('control', 'Servidor de controle local ativo.')

  return {
    pipeName: options.pipeName,
    updateToken: (next: string): void => {
      if (typeof next !== 'string' || next.length < 32 || next.length > 256) {
        throw new Error('Token de controle inválido.')
      }
      token = next
    },
    close: async (): Promise<void> => {
      if (closed) return
      closed = true
      for (const socket of sockets) socket.destroy()
      sockets.clear()
      activeSocket = null
      await new Promise<void>((resolve) => {
        if (!server.listening) {
          resolve()
          return
        }
        server.close(() => resolve())
      })
      logger.info('control', 'Servidor de controle encerrado.')
    }
  }
}
