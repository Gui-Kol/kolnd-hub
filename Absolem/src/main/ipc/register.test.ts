import { beforeAll, describe, expect, it, vi } from 'vitest'
import { IPC } from '../../shared/ipc'
import { MAX_TEXT_PAYLOAD_BYTES } from '../security/ipcGuard'
import { trustedEvent, untrustedEvent } from './testing'

/**
 * Cobertura do registro central de IPC.
 *
 * O teste registra os módulos reais (com Electron/dependências pesadas
 * mockados) e percorre `Object.values(IPC)`. Todo canal renderer -> main
 * precisa estar no registro do wrapper e precisa recusar remetente ausente e
 * payload acima do limite. Se um módulo registrar um canal direto no
 * `ipcMain`, o canal não aparece em `getRegisteredChannels()` e o teste falha.
 */

type Handler = (event: unknown, ...args: unknown[]) => unknown

const state = vi.hoisted(() => ({
  handlers: new Map<string, Handler>(),
  listeners: new Map<string, Handler>(),
  engine: {
    status: () => ({
      configured: false,
      model: 'gemini-2.0-flash',
      lastError: null,
      disabledReason: null,
      usage: { today: 0, month: 0, cap: 2_000_000, percent: 0 }
    }),
    getPromptVersion: () => '1.0.0',
    getLiveModel: () => 'gemini-3.8-live',
    setKey: () => ({ ok: true }),
    clearKey: () => ({ ok: true }),
    testKey: async () => ({ ok: true, result: { ok: true } })
  }
}))

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, handler: Handler) => state.handlers.set(channel, handler),
    on: (channel: string, handler: Handler) => state.listeners.set(channel, handler)
  },
  app: {
    getName: () => 'Absolem',
    getVersion: () => '1.0.0',
    getPath: () => 'C:\\tmp',
    getLoginItemSettings: () => ({ openAtLogin: false }),
    isPackaged: false,
    relaunch: vi.fn(),
    quit: vi.fn(),
    once: vi.fn(),
    on: vi.fn()
  },
  BrowserWindow: class {},
  dialog: {
    showSaveDialog: vi.fn(),
    showOpenDialog: vi.fn(),
    showMessageBox: vi.fn()
  },
  shell: { openPath: async () => '', openExternal: async () => undefined },
  globalShortcut: { register: () => true, unregister: vi.fn(), unregisterAll: vi.fn() },
  screen: {
    getDisplayMatching: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }),
    getDisplayNearestPoint: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }),
    on: vi.fn(),
    removeListener: vi.fn()
  },
  desktopCapturer: { getSources: async () => [] },
  clipboard: { readText: () => '', writeText: vi.fn() },
  safeStorage: { isEncryptionAvailable: () => false },
  session: {
    defaultSession: {
      setPermissionRequestHandler: vi.fn(),
      setPermissionCheckHandler: vi.fn()
    }
  }
}))

vi.mock('../logger', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }
}))

vi.mock('../store', () => ({
  getStoreSnapshot: () => ({}) as never,
  getPersistentStore: () => ({
    get: <T>(_key: string, fallback: T): T => fallback,
    set: () => undefined
  }),
  getStoreValue: () => ({}) as never,
  isStoreKey: (key: unknown) => key === 'memory',
  setStoreValue: () => ({ success: true }),
  setRoutines: () => undefined
}))

vi.mock('../gemini/instance', () => ({
  subscribeUsageWarning: () => () => undefined,
  getUsageMeter: () => ({
    checkBudget: () => undefined,
    record: () => undefined,
    snapshot: () => ({ today: 0, month: 0, cap: 2_000_000, percent: 0 })
  }),
  getGeminiEngine: () => state.engine
}))
vi.mock('../gemini/live', () => ({ LiveSession: class {} }))
vi.mock('../gemini/liveTransportFactory', () => ({
  createLiveTransport: () => ({}) as never,
  getLiveApiKey: () => null
}))
vi.mock('../secrets', () => ({ getApiKey: () => null }))
vi.mock('../actions/instance', () => ({ getActionsRuntime: () => null }))
vi.mock('../search/instance', () => ({ getSearchRuntime: () => null }))
vi.mock('../capture/instance', () => ({ getCaptureRuntime: () => null }))
vi.mock('../memory/instance', () => ({
  getMemoryRuntime: () => null,
  getMemoryBlock: () => ''
}))

const register = await import('./register')
const { registerAppIpc } = await import('./app')
const { registerStoreIpc } = await import('./store')
const { registerOverlayIpc } = await import('./overlay')
const { registerAvatarIpc } = await import('./avatar')
const { registerThemeIpc } = await import('./theme')
const { registerGeminiIpc } = await import('./gemini')
const { registerChatIpc } = await import('./chat')
const { registerDiagnosticsIpc } = await import('./diagnostics')
const { registerHistoryIpc } = await import('./history')
const { registerMemoryIpc } = await import('./memory')
const { registerSearchIpc } = await import('./search')
const { registerCaptureIpc } = await import('./capture')
const { registerActionsIpc } = await import('./actions')
const { registerVoiceIpc } = await import('./voice')
const { MAIN_TO_RENDERER_CHANNELS } = register

const engineStub = state.engine

const ctx = {
  getMainWindow: () => null,
  getOverlayWindow: () => null,
  getStoreSnapshot: () => ({}) as never,
  isQuitting: () => false
}

/** Canais renderer -> main sem resposta (`ipcRenderer.send`). */
const EVENT_CHANNELS = new Set<string>([
  IPC.overlayDragMove,
  IPC.captureRegionResult,
  IPC.voiceAudioChunk,
  IPC.voiceBargeIn,
  IPC.voiceSilence
])

function registerAllModules(): void {
  registerAppIpc(ctx)
  registerStoreIpc()
  registerOverlayIpc(ctx)
  registerAvatarIpc(ctx)
  registerThemeIpc(ctx)
  registerGeminiIpc(engineStub as never)
  registerChatIpc(ctx, engineStub)
  registerDiagnosticsIpc(engineStub, {})
  registerHistoryIpc({ getTurns: () => [], memoryEnabled: () => true })
  registerMemoryIpc({} as never)
  registerSearchIpc({} as never)
  registerCaptureIpc({} as never)
  registerActionsIpc(ctx)
  registerVoiceIpc({} as never)
}

beforeAll(() => {
  registerAllModules()
})

describe('registro central do IPC', () => {
  it('todo canal renderer -> main passa pelo wrapper', () => {
    const expectedHandles = Object.values(IPC).filter(
      (channel) => !MAIN_TO_RENDERER_CHANNELS.has(channel) && !EVENT_CHANNELS.has(channel)
    )
    const expectedEvents = [...EVENT_CHANNELS]

    expect(new Set(register.getRegisteredChannels())).toEqual(new Set(expectedHandles))
    expect(new Set(register.getRegisteredEventChannels())).toEqual(new Set(expectedEvents))

    for (const channel of expectedHandles) {
      expect(state.handlers.has(channel), `sem handler registrado: ${channel}`).toBe(true)
    }
    for (const channel of expectedEvents) {
      expect(state.listeners.has(channel), `sem listener registrado: ${channel}`).toBe(true)
    }
  })

  it('todo canal renderer -> main recusa remetente ausente/desconhecido', () => {
    for (const channel of Object.values(IPC)) {
      if (MAIN_TO_RENDERER_CHANNELS.has(channel) || EVENT_CHANNELS.has(channel)) continue
      const handler = state.handlers.get(channel)
      expect(handler, `sem handler registrado: ${channel}`).toBeTypeOf('function')
      expect(handler?.({}, undefined), channel).toMatchObject({
        ok: false,
        error: 'Remetente não autorizado.'
      })
      expect(
        handler?.({ senderFrame: { url: 'https://evil.example/' } }, undefined),
        channel
      ).toMatchObject({ ok: false, error: 'Remetente não autorizado.' })
    }
  })

  it('todo canal renderer -> main recusa payload acima do limite antes do handler', () => {
    const tooBig = 'a'.repeat(MAX_TEXT_PAYLOAD_BYTES + 1)
    for (const channel of Object.values(IPC)) {
      if (MAIN_TO_RENDERER_CHANNELS.has(channel) || EVENT_CHANNELS.has(channel)) continue
      const handler = state.handlers.get(channel)
      expect(handler, `sem handler registrado: ${channel}`).toBeTypeOf('function')
      const result = handler?.(trustedEvent(), tooBig)
      expect(result, channel).toMatchObject({ ok: false })
      expect((result as { error: string }).error, channel).toContain('Payload de texto acima')
    }
  })

  it('canais renderer -> main sem resposta aplicam a mesma validação', () => {
    const listener = vi.fn()
    register.on(IPC.voiceSilence, listener)

    const wrapped = state.listeners.get(IPC.voiceSilence)
    if (!wrapped) throw new Error('listener ausente')

    wrapped(untrustedEvent(), undefined)
    expect(listener).not.toHaveBeenCalled()

    wrapped({ senderFrame: { url: 'https://evil.example/' } }, undefined)
    expect(listener).not.toHaveBeenCalled()

    wrapped(trustedEvent(), 'a'.repeat(MAX_TEXT_PAYLOAD_BYTES + 1))
    expect(listener).not.toHaveBeenCalled()

    wrapped(trustedEvent(), undefined)
    expect(listener).toHaveBeenCalledTimes(1)
  })

  it('erro lançado pelo handler vira mensagem sanitizada (sem segredo/caminho)', async () => {
    register.handle(IPC.searchClearCache, () => {
      throw new Error('falha api_key=AIzaSySegredo123 em C:\\Users\\joao\\projeto')
    })

    const result = state.handlers.get(IPC.searchClearCache)?.(trustedEvent(), undefined) as {
      ok: boolean
      error: string
    }
    expect(result.ok).toBe(false)
    expect(result.error).not.toContain('AIzaSySegredo123')
    expect(result.error).not.toContain('joao')
    expect(result.error).toContain('[redigido]')
    expect(result.error).toContain('[usuario]')

    register.handle(IPC.searchClearCache, async () => {
      throw new Error('falha em C:\\Users\\joao\\segredo.txt')
    })
    const asyncResult = await (state.handlers.get(IPC.searchClearCache)?.(
      trustedEvent(),
      undefined
    ) as Promise<{ ok: boolean; error: string }> | undefined)
    expect(asyncResult?.ok).toBe(false)
    expect(asyncResult?.error).not.toContain('joao')
  })

  it('erro devolvido pelo handler (sem throw) também é sanitizado', () => {
    register.handle(IPC.searchClearCache, () => ({
      ok: false,
      error: 'falha token=segredo123 em C:\\Users\\joao\\arquivo.txt'
    }))

    const result = state.handlers.get(IPC.searchClearCache)?.(trustedEvent(), undefined) as {
      ok: boolean
      error: string
    }
    expect(result.ok).toBe(false)
    expect(result.error).not.toContain('segredo123')
    expect(result.error).not.toContain('joao')
    expect(result.error).toContain('[redigido]')
    expect(result.error).toContain('[usuario]')
  })

  it('resultado síncrono continua síncrono e canal fora da allowlist é recusado no registro', () => {
    register.handle(IPC.searchClearCache, () => ({ ok: true }))
    expect(state.handlers.get(IPC.searchClearCache)?.(trustedEvent(), undefined)).toEqual({
      ok: true
    })

    expect(() => register.handle('evil:canal', () => undefined)).toThrow(/allowlist/i)
    expect(() => register.on('evil:canal', () => undefined)).toThrow(/allowlist/i)
  })
})
