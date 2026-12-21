import { createServer } from 'node:net'
import { describe, expect, it, vi } from 'vitest'
import {
  HUB_CONTROL_PIPE_DOWN_MESSAGE,
  HUB_CONTROL_UNAVAILABLE_MESSAGE,
  createHubControlClient,
  readHubControlTarget,
  type HubControlClientLogger
} from './client'
import { HUB_CONTROL_ENV_KEYS, HUB_CONTROL_PIPE_PREFIX } from '../../shared/hubControl'

function env(patch: Record<string, string | undefined> = {}): Record<string, string | undefined> {
  return {
    [HUB_CONTROL_ENV_KEYS.hubPipe]: `${HUB_CONTROL_PIPE_PREFIX}abc`,
    [HUB_CONTROL_ENV_KEYS.hubToken]: 'a'.repeat(64),
    ...patch
  }
}

function fakeLogger(): HubControlClientLogger & {
  info: ReturnType<typeof vi.fn>
  warn: ReturnType<typeof vi.fn>
  error: ReturnType<typeof vi.fn>
} {
  return { info: vi.fn(), warn: vi.fn(), error: vi.fn() }
}

describe('cliente de controle do Hub', () => {
  it('só liga com pipe e token válidos no env do processo filho', () => {
    expect(readHubControlTarget(env())).toEqual({
      pipeName: `${HUB_CONTROL_PIPE_PREFIX}abc`,
      token: 'a'.repeat(64)
    })
    expect(readHubControlTarget({})).toBeNull()
    expect(readHubControlTarget(env({ [HUB_CONTROL_ENV_KEYS.hubToken]: '' }))).toBeNull()
    expect(
      readHubControlTarget(env({ [HUB_CONTROL_ENV_KEYS.hubPipe]: '\\\\.\\pipe\\outro' }))
    ).toBeNull()
    expect(
      readHubControlTarget(env({ [HUB_CONTROL_ENV_KEYS.hubToken]: 'b'.repeat(300) }))
    ).toBeNull()
  })

  it('sem env reporta indisponível sem tentar conectar e loga o motivo sem valores', async () => {
    const logger = fakeLogger()
    const client = createHubControlClient({ env: {}, logger })

    expect(client.isAvailable()).toBe(false)
    expect(logger.warn).toHaveBeenCalledWith(
      'hubControl',
      expect.stringContaining('indisponível neste processo')
    )
    const result = await client.request('hub.status')
    expect(result).toMatchObject({ ok: false, code: 'unavailable' })
    expect(result.message).toBe(HUB_CONTROL_UNAVAILABLE_MESSAGE)
    expect(result.message).toContain('não chegaram a este processo')
  })

  it('com env presente confirma o canal no log de boot', () => {
    const logger = fakeLogger()
    const client = createHubControlClient({ env: env(), logger })

    expect(client.isAvailable()).toBe(true)
    expect(logger.info).toHaveBeenCalledWith(
      'hubControl',
      expect.stringContaining('canal do Hub configurado')
    )
    expect(logger.warn).not.toHaveBeenCalled()
  })

  it('com env mas pipe inexistente devolve mensagem de servidor fora do ar, não a de env ausente', async () => {
    const logger = fakeLogger()
    const client = createHubControlClient({
      env: env({
        [HUB_CONTROL_ENV_KEYS.hubPipe]: `${HUB_CONTROL_PIPE_PREFIX}nao-existe-${Math.random()
          .toString(36)
          .slice(2)}`
      }),
      attempts: 1,
      connectTimeoutMs: 300,
      logger
    })

    const result = await client.request('hub.status')
    expect(result).toMatchObject({ ok: false, code: 'unavailable' })
    expect(result.message).toBe(HUB_CONTROL_PIPE_DOWN_MESSAGE)
    expect(result.message).toContain('não respondeu no pipe')
    expect(logger.warn).toHaveBeenCalledWith(
      'hubControl',
      expect.stringContaining('falhou na conexão (unavailable)')
    )
  })

  it('handshake recusado vira falha de handshake específica', async () => {
    const pipeName = `${HUB_CONTROL_PIPE_PREFIX}teste-${Math.random().toString(36).slice(2)}`
    const server = createServer((socket) => {
      socket.once('data', () => {
        socket.write(
          `${JSON.stringify({ ok: false, code: 'unauthorized', message: 'Token inválido.' })}\n`
        )
      })
    })
    await new Promise<void>((resolve) => server.listen(pipeName, resolve))
    try {
      const client = createHubControlClient({
        env: env({ [HUB_CONTROL_ENV_KEYS.hubPipe]: pipeName })
      })
      const result = await client.request('hub.status')
      expect(result).toMatchObject({ ok: false, code: 'unauthorized' })
      expect(result.message.startsWith('Falha de handshake com o Kolnd Hub:')).toBe(true)
      expect(result.message).toContain('Token inválido.')
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })
})
