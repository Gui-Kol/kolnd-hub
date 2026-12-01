import { beforeEach, describe, expect, it, vi } from 'vitest'
import { IPC } from '../../shared/ipc'
import type { SearchStatus } from '../../shared/search'
import type { SearchRuntime } from '../search/instance'
import { trustedEvent } from './testing'

type Handler = (event: unknown, payload: unknown) => unknown

const state = vi.hoisted(() => ({
  handlers: new Map<string, Handler>(),
  openExternal: vi.fn<(...args: unknown[]) => Promise<void>>(),
  warn: vi.fn()
}))

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, handler: Handler) => state.handlers.set(channel, handler)
  },
  shell: {
    openExternal: (...args: unknown[]) => state.openExternal(...args)
  }
}))

vi.mock('../logger', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: state.warn, error: vi.fn() }
}))

const { registerSearchIpc } = await import('./search')

const status: SearchStatus = {
  enabled: true,
  active: false,
  tools: [],
  turn: {
    requestId: null,
    searches: 0,
    searchesLimit: 3,
    fetches: 0,
    fetchesLimit: 5,
    budgetRemainingMs: 90_000
  },
  cache: {
    entries: 0,
    maxEntries: 50,
    ttlSeconds: 600,
    hits: 0,
    misses: 0,
    evictions: 0,
    expirations: 0,
    coalesced: 0,
    cancelled: 0
  }
}

const runtime = {
  status: vi.fn(() => status),
  clearCache: vi.fn()
}

function invoke(channel: string, payload?: unknown): unknown {
  const handler = state.handlers.get(channel)
  if (!handler) throw new Error(`handler ausente: ${channel}`)
  return handler(trustedEvent(), payload)
}

beforeEach(() => {
  state.handlers.clear()
  state.openExternal.mockReset().mockResolvedValue(undefined)
  state.warn.mockReset()
  runtime.status.mockClear()
  runtime.clearCache.mockClear()
})

describe('IPC de pesquisa', () => {
  it('search:status devolve o status do runtime', () => {
    registerSearchIpc(runtime as unknown as SearchRuntime)
    expect(invoke(IPC.searchStatus)).toEqual({ ok: true, status })
    expect(runtime.status).toHaveBeenCalledTimes(1)
  })

  it('search:clear-cache limpa o cache e responde ok', () => {
    registerSearchIpc(runtime as unknown as SearchRuntime)
    expect(invoke(IPC.searchClearCache)).toEqual({ ok: true })
    expect(runtime.clearCache).toHaveBeenCalledTimes(1)
  })

  it('search:open-url valida o payload antes de abrir', async () => {
    registerSearchIpc(runtime as unknown as SearchRuntime)

    for (const payload of [undefined, null, 'https://x.test', [], {}, { url: 42 }]) {
      expect(await invoke(IPC.searchOpenUrl, payload)).toMatchObject({ ok: false })
    }
    expect(state.openExternal).not.toHaveBeenCalled()
  })

  it('search:open-url recusa URL vazia ou longa demais', async () => {
    registerSearchIpc(runtime as unknown as SearchRuntime)

    expect(await invoke(IPC.searchOpenUrl, { url: '   ' })).toEqual({
      ok: false,
      error: 'URL inválida para abrir.'
    })
    expect(await invoke(IPC.searchOpenUrl, { url: `https://x.test/${'a'.repeat(2_100)}` })).toEqual(
      {
        ok: false,
        error: 'URL inválida para abrir.'
      }
    )
    expect(state.openExternal).not.toHaveBeenCalled()
  })

  it('search:open-url só aceita http/https sem credenciais', async () => {
    registerSearchIpc(runtime as unknown as SearchRuntime)

    for (const url of ['javascript:alert(1)', 'file:///C:/segredo.txt', 'https://a:b@site.test']) {
      expect(await invoke(IPC.searchOpenUrl, { url })).toEqual({
        ok: false,
        error: 'Apenas links http ou https podem ser abertos.'
      })
    }
    expect(state.openExternal).not.toHaveBeenCalled()
  })

  it('search:open-url normaliza e abre o link permitido', async () => {
    registerSearchIpc(runtime as unknown as SearchRuntime)

    expect(await invoke(IPC.searchOpenUrl, { url: '  https://exemplo.com/pagina?x=1  ' })).toEqual({
      ok: true
    })
    expect(state.openExternal).toHaveBeenCalledTimes(1)
    expect(state.openExternal).toHaveBeenCalledWith('https://exemplo.com/pagina?x=1')
  })

  it('falha do shell.openExternal não vaza detalhe ao renderer', async () => {
    registerSearchIpc(runtime as unknown as SearchRuntime)
    state.openExternal.mockRejectedValue(new Error('falha interna em C:\\Users\\joao\\app'))

    const result = (await invoke(IPC.searchOpenUrl, { url: 'https://exemplo.com/' })) as {
      ok: false
      error: string
    }

    expect(result).toEqual({ ok: false, error: 'Não foi possível abrir o link.' })
    expect(result.error).not.toContain('joao')
    expect(state.warn).toHaveBeenCalledTimes(1)
  })
})
