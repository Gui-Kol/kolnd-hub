import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { PreJogoSnapshot } from '../../shared/pre-jogo'

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  checkPreJogo: vi.fn(),
  openPreJogoSettings: vi.fn()
}))

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, handler: (...args: unknown[]) => unknown) => {
      mocks.handlers.set(channel, handler)
    }
  }
}))
vi.mock('../pre-jogo', () => ({
  checkPreJogo: mocks.checkPreJogo,
  openPreJogoSettings: mocks.openPreJogoSettings
}))

import { registerPreJogoIpc } from './pre-jogo'

function call(channel: string, ...args: unknown[]): unknown {
  const handler = mocks.handlers.get(channel)
  if (!handler) throw new Error(`Handler ausente: ${channel}`)
  return handler({}, ...args)
}

function emptySnapshot(): PreJogoSnapshot {
  return { supported: true, at: null, items: [] }
}

beforeEach(() => {
  mocks.handlers.clear()
  vi.clearAllMocks()
  mocks.checkPreJogo.mockResolvedValue(emptySnapshot())
  mocks.openPreJogoSettings.mockResolvedValue(true)
  registerPreJogoIpc()
})

describe('pre-jogo:check', () => {
  it('sem argumentos chama a verificação com parâmetros vazios', async () => {
    await expect(call('pre-jogo:check')).resolves.toEqual(emptySnapshot())
    expect(mocks.checkPreJogo).toHaveBeenCalledWith({})
  })

  it('aceita apenas { force, gameId } e repassa o payload normalizado', async () => {
    await call('pre-jogo:check', { force: true, gameId: '  jogo-1  ' })
    expect(mocks.checkPreJogo).toHaveBeenCalledWith({ force: true, gameId: 'jogo-1' })
  })

  it('rejeita argumentos extras antes de qualquer probe', async () => {
    const result = (await call('pre-jogo:check', {}, {})) as PreJogoSnapshot
    expect(result.error).toContain('argumentos demais')
    expect(mocks.checkPreJogo).not.toHaveBeenCalled()
  })

  it('rejeita chave extra, tipo errado e gameId vazio', async () => {
    for (const payload of [{ extra: true }, { force: 'sim' }, { gameId: '' }, { gameId: 42 }]) {
      const result = (await call('pre-jogo:check', payload)) as PreJogoSnapshot
      expect(result.error).toContain('Parâmetro inválido')
    }
    expect(mocks.checkPreJogo).not.toHaveBeenCalled()
  })
})

describe('pre-jogo:open-settings', () => {
  it('delega somente chaves da whitelist', async () => {
    await expect(call('pre-jogo:open-settings', 'display')).resolves.toEqual({ ok: true })
    expect(mocks.openPreJogoSettings).toHaveBeenCalledWith('display')
  })

  it('recusa chave inválida sem abrir o Windows', async () => {
    await expect(call('pre-jogo:open-settings', 'ms-settings:display')).resolves.toEqual({
      ok: false
    })
    expect(mocks.openPreJogoSettings).not.toHaveBeenCalled()
  })

  it('recusa quantidade de argumentos diferente de 1', async () => {
    await expect(call('pre-jogo:open-settings')).resolves.toEqual({ ok: false })
    await expect(call('pre-jogo:open-settings', 'display', 'energia')).resolves.toEqual({
      ok: false
    })
    expect(mocks.openPreJogoSettings).not.toHaveBeenCalled()
  })

  it('devolve { ok:false } quando a abertura falha', async () => {
    mocks.openPreJogoSettings.mockResolvedValue(false)
    await expect(call('pre-jogo:open-settings', 'graficos')).resolves.toEqual({ ok: false })
  })
})
