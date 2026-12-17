// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ReactNode } from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import type { GameSuspensionStatus } from '../../shared/gameSuspension'
import App from './App'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const mocks = vi.hoisted(() => ({
  processUpdate: null as
    null | ((processes: Array<{ name: string; id: number; path: string }>) => void),
  unsubscribeProcess: vi.fn(),
  onProcessWatchUpdate: vi.fn(),
  startProcessWatch: vi.fn(async () => ({ ok: true })),
  stopProcessWatch: vi.fn(async () => ({ ok: true })),
  systemRunningProcesses: vi.fn(async () => []),
  onStatusChanged: vi.fn(() => vi.fn()),
  logPageView: vi.fn(async () => ({ success: true })),
  checkForUpdates: vi.fn(async () => ({
    ok: false,
    release: null,
    updateAvailable: false,
    canAutoInstall: false
  })),
  whatsNew: vi.fn(async () => ({ release: null })),
  kloudGamesStatus: vi.fn(async () => ({
    installed: true,
    exePath: null,
    msiPath: null,
    dir: '',
    running: false
  })),
  getAllStatus: vi.fn(async () => ({})),
  systemPcName: vi.fn(async () => 'PC-TESTE'),
  startupList: vi.fn(async () => []),
  startupToggle: vi.fn(async () => ({ success: true, status: 'enabled' })),
  getLaunchKloudOnStart: vi.fn(async () => false),
  previewAppIcon: vi.fn(async () => ({ success: false })),
  bigPictureEnter: vi.fn(
    async (): Promise<{ ok: boolean; error?: string; monitorId?: string }> => ({ ok: true })
  ),
  bigPictureExit: vi.fn(async () => ({ ok: true })),
  bigPictureStatus: vi.fn(async () => ({ active: false })),
  onBigPictureFullscreenChanged: vi.fn(() => vi.fn()),
  gameSuspensionChange: null as null | ((status: unknown) => void),
  getGameSuspension: vi.fn(async (): Promise<GameSuspensionStatus> => ({
    prefs: { enabled: false, notifyOnEnter: false },
    suspended: false,
    since: null,
    gameCount: 0,
    skipped: { 'ram-auto': 0, saude: 0 },
    lastSession: null
  })),
  onGameSuspensionChange: vi.fn((callback: (status: unknown) => void) => {
    mocks.gameSuspensionChange = callback
    return vi.fn()
  }),
  hubUiCommandCallback: null as null | ((command: unknown) => void),
  unsubscribeHubUiCommand: vi.fn(),
  onHubUiCommand: vi.fn(),
  reportHubPage: vi.fn(async () => ({ success: true })),
  settingsOpenSections: [] as string[],
  canRunRequests: [] as number[]
}))

vi.mock('./components/Layout', async () => {
  const React = await import('react')
  return {
    Layout: ({
      children,
      onEnterBigPicture,
      onNavigate
    }: {
      children?: ReactNode
      onEnterBigPicture?: () => void
      onNavigate?: (page: 'chat') => void
    }) =>
      React.createElement(
        'div',
        null,
        onEnterBigPicture
          ? React.createElement(
              'button',
              { type: 'button', 'data-testid': 'enter-big-picture', onClick: onEnterBigPicture },
              'Big Picture'
            )
          : null,
        onNavigate
          ? React.createElement(
              'button',
              { type: 'button', 'data-testid': 'navigate-chat', onClick: () => onNavigate('chat') },
              'Chat'
            )
          : null,
        children
      )
  }
})
vi.mock('./components/Dashboard', async () => {
  const React = await import('react')
  return { Dashboard: () => React.createElement('div', { 'data-testid': 'dashboard' }) }
})
vi.mock('./components/Chat', async () => {
  const React = await import('react')
  return { Chat: () => React.createElement('div', { 'data-testid': 'chat' }) }
})
// A navegação por `page.open` cai no lazy real; aqui basta um alvo estável.
vi.mock('./components/Biblioteca', async () => {
  const React = await import('react')
  return {
    Biblioteca: ({
      openCanRunRequest,
      onCanRunRequestConsumed
    }: {
      openCanRunRequest?: number | null
      onCanRunRequestConsumed?: () => void
    }) => {
      React.useEffect(() => {
        if (!openCanRunRequest) return
        mocks.canRunRequests.push(openCanRunRequest)
        onCanRunRequestConsumed?.()
      }, [openCanRunRequest, onCanRunRequestConsumed])
      return React.createElement('div', { 'data-testid': 'biblioteca' })
    }
  }
})
// Configurações só precisa expor o pedido de seção; o conteúdo real é grande.
vi.mock('./components/Settings', async () => {
  const React = await import('react')
  return {
    Settings: ({
      openSection,
      onOpenSectionConsumed
    }: {
      openSection?: { section: string; seq: number } | null
      onOpenSectionConsumed?: () => void
    }) => {
      React.useEffect(() => {
        if (!openSection) return
        mocks.settingsOpenSections.push(openSection.section)
        onOpenSectionConsumed?.()
      }, [openSection, onOpenSectionConsumed])
      return React.createElement('div', { 'data-testid': 'settings' })
    }
  }
})
vi.mock('./components/LoadingScreen', async () => {
  const React = await import('react')
  return {
    LoadingScreen: ({ onReady }: { onReady?: () => void }) => {
      // O shell (e o botão Big Picture) só aparece depois que a loading
      // termina; nos testes o ready é imediato para não esperar animação.
      React.useEffect(() => {
        onReady?.()
      }, [onReady])
      return React.createElement('div', null, 'carregando')
    }
  }
})
vi.mock('./components/ErrorBoundary', async () => {
  const React = await import('react')
  return {
    ErrorBoundary: ({ children }: { children?: ReactNode }) =>
      React.createElement('div', null, children)
  }
})
vi.mock('framer-motion', async () => {
  const React = await import('react')
  const passthrough = ({ children }: { children?: ReactNode }) =>
    React.createElement(React.Fragment, null, children)
  return { AnimatePresence: passthrough, motion: { div: passthrough } }
})
vi.mock('./lib/motion', () => ({ useReducedMotion: () => true }))
vi.mock('./lib/hubConfig', () => ({
  loadAppConfigs: vi.fn(async () => []),
  saveAppConfigs: vi.fn(async () => undefined),
  loadImportanceMap: vi.fn(async () => ({})),
  loadAppSections: vi.fn(async () => []),
  saveAppSections: vi.fn(async () => undefined)
}))

// O shell do Big Picture é testado à parte; aqui basta uma biblioteca vazia e
// estável para o overlay montar sem tocar nas IPCs de jogos.
vi.mock('./hooks/useBigPictureLibrary', () => ({
  useBigPictureLibrary: () => ({
    games: [],
    icons: {},
    covers: {},
    banners: {},
    runningIds: new Set<string>(),
    loading: false,
    error: null,
    reload: vi.fn(async () => undefined),
    ensureIcons: vi.fn(),
    ensureCovers: vi.fn(),
    ensureBanners: vi.fn(),
    refreshCover: vi.fn()
  })
}))

let container: HTMLDivElement
let root: Root
let mounted: boolean
let visibility: DocumentVisibilityState

beforeEach(() => {
  vi.clearAllMocks()
  mocks.processUpdate = null
  mocks.onProcessWatchUpdate.mockImplementation((callback) => {
    mocks.processUpdate = callback
    return mocks.unsubscribeProcess
  })
  mocks.hubUiCommandCallback = null
  mocks.settingsOpenSections = []
  mocks.canRunRequests = []
  mocks.onHubUiCommand.mockImplementation((callback: (command: unknown) => void) => {
    mocks.hubUiCommandCallback = callback
    return mocks.unsubscribeHubUiCommand
  })
  ;(window as unknown as { api: Record<string, unknown> }).api = {
    onProcessWatchUpdate: mocks.onProcessWatchUpdate,
    startProcessWatch: mocks.startProcessWatch,
    stopProcessWatch: mocks.stopProcessWatch,
    systemRunningProcesses: mocks.systemRunningProcesses,
    onStatusChanged: mocks.onStatusChanged,
    logPageView: mocks.logPageView,
    checkForUpdates: mocks.checkForUpdates,
    whatsNew: mocks.whatsNew,
    kloudGamesStatus: mocks.kloudGamesStatus,
    getAllStatus: mocks.getAllStatus,
    systemPcName: mocks.systemPcName,
    startupList: mocks.startupList,
    startupToggle: mocks.startupToggle,
    getLaunchKloudOnStart: mocks.getLaunchKloudOnStart,
    previewAppIcon: mocks.previewAppIcon,
    bigPictureEnter: mocks.bigPictureEnter,
    bigPictureExit: mocks.bigPictureExit,
    bigPictureStatus: mocks.bigPictureStatus,
    onBigPictureFullscreenChanged: mocks.onBigPictureFullscreenChanged,
    getGameSuspension: mocks.getGameSuspension,
    onGameSuspensionChange: mocks.onGameSuspensionChange,
    onHubUiCommand: mocks.onHubUiCommand,
    reportHubPage: mocks.reportHubPage
  }
  visibility = 'visible'
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    get: () => visibility
  })
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  mounted = true
})

afterEach(() => {
  if (mounted) act(() => root.unmount())
  container.remove()
  delete (window as unknown as { api?: unknown }).api
})

describe('App — checagem de atualização adiada pela suspensão', () => {
  it('suspenso no mount não checa; retomada checa uma única vez', async () => {
    mocks.getGameSuspension.mockResolvedValue({
      prefs: { enabled: true, notifyOnEnter: false },
      suspended: true,
      since: '2026-12-04T12:00:00.000Z',
      gameCount: 1,
      skipped: { 'ram-auto': 0, saude: 0 },
      lastSession: null
    })

    await act(async () => {
      root.render(<App />)
      await Promise.resolve()
    })
    expect(mocks.checkForUpdates).not.toHaveBeenCalled()

    await act(async () => {
      mocks.gameSuspensionChange?.({
        prefs: { enabled: true, notifyOnEnter: false },
        suspended: false,
        since: null,
        gameCount: 0,
        skipped: { 'ram-auto': 0, saude: 0 },
        lastSession: null
      })
      await Promise.resolve()
    })
    expect(mocks.checkForUpdates).toHaveBeenCalledTimes(1)

    // Nova transição (outra sessão) não repete: é 1× por abertura.
    await act(async () => {
      mocks.gameSuspensionChange?.({
        prefs: { enabled: true, notifyOnEnter: false },
        suspended: true,
        since: '2026-12-04T13:00:00.000Z',
        gameCount: 1,
        skipped: { 'ram-auto': 0, saude: 0 },
        lastSession: null
      })
      mocks.gameSuspensionChange?.({
        prefs: { enabled: true, notifyOnEnter: false },
        suspended: false,
        since: null,
        gameCount: 0,
        skipped: { 'ram-auto': 0, saude: 0 },
        lastSession: null
      })
      await Promise.resolve()
    })
    expect(mocks.checkForUpdates).toHaveBeenCalledTimes(1)
  })
})

describe('App — consumidor do agendador de processos', () => {
  it('assina uma única vez com 15 s e limpa no unmount', async () => {
    await act(async () => {
      root.render(<App />)
    })

    expect(mocks.onProcessWatchUpdate).toHaveBeenCalledTimes(1)
    expect(mocks.startProcessWatch).toHaveBeenCalledTimes(1)
    expect(mocks.startProcessWatch).toHaveBeenCalledWith('app:background-processes', 15000)
    expect(mocks.systemRunningProcesses).not.toHaveBeenCalled()

    act(() => root.unmount())
    mounted = false

    expect(mocks.unsubscribeProcess).toHaveBeenCalledTimes(1)
    expect(mocks.stopProcessWatch).toHaveBeenCalledWith('app:background-processes')
  })

  it('re-registra no visibilitychange sem criar nova assinatura', async () => {
    await act(async () => {
      root.render(<App />)
    })

    visibility = 'hidden'
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'))
    })
    expect(mocks.startProcessWatch).toHaveBeenLastCalledWith('app:background-processes', 60000)

    visibility = 'visible'
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'))
    })
    expect(mocks.startProcessWatch).toHaveBeenLastCalledWith('app:background-processes', 15000)
    expect(mocks.startProcessWatch).toHaveBeenCalledTimes(3)
    expect(mocks.onProcessWatchUpdate).toHaveBeenCalledTimes(1)
  })

  it('recebe o push do main e atualiza o estado sem consultar systemRunningProcesses', async () => {
    await act(async () => {
      root.render(<App />)
    })

    act(() => {
      mocks.processUpdate?.([{ name: 'steam', id: 10, path: 'C:\\Steam\\steam.exe' }])
    })

    expect(mocks.processUpdate).toBeTypeOf('function')
    expect(mocks.systemRunningProcesses).not.toHaveBeenCalled()
  })
})

describe('App — controle local de UI', () => {
  async function mountApp(): Promise<void> {
    await act(async () => {
      root.render(<App />)
      await Promise.resolve()
    })
  }

  async function sendHubCommand(command: unknown): Promise<void> {
    await act(async () => {
      mocks.hubUiCommandCallback?.(command)
      await Promise.resolve()
    })
  }

  it('abre uma página válida, reporta a navegação e limpa a assinatura', async () => {
    await mountApp()

    expect(mocks.onHubUiCommand).toHaveBeenCalledTimes(1)
    expect(mocks.reportHubPage).toHaveBeenCalledTimes(1)
    expect(mocks.reportHubPage).toHaveBeenLastCalledWith('dashboard')

    await sendHubCommand({ kind: 'page.open', page: 'biblioteca' })

    expect(container.querySelector('[data-testid="biblioteca"]')).not.toBeNull()
    expect(mocks.reportHubPage).toHaveBeenCalledTimes(2)
    expect(mocks.reportHubPage).toHaveBeenLastCalledWith('biblioteca')

    act(() => root.unmount())
    mounted = false
    expect(mocks.unsubscribeHubUiCommand).toHaveBeenCalledTimes(1)
  })

  it('rejeita chat e ignora payloads inválidos', async () => {
    await mountApp()
    mocks.reportHubPage.mockClear()

    await sendHubCommand({ kind: 'page.open', page: 'chat' })
    await sendHubCommand({ kind: 'page.open', page: 'pagina-livre' })
    await sendHubCommand({ kind: 'settings.open', section: 'chat' })
    await sendHubCommand({ kind: 'settings.open' })
    await sendHubCommand({ kind: 'library.canRunX' })

    expect(container.querySelector('[data-testid="dashboard"]')).not.toBeNull()
    expect(container.querySelector('[data-testid="chat"]')).toBeNull()
    expect(container.querySelector('[data-testid="biblioteca"]')).toBeNull()
    expect(container.querySelector('[data-testid="settings"]')).toBeNull()
    expect(mocks.settingsOpenSections).toEqual([])
    expect(mocks.canRunRequests).toEqual([])
    expect(mocks.reportHubPage).not.toHaveBeenCalled()
  })

  it('settings.open navega para Configurações e entrega a seção pedida', async () => {
    await mountApp()
    mocks.reportHubPage.mockClear()

    await sendHubCommand({ kind: 'settings.open', section: 'desempenho' })

    expect(container.querySelector('[data-testid="settings"]')).not.toBeNull()
    expect(container.querySelector('[data-testid="dashboard"]')).toBeNull()
    expect(mocks.settingsOpenSections).toEqual(['desempenho'])
    expect(mocks.reportHubPage).toHaveBeenLastCalledWith('settings')
  })

  it('library.canRun navega para a Biblioteca e pede a abertura do modal', async () => {
    await mountApp()
    mocks.reportHubPage.mockClear()

    await sendHubCommand({ kind: 'library.canRun' })

    expect(container.querySelector('[data-testid="biblioteca"]')).not.toBeNull()
    expect(container.querySelector('[data-testid="dashboard"]')).toBeNull()
    expect(mocks.canRunRequests).toEqual([1])
    expect(mocks.reportHubPage).toHaveBeenLastCalledWith('biblioteca')
  })

  it('não reporta a página Chat nem pela navegação normal', async () => {
    await mountApp()
    mocks.reportHubPage.mockClear()

    await act(async () => {
      container
        .querySelector('[data-testid="navigate-chat"]')
        ?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      await Promise.resolve()
    })

    expect(container.querySelector('[data-testid="chat"]')).not.toBeNull()
    expect(mocks.reportHubPage).not.toHaveBeenCalled()
  })
})

describe('App — Big Picture', () => {
  function enterButton(): HTMLElement | null {
    return container.querySelector<HTMLElement>('[data-testid="enter-big-picture"]')
  }

  async function clickEnter(): Promise<void> {
    await act(async () => {
      enterButton()?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
  }

  it('o botão chama bigPictureEnter e monta o overlay', async () => {
    await act(async () => {
      root.render(<App />)
    })

    expect(enterButton()).not.toBeNull()
    await clickEnter()

    expect(mocks.bigPictureEnter).toHaveBeenCalledTimes(1)
    expect(container.querySelector('[data-testid="big-picture"]')).not.toBeNull()
  })

  it('Esc abre o menu de opções e sair pelo item chama bigPictureExit depois da animação', async () => {
    await act(async () => {
      root.render(<App />)
    })
    await clickEnter()

    // Esc durante a entrada só pula a transição (não sai, não abre o menu).
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    })
    expect(container.querySelector('[data-testid="big-picture-options"]')).toBeNull()
    expect(mocks.bigPictureExit).not.toHaveBeenCalled()

    // Com o modo ativo, Esc abre o menu de opções.
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    })
    expect(container.querySelector('[data-testid="big-picture-options"]')).not.toBeNull()
    expect(mocks.bigPictureExit).not.toHaveBeenCalled()

    const exitItem = container.querySelector<HTMLElement>('[data-option-id="exit"]')
    expect(exitItem).not.toBeNull()
    await act(async () => {
      exitItem?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 300))
    })

    expect(mocks.bigPictureExit).toHaveBeenCalledTimes(1)
    expect(container.querySelector('[data-testid="big-picture"]')).toBeNull()
  })

  it('erro ao entrar mostra toast e não monta o overlay', async () => {
    mocks.bigPictureEnter.mockResolvedValueOnce({ ok: false, error: 'sem monitor' })
    await act(async () => {
      root.render(<App />)
    })

    await clickEnter()

    expect(container.textContent).toContain('Não foi possível abrir o Big Picture: sem monitor')
    expect(container.querySelector('[data-testid="big-picture"]')).toBeNull()
  })
})
