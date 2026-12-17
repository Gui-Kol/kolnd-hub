// Tela Chat do Kolnd Hub (Task 17) — WebView2 com sessões isoladas.
//
// Vanilla ESM sem dependências (mesma decisão das Tasks 08–16). O WebView2 de
// cada guest (Go Live e WhatsApp Web) é um WebView filho nativo criado pelo
// backend Rust (`src-tauri/src/chat/`): o renderer nunca informa URL, origem ou
// pasta de sessão — só a partição (`persist:golive`/`persist:whatsapp`) e a
// geometria da área visível na janela principal.
//
// Trocar de aba NÃO destrói o WebView: a tela mantém os dois painéis no DOM,
// apenas esconde o guest inativo (`chat_webview_set_visible`) e reposiciona o
// ativo (`chat_webview_set_bounds`). Assim cookies/localStorage de cada
// partição continuam isolados e a sessão permanece montada entre as abas.
//
// Task 19: não lidas vêm do título do site (calculadas no backend, nunca o
// título), viram badge na aba (`•`/número/`9+`) e som local quando aumentam;
// o `lastPath` da última sala é lido do backend ao iniciar a tela.

import {
  CHAT_NOTIFICATION_SOUND_SRC,
  applyChatUnreadAriaLabel,
  createChatUnreadBadge,
  createChatUnreadController,
  listenTauriEvent,
  normalizeChatLastPath
} from './chatNotifications.mjs'
import {
  CHAT_LOAD_ERROR_EVENT,
  CHAT_LOAD_STATE_EVENT,
  CHAT_OFFLINE_BANNER_TEXT,
  clearElement,
  createChatErrorPanel,
  normalizeChatErrorPartition,
  normalizeChatErrorPayload,
  normalizeChatErrorSnapshot,
  normalizeChatLoadStateEvent,
  shouldRecoverOnOnline,
  shouldShowOfflineBanner
} from './chatErrors.mjs'

export const CHAT_PARTITION_GOLIVE = 'persist:golive'
export const CHAT_PARTITION_WHATSAPP = 'persist:whatsapp'
export const CHAT_PARTITION_IDS = Object.freeze([CHAT_PARTITION_GOLIVE, CHAT_PARTITION_WHATSAPP])

export const CHAT_TABS = Object.freeze([
  Object.freeze({
    id: 'golive',
    partition: CHAT_PARTITION_GOLIVE,
    label: 'Go Live',
    origin: 'https://golive.nemtudo.me',
    webviewLabel: 'Chat do Go Live'
  }),
  Object.freeze({
    id: 'whatsapp',
    partition: CHAT_PARTITION_WHATSAPP,
    label: 'WhatsApp',
    origin: 'https://web.whatsapp.com',
    webviewLabel: 'Chat do WhatsApp Web'
  })
])

// Nomes dos comandos Tauri (equivalentes aos canais `chat:*` do Electron; o
// Tauri não aceita `:` no nome do comando).
export const CHAT_COMMANDS = Object.freeze({
  ensure: 'chat_webview_ensure',
  setBounds: 'chat_webview_set_bounds',
  setVisible: 'chat_webview_set_visible',
  inspectAllowed: 'chat_inspect_allowed',
  openDevtools: 'chat_open_devtools',
  prefsGet: 'chat_prefs_get',
  unreadGet: 'chat_unread_get',
  errorStateGet: 'chat_error_state_get',
  loadRetry: 'chat_load_retry',
  restart: 'chat_restart',
  openInBrowser: 'chat_open_in_browser'
})

// Mesmo limite do backend (`CHAT_BOUNDS_LIMIT` em `ipc/chat.rs`).
export const CHAT_BOUNDS_LIMIT = 100000

// ── Lógica pura (testada em `chatScreen.test.mjs`) ──────────────────────────

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value)
}

/** Resolve a aba/partição a partir de `'golive'`, `'whatsapp'` ou `persist:*`. */
export function getChatTab(value) {
  if (typeof value !== 'string') return null
  return (
    CHAT_TABS.find((tab) => tab.id === value) ??
    CHAT_TABS.find((tab) => tab.partition === value) ??
    null
  )
}

/** Allowlist fechada de partições aceitas pelo backend. */
export function isChatPartition(value) {
  return typeof value === 'string' && CHAT_PARTITION_IDS.includes(value)
}

/**
 * Converte o retângulo do placeholder no DOM (pixels CSS/lógicos) para a
 * geometria do WebView filho, recortada pela viewport e arredondada. Devolve
 * `null` para entrada inválida/viewport degenerada. `visible` só é `true`
 * quando sobra ao menos 1×1 px visível.
 */
export function computeWebviewBounds(rect, viewport) {
  if (!isRecord(rect) || !isRecord(viewport)) return null
  const { left, top, width, height } = rect
  const viewWidth = viewport.width
  const viewHeight = viewport.height
  if (![left, top, width, height, viewWidth, viewHeight].every(isFiniteNumber)) return null
  if (viewWidth <= 0 || viewHeight <= 0) return null

  const clampedLeft = Math.max(0, Math.min(viewWidth, left))
  const clampedTop = Math.max(0, Math.min(viewHeight, top))
  const clampedRight = Math.max(clampedLeft, Math.min(viewWidth, left + Math.max(0, width)))
  const clampedBottom = Math.max(clampedTop, Math.min(viewHeight, top + Math.max(0, height)))

  const x = Math.min(CHAT_BOUNDS_LIMIT, Math.round(clampedLeft))
  const y = Math.min(CHAT_BOUNDS_LIMIT, Math.round(clampedTop))
  const right = Math.min(CHAT_BOUNDS_LIMIT, Math.round(clampedRight))
  const bottom = Math.min(CHAT_BOUNDS_LIMIT, Math.round(clampedBottom))
  const boundsWidth = Math.max(0, right - x)
  const boundsHeight = Math.max(0, bottom - y)
  const visible = boundsWidth >= 1 && boundsHeight >= 1
  return { x, y, width: boundsWidth, height: boundsHeight, visible }
}

/** Monta o payload estrito de `chat_webview_set_bounds`. */
export function buildBoundsPayload(partition, bounds, visible) {
  if (!isChatPartition(partition) || !isRecord(bounds) || typeof visible !== 'boolean') return null
  const { x, y, width, height } = bounds
  if (![x, y, width, height].every(isFiniteNumber)) return null
  if (x < -CHAT_BOUNDS_LIMIT || x > CHAT_BOUNDS_LIMIT) return null
  if (y < -CHAT_BOUNDS_LIMIT || y > CHAT_BOUNDS_LIMIT) return null
  if (width < 0 || width > CHAT_BOUNDS_LIMIT) return null
  if (height < 0 || height > CHAT_BOUNDS_LIMIT) return null
  return { partition, x, y, width, height, visible }
}

/** Monta o payload estrito de `chat_webview_set_visible`. */
export function buildVisiblePayload(partition, visible) {
  if (!isChatPartition(partition) || typeof visible !== 'boolean') return null
  return { partition, visible }
}

/** Valida a resposta estruturada do IPC: devolve `data` ou lança `Error`. */
export function unwrapIpcResponse(response) {
  if (!isRecord(response)) throw new Error('Resposta inválida do aplicativo.')
  if (response.success !== true) {
    const message =
      typeof response.error?.message === 'string' && response.error.message.trim()
        ? response.error.message
        : 'Não foi possível concluir a ação.'
    throw new Error(message)
  }
  return response.data
}

/** Resolve o `invoke` do Tauri 2 (com ou sem `withGlobalTauri`). */
export function createTauriInvoke(win) {
  const globalTauri = win?.__TAURI__
  if (globalTauri && typeof globalTauri.core?.invoke === 'function') {
    return (command, args) => globalTauri.core.invoke(command, args)
  }
  const internals = win?.__TAURI_INTERNALS__
  if (internals && typeof internals.invoke === 'function') {
    return (command, args) => internals.invoke(command, args)
  }
  return null
}

// ── Controlador da tela ─────────────────────────────────────────────────────

let nextChatScreenId = 0

function defaultViewport(win, doc) {
  const width = typeof win.innerWidth === 'number' ? win.innerWidth : 0
  const height = typeof win.innerHeight === 'number' ? win.innerHeight : 0
  if (width > 0 && height > 0) return { width, height }
  const root = doc?.documentElement
  return {
    width: typeof root?.clientWidth === 'number' ? root.clientWidth : 0,
    height: typeof root?.clientHeight === 'number' ? root.clientHeight : 0
  }
}

export function createChatScreen({
  doc,
  win,
  container,
  invoke: providedInvoke,
  listenEvent: providedListenEvent,
  soundSrc = CHAT_NOTIFICATION_SOUND_SRC,
  soundEnabled = true,
  initialTab = 'golive',
  onError,
  onUnreadChange
} = {}) {
  if (!doc || !win || !container) {
    throw new Error('createChatScreen requer doc, win e container')
  }
  const invoke = typeof providedInvoke === 'function' ? providedInvoke : createTauriInvoke(win)
  const screenId = ++nextChatScreenId
  const initial = getChatTab(initialTab) ?? CHAT_TABS[0]
  const state = {
    activeTabId: initial.id,
    created: new Set(),
    lastBounds: new Map(),
    destroyed: false,
    status: '',
    lastPath: '',
    // Erro/recarga (Task 20): estado só de sessão, por partição.
    errors: new Map(),
    loadStates: new Map(),
    offline: win.navigator?.onLine === false
  }

  let root = null
  let tablist = null
  const tabButtons = new Map()
  const tabBadges = new Map()
  const panels = new Map()
  const hosts = new Map()
  const errorLayers = new Map()
  const errorPanels = new Map()
  const eventUnsubscribers = []
  let offlineBanner = null
  let offlineRecoveryUsed = false
  let statusEl = null
  let resizeObserver = null
  let rafId = 0

  const unread = createChatUnreadController({
    win,
    doc,
    invoke,
    listenEvent: providedListenEvent,
    soundSrc,
    soundEnabled,
    activePartition: initial.id,
    onUnreadChange: (snapshot, meta) => {
      syncUnreadBadges()
      if (typeof onUnreadChange === 'function') {
        try {
          onUnreadChange(snapshot, meta)
        } catch {
          // callback do shell nunca derruba a tela
        }
      }
    }
  })

  function syncUnreadBadges() {
    for (const tab of CHAT_TABS) {
      const button = tabButtons.get(tab.id)
      const badge = tabBadges.get(tab.id)
      const unreadState = unread.getUnread(tab.partition)
      if (badge) badge.update(unreadState)
      if (button) applyChatUnreadAriaLabel(button, unreadState, tab.label)
    }
  }

  function reportError(message) {
    state.status = typeof message === 'string' ? message : 'Não foi possível carregar o Chat.'
    if (statusEl) {
      statusEl.textContent = state.status
      statusEl.hidden = state.status.length === 0
    }
    if (typeof onError === 'function') {
      try {
        onError(state.status)
      } catch {
        // Callback do shell nunca derruba a tela.
      }
    }
  }

  function clearStatus() {
    state.status = ''
    if (statusEl) {
      statusEl.textContent = ''
      statusEl.hidden = true
    }
  }

  function errorMessage(error, fallback) {
    return error instanceof Error && error.message ? error.message : fallback
  }

  // ── Erro de carga, recarga e offline (Task 20) ────────────────────────────

  function updateOfflineBanner() {
    if (!offlineBanner) return
    offlineBanner.hidden = !shouldShowOfflineBanner({ offline: state.offline })
  }

  function destroyErrorPanel(partition) {
    const panel = errorPanels.get(partition)
    if (panel) {
      panel.destroy()
      errorPanels.delete(partition)
    }
    for (const tab of CHAT_TABS) {
      if (tab.partition !== partition) continue
      const layer = errorLayers.get(tab.id)
      if (!layer) continue
      clearElement(layer)
      layer.hidden = true
    }
  }

  function clearPartitionError(partition) {
    state.errors.delete(partition)
    destroyErrorPanel(partition)
  }

  function renderPartitionError(partition) {
    const error = state.errors.get(partition)
    if (!error) return
    const tab = CHAT_TABS.find((candidate) => candidate.partition === partition)
    if (!tab) return
    const layer = errorLayers.get(tab.id)
    if (!layer) return
    destroyErrorPanel(partition)
    const panel = createChatErrorPanel({
      doc,
      error,
      onRetry: () => {
        void retryLoad(partition)
      },
      onRestart: () => {
        void restartChat(partition)
      },
      onOpenInBrowser: () => {
        void openInBrowser(partition)
      }
    })
    errorPanels.set(partition, panel)
    clearElement(layer)
    layer.appendChild(panel.element)
    layer.hidden = false
    if (state.activeTabId === tab.id) panel.focusPrimary()
  }

  function handleLoadErrorPayload(payload) {
    const error = normalizeChatErrorPayload(payload)
    if (!error || state.destroyed) return null
    state.errors.set(error.partition, error)
    state.loadStates.set(error.partition, 'error')
    renderPartitionError(error.partition)
    return error
  }

  function handleLoadStatePayload(payload) {
    const event = normalizeChatLoadStateEvent(payload)
    if (!event || state.destroyed) return null
    state.loadStates.set(event.partition, event.state)
    // Qualquer transição que não seja erro limpa a tela de erro da partição
    // (retry manual, restart ou carga concluída).
    if (event.state !== 'error' && state.errors.has(event.partition)) {
      clearPartitionError(event.partition)
    }
    if (event.state === 'loaded' || event.state === 'idle') offlineRecoveryUsed = false
    return event
  }

  async function retryLoad(value) {
    const tab = getChatTab(value)
    if (!tab || state.destroyed) return false
    try {
      const response = await resolveInvoke(CHAT_COMMANDS.loadRetry, {
        partition: tab.partition
      })
      unwrapIpcResponse(response)
    } catch (error) {
      reportError(errorMessage(error, 'Não foi possível tentar novamente.'))
      return false
    }
    if (state.destroyed) return false
    clearPartitionError(tab.partition)
    state.loadStates.set(tab.partition, 'loading')
    if (state.activeTabId === tab.id && state.created.has(tab.partition)) {
      await syncBounds(true)
    }
    return true
  }

  async function restartChat(value) {
    const tab = getChatTab(value)
    if (!tab || state.destroyed) return false
    try {
      const response = await resolveInvoke(CHAT_COMMANDS.restart, {
        partition: tab.partition
      })
      unwrapIpcResponse(response)
    } catch (error) {
      reportError(errorMessage(error, 'Não foi possível reiniciar o Chat.'))
      return false
    }
    if (state.destroyed) return false
    state.created.add(tab.partition)
    clearPartitionError(tab.partition)
    state.loadStates.set(tab.partition, 'loading')
    if (state.activeTabId === tab.id) await syncBounds(true)
    return true
  }

  async function openInBrowser(value) {
    const tab = getChatTab(value)
    if (!tab || state.destroyed) return false
    try {
      const response = await resolveInvoke(CHAT_COMMANDS.openInBrowser, {
        partition: tab.partition
      })
      unwrapIpcResponse(response)
      return true
    } catch (error) {
      reportError(errorMessage(error, 'Não foi possível abrir o Chat no navegador.'))
      return false
    }
  }

  function onOffline() {
    state.offline = true
    offlineRecoveryUsed = false
    updateOfflineBanner()
  }

  function onOnline() {
    const wasOffline = state.offline
    state.offline = false
    updateOfflineBanner()
    const tab = getChatTab(state.activeTabId)
    const currentState = tab ? state.loadStates.get(tab.partition) : null
    const loading = Boolean(
      tab &&
      state.created.has(tab.partition) &&
      (currentState === 'loading' || currentState === 'retrying')
    )
    if (
      !tab ||
      !shouldRecoverOnOnline({
        wasOffline,
        loading,
        alreadyRecovered: offlineRecoveryUsed
      })
    ) {
      return
    }
    offlineRecoveryUsed = true
    void retryLoad(tab.partition)
  }

  function subscribeErrorEvents() {
    const subscribe =
      typeof providedListenEvent === 'function'
        ? providedListenEvent
        : (name, handler) => listenTauriEvent(win, name, handler)
    const entries = [
      [
        CHAT_LOAD_ERROR_EVENT,
        (event) => {
          const payload =
            event && typeof event === 'object' && 'payload' in event ? event.payload : event
          handleLoadErrorPayload(payload)
        }
      ],
      [
        CHAT_LOAD_STATE_EVENT,
        (event) => {
          const payload =
            event && typeof event === 'object' && 'payload' in event ? event.payload : event
          handleLoadStatePayload(payload)
        }
      ]
    ]
    for (const [name, handler] of entries) {
      try {
        const unsubscribe = subscribe(name, handler)
        if (typeof unsubscribe === 'function') eventUnsubscribers.push(unsubscribe)
      } catch {
        // Sem barramento de eventos (preview/jsdom): segue com snapshot/IPC.
      }
    }
  }

  async function refreshErrorSnapshot(partition) {
    if (typeof invoke !== 'function') return null
    try {
      const response = await resolveInvoke(CHAT_COMMANDS.errorStateGet, { partition })
      const snapshot = normalizeChatErrorSnapshot(unwrapIpcResponse(response))
      if (!snapshot || snapshot.partition !== partition) return null
      state.loadStates.set(partition, snapshot.state)
      if (snapshot.error) {
        state.errors.set(partition, snapshot.error)
        renderPartitionError(partition)
      } else {
        clearPartitionError(partition)
      }
      return snapshot
    } catch {
      // Snapshot acessório: os eventos atualizam o estado quando chegarem.
      return null
    }
  }

  async function resolveInvoke(command, args) {
    if (typeof invoke !== 'function') {
      throw new Error('Chat indisponível: integração com o aplicativo não encontrada.')
    }
    return invoke(command, args)
  }

  async function ensureTab(tab) {
    try {
      const response = await resolveInvoke(CHAT_COMMANDS.ensure, { partition: tab.partition })
      unwrapIpcResponse(response)
      state.created.add(tab.partition)
      return true
    } catch (error) {
      reportError(errorMessage(error, 'Não foi possível carregar o Chat.'))
      return false
    }
  }

  async function hidePartition(partition) {
    if (!state.created.has(partition)) return true
    const payload = buildVisiblePayload(partition, false)
    if (!payload) return false
    try {
      const response = await resolveInvoke(CHAT_COMMANDS.setVisible, { args: payload })
      unwrapIpcResponse(response)
      return true
    } catch {
      // Melhor esforço ao esconder: a próxima sincronização reaplica o estado.
      return false
    }
  }

  async function syncBounds(visible = true) {
    if (state.destroyed) return false
    const tab = getChatTab(state.activeTabId)
    if (!tab || !state.created.has(tab.partition)) return false
    // Com tela de erro visível o guest fica oculto no backend: não reexibir
    // o WebView nativo por cima do overlay HTML.
    if (visible && state.errors.has(tab.partition)) return false
    const host = hosts.get(tab.id)
    if (!host) return false
    const bounds = computeWebviewBounds(host.getBoundingClientRect(), defaultViewport(win, doc))
    if (!bounds) return false
    const payload = buildBoundsPayload(tab.partition, bounds, Boolean(visible && bounds.visible))
    if (!payload) return false
    state.lastBounds.set(tab.partition, payload)
    try {
      const response = await resolveInvoke(CHAT_COMMANDS.setBounds, { args: payload })
      unwrapIpcResponse(response)
      return true
    } catch (error) {
      reportError(errorMessage(error, 'Não foi possível posicionar o Chat.'))
      return false
    }
  }

  function syncActiveBounds() {
    if (state.destroyed) return
    const tab = getChatTab(state.activeTabId)
    if (!tab || !state.created.has(tab.partition)) return
    void syncBounds(true)
  }

  function scheduleSync() {
    if (state.destroyed) return
    if (typeof win.requestAnimationFrame === 'function') {
      if (rafId) return
      rafId = win.requestAnimationFrame(() => {
        rafId = 0
        syncActiveBounds()
      })
      return
    }
    syncActiveBounds()
  }

  async function activateTab(value) {
    const tab = getChatTab(value)
    if (!tab || state.destroyed) return false
    const previous = getChatTab(state.activeTabId)
    state.activeTabId = tab.id
    unread.setActivePartition(tab.id)

    for (const [tabId, button] of tabButtons) {
      const selected = tabId === tab.id
      button.setAttribute('aria-selected', selected ? 'true' : 'false')
      button.tabIndex = selected ? 0 : -1
      const panel = panels.get(tabId)
      if (panel) panel.hidden = !selected
    }

    if (previous && previous.id !== tab.id) {
      await hidePartition(previous.partition)
    }
    if (state.destroyed || state.activeTabId !== tab.id) return false

    if (!state.created.has(tab.partition)) {
      const ensured = await ensureTab(tab)
      if (!ensured) return false
      if (state.destroyed || state.activeTabId !== tab.id) return false
    }
    if (state.errors.has(tab.partition)) {
      const panel = errorPanels.get(tab.partition)
      if (panel) panel.focusPrimary()
      return true
    }
    clearStatus()
    return syncBounds(true)
  }

  function onTablistKeyDown(event) {
    if (!event || typeof event.key !== 'string') return
    const currentIndex = CHAT_TABS.findIndex((tab) => tabButtons.get(tab.id) === event.target)
    if (currentIndex < 0) return
    let nextIndex = currentIndex
    if (event.key === 'ArrowRight') nextIndex = (currentIndex + 1) % CHAT_TABS.length
    else if (event.key === 'ArrowLeft') {
      nextIndex = (currentIndex - 1 + CHAT_TABS.length) % CHAT_TABS.length
    } else if (event.key === 'Home') nextIndex = 0
    else if (event.key === 'End') nextIndex = CHAT_TABS.length - 1
    else return
    event.preventDefault()
    const nextTab = CHAT_TABS[nextIndex]
    const nextButton = tabButtons.get(nextTab.id)
    if (nextButton && typeof nextButton.focus === 'function') nextButton.focus()
    void activateTab(nextTab.id)
  }

  function createElement(tag, className, text) {
    const element = doc.createElement(tag)
    if (className) element.className = className
    if (typeof text === 'string') element.textContent = text
    return element
  }

  function buildDom() {
    root = createElement('section', 'kolnd-chat-screen')
    root.dataset.chatScreen = String(screenId)

    tablist = createElement('div', 'kolnd-chat-tabs')
    tablist.setAttribute('role', 'tablist')
    tablist.setAttribute('aria-label', 'Chat')

    statusEl = createElement('p', 'kolnd-chat-status')
    statusEl.setAttribute('role', 'status')
    statusEl.setAttribute('aria-live', 'polite')
    statusEl.hidden = true

    for (const tab of CHAT_TABS) {
      const button = createElement('button', 'kolnd-chat-tab')
      button.type = 'button'
      button.id = `kolnd-chat-tab-${screenId}-${tab.id}`
      button.dataset.chatTab = tab.id
      button.setAttribute('role', 'tab')
      button.setAttribute('aria-controls', `kolnd-chat-panel-${screenId}-${tab.id}`)
      button.setAttribute('aria-label', tab.label)
      const selected = tab.id === state.activeTabId
      button.setAttribute('aria-selected', selected ? 'true' : 'false')
      button.tabIndex = selected ? 0 : -1
      const labelEl = createElement('span', 'kolnd-chat-tab-label', tab.label)
      button.appendChild(labelEl)
      const badge = createChatUnreadBadge({ doc, className: 'kolnd-chat-tab-badge' })
      button.appendChild(badge.element)
      tabBadges.set(tab.id, badge)
      button.addEventListener('click', () => {
        unread.primeSound()
        void activateTab(tab.id)
      })
      tabButtons.set(tab.id, button)
      tablist.appendChild(button)
    }
    tablist.addEventListener('keydown', onTablistKeyDown)

    root.appendChild(tablist)
    root.appendChild(statusEl)

    offlineBanner = createElement('div', 'kolnd-chat-offline')
    offlineBanner.setAttribute('role', 'status')
    offlineBanner.setAttribute('aria-live', 'polite')
    offlineBanner.appendChild(createElement('span', null, CHAT_OFFLINE_BANNER_TEXT))
    offlineBanner.hidden = !shouldShowOfflineBanner({ offline: state.offline })
    root.appendChild(offlineBanner)

    for (const tab of CHAT_TABS) {
      const panel = createElement('div', 'kolnd-chat-panel')
      panel.id = `kolnd-chat-panel-${screenId}-${tab.id}`
      panel.dataset.chatPanel = tab.id
      panel.setAttribute('role', 'tabpanel')
      panel.setAttribute('aria-labelledby', `kolnd-chat-tab-${screenId}-${tab.id}`)
      panel.hidden = tab.id !== state.activeTabId

      const host = createElement('div', 'kolnd-chat-host')
      host.dataset.chatHost = tab.partition
      host.setAttribute('role', 'group')
      host.setAttribute('aria-label', tab.webviewLabel)
      host.title = tab.origin
      panel.appendChild(host)

      const errorLayer = createElement('div', 'kolnd-chat-error-layer')
      errorLayer.dataset.chatError = tab.partition
      errorLayer.hidden = true
      panel.appendChild(errorLayer)
      errorLayers.set(tab.id, errorLayer)

      hosts.set(tab.id, host)
      panels.set(tab.id, panel)
      root.appendChild(panel)
    }

    if (typeof container.appendChild === 'function') container.appendChild(root)
  }

  async function refreshPreferences() {
    if (typeof invoke !== 'function') return null
    try {
      const response = await resolveInvoke(CHAT_COMMANDS.prefsGet)
      const data = unwrapIpcResponse(response)
      state.lastPath = normalizeChatLastPath(data?.lastPath)
      return state.lastPath
    } catch {
      // Preferência acessória: o backend já decide a URL inicial do guest.
      return null
    }
  }

  async function start() {
    if (state.destroyed) return false
    if (!root) buildDom()
    syncUnreadBadges()
    await unread.start()
    await refreshPreferences()
    // Erro/recarga/offline: assina eventos e sincroniza o snapshot antes de
    // criar/exibir o guest (um erro já ativo não pode ser coberto pelo WebView).
    subscribeErrorEvents()
    win.addEventListener('offline', onOffline)
    win.addEventListener('online', onOnline)
    updateOfflineBanner()
    for (const tab of CHAT_TABS) {
      await refreshErrorSnapshot(tab.partition)
    }
    win.addEventListener('resize', scheduleSync)
    if (win.visualViewport && typeof win.visualViewport.addEventListener === 'function') {
      win.visualViewport.addEventListener('resize', scheduleSync)
    }
    const ResizeObserverCtor =
      typeof win.ResizeObserver === 'function'
        ? win.ResizeObserver
        : typeof globalThis.ResizeObserver === 'function'
          ? globalThis.ResizeObserver
          : null
    if (ResizeObserverCtor && root) {
      resizeObserver = new ResizeObserverCtor(() => scheduleSync())
      if (typeof resizeObserver.observe === 'function') resizeObserver.observe(root)
    }
    return activateTab(initial.id)
  }

  async function isInspectAllowed() {
    try {
      const response = await resolveInvoke(CHAT_COMMANDS.inspectAllowed)
      return unwrapIpcResponse(response) === true
    } catch {
      return false
    }
  }

  async function openDevtools(value) {
    const tab = getChatTab(value)
    if (!tab || state.destroyed) return false
    try {
      const response = await resolveInvoke(CHAT_COMMANDS.openDevtools, {
        partition: tab.partition
      })
      unwrapIpcResponse(response)
      return true
    } catch (error) {
      reportError(errorMessage(error, 'Não foi possível inspecionar o Chat.'))
      return false
    }
  }

  function destroy() {
    if (state.destroyed) return
    state.destroyed = true
    unread.destroy()
    if (rafId && typeof win.cancelAnimationFrame === 'function') {
      win.cancelAnimationFrame(rafId)
    }
    rafId = 0
    if (resizeObserver && typeof resizeObserver.disconnect === 'function') {
      resizeObserver.disconnect()
    }
    resizeObserver = null
    win.removeEventListener('resize', scheduleSync)
    if (win.visualViewport && typeof win.visualViewport.removeEventListener === 'function') {
      win.visualViewport.removeEventListener('resize', scheduleSync)
    }
    if (tablist) tablist.removeEventListener('keydown', onTablistKeyDown)
    for (const unsubscribe of eventUnsubscribers) {
      try {
        unsubscribe()
      } catch {
        // best-effort
      }
    }
    eventUnsubscribers.length = 0
    win.removeEventListener('offline', onOffline)
    win.removeEventListener('online', onOnline)
    for (const partition of [...errorPanels.keys()]) destroyErrorPanel(partition)
    errorPanels.clear()
    state.errors.clear()
    // Esconde os guests sem destruí-los: a sessão persistente continua no
    // backend e é retomada na próxima montagem da tela.
    for (const partition of state.created) {
      const payload = buildVisiblePayload(partition, false)
      if (!payload || typeof invoke !== 'function') continue
      try {
        Promise.resolve(invoke(CHAT_COMMANDS.setVisible, { args: payload })).catch(() => {})
      } catch {
        // best-effort
      }
    }
    if (root && root.parentNode) root.parentNode.removeChild(root)
    root = null
    tablist = null
    statusEl = null
    offlineBanner = null
    tabButtons.clear()
    tabBadges.clear()
    panels.clear()
    hosts.clear()
    errorLayers.clear()
  }

  function setPageActive(active) {
    const changed = unread.setPageActive(active)
    syncUnreadBadges()
    return changed
  }

  function setSoundEnabled(enabled) {
    return unread.setSoundEnabled(enabled)
  }

  function getUnreadState() {
    return unread.getSnapshot()
  }

  function getChatTabBadge() {
    return unread.getChatTabBadge()
  }

  function getChatTabAriaLabel() {
    return unread.getChatTabAriaLabel()
  }

  function getState() {
    return {
      activeTabId: state.activeTabId,
      created: [...state.created],
      lastBounds: Object.fromEntries(state.lastBounds),
      lastPath: state.lastPath,
      unread: unread.getSnapshot(),
      status: state.status,
      errors: Object.fromEntries(state.errors),
      loadStates: Object.fromEntries(state.loadStates),
      offline: state.offline,
      destroyed: state.destroyed
    }
  }

  return {
    start,
    activateTab,
    selectTab: activateTab,
    syncBounds,
    hidePartition,
    retryLoad,
    restartChat,
    openInBrowser,
    handleLoadError: handleLoadErrorPayload,
    handleLoadState: handleLoadStatePayload,
    getError: (partition) => {
      const normalized = normalizeChatErrorPartition(partition)
      return normalized ? (state.errors.get(normalized) ?? null) : null
    },
    isInspectAllowed,
    openDevtools,
    setPageActive,
    setSoundEnabled,
    primeNotificationSound: () => unread.primeSound(),
    getUnreadState,
    getChatTabBadge,
    getChatTabAriaLabel,
    getActiveTab: () => getChatTab(state.activeTabId),
    getState,
    getElement: () => root,
    destroy
  }
}
