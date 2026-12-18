// Entrypoint do frontend do Kolnd Hub (Tauri 2) empacotado em dist/.
//
// Em produção o Tauri embute todo o conteúdo de `dist/` (incluindo `src/`
// copiado para cá), então os imports relativos `./src/...` e os links do
// index.html usam apenas arquivos dentro de `dist/`, sem servidor externo.
// Em desenvolvimento o servidor `scripts/serve-dev.ps1` expõe `dist/` na raiz
// de http://localhost:1420/ (devUrl do tauri.conf.json) com o mesmo layout.
// O shell monta topbar, mega menu, busca global, ajuda contextual, banner de
// atualização e as telas existentes.

import { createActionHelp } from './src/components/actionHelp.mjs'
import { createTitlebar } from './src/components/titlebar.mjs'
import { createToast, createToastRegion } from './src/components/toast.mjs'
import { createBigPicture } from './src/screens/bigPicture/bigPicture.mjs'
import { createTopbar } from './src/navigation/topbar.mjs'
import { createMegaMenu } from './src/navigation/megaMenu.mjs'
import { createGlobalSearch } from './src/navigation/globalSearch.mjs'
import { resolveNavigationTarget } from './src/navigation/navigation.mjs'
import {
  createShellPageErrors,
  describeShellPageError,
  runShellScreenStart
} from './src/navigation/shellErrors.mjs'
import { createLibraryScreen } from './src/screens/library/libraryScreen.mjs'
import { createMeuPcScreen } from './src/screens/meuPc/meuPcScreen.mjs'
import { createSettingsScreen } from './src/screens/settings/settingsScreen.mjs'
import { createIaPage } from './src/screens/ia/iaPage.mjs'
import { createAbsolemClient } from './src/screens/ia/absolemClient.mjs'
import { createOrganizadorScreen } from './src/screens/organizer/organizador.mjs'
import { createChatScreen } from './src/screens/chat/chatScreen.mjs'
import { createUpdateBanner } from './src/screens/updates/updateBanner.mjs'

const APP_VERSION = '1.5.0'
const PAGE_IDS = [
  'biblioteca',
  'chat',
  'inicializacao',
  'ia',
  'organizador',
  'settings',
  'dashboard'
]

function boot() {
  const doc = document
  const win = window

  const titlebarHost = doc.getElementById('titlebar')
  const topbarHost = doc.getElementById('topbar')
  const megaHost = doc.getElementById('megamenu-host')
  const updateHost = doc.getElementById('update-banner-host')
  const mainEl = doc.getElementById('kolnd-main')
  const searchHost = doc.getElementById('search-host')
  if (!titlebarHost || !topbarHost || !megaHost || !updateHost || !mainEl || !searchHost) {
    throw new Error('Estrutura HTML do shell não encontrada em dist/index.html.')
  }

  const pageHosts = new Map()
  for (const page of PAGE_IDS) {
    const host = doc.getElementById(`page-${page}`)
    if (host) pageHosts.set(page, host)
  }

  const state = {
    currentPage: null,
    megaOpen: false,
    search: null,
    library: null,
    meuPc: null,
    settings: null,
    ia: null,
    organizer: null,
    chat: null,
    bigPicture: null
  }

  // Ajuda contextual global (botões com helpId disparam kolnd:action-help).
  createActionHelp({ doc, win })

  // Região de toasts do shell (erros do Big Picture fora do overlay etc.).
  const toastRegion = createToastRegion({ doc, container: doc.body })
  function showShellToast(kind, message) {
    try {
      createToast({ doc, win, kind, message, duration: 4000, container: toastRegion })
    } catch {
      // feedback visual é best-effort
    }
  }

  // Falhas de criação/inicialização das telas nunca são silenciadas: o host
  // da página recebe um ErrorState acessível com "Tentar novamente" que
  // descarta a tela quebrada e repete o createX/start.
  const pageErrors = createShellPageErrors({
    doc,
    win,
    pageHosts,
    showToast: showShellToast
  })
  const PAGE_STATE_KEYS = {
    biblioteca: 'library',
    inicializacao: 'meuPc',
    ia: 'ia',
    organizador: 'organizer',
    settings: 'settings',
    chat: 'chat'
  }

  // Titlebar custom (janela sem decorações nativas): marca, arraste e
  // controles Minimizar/Maximizar/Fechar via comandos Tauri do backend.
  createTitlebar({ doc, win, container: titlebarHost })

  const topbar = createTopbar({
    doc,
    container: topbarHost,
    currentPage: 'biblioteca',
    menuId: 'kolnd-megamenu',
    onNavigate: (page) => {
      navigate(page)
    },
    onOpenSearch: () => {
      openSearch()
    },
    onOpenOrganizer: () => {
      navigate('organizador')
    },
    onEnterBigPicture: () => {
      closeMega()
      void state.bigPicture?.enter()
    },
    onToggleMenu: () => {
      toggleMega()
    }
  })

  const megaMenu = createMegaMenu({
    doc,
    container: megaHost,
    id: 'kolnd-megamenu',
    currentPage: 'biblioteca',
    version: APP_VERSION,
    onNavigate: (page) => {
      navigate(page)
    },
    onOpenSearch: () => {
      openSearch()
    },
    onEnterBigPicture: () => {
      void state.bigPicture?.enter()
    },
    onExit: () => {
      // Encerramento explícito pelo backend (equivalente ao "Sair" da bandeja).
      void invokeBackend('app_shutdown').catch(() => {})
    },
    onClose: () => {
      closeMega()
    }
  })

  // Modo Big Picture: overlay em tela cheia controlado pelo backend Rust
  // (janela/tela cheia/monitor) e por eventos (`big-picture:*`, inclusive do
  // atalho global). O shell fica inerte e o WebView do Chat é escondido
  // enquanto o overlay está aberto.
  const appRoot = doc.getElementById('app')
  let chatHiddenForBigPicture = false

  function setShellHidden(hidden) {
    if (!appRoot) return
    if (hidden) {
      appRoot.setAttribute('inert', '')
      appRoot.setAttribute('aria-hidden', 'true')
    } else {
      appRoot.removeAttribute('inert')
      appRoot.removeAttribute('aria-hidden')
    }
  }

  state.bigPicture = createBigPicture({
    doc,
    win,
    container: doc.body,
    invoke: invokeBackend,
    onOpen: () => {
      closeMega()
      // O Big Picture manda na tela cheia/janela: sai antes do overlay de
      // tela cheia do terminal OpenCode (se ativo) para não empilhar inerts.
      if (state.ia) {
        try {
          state.ia.getOpencodeTerminal?.()?.exitFullscreen?.()
        } catch {
          // best-effort
        }
      }
      if (state.search) {
        try {
          state.search.destroy?.()
        } catch {
          // best-effort
        }
        state.search = null
      }
      setShellHidden(true)
      if (state.currentPage === 'chat' && state.chat) {
        chatHiddenForBigPicture = true
        state.chat.setPageActive(false)
        const tab = state.chat.getActiveTab?.()
        if (tab?.partition) {
          Promise.resolve(state.chat.hidePartition(tab.partition)).catch(() => {})
        }
      }
    },
    onClose: () => {
      setShellHidden(false)
      if (chatHiddenForBigPicture && state.currentPage === 'chat' && state.chat) {
        state.chat.setPageActive(true)
        const sync = () => {
          if (state.currentPage !== 'chat' || !state.chat) return
          Promise.resolve(state.chat.syncBounds(true)).catch(() => {})
        }
        if (typeof win.requestAnimationFrame === 'function') win.requestAnimationFrame(sync)
        else sync()
      }
      chatHiddenForBigPicture = false
    },
    onError: (message) => {
      showShellToast('error', message)
    }
  })
  void runShellScreenStart({
    screen: state.bigPicture,
    onFailure: (error) => {
      showShellToast('error', describeShellPageError(error))
    }
  })

  function invokeBackend(command, args) {
    const globalTauri = win.__TAURI__
    if (globalTauri && typeof globalTauri.core?.invoke === 'function') {
      return args === undefined
        ? Promise.resolve(globalTauri.core.invoke(command))
        : Promise.resolve(globalTauri.core.invoke(command, args))
    }
    const internals = win.__TAURI_INTERNALS__
    if (internals && typeof internals.invoke === 'function') {
      return args === undefined
        ? Promise.resolve(internals.invoke(command))
        : Promise.resolve(internals.invoke(command, args))
    }
    return Promise.resolve(null)
  }

  // Lançamento/parada/estado do Absolem no backend Rust (`app_launch`,
  // `app_stop`, `app_status`), com o caminho resolvido pelo próprio backend.
  const absolem = createAbsolemClient({ invoke: invokeBackend })

  function syncAbsolemStatus(ia = state.ia) {
    const target = ia ?? null
    if (!target) return
    Promise.resolve(absolem.status())
      .then((snapshot) => {
        if (state.ia !== target) return
        const current = target.getState()
        if (current.launching || current.stopping) return
        if (
          current.absolem.status === 'running' &&
          snapshot?.status === 'stopped'
        ) {
          return
        }
        target.setAbsolemState(snapshot)
      })
      .catch(() => {})
  }

  function setMegaOpen(open) {
    const nextOpen = open === true
    state.megaOpen = nextOpen
    if (nextOpen) {
      megaMenu.setCurrentPage(state.currentPage ?? 'biblioteca')
      megaHost.hidden = false
    } else {
      megaHost.hidden = true
    }
    topbar.setMenuOpen(nextOpen)
  }

  function closeMega() {
    if (!state.megaOpen && megaHost.hidden) return
    setMegaOpen(false)
  }

  function toggleMega() {
    setMegaOpen(!state.megaOpen)
  }

  function focusMenuButton() {
    const holder = topbar.getElement()
    if (!holder || typeof holder.querySelector !== 'function') return
    const button = holder.querySelector('[data-topbar-action="menu"]')
    if (button && typeof button.focus === 'function') {
      try {
        button.focus()
      } catch {
        // foco é best-effort
      }
    }
  }

  function openSearch() {
    if (state.search) {
      state.search.focus()
      return
    }
    closeMega()
    state.search = createGlobalSearch({
      doc,
      win,
      container: searchHost,
      onNavigate: (page, details) => {
        navigate(page, details ?? {})
      },
      onClose: () => {
        state.search = null
      }
    })
  }

  function handlePageStartFailure(page, screen, error, target = {}) {
    const key = PAGE_STATE_KEYS[page]
    if (!key) return
    if (screen && state[key] !== screen) return
    if (screen) {
      if (state[key] === screen) state[key] = null
      try {
        screen.destroy?.()
      } catch {
        // best-effort
      }
    }
    pageErrors.show(page, error, {
      autoFocus: state.currentPage === page,
      onRetry: () => {
        pageErrors.clear(page)
        ensurePage(page, target ?? {})
      }
    })
  }

  function startPageScreen(page, screen, target, onStarted) {
    return runShellScreenStart({
      screen,
      onStarted,
      onFailure: (error) => {
        if (state[PAGE_STATE_KEYS[page]] !== screen) return
        handlePageStartFailure(page, screen, error, target)
      }
    })
  }

  function ensurePage(page, target = {}) {
    const key = PAGE_STATE_KEYS[page]
    if (!key) return null
    if (state[key]) return state[key]
    pageErrors.clear(page)
    let screen = null
    try {
      switch (page) {
        case 'biblioteca':
          screen = createLibraryScreen({
            doc,
            win,
            container: pageHosts.get('biblioteca')
          })
          break
        case 'inicializacao':
          screen = createMeuPcScreen({
            doc,
            win,
            container: pageHosts.get('inicializacao')
          })
          break
        case 'settings':
          screen = createSettingsScreen({
            doc,
            win,
            container: pageHosts.get('settings')
          })
          break
        case 'ia':
          // A sub-aba Absolem usa os comandos Rust `app_launch`/`app_stop`
          // (o backend resolve o executável seguro e monitora o processo) e
          // ouve `app:status` para refletir o estado real.
          screen = createIaPage({
            doc,
            win,
            container: pageHosts.get('ia'),
            initialTab: target?.iaTab ?? 'absolem',
            absolemState: { status: 'stopped' },
            onLaunchAbsolem: (args) => absolem.launch(args),
            onStopAbsolem: (appId) => absolem.stop(appId)
          })
          break
        case 'organizador':
          screen = createOrganizadorScreen({
            doc,
            win,
            container: pageHosts.get('organizador')
          })
          break
        case 'chat':
          screen = createChatScreen({
            doc,
            win,
            container: pageHosts.get('chat'),
            onError: () => {}
          })
          break
        default:
          return null
      }
      if (!screen) return null
      state[key] = screen
      if (page === 'ia') syncAbsolemStatus(screen)
      if (page === 'chat') {
        void startPageScreen(page, screen, target, () => {
          if (
            state.chat === screen &&
            state.currentPage === 'chat' &&
            !screen.getState().destroyed
          ) {
            screen.setPageActive(true)
            return screen.syncBounds(true)
          }
          return false
        })
      } else if (typeof screen.start === 'function') {
        void startPageScreen(page, screen, target)
      }
      return screen
    } catch (error) {
      if (screen) {
        try {
          screen.destroy?.()
        } catch {
          // best-effort
        }
      }
      state[key] = null
      handlePageStartFailure(page, null, error, target)
      return null
    }
  }

  function navigate(page, details = {}) {
    const target = resolveNavigationTarget({
      page,
      iaTab: details?.iaTab,
      absolemTab: details?.absolemTab
    })
    if (!target) return false
    const nextPage = target.page
    const previousPage = state.currentPage
    const host = pageHosts.get(nextPage)
    if (!host) return false

    if (previousPage === 'chat' && nextPage !== 'chat' && state.chat) {
      state.chat.setPageActive(false)
      const activeTab = state.chat.getActiveTab()
      if (activeTab?.partition) {
        Promise.resolve(state.chat.hidePartition(activeTab.partition)).catch(() => {})
      }
    }

    for (const [id, pageHost] of pageHosts) {
      pageHost.hidden = id !== nextPage
    }
    state.currentPage = nextPage
    mainEl.classList.toggle('kolnd-app__main--fill', nextPage === 'chat')
    topbar.setCurrentPage(nextPage)
    megaMenu.setCurrentPage(nextPage)

    const chatWasCreated = state.chat !== null
    ensurePage(nextPage, target)

    if (nextPage === 'ia' && target.iaTab && state.ia) {
      state.ia.selectTab(target.iaTab, { focus: false, source: details?.source ?? 'ui' })
    }

    if (nextPage === 'ia' && state.ia) {
      // Reconcilia o estado do Absolem ao reabrir a aba (além do evento).
      syncAbsolemStatus(state.ia)
    }

    if (nextPage === 'chat' && state.chat) {
      state.chat.setPageActive(true)
      if (chatWasCreated) {
        const sync = () => {
          if (state.currentPage !== 'chat' || !state.chat) return
          Promise.resolve(state.chat.syncBounds(true)).catch(() => {})
        }
        if (typeof win.requestAnimationFrame === 'function') {
          win.requestAnimationFrame(sync)
        } else {
          sync()
        }
      }
    }
    return true
  }

  // Atalhos globais: '/' abre a busca (fora de campos editáveis/modais) e
  // Esc fecha o mega menu devolvendo o foco ao botão "Mais".
  function isEditableTarget(target) {
    if (!target || typeof target !== 'object') return false
    if (target.isContentEditable === true) return true
    const tag = typeof target.tagName === 'string' ? target.tagName : ''
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT'
  }

  doc.addEventListener('keydown', (event) => {
    if (event.defaultPrevented) return
    if (state.bigPicture?.getState?.().open) return
    if (event.key === 'Escape' && state.megaOpen) {
      event.preventDefault()
      closeMega()
      focusMenuButton()
      return
    }
    if (
      event.key === '/' &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.altKey &&
      !state.search &&
      !isEditableTarget(event.target) &&
      !doc.querySelector('.kolnd-modal')
    ) {
      event.preventDefault()
      openSearch()
    }
  })

  // Clique fora do mega menu fecha o painel (sem focar o botão).
  doc.addEventListener(
    'click',
    (event) => {
      if (!state.megaOpen) return
      const target = event.target
      if (target && typeof megaHost.contains === 'function' && megaHost.contains(target)) return
      const holder = topbar.getElement()
      if (holder && typeof holder.contains === 'function' && holder.contains(target)) return
      closeMega()
    },
    true
  )

  // Banner de atualização (checagem silenciosa; sem invoke no navegador puro).
  const updateBanner = createUpdateBanner({
    doc,
    win,
    container: updateHost
  })
  Promise.resolve(updateBanner.start()).catch(() => {})

  const bootStatus = doc.getElementById('kolnd-boot-status')
  if (bootStatus && typeof bootStatus.remove === 'function') bootStatus.remove()

  navigate('biblioteca')

  // Inspeção manual no console durante o desenvolvimento (sem telemetria).
  win.__kolndApp = {
    navigate,
    openSearch,
    openBigPicture: () => state.bigPicture?.enter(),
    getState: () => ({
      currentPage: state.currentPage,
      megaOpen: state.megaOpen,
      hasSearch: Boolean(state.search),
      bigPictureOpen: Boolean(state.bigPicture?.getState?.().open),
      created: {
        biblioteca: Boolean(state.library),
        chat: Boolean(state.chat),
        inicializacao: Boolean(state.meuPc),
        ia: Boolean(state.ia),
        organizador: Boolean(state.organizer),
        settings: Boolean(state.settings)
      }
    })
  }
}

function renderFatal(error) {
  const main = document.getElementById('kolnd-main')
  const message =
    error && typeof error.message === 'string' && error.message.trim()
      ? error.message.trim()
      : 'Erro desconhecido ao carregar o frontend.'
  if (!main) return
  main.replaceChildren()
  const box = document.createElement('section')
  box.className = 'kolnd-app__fatal surface-card'
  box.setAttribute('role', 'alert')
  const title = document.createElement('h1')
  title.textContent = 'Não foi possível carregar a interface'
  const text = document.createElement('p')
  text.textContent = message
  box.append(title, text)
  main.append(box)
}

try {
  boot()
} catch (error) {
  renderFatal(error)
}
