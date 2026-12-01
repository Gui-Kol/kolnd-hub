import { beforeEach, describe, expect, it, vi } from 'vitest'
import { IPC } from '../../shared/ipc'
import type { GeminiStatusInfo } from '../../shared/gemini'
import type { GeminiEngine } from '../gemini/engine'
import { getRecentDiagnosticErrors, resetDiagnosticErrorsForTests } from './diagnostics'
import { trustedEvent } from './testing'

type Handler = (event: unknown, payload: unknown) => unknown

const state = vi.hoisted(() => ({
  handlers: new Map<string, Handler>()
}))

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, handler: Handler) => state.handlers.set(channel, handler)
  }
}))

const { registerGeminiIpc } = await import('./gemini')

const status: GeminiStatusInfo = {
  configured: false,
  model: 'gemini-2.0-flash',
  lastError: null,
  disabledReason: null,
  usage: { today: 0, month: 0, cap: 2_000_000, percent: 0 }
}

interface FakeEngine {
  status: ReturnType<typeof vi.fn>
  setKey: ReturnType<typeof vi.fn>
  clearKey: ReturnType<typeof vi.fn>
  testKey: ReturnType<typeof vi.fn>
}

function makeEngine(): FakeEngine {
  return {
    status: vi.fn(() => status),
    setKey: vi.fn(() => ({ ok: true })),
    clearKey: vi.fn(() => ({ ok: true })),
    testKey: vi.fn(async () => ({ ok: true }))
  }
}

let engine: FakeEngine

function invoke(channel: string, payload?: unknown): unknown {
  const handler = state.handlers.get(channel)
  if (!handler) throw new Error(`handler ausente: ${channel}`)
  return handler(trustedEvent(), payload)
}

beforeEach(() => {
  state.handlers.clear()
  resetDiagnosticErrorsForTests()
  engine = makeEngine()
  registerGeminiIpc(engine as unknown as GeminiEngine)
})

describe('IPC do Gemini: status', () => {
  it('devolve o estado do motor', () => {
    expect(invoke(IPC.geminiStatus)).toEqual({ ok: true, status })
  })

  it('recusa payload e converte exceção em erro', () => {
    expect(invoke(IPC.geminiStatus, { extra: 1 })).toMatchObject({ ok: false })

    engine.status.mockImplementation(() => {
      throw new Error('estado quebrado')
    })
    expect(invoke(IPC.geminiStatus)).toEqual({
      ok: false,
      error: 'Falha ao ler o estado do Gemini: estado quebrado'
    })
  })
})

describe('IPC do Gemini: chave', () => {
  it('set-key valida o payload sem chamar o motor', () => {
    for (const payload of [undefined, null, {}, { key: 42 }, []]) {
      expect(invoke(IPC.geminiSetKey, payload)).toMatchObject({ ok: false })
    }
    expect(engine.setKey).not.toHaveBeenCalled()
  })

  it('set-key grava e propaga falha do motor', () => {
    expect(invoke(IPC.geminiSetKey, { key: 'AIza-chave' })).toEqual({ ok: true })
    expect(engine.setKey).toHaveBeenCalledWith('AIza-chave')

    engine.setKey.mockReturnValue({ ok: false, error: 'formato inválido' })
    expect(invoke(IPC.geminiSetKey, { key: 'x' })).toEqual({
      ok: false,
      error: 'formato inválido'
    })

    engine.setKey.mockReturnValue({ ok: false })
    expect(invoke(IPC.geminiSetKey, { key: 'x' })).toEqual({
      ok: false,
      error: 'Falha ao gravar a chave.'
    })
  })

  it('set-key converte exceção em erro', () => {
    engine.setKey.mockImplementation(() => {
      throw new Error('safeStorage indisponível')
    })
    expect(invoke(IPC.geminiSetKey, { key: 'x' })).toEqual({
      ok: false,
      error: 'Falha ao gravar a chave=[redigido] indisponível'
    })
  })
  it('clear-key valida o payload, apaga e trata falhas', () => {
    expect(invoke(IPC.geminiClearKey, { x: 1 })).toMatchObject({ ok: false })
    expect(engine.clearKey).not.toHaveBeenCalled()

    expect(invoke(IPC.geminiClearKey)).toEqual({ ok: true })
    expect(engine.clearKey).toHaveBeenCalledTimes(1)

    engine.clearKey.mockReturnValue({ ok: false, error: 'cofre vazio' })
    expect(invoke(IPC.geminiClearKey)).toEqual({ ok: false, error: 'cofre vazio' })

    engine.clearKey.mockReturnValue({ ok: false })
    expect(invoke(IPC.geminiClearKey)).toEqual({
      ok: false,
      error: 'Falha ao apagar a chave.'
    })

    engine.clearKey.mockImplementation(() => {
      throw new Error('disco')
    })
    expect(invoke(IPC.geminiClearKey)).toEqual({
      ok: false,
      error: 'Falha ao apagar a chave=[redigido]'
    })
  })
})

describe('IPC do Gemini: test-key', () => {
  it('recusa payload e devolve o resultado', async () => {
    expect(await invoke(IPC.geminiTestKey, { x: 1 })).toMatchObject({ ok: false })
    expect(engine.testKey).not.toHaveBeenCalled()

    await expect(invoke(IPC.geminiTestKey)).resolves.toEqual({ ok: true, result: { ok: true } })
  })

  it('falha do teste entra no diagnóstico recente', async () => {
    engine.testKey.mockResolvedValue({
      ok: false,
      error: { kind: 'auth', message: 'Chave inválida.' }
    })

    await expect(invoke(IPC.geminiTestKey)).resolves.toEqual({
      ok: true,
      result: { ok: false, error: { kind: 'auth', message: 'Chave inválida.' } }
    })
    expect(getRecentDiagnosticErrors().map((entry) => entry.kind)).toContain('auth')
  })

  it('exceção do teste vira erro sem vazar stack', async () => {
    engine.testKey.mockRejectedValue(new Error('rede caiu'))

    expect(await invoke(IPC.geminiTestKey)).toEqual({
      ok: false,
      error: 'Falha ao testar a chave=[redigido] caiu'
    })
  })
})
