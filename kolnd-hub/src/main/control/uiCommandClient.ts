import { createConnection, type Socket } from 'node:net'
import {
  ABSOLEM_CONTROL_CONNECT_ATTEMPTS,
  ABSOLEM_CONTROL_CONNECT_TIMEOUT_MS,
  ABSOLEM_CONTROL_PIPE_PREFIX,
  ABSOLEM_CONTROL_PROTOCOL_VERSION,
  HUB_CONTROL_DEFAULT_TIMEOUT_MS,
  HUB_CONTROL_ENV_KEYS,
  isControlErrorCode,
  isControlResponse,
  type ControlErrorCode
} from '../../shared/hubControl'
import { isHubUiCommand, type HubUiCommand } from '../../shared/hubControl'

/**
 * Cliente para enviar comandos UI ao Absolem via named pipe (task v1.4.5/03, T2).
 *
 * O Hub usa este cliente quando o Absolem está rodando sob controle do Hub
 * (tem ABSOLEM_CONTROL_PIPE e ABSOLEM_CONTROL_TOKEN no env do filho).
 */

export interface AbsolemUiCommandTarget {
  pipeName: string
  token: string
}

function readAbsolemUiCommandTarget(
  env: Record<string, string | undefined> = process.env
): AbsolemUiCommandTarget | null {
  const pipeName = env[HUB_CONTROL_ENV_KEYS.absolemPipe]?.trim() ?? ''
  const token = env[HUB_CONTROL_ENV_KEYS.absolemToken]?.trim() ?? ''
  if (!pipeName || !token) return null
  if (!pipeName.startsWith(ABSOLEM_CONTROL_PIPE_PREFIX)) return null
  if (token.length > 256) return null
  return { pipeName, token }
}

interface PendingLine {
  resolve: (line: string) => void
  reject: (error: Error) => void
  timer: ReturnType<typeof setTimeout>
}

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

type UiCommandHandshakeResponse =
  | {
      ok: true
      protocol: typeof ABSOLEM_CONTROL_PROTOCOL_VERSION
      capabilities: readonly string[]
    }
  | { ok: false; code: ControlErrorCode; message: string }

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function isUiCommandHandshakeResponse(value: unknown): value is UiCommandHandshakeResponse {
  if (!isRecord(value)) return false
  if (value.ok === true) {
    return (
      value.protocol === ABSOLEM_CONTROL_PROTOCOL_VERSION &&
      Array.isArray(value.capabilities) &&
      value.capabilities.every((c) => typeof c === 'string')
    )
  }
  if (value.ok !== false) return false
  return isControlErrorCode(value.code) && typeof value.message === 'string'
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

function safeMessage(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error)
  if (raw === 'connect timeout' || raw === 'timeout') return 'O Absolem demorou para responder.'
  if (raw === 'conexão encerrada') return 'O Absolem encerrou a conexão de comandos UI.'
  return raw.slice(0, 300) || 'Falha ao falar com o Absolem.'
}

export async function sendUiCommandToAbsolem(
  command: HubUiCommand,
  env: Record<string, string | undefined> = process.env
): Promise<{ ok: boolean; error?: string }> {
  // Valida o comando antes de enviar
  if (!isHubUiCommand(command)) {
    return { ok: false, error: 'Comando UI inválido.' }
  }

  const target = readAbsolemUiCommandTarget(env)
  if (!target) {
    return { ok: false, error: 'Absolem não está sob controle do Hub.' }
  }

  let socket: Socket | null = null
  try {
    socket = await connectWithRetry(
      target.pipeName,
      ABSOLEM_CONTROL_CONNECT_ATTEMPTS,
      ABSOLEM_CONTROL_CONNECT_TIMEOUT_MS
    )
    const reader = createLineReader(socket)

    // Handshake
    socket.write(
      `${JSON.stringify({ v: ABSOLEM_CONTROL_PROTOCOL_VERSION, token: target.token })}\n`
    )
    const handshakeLine = await reader.next(ABSOLEM_CONTROL_CONNECT_TIMEOUT_MS)
    const handshake = parseJson(handshakeLine)
    if (!isUiCommandHandshakeResponse(handshake)) {
      return { ok: false, error: 'O Absolem respondeu um handshake inválido.' }
    }
    if (handshake.ok === false) {
      return { ok: false, error: handshake.message }
    }
    if (!handshake.capabilities.includes('hub.ui-command')) {
      return { ok: false, error: 'O Absolem não suporta comandos UI nesta versão.' }
    }

    // Envia o comando UI
    const id = `ui${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`
    socket.write(
      `${JSON.stringify({
        id,
        action: 'hub.ui-command',
        params: command
      })}\n`
    )
    const responseLine = await reader.next(HUB_CONTROL_DEFAULT_TIMEOUT_MS)
    const response = parseJson(responseLine)
    if (!isControlResponse(response) || response.id !== id) {
      return { ok: false, error: 'O Absolem devolveu uma resposta inválida.' }
    }
    if (response.ok === false) {
      return { ok: false, error: response.message }
    }
    return { ok: true }
  } catch (error) {
    const code = errorCodeFrom(error)
    return {
      ok: false,
      error:
        code === 'unavailable'
          ? 'O Absolem não está disponível para receber comandos UI.'
          : safeMessage(error)
    }
  } finally {
    socket?.destroy()
  }
}
