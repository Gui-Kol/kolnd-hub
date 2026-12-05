import { afterEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  checkProntidao: vi.fn()
}))

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, handler: (...args: unknown[]) => unknown) => {
      mocks.handlers.set(channel, handler)
    }
  }
}))
vi.mock('../prontidaoStreaming', () => ({ checkProntidao: mocks.checkProntidao }))

import { registerProntidaoStreamingIpc } from './prontidaoStreaming'

const VALIDO = {
  supported: true,
  at: '2026-12-04T12:00:00.000Z',
  itens: [],
  geral: 'atencao' as const,
  alvoTipo: 'gateway' as const,
  encoder: null,
  bitrate: []
}

function handler(): (...args: unknown[]) => unknown {
  const fn = mocks.handlers.get('prontidao-streaming:check')
  if (!fn) throw new Error('handler não registrado')
  return fn
}

afterEach(() => {
  mocks.handlers.clear()
  vi.clearAllMocks()
})

describe('registerProntidaoStreamingIpc', () => {
  it('registra o canal e aceita ausência de parâmetro (gateway padrão)', async () => {
    registerProntidaoStreamingIpc({} as never)
    mocks.checkProntidao.mockResolvedValue(VALIDO)

    await expect(handler()({})).resolves.toEqual(VALIDO)
    expect(mocks.checkProntidao).toHaveBeenCalledWith({})
  })

  it('aceita gateway e IPv4 manual válidos', async () => {
    registerProntidaoStreamingIpc({} as never)
    mocks.checkProntidao.mockResolvedValue(VALIDO)

    await handler()({}, { alvo: { tipo: 'gateway' } })
    expect(mocks.checkProntidao).toHaveBeenLastCalledWith({ alvo: { tipo: 'gateway' } })

    await handler()({}, { alvo: { tipo: 'manual', ip: '192.168.1.50' } })
    expect(mocks.checkProntidao).toHaveBeenLastCalledWith({
      alvo: { tipo: 'manual', ip: '192.168.1.50' }
    })
  })

  it('parâmetro inválido não dispara sondagem', async () => {
    registerProntidaoStreamingIpc({} as never)

    for (const invalido of [
      { alvo: { tipo: 'manual', ip: '::1' } },
      { alvo: { tipo: 'manual', ip: 'example.com' } },
      { alvo: { tipo: 'manual', ip: '1.2.3.4/24' } },
      { alvo: { tipo: 'gateway', extra: true } },
      { outro: true }
    ]) {
      const result = (await handler()({}, invalido)) as { error?: string; itens: unknown[] }
      expect(result.error).toBeTruthy()
      expect(result.itens).toEqual([])
    }
    expect(mocks.checkProntidao).not.toHaveBeenCalled()
  })

  it('argumentos extras são recusados sem sondar', async () => {
    registerProntidaoStreamingIpc({} as never)
    const result = (await handler()({}, { alvo: { tipo: 'gateway' } }, 'extra')) as {
      error?: string
    }
    expect(result.error).toContain('argumentos demais')
    expect(mocks.checkProntidao).not.toHaveBeenCalled()
  })

  it('nunca deixa uma exceção da sondagem atravessar o IPC', async () => {
    registerProntidaoStreamingIpc({} as never)
    mocks.checkProntidao.mockRejectedValue(new Error('falha inesperada'))

    await expect(handler()({})).resolves.toMatchObject({
      at: null,
      itens: [],
      geral: 'atencao'
    })
  })
})
