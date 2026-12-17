import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { TelemetryQueueAdapter } from './queue'
import type { TelemetryQueuedEvent } from '../../shared/telemetry'
import type { BrowserWindow } from 'electron'

const mocks = vi.hoisted(() => {
  const initial = {
    enabled: false,
    endpoint: 'https://script.google.com/macros/s/abcdefghijklmnop/exec',
    apiKey: 'abcdefghijklmnopqrstuvwxyz123456',
    installationId: '123e4567-e89b-42d3-a456-426614174000'
  }
  const prefs: typeof initial = { ...initial }
  return {
    initial,
    prefs,
    handlers: new Map<string, (...args: unknown[]) => unknown>(),
    getTelemetryPreferences: vi.fn((): typeof prefs => ({ ...prefs })),
    setTelemetryPreferences: vi.fn((next: unknown) => {
      Object.assign(prefs, next)
      return { success: true }
    }),
    posts: [] as Array<{ url: string; body: string }>
  }
})

vi.mock('electron', () => ({
  app: { getVersion: () => '1.4.0' },
  ipcMain: {
    handle: (channel: string, handler: (...args: unknown[]) => unknown) => {
      mocks.handlers.set(channel, handler)
    }
  }
}))

vi.mock('../store', () => ({
  getTelemetryPreferences: mocks.getTelemetryPreferences,
  setTelemetryPreferences: mocks.setTelemetryPreferences
}))

vi.mock('../logger', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }
}))

import { TelemetryClient } from './client'
import { TelemetryQueue } from './queue'
import { registerTelemetryIpc } from './ipc'

interface Harness {
  invokeSetPreferences: (patch: unknown) => Promise<unknown>
  posts: Array<{ url: string; body: string }>
  queueItems: () => TelemetryQueuedEvent[]
}

function createHarness(): Harness {
  // Adapter de fila em memória.
  const storage: { items: TelemetryQueuedEvent[] } = { items: [] }
  const adapter: TelemetryQueueAdapter = {
    read: async () => storage.items,
    write: async (next: TelemetryQueuedEvent[]) => {
      storage.items = next
    }
  }
  const queue = new TelemetryQueue(adapter)

  // Cliente com transporte mock capturando as requisições HTTP.
  const posts: Array<{ url: string; body: string }> = []
  const transport = {
    post: async (url: string, body: string): Promise<unknown> => {
      posts.push({ url, body })
      return { ok: true, code: 'ok' }
    }
  }
  const client = new TelemetryClient(() => mocks.prefs, transport)

  // Fakes para passar em trustedSender.
  const frame = { url: 'file:///C:/fake/index.html' }
  const webContents = { mainFrame: frame }
  const mainWindow = { isDestroyed: () => false, webContents }
  const getMainWindow = () => mainWindow as unknown as BrowserWindow
  const event = { sender: webContents, senderFrame: frame }

  registerTelemetryIpc(client, queue, getMainWindow)

  return {
    invokeSetPreferences: async (patch: unknown) =>
      await mocks.handlers.get('telemetry:set-preferences')!(event, patch),
    posts,
    queueItems: () => storage.items
  }
}

describe('handler telemetry:set-preferences (ativação)', () => {
  beforeEach(() => {
    // Reset das preferências para o estado inicial (telemetria desligada).
    Object.assign(mocks.prefs, mocks.initial)
    mocks.posts.length = 0
  })

  it('ao ativar o toggle, enfileira um session_start e o flush imediato o envia ao endpoint', async () => {
    const h = createHarness()
    const result = (await h.invokeSetPreferences({ enabled: true })) as {
      success: boolean
      error?: string
    }
    expect(result.success).toBe(true)

    // O session_start de reativação foi enviado imediatamente (flush no handler).
    expect(h.posts).toHaveLength(1)
    const body = JSON.parse(h.posts[0].body) as {
      action: string
      events: Array<{ type: string }>
    }
    expect(body.action).toBe('event.batch')
    expect(body.events).toHaveLength(1)
    expect(body.events[0].type).toBe('session_start')

    // Item removido da fila após envio bem-sucedido.
    expect(h.queueItems()).toHaveLength(0)
  })

  it('não envia nada quando o patch apenas desativa o toggle', async () => {
    const h = createHarness()
    const result = (await h.invokeSetPreferences({ enabled: false })) as {
      success: boolean
      error?: string
    }
    expect(result.success).toBe(true)
    expect(h.posts).toHaveLength(0)
  })
})
