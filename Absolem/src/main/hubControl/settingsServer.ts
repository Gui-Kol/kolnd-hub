import { timingSafeEqual } from 'node:crypto'
import { createServer, type Server, type Socket } from 'node:net'
import {
  ABSOLEM_CONTROL_PROTOCOL_VERSION,
  ABSOLEM_SETTINGS_ACTIONS,
  ABSOLEM_SETTINGS_KEYS,
  CONTROL_REQUEST_ID_PATTERN,
  HUB_CONTROL_DEFAULT_TIMEOUT_MS,
  HUB_CONTROL_DESTRUCTIVE_RATE_LIMIT,
  HUB_CONTROL_MAX_MESSAGE_BYTES,
  HUB_CONTROL_RATE_WINDOW_MS,
  isAbsolemSettingsAction,
  isAbsolemSettingsKey,
  isAbsolemSettingsRequest,
  isControlHandshake,
  type AbsolemSettingsAction,
  type AbsolemSettingsKey,
  type AbsolemSettingsRequest,
  type ControlErrorCode
} from '../../shared/hubControl'

/**
 * Servidor reverso de configurações do Absolem (task v1.4.5/03, T7).
 *
 * O Hub vira cliente deste named pipe para montar a tela de configurações da
 * task 04. Só existe quando o processo pai injetou `ABSOLEM_CONTROL_PIPE` e
 * `ABSOLEM_CONTROL_TOKEN`; aberto fora do Hub, o app não escuta nada.
 *
 * Regras:
 * - token de sessão no handshake, comparação em tempo constante;
 * - uma conexão autenticada por vez, JSON por linha e teto de 64 KB;
 * - `settings.get` devolve SÓ as chaves da allowlist (nunca `gemini`, `chat`,
 *   `usage`, chave de API ou caminho pessoal);
 * - `settings.set` normaliza pelo store do Absolem e nunca devolve o valor;
 * - `settings.setGeminiKey` é write-only: a resposta só diz se há chave.
 *
 * O módulo não importa Electron: `settingsRuntime` injeta store/secrets, e os
 * testes usam um pipe local e dependências fakes.
 */

export interface AbsolemSettingsServerDeps {
  getSettings: () => Record<string, unknown>
  setSettings: (key: AbsolemSettingsKey, value: unknown) => { success: boolean; error?: string }
  setGeminiKey: (value: unknown) => { ok: boolean; error?: string }
  hasGeminiKey: () => boolean
}

export interface AbsolemSettingsServerLogger {
  info: (scope: string, message: string) => void
  warn: (scope: string, message: string) => void
  error: (scope: string, message: string) => void
}

export interface AbsolemSettingsServerOptions {
  pipeName: string
  token: string
  deps: AbsolemSettingsServerDeps
  logger?: AbsolemSettingsServerLogger
  now?: () => number
}

export interface AbsolemSettingsServerHandle {
  readonly pipeName: string
  close: () => Promise<void>
}

const NOOP_LOGGER: AbsolemSettingsServerLogger = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined
}

const HANDSHAKE_TIMEOUT_MS = 5_000
const MAX_PENDING_REQUESTS = 8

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
  return raw.slice(0, 300) || 'Falha ao processar a configuração.'
}

/** Só as chaves permitidas; o resto do snapshot nunca sai do processo. */
export function readSafeSettingsSnapshot(
  snapshot: Record<string, unknown>
): Record<string, unknown> {
  const settings: Record<string, unknown> = {}
  for (const key of ABSOLEM_SETTINGS_KEYS) {
    if (key in snapshot) settings[key] = snapshot[key]
  }
  return settings
}

export async function startAbsolemSettingsServer(
  options: AbsolemSettingsServerOptions
): Promise<AbsolemSettingsServerHandle | null> {
  const logger = options.logger ?? NOOP_LOGGER
  const now = options.now ?? Date.now
  let closed = false
  const sockets = new Set<Socket>()
  let activeSocket: Socket | null = null
  const rateHits = new Map<AbsolemSettingsAction, number[]>()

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

  function rateLimited(action: AbsolemSettingsAction): boolean {
    if (action === 'settings.get') return false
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
    request: AbsolemSettingsRequest
  ): { ok: true; result: unknown } | { ok: false; code: ControlErrorCode; message: string } {
    const params = request.params ?? {}
    if (request.action === 'settings.get') {
      if (Object.keys(params).length > 0) {
        return { ok: false, code: 'invalid_params', message: 'settings.get não aceita parâmetros.' }
      }
      return {
        ok: true,
        result: {
          settings: readSafeSettingsSnapshot(options.deps.getSettings()),
          geminiKeyConfigured: options.deps.hasGeminiKey()
        }
      }
    }

    if (request.action === 'settings.set') {
      const keys = Object.keys(params)
      if (keys.length !== 2 || !('key' in params) || !('value' in params)) {
        return {
          ok: false,
          code: 'invalid_params',
          message: 'settings.set exige apenas key e value.'
        }
      }
      if (!isAbsolemSettingsKey(params.key)) {
        return {
          ok: false,
          code: 'invalid_params',
          message: 'Chave de configuração não permitida.'
        }
      }
      try {
        const result = options.deps.setSettings(params.key, params.value)
        if (!result.success) {
          return {
            ok: false,
            code: 'failed',
            message: result.error ?? 'Não foi possível salvar a configuração.'
          }
        }
        return { ok: true, result: { key: params.key, saved: true } }
      } catch (error) {
        return { ok: false, code: 'failed', message: safeErrorMessage(error) }
      }
    }

    // settings.setGeminiKey: write-only. O valor nunca entra no resultado/log.
    if (
      Object.keys(params).length !== 1 ||
      !('value' in params) ||
      typeof params.value !== 'string'
    ) {
      return { ok: false, code: 'invalid_params', message: 'Informe a chave em value.' }
    }
    let result: { ok: boolean; error?: string }
    try {
      result = options.deps.setGeminiKey(params.value)
    } catch (error) {
      return { ok: false, code: 'failed', message: safeErrorMessage(error) }
    }
    if (!result.ok) {
      return {
        ok: false,
        code: 'failed',
        message: result.error ?? 'Não foi possível gravar a chave.'
      }
    }
    return { ok: true, result: { geminiKeyConfigured: options.deps.hasGeminiKey() } }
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
        message: 'Já existe uma conexão de configurações ativa.'
      })
      socket.end()
      return
    }
    activeSocket = socket

    let buffered = Buffer.alloc(0)
    let authenticated = false
    let ended = false
    let processing = false
    const queue: AbsolemSettingsRequest[] = []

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
      logger.warn('hubControl', `Handshake de configurações recusado (${code}).`)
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
      if (
        !writeJson(socket, {
          ok: true,
          protocol: ABSOLEM_CONTROL_PROTOCOL_VERSION,
          settings: ABSOLEM_SETTINGS_ACTIONS
        })
      ) {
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
          message: 'Limite de alterações de configuração atingido.'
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
            writeJson(socket, { id: request.id, ok: true, result: result.result })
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
      if (!isAbsolemSettingsAction(parsed.action)) {
        writeJson(socket, {
          id,
          ok: false,
          code: 'unknown_action',
          message: 'Ação de configuração desconhecida.'
        })
        return
      }
      if (!isAbsolemSettingsRequest(parsed)) {
        writeJson(socket, {
          id,
          ok: false,
          code: 'invalid_params',
          message: 'Parâmetros inválidos.'
        })
        return
      }
      if (queue.length >= MAX_PENDING_REQUESTS) {
        writeJson(socket, {
          id,
          ok: false,
          code: 'busy',
          message: 'Fila de configurações cheia.'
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
      `Falha ao iniciar o servidor de configurações: ${safeErrorName(error)}.`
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
    logger.error('hubControl', `Erro no servidor de configurações: ${safeErrorName(error)}.`)
  })
  logger.info('hubControl', 'Servidor de configurações local ativo.')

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
      logger.info('hubControl', 'Servidor de configurações encerrado.')
    }
  }
}
