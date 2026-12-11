import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AbsolemConfig } from '../../shared/config'
import type { PermissionsState } from '../../shared/permissions'
import { IPC } from '../../shared/ipc'
import type { IpcContext } from './lifecycle'
import { trustedEvent } from './testing'

type Handler = (event: unknown, payload: unknown) => unknown

const state = vi.hoisted(
  (): { handlers: Map<string, Handler>; config: AbsolemConfig | undefined; writes: unknown[] } => {
    return {
      handlers: new Map<string, Handler>(),
      config: undefined,
      writes: [] as unknown[]
    }
  }
)

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, handler: Handler) => {
      state.handlers.set(channel, handler)
    }
  }
}))

vi.mock('../store', () => ({
  setStoreValue: (_key: string, value: unknown) => {
    state.writes.push(value)
    const config = state.config as AbsolemConfig
    config.permissions = value as PermissionsState
    return { success: true }
  }
}))

const DEFAULT_PERMISSIONS: PermissionsState = {
  microphone: false,
  paused: false,
  categories: {
    'apps.launch': 'ask',
    'apps.close': 'ask',
    'files.read': 'ask',
    'files.write': 'ask',
    'system.power': 'deny',
    'uia.control': 'deny',
    'web.search': 'allow',
    'memory.delete': 'ask',
    organizer: 'allow'
  }
}

/** Fixture parcial: os handlers testados só leem `permissions` e `routines`. */
function configFixture(value: Partial<AbsolemConfig>): AbsolemConfig {
  return value as AbsolemConfig
}

function makeContext(): IpcContext {
  state.config = configFixture({
    permissions: structuredClone(DEFAULT_PERMISSIONS),
    routines: []
  })
  return {
    getMainWindow: () => null,
    getOverlayWindow: () => null,
    getStoreSnapshot: () => state.config as AbsolemConfig,
    isQuitting: () => false
  }
}

function handlerFor(channel: string): Handler {
  const handler = state.handlers.get(channel)
  if (!handler) throw new Error(`handler ausente para ${channel}`)
  return handler
}

let registerActionsIpc: typeof import('./actions').registerActionsIpc

beforeEach(async () => {
  vi.resetModules()
  state.handlers.clear()
  state.writes = []
  const mod = await import('./actions')
  registerActionsIpc = mod.registerActionsIpc
})

describe('canais de permissões e pausa', () => {
  it('permissions:get devolve os defaults (ask/allow/deny)', () => {
    registerActionsIpc(makeContext())

    const result = handlerFor(IPC.permissionsGet)(trustedEvent(), undefined)

    expect(result).toMatchObject({
      ok: true,
      permissions: {
        microphone: false,
        paused: false,
        categories: {
          'apps.launch': 'ask',
          'files.read': 'ask',
          'system.power': 'deny',
          'uia.control': 'deny',
          'web.search': 'allow'
        }
      }
    })
  })

  it('permissions:set persiste a categoria sem perder microphone/pausa', () => {
    const ctx = makeContext()
    const config = state.config as AbsolemConfig
    config.permissions.microphone = true
    registerActionsIpc(ctx)

    const result = handlerFor(IPC.permissionsSet)(trustedEvent(), {
      category: 'files.read',
      decision: 'deny'
    })

    expect(result).toEqual({ ok: true })
    expect(state.writes).toHaveLength(1)
    const current = handlerFor(IPC.permissionsGet)(trustedEvent(), undefined) as {
      permissions: PermissionsState
    }
    expect(current.permissions.categories['files.read']).toBe('deny')
    expect(current.permissions.microphone).toBe(true)
    expect(current.permissions.paused).toBe(false)
  })

  it('categoria ou decisão inválida é recusada sem escrever', () => {
    registerActionsIpc(makeContext())

    expect(
      handlerFor(IPC.permissionsSet)(trustedEvent(), { category: 'shell.livre', decision: 'allow' })
    ).toMatchObject({ ok: false })
    expect(
      handlerFor(IPC.permissionsSet)(trustedEvent(), { category: 'files.read', decision: 'talvez' })
    ).toMatchObject({ ok: false })
    expect(
      handlerFor(IPC.permissionsSet)(trustedEvent(), { category: 'files.read' })
    ).toMatchObject({
      ok: false
    })
    expect(state.writes).toHaveLength(0)
  })

  it('actions:pause persiste e actions:status reflete pausa, permissões e limites', () => {
    registerActionsIpc(makeContext())

    const paused = handlerFor(IPC.actionsPause)(trustedEvent(), { paused: true })
    expect(paused).toEqual({ ok: true, paused: true })
    expect(state.writes).toHaveLength(1)

    const status = handlerFor(IPC.actionsStatus)(trustedEvent(), undefined) as {
      ok: boolean
      status: { paused: boolean; permissions: PermissionsState; routines: unknown[] }
    }
    expect(status.ok).toBe(true)
    expect(status.status.paused).toBe(true)
    expect(status.status.permissions.categories['system.power']).toBe('deny')
    expect(status.status.routines).toEqual([])

    expect(handlerFor(IPC.actionsPause)(trustedEvent(), { paused: 'sim' })).toMatchObject({
      ok: false
    })
    expect(handlerFor(IPC.actionsPause)(trustedEvent(), { paused: false })).toEqual({
      ok: true,
      paused: false
    })
  })
})
