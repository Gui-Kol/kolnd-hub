import { afterEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  startSpeedTest: vi.fn(async () => ({ ok: true })),
  cancelSpeedTest: vi.fn(() => ({ ok: true })),
  setSpeedTestProgressEmitter: vi.fn(),
  send: vi.fn()
}))

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, handler: (...args: unknown[]) => unknown) => {
      mocks.handlers.set(channel, handler)
    }
  }
}))

vi.mock('../speedTest', () => ({
  startSpeedTest: mocks.startSpeedTest,
  cancelSpeedTest: mocks.cancelSpeedTest,
  setSpeedTestProgressEmitter: mocks.setSpeedTestProgressEmitter
}))

import { registerSpeedTestIpc } from './speedTest'

function registrar(): void {
  registerSpeedTestIpc({
    getMainWindow: () =>
      ({
        isDestroyed: () => false,
        webContents: { send: mocks.send }
      }) as unknown as Electron.BrowserWindow,
    processManager: {} as never
  })
}

afterEach(() => {
  mocks.handlers.clear()
  vi.clearAllMocks()
})

describe('IPC do teste de velocidade', () => {
  it('registra start/cancel e injeta o emissor de progresso', () => {
    registrar()
    expect(mocks.handlers.has('speedtest:start')).toBe(true)
    expect(mocks.handlers.has('speedtest:cancel')).toBe(true)

    const emitter = mocks.setSpeedTestProgressEmitter.mock.calls[0]?.[0] as (
      progress: unknown
    ) => void
    emitter({ phase: 'download', percent: 10 })
    expect(mocks.send).toHaveBeenCalledWith('speedtest:progress', {
      phase: 'download',
      percent: 10
    })
  })

  it('start sem argumentos delega ao módulo de medição', async () => {
    registrar()
    const handler = mocks.handlers.get('speedtest:start')!
    await handler({})
    expect(mocks.startSpeedTest).toHaveBeenCalledTimes(1)
  })

  it('recusa argumentos extras sem iniciar medição', async () => {
    registrar()
    const handler = mocks.handlers.get('speedtest:start')!
    const resultado = (await handler({}, { url: 'https://exemplo' })) as {
      ok: boolean
      error?: string
    }
    expect(resultado.ok).toBe(false)
    expect(resultado.error).toContain('argumentos demais')
    expect(mocks.startSpeedTest).not.toHaveBeenCalled()
  })

  it('cancel sem argumentos delega e com extra recusa', async () => {
    registrar()
    const handler = mocks.handlers.get('speedtest:cancel')!

    expect(await handler({})).toEqual({ ok: true })
    expect(mocks.cancelSpeedTest).toHaveBeenCalledTimes(1)

    expect(await handler({}, 'agora')).toEqual({
      ok: false,
      error: 'Parâmetro inválido: argumentos demais.'
    })
    expect(mocks.cancelSpeedTest).toHaveBeenCalledTimes(1)
  })
})
