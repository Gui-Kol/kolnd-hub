import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  const makeSession = () => ({
    setUserAgent: vi.fn(),
    setPermissionRequestHandler: vi.fn(),
    setPermissionCheckHandler: vi.fn(),
    on: vi.fn()
  })
  const sessions = new Map<string, ReturnType<typeof makeSession>>()
  return {
    app: { isPackaged: false, userAgentFallback: 'electron-default' },
    sessions,
    fromPartition: vi.fn((partition: string) => {
      const existing = sessions.get(partition)
      if (existing) return existing
      const created = makeSession()
      sessions.set(partition, created)
      return created
    })
  }
})

vi.mock('electron', () => ({
  app: mocks.app,
  session: { fromPartition: mocks.fromPartition },
  BrowserWindow: { fromWebContents: vi.fn(() => null) },
  clipboard: { writeText: vi.fn() },
  desktopCapturer: { getSources: vi.fn() },
  dialog: {},
  Menu: { buildFromTemplate: vi.fn() },
  shell: { openExternal: vi.fn(() => Promise.resolve()) }
}))
vi.mock('./logger', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }
}))
vi.mock('./store', () => ({
  getChatPrefs: vi.fn(() => ({ adBlock: true, whatsapp: {} })),
  setChatAdBlock: vi.fn(() => ({ success: true })),
  setChatLastPath: vi.fn(() => ({ success: true }))
}))
vi.mock('./ipc/shell', () => ({ isAllowedExternalUrl: vi.fn(() => true) }))

import { CHAT_PARTITION, WHATSAPP_PARTITION, buildWhatsAppUserAgent } from '../shared/chat'
import { configureWhatsAppSession, installChatGuards } from './chat'

interface FakeWindow {
  webContents: {
    on: (event: string, handler: (...args: unknown[]) => void) => void
    send: ReturnType<typeof vi.fn>
    invalidate: ReturnType<typeof vi.fn>
  }
  isDestroyed: () => boolean
  isFullScreen: ReturnType<typeof vi.fn>
  setFullScreen: ReturnType<typeof vi.fn>
}

function makeWindow(): {
  window: FakeWindow
  handlers: Map<string, (...args: unknown[]) => void>
} {
  const handlers = new Map<string, (...args: unknown[]) => void>()
  const window: FakeWindow = {
    webContents: {
      on: (event, handler) => handlers.set(event, handler),
      send: vi.fn(),
      invalidate: vi.fn()
    },
    isDestroyed: () => false,
    isFullScreen: vi.fn(() => false),
    setFullScreen: vi.fn()
  }
  return { window, handlers }
}

function makeGuest(sessionObject: unknown): {
  session: unknown
  setUserAgent: ReturnType<typeof vi.fn>
  setWindowOpenHandler: ReturnType<typeof vi.fn>
  on: ReturnType<typeof vi.fn>
  handlers: Map<string, (...args: unknown[]) => void>
  isFocused: () => boolean
  loadURL: ReturnType<typeof vi.fn>
  executeJavaScript: ReturnType<typeof vi.fn>
} {
  const handlers = new Map<string, (...args: unknown[]) => void>()
  return {
    session: sessionObject,
    setUserAgent: vi.fn(),
    setWindowOpenHandler: vi.fn(),
    on: vi.fn((event: string, handler: (...args: unknown[]) => void) => {
      handlers.set(event, handler)
    }),
    handlers,
    isFocused: () => false,
    loadURL: vi.fn(() => Promise.resolve()),
    executeJavaScript: vi.fn(() => Promise.resolve())
  }
}

/** UA esperado: mesma fonte do main, derivada do Chromium embutido. */
const EXPECTED_UA = buildWhatsAppUserAgent(process.versions.chrome)

beforeEach(() => {
  vi.clearAllMocks()
  mocks.sessions.clear()
})

describe('configureWhatsAppSession', () => {
  it('aplica o Chrome puro só na sessão do WhatsApp e não mexe no UA global', () => {
    const { window } = makeWindow()
    configureWhatsAppSession(() => window as never)

    const whatsAppSession = mocks.sessions.get(WHATSAPP_PARTITION)
    const goLiveSession = mocks.sessions.get(CHAT_PARTITION)

    expect(whatsAppSession?.setUserAgent).toHaveBeenCalledTimes(1)
    expect(whatsAppSession?.setUserAgent).toHaveBeenCalledWith(EXPECTED_UA)
    expect(EXPECTED_UA).toContain('Chrome/')
    expect(EXPECTED_UA).not.toContain('Electron')
    expect(EXPECTED_UA).not.toContain('KolndHub')

    // O Go Live não recebe UA próprio nem o fallback global é trocado.
    expect(goLiveSession).toBeUndefined()
    expect(mocks.app.userAgentFallback).toBe('electron-default')
  })
})

describe('installChatGuards + attach', () => {
  it('reforça o mesmo UA no guest do WhatsApp', () => {
    const { window, handlers } = makeWindow()
    installChatGuards(window as never)

    const whatsAppSession = mocks.fromPartition(WHATSAPP_PARTITION)
    const guest = makeGuest(whatsAppSession)
    handlers.get('did-attach-webview')?.({}, guest)

    expect(guest.setUserAgent).toHaveBeenCalledTimes(1)
    expect(guest.setUserAgent).toHaveBeenCalledWith(EXPECTED_UA)
  })

  it('não aplica UA no guest do Go Live', () => {
    const { window, handlers } = makeWindow()
    installChatGuards(window as never)

    const goLiveSession = mocks.fromPartition(CHAT_PARTITION)
    const guest = makeGuest(goLiveSession)
    handlers.get('did-attach-webview')?.({}, guest)

    expect(guest.setUserAgent).not.toHaveBeenCalled()
    expect(mocks.app.userAgentFallback).toBe('electron-default')
  })
})

describe('tela cheia HTML do guest (main dono único do fullscreen)', () => {
  function attachGoLiveGuest(
    window: FakeWindow,
    handlers: Map<string, (...args: unknown[]) => void>
  ): ReturnType<typeof makeGuest> {
    installChatGuards(window as never)
    const goLiveSession = mocks.fromPartition(CHAT_PARTITION)
    const guest = makeGuest(goLiveSession)
    handlers.get('did-attach-webview')?.({}, guest)
    return guest
  }

  it('na saída normal não mexe na janela: o Electron já devolveu maximizado/bounds', () => {
    vi.useFakeTimers()
    try {
      const { window, handlers } = makeWindow()
      const guest = attachGoLiveGuest(window, handlers)

      guest.handlers.get('enter-html-full-screen')?.()
      // Estado medido no Electron 28 quando o evento do guest chega: a janela
      // já saiu do fullscreen e voltou maximizada.
      window.isFullScreen.mockReturnValue(false)
      guest.handlers.get('leave-html-full-screen')?.()

      // Só o repaint: nada de setFullScreen, maximize ou setBounds.
      expect(window.webContents.invalidate).toHaveBeenCalledTimes(1)
      expect(window.setFullScreen).not.toHaveBeenCalled()

      vi.advanceTimersByTime(5000)
      expect(window.setFullScreen).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it('janela presa em fullscreen: sai uma vez pelo fallback de 1 s', () => {
    vi.useFakeTimers()
    try {
      const { window, handlers } = makeWindow()
      window.isFullScreen.mockReturnValue(true)
      const guest = attachGoLiveGuest(window, handlers)

      guest.handlers.get('enter-html-full-screen')?.()
      guest.handlers.get('leave-html-full-screen')?.()

      // Não sai no grito: dá 1 s para o Electron concluir sozinho.
      expect(window.setFullScreen).not.toHaveBeenCalled()
      vi.advanceTimersByTime(1000)
      expect(window.setFullScreen).toHaveBeenCalledTimes(1)
      expect(window.setFullScreen).toHaveBeenCalledWith(false)

      // Depois da saída a janela não está mais em fullscreen: um leave repetido
      // não agenda outra saída.
      window.isFullScreen.mockReturnValue(false)
      guest.handlers.get('leave-html-full-screen')?.()
      vi.advanceTimersByTime(5000)
      expect(window.setFullScreen).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('janela que sai sozinha antes do fallback não recebe setFullScreen', () => {
    vi.useFakeTimers()
    try {
      const { window, handlers } = makeWindow()
      window.isFullScreen.mockReturnValue(true)
      const guest = attachGoLiveGuest(window, handlers)

      guest.handlers.get('enter-html-full-screen')?.()
      guest.handlers.get('leave-html-full-screen')?.()
      window.isFullScreen.mockReturnValue(false)
      vi.advanceTimersByTime(5000)

      expect(window.setFullScreen).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it('entrar de novo cancela a rede de segurança pendente', () => {
    vi.useFakeTimers()
    try {
      const { window, handlers } = makeWindow()
      window.isFullScreen.mockReturnValue(true)
      const guest = attachGoLiveGuest(window, handlers)

      guest.handlers.get('enter-html-full-screen')?.()
      guest.handlers.get('leave-html-full-screen')?.()
      guest.handlers.get('enter-html-full-screen')?.()
      vi.advanceTimersByTime(5000)

      expect(window.setFullScreen).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it('Esc em fullscreen chama exitFullscreen no guest 1× e não chama setFullScreen', () => {
    const { window, handlers } = makeWindow()
    const guest = attachGoLiveGuest(window, handlers)
    const event = { preventDefault: vi.fn() }
    const esc = { type: 'keyDown', key: 'Escape' }

    // Fora do fullscreen o Esc não é interceptado.
    guest.handlers.get('before-input-event')?.(event, esc)
    expect(event.preventDefault).not.toHaveBeenCalled()
    expect(guest.executeJavaScript).not.toHaveBeenCalled()

    guest.handlers.get('enter-html-full-screen')?.()
    guest.handlers.get('before-input-event')?.(event, esc)

    expect(event.preventDefault).toHaveBeenCalledTimes(1)
    expect(guest.executeJavaScript).toHaveBeenCalledTimes(1)
    expect(guest.executeJavaScript).toHaveBeenCalledWith(
      expect.stringContaining('document.exitFullscreen')
    )
    // Sem setFullScreen solto: a normalização sai pelo leave-html-full-screen.
    expect(window.setFullScreen).not.toHaveBeenCalled()
  })
})
