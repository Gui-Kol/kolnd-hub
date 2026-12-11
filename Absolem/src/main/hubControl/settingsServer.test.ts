import { randomBytes } from 'node:crypto'
import { createConnection, type Socket } from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  ABSOLEM_CONTROL_PIPE_PREFIX,
  ABSOLEM_CONTROL_PROTOCOL_VERSION,
  ABSOLEM_SETTINGS_ACTIONS
} from '../../shared/hubControl'
import {
  readSafeSettingsSnapshot,
  startAbsolemSettingsServer,
  type AbsolemSettingsServerHandle
} from './settingsServer'

const TOKEN = 'b'.repeat(64)
const handles: AbsolemSettingsServerHandle[] = []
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
        reject(error instanceof Error ? error : new Error(String(error)))
      }
    )
  })
}

function uniquePipe(): string {
  return `${ABSOLEM_CONTROL_PIPE_PREFIX}test-${randomBytes(8).toString('hex')}`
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

const SNAPSHOT = {
  theme: { mode: 'dark' },
  voice: { enabled: false },
  permissions: { categories: {} },
  memory: { enabled: true },
  ui: { density: 'compact' },
  routines: [],
  gemini: { model: 'gemini-3' },
  chat: [{ text: 'conversa privada' }],
  usage: { calls: 12 },
  privacy: { share: false }
}

interface ServerOptions {
  snapshot?: Record<string, unknown>
  now?: () => number
}

async function start(
  overrides: Partial<{ setSettings: (key: string, value: unknown) => { success: boolean } }> = {},
  options: ServerOptions = {}
): Promise<{
  pipeName: string
  setSettings: ReturnType<typeof vi.fn>
  setGeminiKey: ReturnType<typeof vi.fn>
  hasGeminiKey: ReturnType<typeof vi.fn>
  getSettings: ReturnType<typeof vi.fn>
}> {
  const pipeName = uniquePipe()
  const getSettings = vi.fn(() => options.snapshot ?? SNAPSHOT)
  const setSettings = vi.fn(overrides.setSettings ?? (() => ({ success: true })))
  const setGeminiKey = vi.fn((_value?: unknown) => ({ ok: true }))
  const hasGeminiKey = vi.fn(() => true)
  const handle = await startAbsolemSettingsServer({
    pipeName,
    token: TOKEN,
    now: options.now,
    deps: {
      getSettings,
      setSettings: (key, value) => setSettings(key, value),
      setGeminiKey: (value) => setGeminiKey(value),
      hasGeminiKey
    }
  })
  expect(handle).not.toBeNull()
  handles.push(handle as AbsolemSettingsServerHandle)
  return { pipeName, setSettings, setGeminiKey, hasGeminiKey, getSettings }
}

async function handshake(client: TestClient, token = TOKEN): Promise<Record<string, unknown>> {
  client.send({ v: ABSOLEM_CONTROL_PROTOCOL_VERSION, token })
  return client.next()
}

afterEach(async () => {
  for (const socket of sockets) socket.destroy()
  sockets.length = 0
  for (const handle of handles) await handle.close()
  handles.length = 0
})

describe('servidor de configurações do Absolem', () => {
  it('autentica com o token certo e anuncia as ações permitidas', async () => {
    const { pipeName } = await start()
    const client = await connect(pipeName)

    const hello = await handshake(client)

    expect(hello).toEqual({
      ok: true,
      protocol: ABSOLEM_CONTROL_PROTOCOL_VERSION,
      settings: ABSOLEM_SETTINGS_ACTIONS
    })
  })

  it('recusa token errado sem executar nada', async () => {
    const { pipeName, getSettings } = await start()
    const client = await connect(pipeName)

    const hello = await handshake(client, 'c'.repeat(64))

    expect(hello).toMatchObject({ ok: false, code: 'unauthorized' })
    expect(getSettings).not.toHaveBeenCalled()
  })

  it('settings.get devolve só a allowlist e nunca a chave Gemini', async () => {
    const { pipeName } = await start()
    const client = await connect(pipeName)
    await handshake(client)

    client.send({ id: 'get-1', action: 'settings.get' })
    const response = await client.next()

    expect(response.ok).toBe(true)
    const result = response.result as {
      settings: Record<string, unknown>
      geminiKeyConfigured: boolean
    }
    expect(Object.keys(result.settings).sort()).toEqual([
      'memory',
      'permissions',
      'routines',
      'theme',
      'ui',
      'voice'
    ])
    expect(result.settings).not.toHaveProperty('gemini')
    expect(result.settings).not.toHaveProperty('chat')
    expect(result.geminiKeyConfigured).toBe(true)
    expect(JSON.stringify(response)).not.toContain('conversa privada')
  })

  it('readSafeSettingsSnapshot ignora chaves fora da allowlist', () => {
    expect(readSafeSettingsSnapshot(SNAPSHOT)).toEqual({
      theme: SNAPSHOT.theme,
      voice: SNAPSHOT.voice,
      permissions: SNAPSHOT.permissions,
      memory: SNAPSHOT.memory,
      ui: SNAPSHOT.ui,
      routines: SNAPSHOT.routines
    })
  })

  it('settings.set aplica a chave permitida e responde sem devolver o valor', async () => {
    const { pipeName, setSettings } = await start()
    const client = await connect(pipeName)
    await handshake(client)

    client.send({
      id: 'set-1',
      action: 'settings.set',
      params: { key: 'theme', value: { mode: 'light' } }
    })
    const response = await client.next()

    expect(response).toEqual({ id: 'set-1', ok: true, result: { key: 'theme', saved: true } })
    expect(setSettings).toHaveBeenCalledWith('theme', { mode: 'light' })
  })

  it('settings.set recusa chave fora da allowlist antes de gravar', async () => {
    const { pipeName, setSettings } = await start()
    const client = await connect(pipeName)
    await handshake(client)

    client.send({
      id: 'set-2',
      action: 'settings.set',
      params: { key: 'gemini', value: { apiKey: 'AIzaSECRET' } }
    })
    const response = await client.next()

    expect(response).toMatchObject({ id: 'set-2', ok: false, code: 'invalid_params' })
    expect(setSettings).not.toHaveBeenCalled()
  })

  it('settings.setGeminiKey é write-only e nunca devolve o valor', async () => {
    const { pipeName, setGeminiKey } = await start()
    const client = await connect(pipeName)
    await handshake(client)

    client.send({
      id: 'key-1',
      action: 'settings.setGeminiKey',
      params: { value: 'AIzaSUPERSECRET' }
    })
    const response = await client.next()

    expect(response).toEqual({
      id: 'key-1',
      ok: true,
      result: { geminiKeyConfigured: true }
    })
    expect(setGeminiKey).toHaveBeenCalledWith('AIzaSUPERSECRET')
    expect(JSON.stringify(response)).not.toContain('AIzaSUPERSECRET')
  })

  it('recusa JSON inválido, ação desconhecida e parâmetros extras', async () => {
    const { pipeName } = await start()
    const client = await connect(pipeName)
    await handshake(client)

    client.sendRaw('{nao-e-json}\n')
    expect(await client.next()).toMatchObject({ ok: false, code: 'invalid' })

    client.send({ id: 'x-1', action: 'settings.delete' })
    expect(await client.next()).toMatchObject({ id: 'x-1', ok: false, code: 'unknown_action' })

    client.send({ id: 'x-2', action: 'settings.get', params: { key: 'theme' } })
    expect(await client.next()).toMatchObject({ id: 'x-2', ok: false, code: 'invalid_params' })
  })

  it('recusa mensagem acima do teto de 64 KB e encerra a conexão', async () => {
    const { pipeName } = await start()
    const client = await connect(pipeName)
    await handshake(client)

    client.sendRaw(`${'x'.repeat(70 * 1024)}\n`)
    const response = await client.next()

    expect(response).toMatchObject({ ok: false, code: 'invalid' })
    await withTimeout(
      new Promise<void>((resolve) => {
        if (client.socket.destroyed) resolve()
        else client.socket.once('close', () => resolve())
      })
    )
  })

  it('aceita uma conexão autenticada por vez e responde busy na segunda', async () => {
    const { pipeName } = await start()
    const first = await connect(pipeName)
    await handshake(first)

    const second = await connect(pipeName)
    const busy = await second.next()

    expect(busy).toMatchObject({ ok: false, code: 'busy' })
  })

  it('limita a taxa de alterações e mantém leitura livre', async () => {
    let now = 1_000
    const { pipeName, setSettings } = await start({}, { now: () => now })
    const client = await connect(pipeName)
    await handshake(client)

    for (let index = 0; index < 20; index += 1) {
      client.send({
        id: `rate-${index}`,
        action: 'settings.set',
        params: { key: 'theme', value: { index } }
      })
      expect(await client.next()).toMatchObject({ ok: true })
    }

    client.send({
      id: 'rate-21',
      action: 'settings.set',
      params: { key: 'theme', value: { index: 21 } }
    })
    expect(await client.next()).toMatchObject({ ok: false, code: 'rate_limited' })
    expect(setSettings).toHaveBeenCalledTimes(20)

    client.send({ id: 'rate-get', action: 'settings.get' })
    expect(await client.next()).toMatchObject({ ok: true })
    now += 61_000
  })
})
