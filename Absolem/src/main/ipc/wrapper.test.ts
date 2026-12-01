import { beforeEach, describe, expect, it, vi } from 'vitest'
import { IPC } from '../../shared/ipc'
import { MAX_BINARY_PAYLOAD_BYTES, MAX_TEXT_PAYLOAD_BYTES } from '../security/ipcGuard'
import { trustedEvent } from './testing'

type Handler = (event: unknown, ...args: unknown[]) => unknown

const state = vi.hoisted(() => ({
  handlers: new Map<string, Handler>(),
  listeners: new Map<string, Handler>(),
  logs: [] as Array<{ level: string; message: unknown; args: unknown[] }>
}))

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, handler: Handler) => state.handlers.set(channel, handler),
    on: (channel: string, handler: Handler) => state.listeners.set(channel, handler)
  }
}))

vi.mock('../logger', () => {
  const log =
    (level: string) =>
    (scope: string, message: unknown, ...args: unknown[]) => {
      state.logs.push({ level, message, args })
    }
  return {
    logger: {
      debug: log('debug'),
      info: log('info'),
      warn: log('warn'),
      error: log('error')
    }
  }
})

const register = await import('./register')

beforeEach(() => {
  state.handlers.clear()
  state.listeners.clear()
  state.logs = []
})

function invoke(channel: string, ...args: unknown[]): unknown {
  const handler = state.handlers.get(channel)
  if (!handler) throw new Error(`handler ausente: ${channel}`)
  return handler(trustedEvent(), ...args)
}

function listenerFor(channel: string): Handler {
  const listener = state.listeners.get(channel)
  if (!listener) throw new Error(`listener ausente: ${channel}`)
  return listener
}

describe('wrapper de IPC: contratos de retorno', () => {
  it('resultado primitivo atravessa o wrapper intacto', () => {
    register.handle(IPC.searchClearCache, () => null)
    expect(invoke(IPC.searchClearCache)).toBeNull()

    register.handle(IPC.searchClearCache, () => false)
    expect(invoke(IPC.searchClearCache)).toBe(false)

    register.handle(IPC.searchClearCache, () => 'texto simples')
    expect(invoke(IPC.searchClearCache)).toBe('texto simples')
  })

  it('objeto com ok:false sem mensagem textual não é reescrito', () => {
    register.handle(IPC.searchClearCache, () => ({ ok: false }))
    expect(invoke(IPC.searchClearCache)).toEqual({ ok: false })

    register.handle(IPC.searchClearCache, () => ({ ok: false, error: 42 }))
    expect(invoke(IPC.searchClearCache)).toEqual({ ok: false, error: 42 })
  })

  it('thenable de função também é aguardado', async () => {
    register.handle(IPC.searchClearCache, () => {
      const thenable = Object.assign(() => 'nunca chamado como função', {
        then: (resolve: (value: unknown) => unknown) => resolve({ ok: true, marca: 'thenable' })
      })
      return thenable
    })

    await expect(invoke(IPC.searchClearCache)).resolves.toEqual({ ok: true, marca: 'thenable' })
  })
})

describe('wrapper de IPC: validação antes do handler', () => {
  it('basta um argumento acima do limite para recusar todos', () => {
    const spy = vi.fn(() => ({ ok: true }))
    register.handle(IPC.searchClearCache, spy)

    const result = invoke(IPC.searchClearCache, 'curto', 'a'.repeat(MAX_TEXT_PAYLOAD_BYTES + 1))

    expect(result).toMatchObject({ ok: false })
    expect((result as { error: string }).error).toContain('Payload de texto acima')
    expect(spy).not.toHaveBeenCalled()
  })

  it('payload binário acima do limite é recusado sem chegar ao handler', () => {
    const spy = vi.fn(() => ({ ok: true }))
    register.handle(IPC.captureResult, spy)

    const tooBig = new Uint8Array(MAX_BINARY_PAYLOAD_BYTES + 1)
    const result = invoke(IPC.captureResult, tooBig)

    expect(result).toMatchObject({ ok: false })
    expect((result as { error: string }).error).toContain('Payload binário acima')
    expect(spy).not.toHaveBeenCalled()
  })

  it('payload dentro do limite chega ao handler', () => {
    const spy = vi.fn(() => ({ ok: true }))
    register.handle(IPC.captureResult, spy)

    expect(invoke(IPC.captureResult, new Uint8Array(4))).toEqual({ ok: true })
    expect(spy).toHaveBeenCalledTimes(1)
  })
})

describe('wrapper de IPC: canais fire-and-forget', () => {
  it('exceção síncrona do listener só vai para o log', () => {
    register.on(IPC.voiceSilence, () => {
      throw new Error('falha no listener')
    })

    expect(() => listenerFor(IPC.voiceSilence)(trustedEvent(), undefined)).not.toThrow()
    expect(state.logs.some((entry) => String(entry.message).includes('falha em'))).toBe(true)
  })

  it('rejeição assíncrona do listener só vai para o log', async () => {
    // Teste valida justamente a rejeição assíncrona capturada pelo wrapper.
    // eslint-disable-next-line @typescript-eslint/no-misused-promises
    register.on(IPC.voiceBargeIn, async () => {
      throw new Error('falha assíncrona')
    })

    listenerFor(IPC.voiceBargeIn)(trustedEvent(), undefined)

    await vi.waitFor(() => {
      expect(state.logs.some((entry) => String(entry.message).includes('falha assíncrona'))).toBe(
        true
      )
    })
  })

  it('listener síncrono comum roda uma vez por chamada válida', () => {
    const spy = vi.fn()
    register.on(IPC.voiceSilence, spy)

    listenerFor(IPC.voiceSilence)(trustedEvent(), undefined)
    listenerFor(IPC.voiceSilence)(trustedEvent(), undefined)

    expect(spy).toHaveBeenCalledTimes(2)
  })
})
