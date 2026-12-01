import { beforeEach, describe, expect, it, vi } from 'vitest'
import { IPC } from '../../shared/ipc'
import type { IpcContext } from './lifecycle'
import { trustedEvent } from './testing'

type Handler = (event: unknown, payload: unknown) => unknown
type CreatedListener = (window: FakeWindow) => void

interface FakeWindow {
  label: string
  destroyed: boolean
  sent: Array<{ channel: string; payload: unknown }>
  listeners: Map<string, () => void>
  throwOnSend: boolean
  throwOnRemove: boolean
  isDestroyed: () => boolean
  webContents: {
    send: (channel: string, payload: unknown) => void
    on: (channel: string, handler: () => void) => void
    removeListener: (channel: string, handler: () => void) => void
  }
}

const state = vi.hoisted(() => ({
  handlers: new Map<string, Handler>(),
  created: null as CreatedListener | null,
  unsubscribed: 0,
  overlayWindow: null as FakeWindow | null
}))

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, handler: Handler) => state.handlers.set(channel, handler),
    on: vi.fn()
  }
}))

vi.mock('../overlay/overlayWindow', () => ({
  onOverlayWindowCreated: (listener: CreatedListener) => {
    state.created = listener
    return () => {
      state.unsubscribed += 1
      state.created = null
    }
  }
}))

const avatar = await import('./avatar')

function makeWindow(label: string): FakeWindow {
  const window: FakeWindow = {
    label,
    destroyed: false,
    sent: [],
    listeners: new Map(),
    throwOnSend: false,
    throwOnRemove: false,
    isDestroyed: () => window.destroyed,
    webContents: {
      send: (channel, payload) => {
        if (window.throwOnSend) throw new Error('janela fechando')
        window.sent.push({ channel, payload })
      },
      on: (channel, handler) => {
        window.listeners.set(channel, handler)
      },
      removeListener: (channel, handler) => {
        if (window.throwOnRemove) throw new Error('janela fechando')
        if (window.listeners.get(channel) === handler) window.listeners.delete(channel)
      }
    }
  }
  return window
}

function context(): IpcContext {
  return {
    getMainWindow: () => null,
    getOverlayWindow: () => state.overlayWindow as never,
    getStoreSnapshot: () => ({}) as never,
    isQuitting: () => false
  }
}

function invoke(channel: string, payload?: unknown): unknown {
  const handler = state.handlers.get(channel)
  if (!handler) throw new Error(`handler ausente: ${channel}`)
  return handler(trustedEvent(), payload)
}

beforeEach(() => {
  avatar.resetAvatarIpcForTests()
  state.handlers.clear()
  state.overlayWindow = null
  state.unsubscribed = 0
  state.created = null
  avatar.registerAvatarIpc(context())
})

describe('IPC do avatar', () => {
  it('estado inicial é idle com nível 0', () => {
    expect(invoke(IPC.avatarGetStatus)).toEqual({ ok: true, state: 'idle', level: 0 })
  })

  it('set-state válido atualiza o estado e empurra avatar:apply', () => {
    const window = makeWindow('overlay')
    state.overlayWindow = window

    expect(invoke(IPC.avatarSetState, { state: 'speaking' })).toEqual({ ok: true })
    expect(avatar.getAvatarStatus()).toEqual({ state: 'speaking', level: 0 })
    expect(window.sent).toEqual([{ channel: IPC.avatarApply, payload: { state: 'speaking' } }])
  })

  it('set-state inválido não altera o estado', () => {
    for (const payload of [undefined, null, {}, 'idle', [], { state: 'dormindo' }, { state: 1 }]) {
      expect(invoke(IPC.avatarSetState, payload)).toMatchObject({ ok: false })
    }
    expect(avatar.getAvatarStatus()).toEqual({ state: 'idle', level: 0 })
  })

  it('payload com BigInt não lança ao descrever o erro', () => {
    const result = invoke(IPC.avatarSetState, { state: 1n }) as { ok: false; error: string }
    expect(result.ok).toBe(false)
    expect(result.error).toContain('Payload inválido')
  })

  it('set-level válido limita o nível a 0..1 e empurra o push', () => {
    const window = makeWindow('overlay')
    state.overlayWindow = window

    expect(invoke(IPC.avatarSetLevel, { level: 2 })).toEqual({ ok: true })
    expect(avatar.getAvatarStatus().level).toBe(1)
    expect(invoke(IPC.avatarSetLevel, { level: -3 })).toEqual({ ok: true })
    expect(avatar.getAvatarStatus().level).toBe(0)
    expect(window.sent).toEqual([
      { channel: IPC.avatarApply, payload: { level: 1 } },
      { channel: IPC.avatarApply, payload: { level: 0 } }
    ])
  })

  it('set-level inválido é recusado', () => {
    for (const payload of [undefined, {}, { level: 'alto' }, { level: Number.NaN }]) {
      expect(invoke(IPC.avatarSetLevel, payload)).toMatchObject({ ok: false })
    }
    expect(avatar.getAvatarStatus().level).toBe(0)
  })

  it('get-status recusa payload não vazio', () => {
    expect(invoke(IPC.avatarGetStatus, { extra: true })).toMatchObject({ ok: false })
    expect(invoke(IPC.avatarGetStatus, null)).toEqual({ ok: true, state: 'idle', level: 0 })
  })

  it('reenvia o estado no did-finish-load da janela vigente', () => {
    const window = makeWindow('overlay')
    state.overlayWindow = window
    invoke(IPC.avatarGetStatus)

    const reload = window.listeners.get('did-finish-load')
    expect(reload).toBeTypeOf('function')

    invoke(IPC.avatarSetState, { state: 'thinking' })
    invoke(IPC.avatarSetLevel, { level: 0.4 })
    reload?.()

    expect(window.sent.at(-1)).toEqual({
      channel: IPC.avatarApply,
      payload: { state: 'thinking', level: 0.4 }
    })
  })

  it('janela criada depois do registro é vinculada pelo observador', () => {
    const window = makeWindow('nova')
    state.overlayWindow = window

    state.created?.(window)
    expect(window.listeners.has('did-finish-load')).toBe(true)

    avatar.applyAvatarState('listening')
    avatar.applyAvatarLevel(5)

    expect(window.sent).toEqual([
      { channel: IPC.avatarApply, payload: { state: 'listening' } },
      { channel: IPC.avatarApply, payload: { level: 1 } }
    ])
  })

  it('troca de janela remove o did-finish-load da anterior', () => {
    const first = makeWindow('primeira')
    state.overlayWindow = first
    invoke(IPC.avatarGetStatus)
    expect(first.listeners.has('did-finish-load')).toBe(true)

    const second = makeWindow('segunda')
    state.overlayWindow = second
    state.created?.(second)

    expect(first.listeners.has('did-finish-load')).toBe(false)
    expect(second.listeners.has('did-finish-load')).toBe(true)
  })

  it('janela destruída ou que lança no envio não derruba o handler', () => {
    const window = makeWindow('overlay')
    state.overlayWindow = window
    invoke(IPC.avatarGetStatus)

    window.destroyed = true
    expect(() => avatar.applyAvatarState('idle')).not.toThrow()
    expect(window.sent).toHaveLength(0)

    window.destroyed = false
    window.throwOnSend = true
    expect(() => avatar.applyAvatarLevel(0.5)).not.toThrow()
  })

  it('falha ao remover o listener de uma janela fechando é engolida', () => {
    const first = makeWindow('primeira')
    first.throwOnRemove = true
    state.overlayWindow = first
    invoke(IPC.avatarGetStatus)

    const second = makeWindow('segunda')
    state.overlayWindow = second
    expect(() => state.created?.(second)).not.toThrow()
    expect(second.listeners.has('did-finish-load')).toBe(true)
  })

  it('reset solta o observador e volta ao estado inicial', () => {
    avatar.applyAvatarState('error')
    avatar.resetAvatarIpcForTests()

    expect(state.unsubscribed).toBe(1)
    expect(avatar.getAvatarStatus()).toEqual({ state: 'idle', level: 0 })
  })

  it('nível inválido aplicado pelo main vira 0', () => {
    avatar.applyAvatarLevel(Number.NaN)
    expect(avatar.getAvatarStatus().level).toBe(0)
  })
})
