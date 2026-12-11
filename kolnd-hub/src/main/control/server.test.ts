import { randomBytes } from 'node:crypto'
import { createConnection, type Socket } from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { HUB_CONTROL_PIPE_PREFIX, HUB_CONTROL_PROTOCOL_VERSION } from '../../shared/hubControl'
import { startControlServer, type ControlServerHandle } from './server'

const TOKEN = 'a'.repeat(64)
const handles: ControlServerHandle[] = []
const sockets: Socket[] = []

interface TestClient {
  socket: Socket
  send: (value: unknown) => void
  sendRaw: (line: string) => void
  next: () => Promise<Record<string, unknown>>
  close: () => void
}

function withTimeout<T>(promise: Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('tempo esgotado no teste')), 2_000)
    timer.unref?.()
    promise.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (error) => {
        clearTimeout(timer)
        reject(error)
      }
    )
  })
}

function uniquePipe(): string {
  return `${HUB_CONTROL_PIPE_PREFIX}test-${randomBytes(8).toString('hex')}`
}

function connect(pipeName: string): Promise<TestClient> {
  return new Promise((resolve, reject) => {
    const socket = createConnection(pipeName)
    sockets.push(socket)
    let buffer = ''
    const lines: string[] = []
    const waiters: Array<(line: string) => void> = []

    socket.setEncoding('utf8')
    socket.on('error', () => undefined)
    socket.on('data', (chunk: string) => {
      buffer += chunk
      let newline = buffer.indexOf('\n')
      while (newline !== -1) {
        const line = buffer.slice(0, newline)
        buffer = buffer.slice(newline + 1)
        const waiter = waiters.shift()
        if (waiter) waiter(line)
        else lines.push(line)
        newline = buffer.indexOf('\n')
      }
    })

    socket.once('connect', () => {
      resolve({
        socket,
        send: (value: unknown): void => {
          socket.write(`${JSON.stringify(value)}\n`)
        },
        sendRaw: (line: string): void => {
          socket.write(line)
        },
        next: (): Promise<Record<string, unknown>> => {
          const line = lines.shift()
          if (line !== undefined)
            return Promise.resolve(JSON.parse(line) as Record<string, unknown>)
          return withTimeout(
            new Promise<Record<string, unknown>>((resolveLine) => {
              waiters.push((nextLine) =>
                resolveLine(JSON.parse(nextLine) as Record<string, unknown>)
              )
            })
          )
        },
        close: (): void => {
          socket.destroy()
        }
      })
    })
    socket.once('error', reject)
  })
}

async function start(
  execute: (action: string, params?: Record<string, unknown>) => Promise<unknown>,
  options?: {
    actionTimeoutMs?: () => number
    logger?: {
      info: (scope: string, message: string) => void
      warn: (scope: string, message: string) => void
      error: (scope: string, message: string) => void
    }
    limits?: {
      maxMessageBytes?: number
      destructiveRateLimit?: number
      rateWindowMs?: number
      maxPendingRequests?: number
      handshakeTimeoutMs?: number
    }
  }
): Promise<{ handle: ControlServerHandle; pipeName: string }> {
  const pipeName = uniquePipe()
  const handle = await startControlServer({
    pipeName,
    token: TOKEN,
    version: '1.4.5-test',
    execute: (action, params) => execute(action, params),
    actionTimeoutMs: options?.actionTimeoutMs,
    logger: options?.logger,
    limits: { handshakeTimeoutMs: 1_000, ...options?.limits }
  })
  expect(handle).not.toBeNull()
  handles.push(handle as ControlServerHandle)
  return { handle: handle as ControlServerHandle, pipeName }
}

async function handshake(client: TestClient, token = TOKEN): Promise<Record<string, unknown>> {
  client.send({ v: HUB_CONTROL_PROTOCOL_VERSION, token })
  return client.next()
}

async function waitForClose(client: TestClient): Promise<void> {
  if (client.socket.destroyed) return
  await withTimeout(
    new Promise<void>((resolve) => {
      client.socket.once('close', () => resolve())
    })
  )
}

afterEach(async () => {
  for (const socket of sockets) socket.destroy()
  sockets.length = 0
  for (const handle of handles) await handle.close()
  handles.length = 0
})

describe('servidor de controle do Hub', () => {
  it('autentica com o token certo e executa a ação pedida', async () => {
    const execute = vi.fn(async () => ({ page: 'dashboard' }))
    const { pipeName } = await start(execute)
    const client = await connect(pipeName)

    const hello = await handshake(client)
    expect(hello).toMatchObject({
      ok: true,
      protocol: HUB_CONTROL_PROTOCOL_VERSION,
      version: '1.4.5-test'
    })
    expect(hello.capabilities).toContain('hub.status')

    client.send({ id: 'req-1', action: 'hub.status' })
    await expect(client.next()).resolves.toEqual({
      id: 'req-1',
      ok: true,
      result: { page: 'dashboard' }
    })
    expect(execute).toHaveBeenCalledWith('hub.status', undefined)
  })

  it('recusa token errado, JSON inválido e handshake ausente', async () => {
    const { pipeName } = await start(async () => ({ ok: true }))

    const wrong = await connect(pipeName)
    await expect(handshake(wrong, 'b'.repeat(64))).resolves.toMatchObject({
      ok: false,
      code: 'unauthorized'
    })
    await waitForClose(wrong)

    const invalid = await connect(pipeName)
    invalid.sendRaw('{nao-e-json}\n')
    await expect(invalid.next()).resolves.toMatchObject({ ok: false, code: 'invalid' })
    await waitForClose(invalid)

    const empty = await connect(pipeName)
    empty.send({ token: TOKEN })
    await expect(empty.next()).resolves.toMatchObject({ ok: false, code: 'invalid' })
    await waitForClose(empty)
  })

  it('recusa mensagem acima do limite de 64 KB', async () => {
    const { pipeName } = await start(async () => ({ ok: true }), {
      limits: { maxMessageBytes: 128 }
    })
    const client = await connect(pipeName)
    client.sendRaw('x'.repeat(200))

    await expect(client.next()).resolves.toMatchObject({ ok: false, code: 'invalid' })
  })

  it('distingue ação desconhecida de parâmetros inválidos', async () => {
    const { pipeName } = await start(async () => ({ ok: true }))
    const client = await connect(pipeName)
    await handshake(client)

    client.send({ id: 'chat-1', action: 'chat.open' })
    await expect(client.next()).resolves.toMatchObject({
      id: 'chat-1',
      ok: false,
      code: 'unknown_action'
    })

    client.send({ id: 'bad-1', action: 'hub.status', params: 'nope' })
    await expect(client.next()).resolves.toMatchObject({
      id: 'bad-1',
      ok: false,
      code: 'invalid_params'
    })

    client.sendRaw('{nao-e-json}\n')
    await expect(client.next()).resolves.toMatchObject({
      id: 'invalid',
      ok: false,
      code: 'invalid'
    })
  })

  it('responde timeout quando a ação não termina', async () => {
    const { pipeName } = await start(() => new Promise(() => undefined), {
      actionTimeoutMs: () => 30
    })
    const client = await connect(pipeName)
    await handshake(client)

    client.send({ id: 'slow-1', action: 'hub.status' })
    await expect(client.next()).resolves.toMatchObject({
      id: 'slow-1',
      ok: false,
      code: 'timeout'
    })
  })

  it('aplica rate limit por ação destrutiva', async () => {
    const execute = vi.fn(async () => ({ success: true }))
    const { pipeName } = await start(execute, {
      limits: { destructiveRateLimit: 1, rateWindowMs: 60_000 }
    })
    const client = await connect(pipeName)
    await handshake(client)

    client.send({ id: 'stop-1', action: 'app.stop' })
    await expect(client.next()).resolves.toMatchObject({ id: 'stop-1', ok: true })

    client.send({ id: 'stop-2', action: 'app.stop' })
    await expect(client.next()).resolves.toMatchObject({
      id: 'stop-2',
      ok: false,
      code: 'rate_limited'
    })
    expect(execute).toHaveBeenCalledTimes(1)
  })

  it('executa requisições em série, sem sobreposição', async () => {
    let releaseFirst: (value: unknown) => void = () => undefined
    const first = new Promise<unknown>((resolve) => {
      releaseFirst = resolve
    })
    const execute = vi
      .fn<() => Promise<unknown>>()
      .mockImplementationOnce(() => first)
      .mockImplementationOnce(async () => ({ second: true }))
    const { pipeName } = await start(execute)
    const client = await connect(pipeName)
    await handshake(client)

    client.send({ id: 'c1', action: 'hub.status' })
    client.send({ id: 'c2', action: 'hub.status' })
    await vi.waitFor(() => expect(execute).toHaveBeenCalledTimes(1))

    releaseFirst({ first: true })
    await expect(client.next()).resolves.toMatchObject({ id: 'c1', ok: true })
    await expect(client.next()).resolves.toMatchObject({ id: 'c2', ok: true })
    expect(execute).toHaveBeenCalledTimes(2)
  })

  it('recusa uma segunda conexão enquanto a primeira está ativa', async () => {
    const { pipeName } = await start(async () => ({ ok: true }))
    const first = await connect(pipeName)
    await handshake(first)

    const second = await connect(pipeName)
    await expect(second.next()).resolves.toMatchObject({ ok: false, code: 'busy' })
  })

  it('registra handshake aceito e conexão busy no logger injetado', async () => {
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() }
    const { pipeName } = await start(async () => ({ ok: true }), { logger })
    const first = await connect(pipeName)
    await handshake(first)

    expect(logger.info).toHaveBeenCalledWith(
      'control',
      expect.stringContaining('Handshake do Absolem aceito')
    )

    const second = await connect(pipeName)
    await expect(second.next()).resolves.toMatchObject({ ok: false, code: 'busy' })
    expect(logger.warn).toHaveBeenCalledWith('control', expect.stringContaining('busy'))
  })

  it('fecha o servidor e derruba a conexão ativa', async () => {
    const { handle, pipeName } = await start(async () => ({ ok: true }))
    const client = await connect(pipeName)
    await handshake(client)

    const closed = new Promise<void>((resolve) => client.socket.once('close', () => resolve()))
    await handle.close()
    await withTimeout(closed)
    expect(client.socket.destroyed).toBe(true)
  })

  it('sobrevive à desconexão no meio de uma requisição', async () => {
    const { pipeName } = await start(
      () => new Promise((resolve) => setTimeout(() => resolve({ ok: true }), 20))
    )
    const client = await connect(pipeName)
    await handshake(client)
    client.send({ id: 'gone-1', action: 'hub.status' })
    client.close()
    await new Promise((resolve) => setTimeout(resolve, 50))

    const reconnected = await connect(pipeName)
    await expect(handshake(reconnected)).resolves.toMatchObject({ ok: true })
  })
})
