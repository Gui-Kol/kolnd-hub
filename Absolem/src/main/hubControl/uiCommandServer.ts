import { timingSafeEqual } from 'node:crypto'
import { createServer, type Server, type Socket } from 'node:net'
import {
  ABSOLEM_CONTROL_PROTOCOL_VERSION,
  CONTROL_REQUEST_ID_PATTERN,
  HUB_CONTROL_DEFAULT_TIMEOUT_MS,
  HUB_CONTROL_DESTRUCTIVE_RATE_LIMIT,
  HUB_CONTROL_MAX_MESSAGE_BYTES,
  HUB_CONTROL_RATE_WINDOW_MS,
  isControlHandshake,
  type ControlErrorCode
} from '../../shared/hubControl'
import { HUB_UI_COMMAND_EVENT, isHubUiCommand, type HubUiCommand } from '../../shared/hubControl'

/**
 * Servidor de comandos UI do Absolem (task v1.4.5/03, T2).
 *
 * O Hub conecta neste named pipe para enviar comandos de navegação/foco
 * (page.open, settings.open, library.canRun) que o Absolem deve repassar
 * ao seu renderer via webContents.send.
 *
 * Só existe quando o processo pai injetou ABSOLEM_CONTROL_PIPE e
 * ABSOLEM_CONTROL_TOKEN; aberto fora do Hub, o app não escuta nada.
 *
 * Regras:
 * - token de sessão no handshake, comparação em tempo constante;
 * - uma conexão autenticada por vez, JSON por linha e teto de 64 KB;
 * - apenas ações de UI válidas são aceitas (validado por isHubUiCommand);
 * - comandos são encaminhados para o renderer do Absolem.
 */

export interface AbsolemUiCommandServerDeps {
  getMainWindow: () => Electron.BrowserWindow | null
}

export interface AbsolemUiCommandServerLogger {
  info: (scope: string, message: string) => void
  warn: (scope: string, message: string) => void
  error: (scope: string, message: string) => void
}

export interface AbsolemUiCommandServerOptions {
  pipeName: string
  token: string
  deps: AbsolemUiCommandServerDeps
  logger?: AbsolemUiCommandServerLogger
  now?: () => number
}

export interface AbsolemUiCommandServerHandle {
  readonly pipeName: string
  close: () => Promise<void>
}

const NOOP_LOGGER: AbsolemUiCommandServerLogger = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined
}

const HANDSHAKE_TIMEOUT_MS = 5_000
const MAX_PENDING_REQUESTS = 8

interface UiCommandHandshakeResponse {
  ok: true
  protocol: typeof ABSOLEM_CONTROL_PROTOCOL_VERSION
  capabilities: readonly string[]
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

function safeErrorMessage(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error)
  return raw.slice(0, 300) || 'Falha ao processar o comando UI.'
}

interface UiCommandRequest {
  id: string
  action: 'hub.ui-command'
  params: HubUiCommand
}

function isUiCommandRequest(value: unknown): value is UiCommandRequest {
  if (!isRecord(value)) return false
  if (typeof value.id !== 'string' || !CONTROL_REQUEST_ID_PATTERN.test(value.id)) return false
  if (value.action !== 'hub.ui-command') return false
  return isHubUiCommand(value.params)
}

export async function startAbsolemUiCommandServer(
  options: AbsolemUiCommandServerOptions
): Promise<AbsolemUiCommandServerHandle | null> {
  const logger = options.logger ?? NOOP_LOGGER
  const now = options.now ?? Date.now
  let closed = false
  const sockets = new Set<Socket>()
  let activeSocket: Socket | null = null
  const rateHits = new Map<string, number[]>()

  function writeJson(target: Socket, payload: unknown): boolean {
    if (target.destroyed || !target.writable) return false
    let line: string
    try {
      line = `${JSON.stringify(payload)}\n`
    } catch {
      return false
    }
    if (Buffer.byteLength(line, 'utf8') > HUB_CONTROL_MAX_MESSAGE_BYTES) return false
    try {
      target.write(line)
      return true
    } catch {
      return false
    }
  }

  function rateLimited(action: string): boolean {
    const nowMs = now()
    const hits = (rateHits.get(action) ?? []).filter(
      (timestamp) => nowMs - timestamp < HUB_CONTROL_RATE_WINDOW_MS
    )
    if (hits.length >= HUB_CONTROL_DESTRUCTIVE_RATE_LIMIT) {
      rateHits.set(action, hits)
      return true
    }
    hits.push(nowMs)
    rateHits.set(action, hits)
    return false
  }

  function execute(
    request: UiCommandRequest
  ): { ok: true } | { ok: false; code: ControlErrorCode; message: string } {
    const command = request.params

    // Encaminha para o renderer do Absolem
    const window = options.deps.getMainWindow()
    if (!window || window.isDestroyed() || window.webContents.isDestroyed()) {
      return { ok: false, code: 'unavailable', message: 'A janela do Absolem não está disponível.' }
    }

    // Validação extra: só ações conhecidas
    if (!isHubUiCommand(command)) {
      return { ok: false, code: 'invalid_params', message: 'Comando UI inválido.' }
    }

    // Envia para o renderer via IPC main -> renderer
    window.webContents.send(HUB_UI_COMMAND_EVENT, command)

    return { ok: true }
  }

  const server: Server = createServer((socket) => {
    sockets.add(socket)
    socket.once('close', () => {
      sockets.delete(socket)
      if (activeSocket === socket) activeSocket = null
    })

    if (activeSocket && activeSocket !== socket && !activeSocket.destroyed) {
      writeJson(socket, {
        ok: false,
        code: 'busy',
        message: 'Já existe uma conexão de comandos UI ativa.'
      })
      socket.end()
      return
    }
    activeSocket = socket

    let buffered = Buffer.alloc(0)
    let authenticated = false
    let ended = false
    let processing = false
    const queue: UiCommandRequest[] = []

    const handshakeTimer = setTimeout(() => {
      if (authenticated || ended) return
      ended = true
      writeJson(socket, {
        ok: false,
        code: 'timeout',
        message: 'Handshake não recebido a tempo.'
      })
      socket.end()
    }, HANDSHAKE_TIMEOUT_MS)
    handshakeTimer.unref?.()

    function stop(): void {
      ended = true
      clearTimeout(handshakeTimer)
    }

    function rejectHandshake(code: ControlErrorCode, message: string): void {
      if (ended) return
      stop()
      writeJson(socket, { ok: false, code, message })
      logger.warn('hubControl', `Handshake de comandos UI recusado (${code}).`)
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
      if (!tokensMatch(parsed.token, options.token)) {
        rejectHandshake('unauthorized', 'Token inválido.')
        return
      }

      authenticated = true
      clearTimeout(handshakeTimer)
      const handshakeResponse: UiCommandHandshakeResponse = {
        ok: true,
        protocol: ABSOLEM_CONTROL_PROTOCOL_VERSION,
        capabilities: ['hub.ui-command']
      }
      if (!writeJson(socket, handshakeResponse)) {
        stop()
        socket.destroy()
      }
    }

    async function drain(): Promise<void> {
      if (processing || ended || queue.length === 0) return
      const request = queue.shift()
      if (!request) return
      processing = true
      if (rateLimited(request.action)) {
        writeJson(socket, {
          id: request.id,
          ok: false,
          code: 'rate_limited',
          message: 'Limite de comandos UI atingido.'
        })
      } else {
        let timer: ReturnType<typeof setTimeout> | null = null
        const timeout = new Promise<never>((_resolve, reject) => {
          timer = setTimeout(
            () => reject(new Error('Tempo esgotado.')),
            HUB_CONTROL_DEFAULT_TIMEOUT_MS
          )
          timer.unref?.()
        })
        try {
          const result = await Promise.race([
            Promise.resolve().then(() => execute(request)),
            timeout
          ])
          if (!result.ok) {
            writeJson(socket, {
              id: request.id,
              ok: false,
              code: result.code,
              message: result.message
            })
          } else {
            writeJson(socket, { id: request.id, ok: true, result: { ok: true } })
          }
        } catch (error) {
          writeJson(socket, {
            id: request.id,
            ok: false,
            code: 'failed',
            message: safeErrorMessage(error)
          })
        } finally {
          if (timer) clearTimeout(timer)
        }
      }
      processing = false
      if (!ended) void drain()
    }

    function handleRequest(line: string): void {
      let parsed: unknown
      try {
        parsed = JSON.parse(line)
      } catch {
        writeJson(socket, { id: 'invalid', ok: false, code: 'invalid', message: 'JSON inválido.' })
        return
      }
      if (!isRecord(parsed)) {
        writeJson(socket, {
          id: 'invalid',
          ok: false,
          code: 'invalid',
          message: 'Requisição inválida.'
        })
        return
      }
      const id =
        typeof parsed.id === 'string' && CONTROL_REQUEST_ID_PATTERN.test(parsed.id)
          ? parsed.id
          : 'invalid'
      if (!isUiCommandRequest(parsed)) {
        writeJson(socket, {
          id,
          ok: false,
          code: 'unknown_action',
          message: 'Ação de comando UI desconhecida.'
        })
        return
      }
      if (queue.length >= MAX_PENDING_REQUESTS) {
        writeJson(socket, {
          id,
          ok: false,
          code: 'busy',
          message: 'Fila de comandos UI cheia.'
        })
        return
      }
      queue.push(parsed)
      void drain()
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
        if (newline > HUB_CONTROL_MAX_MESSAGE_BYTES) {
          stop()
          writeJson(socket, {
            ok: false,
            code: 'invalid',
            message: 'Mensagem grande demais.'
          })
          socket.end()
          return
        }
        const line = buffered.subarray(0, newline).toString('utf8')
        buffered = buffered.subarray(newline + 1)
        if (line.trim().length > 0) handleLine(line)
        if (ended) return
        newline = buffered.indexOf(0x0a)
      }
      if (buffered.length > HUB_CONTROL_MAX_MESSAGE_BYTES) {
        stop()
        writeJson(socket, {
          ok: false,
          code: 'invalid',
          message: 'Mensagem grande demais.'
        })
        socket.end()
      }
    })

    socket.on('error', () => stop())
    socket.on('close', () => stop())
  })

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
      'hubControl',
      `Falha ao iniciar o servidor de comandos UI: ${safeErrorName(error)}.`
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
    logger.error('hubControl', `Erro no servidor de comandos UI: ${safeErrorName(error)}.`)
  })
  logger.info('hubControl', 'Servidor de comandos UI local ativo.')

  return {
    pipeName: options.pipeName,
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
      logger.info('hubControl', 'Servidor de comandos UI encerrado.')
    }
  }
}
