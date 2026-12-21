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
//
// Toggles de serviço: cada aba (Go Live/WhatsApp) tem um interruptor
// (`role="switch"`). Desligado, o WebView daquela partição não é criado nem
// exibido, a aba fica desabilitada e o estado é persistido no localStorage do
// renderer (padrão: ambos ligados). Para o WhatsApp a preferência também é
// espelhada no backend via `chat_set_whatsapp_prefs` (best-effort).
//
// Botão "Login": leva o guest do Go Live à tela de login
// (`https://golive.nemtudo.me/login`). O IPC não expõe navegação direta por
// URL; o botão ativa a aba Go Live e recria o guest via `chat_restart`, que
// abre pela gate de login do backend (`/login` ou `/login?next=<última sala>`,
// mantendo cookies/sessão da partição).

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
import { createModal } from '../../components/modal.mjs'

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
  openInBrowser: 'chat_open_in_browser',
  goHome: 'chat_go_home',
  clearSession: 'chat_clear_session',
  setWhatsAppPrefs: 'chat_set_whatsapp_prefs'
})

// Mesmo limite do backend (`CHAT_BOUNDS_LIMIT` em `ipc/chat.rs`).
export const CHAT_BOUNDS_LIMIT = 100000

// Acessibilidade (Task 21) — textos pt-BR e faixa de zoom do guest.
export const CHAT_HEADING_TEXT = 'Chat'
export const CHAT_TOOLBAR_LABEL = 'Controles do Chat'
export const CHAT_ZOOM_GROUP_LABEL = 'Zoom do Chat'
export const CHAT_OPTIONS_LABEL = 'Mais opções'
export const CHAT_OPTIONS_MENU_LABEL = 'Mais opções do Chat'
export const CHAT_ZOOM_MIN = 0.5
export const CHAT_ZOOM_MAX = 2
export const CHAT_ZOOM_STEP = 0.1

export const CHAT_MUTE_LABELS = Object.freeze({
  muted: 'Ativar o áudio do Chat',
  unmuted: 'Silenciar todo o áudio do Chat',
  activated: 'Som do Chat ativado',
  silenced: 'Áudio do Chat silenciado'
})

export const CHAT_MENU_ITEMS = Object.freeze([
  Object.freeze({ id: 'reload', label: 'Recarregar' }),
  Object.freeze({ id: 'restart', label: 'Reiniciar Chat' }),
  Object.freeze({ id: 'open-browser', label: 'Abrir no navegador' }),
  Object.freeze({ id: 'clear-session', label: 'Limpar sessão do Chat', danger: true })
])

// Barra de navegação do guest (equivalente ao cabeçalho do Electron):
// recarregar a página e voltar ao início do serviço/aba.
export const CHAT_NAV_GROUP_LABEL = 'Navegação do Chat'
export const CHAT_NAV_LABELS = Object.freeze({
  reload: 'Recarregar',
  home: 'Início'
})
export const CHAT_RELOAD_LABEL = CHAT_NAV_LABELS.reload
export const CHAT_HOME_LABEL = CHAT_NAV_LABELS.home
export const CHAT_LOGIN_LABEL = 'Login'
export const CHAT_LOGIN_ARIA_LABEL = 'Ir para a página de login do Go Live'

// Toggles de serviço (Go Live/WhatsApp): padrão ligados, persistência local.
export const CHAT_SERVICE_DEFAULT_ENABLED = true
export const CHAT_SERVICE_PREF_KEYS = Object.freeze({
  golive: 'kolnd.chat.golive.enabled',
  whatsapp: 'kolnd.chat.whatsapp.enabled'
})
export const CHAT_SERVICE_NAMES = Object.freeze({
  golive: 'Go Live',
  whatsapp: 'WhatsApp Web'
})
export const CHAT_SERVICE_ANNOUNCEMENTS = Object.freeze({
  golive: Object.freeze({
    enabled: 'Chat do Go Live ligado',
    disabled: 'Chat do Go Live desligado'
  }),
  whatsapp: Object.freeze({
    enabled: 'Chat do WhatsApp Web ligado',
    disabled: 'Chat do WhatsApp Web desligado'
  })
})
export const CHAT_NO_SERVICE_SUBTITLE = 'Nenhum serviço ativo'

// ── Lógica pura (testada em `chatScreen.test.mjs` e `chatAccessibility.test.mjs`)

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value))
}

/** Normaliza o zoom do guest para uma casa decimal entre 50% e 200%. */
export function normalizeChatZoom(value) {
  if (!isFiniteNumber(value)) return 1
  const clamped = clamp(value, CHAT_ZOOM_MIN, CHAT_ZOOM_MAX)
  return Math.round(clamped * 10) / 10
}

/** Percentual exibido/anunciado do zoom (ex.: `110`). */
export function chatZoomPercent(value) {
  return Math.round(normalizeChatZoom(value) * 100)
}

/** Próximo zoom a partir de um passo (`+1` aumenta, `-1` diminui). */
export function stepChatZoom(current, steps = 1) {
  const base = normalizeChatZoom(current)
  const delta = isFiniteNumber(steps) ? Math.trunc(steps) : 0
  return normalizeChatZoom(base + delta * CHAT_ZOOM_STEP)
}

/** Rótulo/título do botão de restaurar zoom, anunciando o valor atual. */
export function chatZoomResetLabel(value) {
  return `Zoom atual: ${chatZoomPercent(value)}%. Restaurar para 100%`
}

/** Estado acessível do botão de mudo (toque alterna o som local do Chat). */
export function resolveMuteControl(soundEnabled) {
  const muted = soundEnabled === false
  const label = muted ? CHAT_MUTE_LABELS.muted : CHAT_MUTE_LABELS.unmuted
  return {
    muted,
    ariaPressed: muted ? 'true' : 'false',
    ariaLabel: label,
    title: label
  }
}

/**
 * Nome/atributos do host do guest: "Chat do Go Live"/"Chat do WhatsApp Web"
 * em `title` + `aria-label`, papel `region` (NUNCA `role="application"`, que
 * prenderia o leitor de tela dentro do site).
 */
export function resolveChatHostA11y(tab) {
  const raw = typeof tab?.webviewLabel === 'string' ? tab.webviewLabel.trim() : ''
  const label = raw || 'Chat'
  return Object.freeze({
    role: 'region',
    ariaLabel: label,
    title: label
  })
}

/** Painel inativo: `inert` + `aria-hidden` (nunca `display:none` no guest). */
export function resolvePanelA11y(active) {
  const isActive = active === true
  return {
    active: isActive,
    inert: !isActive,
    ariaHidden: isActive ? null : 'true'
  }
}

/** Navegação da barra de abas (setas/Home/End) com foco "roving". */
export function resolveTablistNavigation(key, index, count) {
  if (!Number.isInteger(count) || count <= 0) return null
  if (!Number.isInteger(index) || index < 0 || index >= count) return null
  if (key === 'ArrowRight') return (index + 1) % count
  if (key === 'ArrowLeft') return (index - 1 + count) % count
  if (key === 'Home') return 0
  if (key === 'End') return count - 1
  return null
}

/** Navegação do menu "Mais opções" (setas/Home/End). `null` = não tratada. */
export function resolveMenuNavigation(key, index, count) {
  if (!Number.isInteger(count) || count <= 0) return null
  const current = Number.isInteger(index) && index >= 0 && index < count ? index : -1
  if (key === 'Home') return 0
  if (key === 'End') return count - 1
  if (key === 'ArrowDown') return current < 0 ? 0 : (current + 1) % count
  if (key === 'ArrowUp') return current < 0 ? count - 1 : (current - 1 + count) % count
  return null
}

/** Texto da região viva de carregamento/recarga (vazio fora de carga). */
export function chatLoadingMessage(tab, loadState) {
  if (!tab) return ''
  const label =
    typeof tab.webviewLabel === 'string' && tab.webviewLabel.trim()
      ? tab.webviewLabel.trim()
      : 'Chat'
  if (loadState === 'loading') return `Carregando ${label}…`
  if (loadState === 'retrying') return `Tentando carregar ${label} novamente…`
  return ''
}

/**
 * Ação do botão "Recarregar": após crash o guest precisa ser recriado
 * (Restart Chat); nos demais estados recarrega a página atual ("Tentar
 * novamente"). Espelha o `reload`/`goHome` do Transporte Electron.
 */
export function resolveChatReloadAction(error) {
  return error && error.kind === 'crash' ? 'restart' : 'reload'
}

/** Ação do botão "Início": após crash recria o guest; senão navega ao início. */
export function resolveChatHomeAction(error) {
  return error && error.kind === 'crash' ? 'restart' : 'home'
}

/**
 * Textos pt-BR do modal "Limpar sessão do Chat" para a aba ativa (Go Live ou
 * WhatsApp Web). Nunca promete apagar mais do que a partição do serviço.
 */
export function resolveClearSessionCopy(tab) {
  const isWhatsApp = tab?.id === 'whatsapp'
  const service = isWhatsApp ? 'WhatsApp Web' : 'Go Live'
  return {
    title: 'Limpar sessão do Chat?',
    lead: isWhatsApp
      ? 'Você vai sair da conta do WhatsApp Web neste computador e desconectar este aparelho.'
      : 'Você vai sair da conta do Go Live neste computador e perder a sala atual. Será preciso entrar de novo pelo Discord.',
    detail: `Somente os cookies, o cache e os dados locais da sessão do ${service} serão apagados. O restante do Hub não é afetado. Esta ação não pode ser desfeita.`,
    confirm: 'Limpar sessão',
    busy: 'Limpando…',
    errorFallback: 'Não foi possível limpar a sessão do Chat. Tente novamente.'
  }
}

/**
 * Lê a preferência persistida do serviço (`'true'`/`'false'` no localStorage).
 * Só um `false`/`0`/`off` explícito desliga; ausente, lixo ou acesso bloqueado
 * caem no padrão ligado (compatível com o comportamento anterior).
 */
export function parseChatServicePreference(raw) {
  if (raw === false) return false
  if (typeof raw === 'string') {
    const value = raw.trim().toLowerCase()
    if (value === 'false' || value === '0' || value === 'off') return false
  }
  return CHAT_SERVICE_DEFAULT_ENABLED
}

function getChatStorage(win) {
  try {
    const storage = win?.localStorage
    if (
      storage &&
      typeof storage.getItem === 'function' &&
      typeof storage.setItem === 'function'
    ) {
      return storage
    }
  } catch {
    // localStorage bloqueado/indisponível: o estado fica só em memória.
  }
  return null
}

/** Estado inicial dos toggles lido do localStorage (padrão: ambos ligados). */
export function loadChatServicePrefs(win) {
  const services = { golive: CHAT_SERVICE_DEFAULT_ENABLED, whatsapp: CHAT_SERVICE_DEFAULT_ENABLED }
  const storage = getChatStorage(win)
  if (!storage) return services
  for (const tab of CHAT_TABS) {
    try {
      services[tab.id] = parseChatServicePreference(
        storage.getItem(CHAT_SERVICE_PREF_KEYS[tab.id])
      )
    } catch {
      services[tab.id] = CHAT_SERVICE_DEFAULT_ENABLED
    }
  }
  return services
}

/** Persiste o toggle no localStorage; devolve `false` se não houver storage. */
export function saveChatServicePref(win, value, enabled) {
  const tab = getChatTab(value)
  if (!tab) return false
  const storage = getChatStorage(win)
  if (!storage) return false
  try {
    storage.setItem(CHAT_SERVICE_PREF_KEYS[tab.id], enabled === true ? 'true' : 'false')
    return true
  } catch {
    return false
  }
}

/** Atributos/textos acessíveis do interruptor (`role="switch"`). */
export function resolveServiceToggleControl(value, enabled) {
  const tab = getChatTab(value)
  if (!tab) return null
  const active = enabled === true
  const name = CHAT_SERVICE_NAMES[tab.id]
  const announcement = CHAT_SERVICE_ANNOUNCEMENTS[tab.id]
  const ariaLabel = active ? `Desativar o Chat do ${name}` : `Ativar o Chat do ${name}`
  return Object.freeze({
    id: tab.id,
    name,
    enabled: active,
    role: 'switch',
    ariaChecked: active ? 'true' : 'false',
    ariaLabel,
    title: active
      ? `Chat do ${name} ligado. Desligue para economizar memória e rede.`
      : `Chat do ${name} desligado. Ligue para abrir o serviço.`,
    state: active ? 'on' : 'off',
    announcement: active ? announcement.enabled : announcement.disabled
  })
}

/**
 * Navegação por setas/Home/End da tablist considerando só os serviços ligados.
 * Devolve o id da próxima aba (ou `null` quando a tecla não é tratada).
 */
export function resolveEnabledTabNavigation(key, currentTabId, enabledTabIds) {
  if (!Array.isArray(enabledTabIds)) return null
  const ids = enabledTabIds.filter((id) => typeof id === 'string' && id)
  if (ids.length === 0) return null
  if (key === 'Home') return ids[0]
  if (key === 'End') return ids[ids.length - 1]
  if (key !== 'ArrowRight' && key !== 'ArrowLeft') return null
  const index = ids.indexOf(currentTabId)
  if (key === 'ArrowRight') return index < 0 ? ids[0] : ids[(index + 1) % ids.length]
  return index < 0 ? ids[ids.length - 1] : ids[(index - 1 + ids.length) % ids.length]
}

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

/**
 * Monta o payload estrito de `chat_webview_set_bounds`. O `zoom` (opcional,
 * 0.5–2.0) viaja junto para o backend aplicar `set_zoom` no WebView2.
 */
export function buildBoundsPayload(partition, bounds, visible, zoom) {
  if (!isChatPartition(partition) || !isRecord(bounds) || typeof visible !== 'boolean') return null
  const { x, y, width, height } = bounds
  if (![x, y, width, height].every(isFiniteNumber)) return null
  if (x < -CHAT_BOUNDS_LIMIT || x > CHAT_BOUNDS_LIMIT) return null
  if (y < -CHAT_BOUNDS_LIMIT || y > CHAT_BOUNDS_LIMIT) return null
  if (width < 0 || width > CHAT_BOUNDS_LIMIT) return null
  if (height < 0 || height > CHAT_BOUNDS_LIMIT) return null
  const payload = { partition, x, y, width, height, visible }
  if (zoom !== undefined) {
    if (!isFiniteNumber(zoom) || zoom < CHAT_ZOOM_MIN || zoom > CHAT_ZOOM_MAX) return null
    payload.zoom = normalizeChatZoom(zoom)
  }
  return payload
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
  const preferredTab = getChatTab(initialTab) ?? CHAT_TABS[0]
  const initialServices = loadChatServicePrefs(win)
  const initial =
    preferredTab && initialServices[preferredTab.id] === true
      ? preferredTab
      : (CHAT_TABS.find((tab) => initialServices[tab.id] === true) ?? null)
  const state = {
    activeTabId: initial ? initial.id : null,
    services: { ...initialServices },
    created: new Set(),
    lastBounds: new Map(),
    destroyed: false,
    status: '',
    lastPath: '',
    // Erro/recarga (Task 20): estado só de sessão, por partição.
    errors: new Map(),
    loadStates: new Map(),
    offline: win.navigator?.onLine === false,
    // Acessibilidade (Task 21): zoom do guest, mudo do som local e foco.
    zoom: 1,
    soundEnabled: soundEnabled !== false,
    screenActive: true,
    menuOpen: false,
    clearingSession: false
  }

  let root = null
  let headerEl = null
  let headingEl = null
  let subtitleEl = null
  let toolbarEl = null
  let reloadButton = null
  let homeButton = null
  let loginButton = null
  let muteButton = null
  const serviceToggles = new Map()
  let zoomOutButton = null
  let zoomResetButton = null
  let zoomInButton = null
  let optionsButton = null
  let optionsMenu = null
  const menuItems = new Map()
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
  let clearModal = null
  let statusEl = null
  let liveRegion = null
  let loadingStatus = null
  let resizeObserver = null
  let rafId = 0

  const unread = createChatUnreadController({
    win,
    doc,
    invoke,
    listenEvent: providedListenEvent,
    soundSrc,
    soundEnabled,
    activePartition: initial ? initial.id : null,
    servicesEnabled: initialServices,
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
      const enabled = state.services[tab.id] === true
      const unreadState = enabled
        ? unread.getUnread(tab.partition)
        : { count: 0, hasUnread: false }
      if (badge) badge.update(enabled ? unreadState : null)
      if (button) {
        if (!enabled) {
          const label = `${tab.label}, desativado nas opções do Chat`
          button.setAttribute('aria-label', label)
          button.title = label
        } else {
          const label = applyChatUnreadAriaLabel(button, unreadState, tab.label)
          button.title = label ?? tab.label
        }
      }
    }
  }

  // ── Acessibilidade: foco, regiões vivas, menu, zoom e mudo (Task 21) ─────

  function setInert(element, inert) {
    if (!element) return
    if (inert) {
      element.setAttribute('inert', '')
      try {
        element.inert = true
      } catch {
        // propriedade DOM opcional em ambientes de teste
      }
    } else {
      element.removeAttribute('inert')
      try {
        element.inert = false
      } catch {
        // idem
      }
    }
  }

  function focusElement(element) {
    if (!element || typeof element.focus !== 'function') return false
    try {
      element.focus()
      return true
    } catch {
      return false
    }
  }

  /** Ao voltar ao Chat (ou após recuperação), o foco vai ao cabeçalho. */
  function focusHeading() {
    if (!state.screenActive || !headingEl) return false
    return focusElement(headingEl)
  }

  function focusTabButton(tabId) {
    const button = tabButtons.get(tabId)
    if (!button) return false
    return focusElement(button)
  }

  /** Região viva curta: zoom, mudo e outras transições sem texto visível. */
  function announce(message) {
    if (!liveRegion) return
    const text = typeof message === 'string' ? message : ''
    liveRegion.textContent = ''
    if (text) liveRegion.textContent = text
  }

  function syncLoadingStatus() {
    if (!loadingStatus) return
    const tab = getChatTab(state.activeTabId)
    const loadState = tab ? state.loadStates.get(tab.partition) : null
    const text = chatLoadingMessage(tab, loadState)
    if (loadingStatus.textContent !== text) loadingStatus.textContent = text
  }

  function applyPanelA11y(tabId) {
    const panel = panels.get(tabId)
    if (!panel) return
    const enabled = state.services[tabId] === true
    const a11y = resolvePanelA11y(enabled && tabId === state.activeTabId)
    panel.dataset.chatActive = a11y.active ? 'true' : 'false'
    panel.dataset.chatServiceEnabled = enabled ? 'true' : 'false'
    if (a11y.ariaHidden) panel.setAttribute('aria-hidden', a11y.ariaHidden)
    else panel.removeAttribute('aria-hidden')
    setInert(panel, a11y.inert)
  }

  function applyRootActive() {
    if (!root) return
    const active = state.screenActive
    root.dataset.chatPageActive = active ? 'true' : 'false'
    if (active) root.removeAttribute('aria-hidden')
    else root.setAttribute('aria-hidden', 'true')
    setInert(root, !active)
  }

  function syncHeaderSubtitle() {
    if (!subtitleEl) return
    const tab = getChatTab(state.activeTabId)
    subtitleEl.textContent =
      tab && state.services[tab.id] === true ? tab.webviewLabel : CHAT_NO_SERVICE_SUBTITLE
  }

  function enabledTabIds() {
    return CHAT_TABS.filter((tab) => state.services[tab.id] === true).map((tab) => tab.id)
  }

  /** Seleção/estado das abas e dos painéis (aba desligada fica desabilitada). */
  function syncTabButtonState() {
    for (const tab of CHAT_TABS) {
      const button = tabButtons.get(tab.id)
      if (!button) continue
      const enabled = state.services[tab.id] === true
      const selected = enabled && tab.id === state.activeTabId
      button.disabled = !enabled
      button.setAttribute('aria-disabled', enabled ? 'false' : 'true')
      button.setAttribute('aria-selected', selected ? 'true' : 'false')
      button.tabIndex = selected ? 0 : -1
      button.dataset.chatServiceEnabled = enabled ? 'true' : 'false'
      applyPanelA11y(tab.id)
    }
  }

  function renderServiceToggle(tabId) {
    const button = serviceToggles.get(tabId)
    if (!button) return
    const control = resolveServiceToggleControl(tabId, state.services[tabId] === true)
    if (!control) return
    button.setAttribute('role', control.role)
    button.setAttribute('aria-checked', control.ariaChecked)
    button.setAttribute('aria-label', control.ariaLabel)
    button.title = control.title
    button.dataset.chatToggleState = control.state
    if (button.style && typeof button.style === 'object') {
      button.style.borderColor = control.enabled ? 'var(--accent-border)' : ''
      button.style.backgroundColor = control.enabled ? 'var(--accent-muted)' : ''
      button.style.color = control.enabled ? 'var(--accent)' : ''
    }
  }

  function renderServiceToggles() {
    for (const tab of CHAT_TABS) renderServiceToggle(tab.id)
  }

  async function syncWhatsAppPreference(enabled) {
    if (typeof invoke !== 'function' || state.destroyed) return false
    try {
      const response = await resolveInvoke(CHAT_COMMANDS.setWhatsAppPrefs, {
        args: { enabled: enabled === true }
      })
      unwrapIpcResponse(response)
      return true
    } catch {
      // O localStorage já guarda o toggle; o espelho no backend é opcional.
      return false
    }
  }

  /**
   * Liga/desliga um serviço do Chat. Desligado: esconde a partição, não cria
   * WebView (a aba fica desabilitada) e limpa/minimiza o estado daquela aba.
   * Ligado: volta ao fluxo normal (WebView criado sob demanda ao ativar).
   */
  async function setServiceEnabled(value, enabled) {
    const tab = getChatTab(value)
    if (!tab || state.destroyed) return false
    const next = enabled === true
    const previous = state.services[tab.id] === true
    state.services[tab.id] = next
    saveChatServicePref(win, tab.id, next)
    if (tab.id === 'whatsapp') void syncWhatsAppPreference(next)
    unread.setServiceEnabled(tab.id, next)
    renderServiceToggle(tab.id)
    syncTabButtonState()
    syncUnreadBadges()
    if (next !== previous) {
      const control = resolveServiceToggleControl(tab.id, next)
      if (control) announce(control.announcement)
    }
    if (!next) {
      await hidePartition(tab.partition)
      if (state.destroyed) return next
      state.created.delete(tab.partition)
      clearPartitionError(tab.partition)
      state.loadStates.delete(tab.partition)
      if (state.activeTabId === tab.id) {
        const fallback = CHAT_TABS.find(
          (candidate) => candidate.id !== tab.id && state.services[candidate.id] === true
        )
        if (fallback) {
          await activateTab(fallback.id)
        } else {
          state.activeTabId = null
          unread.setActivePartition(null)
          syncTabButtonState()
          syncHeaderSubtitle()
          syncLoadingStatus()
          for (const other of CHAT_TABS) await hidePartition(other.partition)
        }
      }
      return next
    }
    await refreshErrorSnapshot(tab.partition)
    if (state.destroyed) return next
    if (!state.activeTabId) {
      await activateTab(tab.id)
      return next
    }
    if (state.activeTabId === tab.id) {
      if (state.errors.has(tab.partition)) {
        syncLoadingStatus()
        const panel = errorPanels.get(tab.partition)
        if (panel) panel.focusPrimary()
      } else if (state.created.has(tab.partition)) {
        await syncBounds(true)
      }
    }
    return next
  }

  function isServiceEnabled(value) {
    const tab = getChatTab(value)
    return Boolean(tab && state.services[tab.id] === true)
  }

  function renderMuteButton() {
    if (!muteButton) return
    const control = resolveMuteControl(state.soundEnabled)
    muteButton.setAttribute('aria-pressed', control.ariaPressed)
    muteButton.setAttribute('aria-label', control.ariaLabel)
    muteButton.title = control.title
    const visibleText = muteButton.querySelector?.('[data-chat-mute-label]')
    if (visibleText) visibleText.textContent = control.muted ? 'Mudo' : 'Som'
  }

  function renderZoomControls() {
    const percent = chatZoomPercent(state.zoom)
    if (zoomResetButton) {
      const label = chatZoomResetLabel(state.zoom)
      zoomResetButton.setAttribute('aria-label', label)
      zoomResetButton.title = label
      zoomResetButton.textContent = `${percent}%`
    }
    if (zoomOutButton) zoomOutButton.disabled = state.zoom <= CHAT_ZOOM_MIN
    if (zoomInButton) zoomInButton.disabled = state.zoom >= CHAT_ZOOM_MAX
  }

  async function applyZoom(value) {
    const next = normalizeChatZoom(value)
    const changed = next !== state.zoom
    state.zoom = next
    renderZoomControls()
    if (changed) announce(`Zoom ${chatZoomPercent(next)}%`)
    const tab = getChatTab(state.activeTabId)
    if (tab && state.created.has(tab.partition)) await syncBounds(true)
    return next
  }

  function zoomBy(steps) {
    return applyZoom(stepChatZoom(state.zoom, steps))
  }

  function getMenuItems() {
    return CHAT_MENU_ITEMS.map((item) => menuItems.get(item.id)).filter(Boolean)
  }

  function openMenu(focusTarget = 'first') {
    if (!optionsMenu || !optionsButton || state.menuOpen) return false
    state.menuOpen = true
    optionsMenu.hidden = false
    optionsButton.setAttribute('aria-expanded', 'true')
    const items = getMenuItems()
    if (items.length === 0) return true
    const target = focusTarget === 'last' ? items[items.length - 1] : items[0]
    focusElement(target)
    return true
  }

  function closeMenu(restoreFocus = true) {
    if (!optionsMenu || !optionsButton || !state.menuOpen) return false
    state.menuOpen = false
    optionsMenu.hidden = true
    optionsButton.setAttribute('aria-expanded', 'false')
    if (restoreFocus) focusElement(optionsButton)
    return true
  }

  async function runMenuAction(actionId) {
    if (!actionId) return false
    closeMenu(true)
    const tab = getChatTab(state.activeTabId)
    if (!tab || state.destroyed) return false
    if (actionId === 'reload') return reloadActiveChat(tab.partition)
    if (actionId === 'restart') return restartChat(tab.partition)
    if (actionId === 'open-browser') return openInBrowser(tab.partition)
    if (actionId === 'clear-session') return openClearSessionModal(tab.id)
    return false
  }

  function onOptionsButtonKeyDown(event) {
    if (!event || typeof event.key !== 'string') return
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      if (typeof event.preventDefault === 'function') event.preventDefault()
      if (!state.menuOpen) openMenu(event.key === 'ArrowUp' ? 'last' : 'first')
      return
    }
    if (event.key === 'Escape' && state.menuOpen) {
      if (typeof event.preventDefault === 'function') event.preventDefault()
      closeMenu(true)
    }
  }

  function onMenuKeyDown(event) {
    if (!event || typeof event.key !== 'string') return
    const items = getMenuItems()
    const currentIndex = items.indexOf(event.target)
    if (event.key === 'Escape') {
      if (typeof event.preventDefault === 'function') event.preventDefault()
      if (typeof event.stopPropagation === 'function') event.stopPropagation()
      closeMenu(true)
      return
    }
    if (event.key === 'Tab') {
      // Menu fecha e o Tab segue o fluxo natural para o próximo controle.
      closeMenu(false)
      return
    }
    const nextIndex = resolveMenuNavigation(event.key, currentIndex, items.length)
    if (nextIndex === null) return
    if (typeof event.preventDefault === 'function') event.preventDefault()
    focusElement(items[nextIndex])
  }

  function onDocumentClick(event) {
    if (!state.menuOpen) return
    const target = event?.target
    if (!target) return
    const insideMenu =
      optionsMenu && typeof optionsMenu.contains === 'function' && optionsMenu.contains(target)
    const onTrigger = target === optionsButton
    if (!insideMenu && !onTrigger) closeMenu(false)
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
    const show = shouldShowOfflineBanner({ offline: state.offline })
    offlineBanner.hidden = !show
    const textEl = offlineBanner.firstChild
    const text = show ? CHAT_OFFLINE_BANNER_TEXT : ''
    if (textEl) textEl.textContent = text
    else offlineBanner.textContent = text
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
    syncLoadingStatus()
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
    syncLoadingStatus()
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
    syncLoadingStatus()
    if (state.activeTabId === tab.id && state.created.has(tab.partition)) {
      await syncBounds(true)
      if (!state.destroyed && state.activeTabId === tab.id) focusHeading()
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
    syncLoadingStatus()
    if (state.activeTabId === tab.id) {
      await syncBounds(true)
      if (!state.destroyed && state.activeTabId === tab.id) focusHeading()
    }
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

  async function ensurePartitionForAction(tab) {
    if (state.created.has(tab.partition)) return true
    const ensured = await ensureTab(tab)
    if (!ensured) return false
    if (state.destroyed) return false
    await syncBounds(true)
    return true
  }

  /** Botão "Recarregar": recarrega o guest ou reinicia após crash. */
  async function reloadActiveChat(value) {
    const tab = getChatTab(value ?? state.activeTabId)
    if (!tab || state.destroyed) return false
    if (!(await ensurePartitionForAction(tab))) return false
    const error = state.errors.get(tab.partition) ?? null
    if (resolveChatReloadAction(error) === 'restart') return restartChat(tab.partition)
    return retryLoad(tab.partition)
  }

  /** Botão "Início": volta à página inicial do serviço/aba (ou reinicia crash). */
  async function goHomeChat(value) {
    const tab = getChatTab(value ?? state.activeTabId)
    if (!tab || state.destroyed) return false
    if (!(await ensurePartitionForAction(tab))) return false
    const error = state.errors.get(tab.partition) ?? null
    if (resolveChatHomeAction(error) === 'restart') return restartChat(tab.partition)
    try {
      const response = await resolveInvoke(CHAT_COMMANDS.goHome, {
        partition: tab.partition
      })
      unwrapIpcResponse(response)
    } catch (caught) {
      reportError(errorMessage(caught, 'Não foi possível voltar ao início do Chat.'))
      return false
    }
    if (state.destroyed) return false
    clearPartitionError(tab.partition)
    state.loadStates.set(tab.partition, 'loading')
    syncLoadingStatus()
    if (state.activeTabId === tab.id) {
      await syncBounds(true)
      if (!state.destroyed && state.activeTabId === tab.id) focusHeading()
    }
    return true
  }

  /**
   * Botão "Login": garante o serviço Go Live ativo/criado e navega o guest
   * para a página de login (`https://golive.nemtudo.me/login`).
   *
   * O backend não expõe um IPC de navegação direta por URL (o renderer nunca
   * informa URL). `chat_restart` recria o guest na MESMA partição/sessão e o
   * backend o inicia pela gate de login (`golive_login_gate_url`): `/login`
   * sem `lastPath` ou `/login?next=<última sala>` quando há sala salva — em
   * ambos os casos a primeira tela é a de login do Go Live, que o próprio site
   * redireciona quando já existe autenticação. Cookies/sessão são preservados.
   */
  async function goToLogin() {
    if (state.destroyed) return false
    const tab = getChatTab('golive')
    if (!tab) return false
    if (state.services.golive !== true) {
      await setServiceEnabled('golive', true)
      if (state.destroyed) return false
    }
    if (state.activeTabId !== 'golive' || !state.created.has(tab.partition)) {
      const activated = await activateTab('golive')
      if (!activated || state.destroyed) return false
    }
    const navigated = await restartChat(tab.partition)
    if (navigated && !state.destroyed) announce('Abrindo a página de login do Go Live')
    return navigated
  }

  function renderClearBusy(modal, copy, busy) {
    const confirm = modal?.getAction?.('confirm')
    if (confirm) {
      confirm.textContent = busy ? copy.busy : copy.confirm
      confirm.disabled = busy
    }
    const cancel = modal?.getAction?.('cancel')
    if (cancel) cancel.disabled = busy
    const panel = modal?.getPanel?.()
    const closeButton =
      panel && typeof panel.querySelector === 'function'
        ? panel.querySelector('.kolnd-modal__close')
        : null
    if (closeButton) closeButton.disabled = busy
  }

  function closeClearSessionModal() {
    if (!clearModal) return false
    const modal = clearModal
    clearModal = null
    try {
      modal.destroy()
    } catch {
      // Modal já removido.
    }
    return true
  }

  async function confirmClearSession(modal, tab, copy, errorEl) {
    if (!modal || state.clearingSession || state.destroyed) return false
    state.clearingSession = true
    renderClearBusy(modal, copy, true)
    if (errorEl) {
      errorEl.textContent = ''
      errorEl.hidden = true
    }
    let ok = false
    let message = ''
    try {
      const response = await resolveInvoke(CHAT_COMMANDS.clearSession, {
        partition: tab.partition
      })
      unwrapIpcResponse(response)
      ok = true
    } catch (caught) {
      message = errorMessage(caught, copy.errorFallback)
    }
    state.clearingSession = false
    if (state.destroyed) return false
    if (!ok) {
      renderClearBusy(modal, copy, false)
      if (errorEl) {
        errorEl.textContent = message
        errorEl.hidden = false
      }
      const confirm = modal.getAction?.('confirm')
      if (confirm && typeof confirm.focus === 'function') {
        try {
          confirm.focus()
        } catch {
          // foco best-effort
        }
      }
      return false
    }
    clearPartitionError(tab.partition)
    state.loadStates.set(tab.partition, 'loading')
    syncLoadingStatus()
    if (clearModal === modal) {
      clearModal = null
      try {
        modal.close('cleared')
      } catch {
        // já fechado
      }
      try {
        modal.destroy()
      } catch {
        // já destruído
      }
    }
    if (state.activeTabId === tab.id && state.created.has(tab.partition)) {
      await syncBounds(true)
      if (!state.destroyed && state.activeTabId === tab.id) focusHeading()
    }
    return true
  }

  /** Abre a confirmação de "Limpar sessão do Chat" para a aba ativa. */
  function openClearSessionModal(value) {
    const tab = getChatTab(value ?? state.activeTabId)
    if (!tab || state.destroyed || state.clearingSession || clearModal) return false
    const copy = resolveClearSessionCopy(tab)
    const content = doc.createElement('div')
    content.className = 'kolnd-chat-clear'
    content.dataset.chatClearModal = ''
    const lead = doc.createElement('p')
    lead.className = 'kolnd-chat-clear__lead'
    lead.textContent = copy.lead
    const detail = doc.createElement('p')
    detail.className = 'kolnd-chat-clear__detail'
    detail.textContent = copy.detail
    const errorEl = doc.createElement('p')
    errorEl.className = 'kolnd-chat-clear__error'
    errorEl.dataset.chatClearError = ''
    errorEl.setAttribute('role', 'alert')
    errorEl.hidden = true
    content.append(lead, detail, errorEl)
    let modal = null
    modal = createModal({
      doc,
      title: copy.title,
      content,
      destructive: true,
      actions: [
        {
          key: 'cancel',
          label: 'Cancelar',
          variant: 'secondary',
          cancel: true,
          autofocus: true,
          onClick: () => !state.clearingSession
        },
        {
          key: 'confirm',
          label: copy.confirm,
          variant: 'danger',
          closeOnClick: false,
          onClick: () => {
            void confirmClearSession(modal, tab, copy, errorEl)
            return false
          }
        }
      ],
      onClose: () => {
        if (clearModal === modal) clearModal = null
        try {
          modal?.destroy()
        } catch {
          // já destruído
        }
      }
    })
    clearModal = modal
    modal.open()
    return true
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
      syncLoadingStatus()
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
    if (!tab || state.services[tab.id] !== true) return false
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

  // Sempre esconde as outras partições, mesmo as que esta instância da tela
  // ainda não criou: o WebView nativo pode ter ficado visível de uma montagem
  // anterior (ex.: recarga da página principal), e precisa sair da frente.
  async function hidePartition(partition) {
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
    const payload = buildBoundsPayload(
      tab.partition,
      bounds,
      Boolean(visible && bounds.visible),
      state.zoom
    )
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
    // Página inativa (outra aba ou tela cheia do terminal): o resize não pode
    // reexibir o WebView nativo por cima do que está na frente.
    if (state.destroyed || !state.screenActive) return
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

  async function activateTab(value, options = {}) {
    const tab = getChatTab(value)
    if (!tab || state.destroyed) return false
    // Serviço desligado nunca cria/exibe WebView: a aba está desabilitada.
    if (state.services[tab.id] !== true) return false
    const focusMode =
      options && (options.focus === 'tab' || options.focus === 'heading') ? options.focus : null
    state.activeTabId = tab.id
    unread.setActivePartition(tab.id)
    syncTabButtonState()
    syncHeaderSubtitle()
    syncLoadingStatus()

    for (const other of CHAT_TABS) {
      if (other.id === tab.id) continue
      await hidePartition(other.partition)
    }
    if (state.destroyed || state.activeTabId !== tab.id) return false

    if (!state.created.has(tab.partition)) {
      const ensured = await ensureTab(tab)
      if (!ensured) return false
      if (state.destroyed || state.activeTabId !== tab.id) return false
    }
    if (state.errors.has(tab.partition)) {
      syncLoadingStatus()
      const panel = errorPanels.get(tab.partition)
      if (panel) panel.focusPrimary()
      return true
    }
    clearStatus()
    const synced = await syncBounds(true)
    if (!state.destroyed && state.activeTabId === tab.id) {
      if (focusMode === 'tab') focusTabButton(tab.id)
      else if (focusMode === 'heading') focusHeading()
    }
    return synced
  }

  function onTablistKeyDown(event) {
    if (!event || typeof event.key !== 'string') return
    const currentTab = CHAT_TABS.find((tab) => tabButtons.get(tab.id) === event.target)
    if (!currentTab || state.services[currentTab.id] !== true) return
    const nextTabId = resolveEnabledTabNavigation(
      event.key,
      currentTab.id,
      enabledTabIds()
    )
    if (!nextTabId) return
    event.preventDefault()
    const nextButton = tabButtons.get(nextTabId)
    if (nextButton && typeof nextButton.focus === 'function') nextButton.focus()
    void activateTab(nextTabId, { focus: 'tab' })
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
    root.dataset.chatPageActive = state.screenActive ? 'true' : 'false'
    const headingId = `kolnd-chat-heading-${screenId}`
    const optionsMenuId = `kolnd-chat-menu-${screenId}`
    root.setAttribute('aria-labelledby', headingId)

    // Cabeçalho: <h1> nomeia a tela/região do guest (foco programático via
    // `tabindex="-1"`); subtítulo acompanha a aba ativa.
    headerEl = createElement('header', 'kolnd-chat-header')
    headingEl = createElement('h1', 'kolnd-chat-title', CHAT_HEADING_TEXT)
    headingEl.id = headingId
    headingEl.tabIndex = -1
    subtitleEl = createElement('p', 'kolnd-chat-subtitle')
    subtitleEl.dataset.chatSubtitle = ''

    toolbarEl = createElement('div', 'kolnd-chat-toolbar')
    toolbarEl.setAttribute('role', 'toolbar')
    toolbarEl.setAttribute('aria-label', CHAT_TOOLBAR_LABEL)

    // Barra de navegação do guest (Recarregar/Início), como no cabeçalho do
    // Electron: alvos >= 32×32 px e rótulo acessível em aria-label/title.
    const navGroup = createElement('div', 'kolnd-chat-nav')
    navGroup.setAttribute('role', 'group')
    navGroup.setAttribute('aria-label', CHAT_NAV_GROUP_LABEL)

    reloadButton = createElement('button', 'kolnd-chat-tool')
    reloadButton.type = 'button'
    reloadButton.dataset.chatAction = 'reload'
    reloadButton.setAttribute('aria-label', CHAT_NAV_LABELS.reload)
    reloadButton.title = CHAT_NAV_LABELS.reload
    const reloadText = createElement('span', 'kolnd-chat-tool__text', CHAT_NAV_LABELS.reload)
    reloadText.setAttribute('aria-hidden', 'true')
    reloadButton.appendChild(reloadText)
    reloadButton.addEventListener('click', () => {
      void reloadActiveChat()
    })
    navGroup.appendChild(reloadButton)

    homeButton = createElement('button', 'kolnd-chat-tool')
    homeButton.type = 'button'
    homeButton.dataset.chatAction = 'home'
    homeButton.setAttribute('aria-label', CHAT_NAV_LABELS.home)
    homeButton.title = CHAT_NAV_LABELS.home
    const homeText = createElement('span', 'kolnd-chat-tool__text', CHAT_NAV_LABELS.home)
    homeText.setAttribute('aria-hidden', 'true')
    homeButton.appendChild(homeText)
    homeButton.addEventListener('click', () => {
      void goHomeChat()
    })
    navGroup.appendChild(homeButton)

    loginButton = createElement('button', 'kolnd-chat-tool')
    loginButton.type = 'button'
    loginButton.dataset.chatAction = 'login'
    loginButton.setAttribute('aria-label', CHAT_LOGIN_ARIA_LABEL)
    loginButton.title = CHAT_LOGIN_ARIA_LABEL
    const loginText = createElement('span', 'kolnd-chat-tool__text', CHAT_LOGIN_LABEL)
    loginText.setAttribute('aria-hidden', 'true')
    loginButton.appendChild(loginText)
    loginButton.addEventListener('click', () => {
      void goToLogin()
    })
    toolbarEl.appendChild(navGroup)

    // Botão "Login" do Go Live: fora do grupo de navegação (o grupo mantém
    // apenas Recarregar/Início, contrato testado), visível na toolbar.
    toolbarEl.appendChild(loginButton)

    muteButton = createElement('button', 'kolnd-chat-tool')
    muteButton.type = 'button'
    muteButton.dataset.chatAction = 'mute'
    const muteText = createElement('span', 'kolnd-chat-tool__text', 'Som')
    muteText.dataset.chatMuteLabel = ''
    muteText.setAttribute('aria-hidden', 'true')
    muteButton.appendChild(muteText)
    muteButton.addEventListener('click', () => {
      setSoundEnabled(!state.soundEnabled)
    })
    toolbarEl.appendChild(muteButton)

    // Interruptores de serviço (Go Live/WhatsApp): desligado não cria WebView.
    for (const tab of CHAT_TABS) {
      const toggle = createElement('button', 'kolnd-chat-tool')
      toggle.type = 'button'
      toggle.dataset.chatToggle = tab.id
      toggle.setAttribute('role', 'switch')
      const toggleText = createElement(
        'span',
        'kolnd-chat-tool__text',
        CHAT_SERVICE_NAMES[tab.id]
      )
      toggleText.setAttribute('aria-hidden', 'true')
      toggle.appendChild(toggleText)
      toggle.addEventListener('click', () => {
        if (state.destroyed) return
        void setServiceEnabled(tab.id, state.services[tab.id] !== true)
      })
      serviceToggles.set(tab.id, toggle)
      renderServiceToggle(tab.id)
      toolbarEl.appendChild(toggle)
    }

    const zoomGroup = createElement('div', 'kolnd-chat-zoom')
    zoomGroup.setAttribute('role', 'group')
    zoomGroup.setAttribute('aria-label', CHAT_ZOOM_GROUP_LABEL)

    zoomOutButton = createElement('button', 'kolnd-chat-tool kolnd-chat-zoom__btn')
    zoomOutButton.type = 'button'
    zoomOutButton.dataset.chatAction = 'zoom-out'
    zoomOutButton.setAttribute('aria-label', 'Diminuir zoom')
    zoomOutButton.title = 'Diminuir zoom'
    const zoomOutIcon = createElement('span', null, '−')
    zoomOutIcon.setAttribute('aria-hidden', 'true')
    zoomOutButton.appendChild(zoomOutIcon)
    zoomOutButton.addEventListener('click', () => {
      void zoomBy(-1)
    })

    zoomResetButton = createElement('button', 'kolnd-chat-tool kolnd-chat-zoom__value')
    zoomResetButton.type = 'button'
    zoomResetButton.dataset.chatAction = 'zoom-reset'
    zoomResetButton.addEventListener('click', () => {
      void applyZoom(1)
    })

    zoomInButton = createElement('button', 'kolnd-chat-tool kolnd-chat-zoom__btn')
    zoomInButton.type = 'button'
    zoomInButton.dataset.chatAction = 'zoom-in'
    zoomInButton.setAttribute('aria-label', 'Aumentar zoom')
    zoomInButton.title = 'Aumentar zoom'
    const zoomInIcon = createElement('span', null, '+')
    zoomInIcon.setAttribute('aria-hidden', 'true')
    zoomInButton.appendChild(zoomInIcon)
    zoomInButton.addEventListener('click', () => {
      void zoomBy(1)
    })

    zoomGroup.append(zoomOutButton, zoomResetButton, zoomInButton)
    toolbarEl.appendChild(zoomGroup)

    optionsButton = createElement('button', 'kolnd-chat-tool')
    optionsButton.type = 'button'
    optionsButton.dataset.chatAction = 'menu'
    optionsButton.setAttribute('aria-haspopup', 'menu')
    optionsButton.setAttribute('aria-expanded', 'false')
    optionsButton.setAttribute('aria-controls', optionsMenuId)
    optionsButton.setAttribute('aria-label', CHAT_OPTIONS_LABEL)
    optionsButton.title = CHAT_OPTIONS_LABEL
    const optionsText = createElement('span', 'kolnd-chat-tool__text', 'Mais opções')
    optionsText.setAttribute('aria-hidden', 'true')
    optionsButton.appendChild(optionsText)
    optionsButton.addEventListener('click', () => {
      if (state.menuOpen) closeMenu(true)
      else openMenu('first')
    })
    optionsButton.addEventListener('keydown', onOptionsButtonKeyDown)
    toolbarEl.appendChild(optionsButton)

    optionsMenu = createElement('div', 'kolnd-chat-menu')
    optionsMenu.id = optionsMenuId
    optionsMenu.setAttribute('role', 'menu')
    optionsMenu.setAttribute('aria-label', CHAT_OPTIONS_MENU_LABEL)
    optionsMenu.hidden = true
    optionsMenu.addEventListener('keydown', onMenuKeyDown)
    for (const spec of CHAT_MENU_ITEMS) {
      const item = createElement(
        'button',
        spec.danger
          ? 'kolnd-chat-menu__item kolnd-chat-menu__item--danger'
          : 'kolnd-chat-menu__item',
        spec.label
      )
      item.type = 'button'
      item.setAttribute('role', 'menuitem')
      item.dataset.chatMenuItem = spec.id
      item.tabIndex = -1
      item.addEventListener('click', () => {
        void runMenuAction(spec.id)
      })
      menuItems.set(spec.id, item)
      optionsMenu.appendChild(item)
    }

    headerEl.append(headingEl, subtitleEl, toolbarEl, optionsMenu)
    root.appendChild(headerEl)

    tablist = createElement('div', 'kolnd-chat-tabs')
    tablist.setAttribute('role', 'tablist')
    tablist.setAttribute('aria-label', 'Chat')

    statusEl = createElement('p', 'kolnd-chat-status')
    statusEl.setAttribute('role', 'status')
    statusEl.setAttribute('aria-live', 'polite')
    statusEl.setAttribute('aria-atomic', 'true')
    statusEl.hidden = true

    // Região viva curta para anúncios sem texto visível (zoom, mudo).
    liveRegion = createElement('p', 'kolnd-chat-live-region sr-only')
    liveRegion.dataset.chatLive = ''
    liveRegion.setAttribute('role', 'status')
    liveRegion.setAttribute('aria-live', 'polite')
    liveRegion.setAttribute('aria-atomic', 'true')

    // Carregamento/recarga: região viva (texto sr-only; o guest nativo fica
    // por cima do HTML, então não há overlay visual concorrendo com ele).
    loadingStatus = createElement('p', 'kolnd-chat-loading sr-only')
    loadingStatus.dataset.chatLoading = ''
    loadingStatus.setAttribute('role', 'status')
    loadingStatus.setAttribute('aria-live', 'polite')
    loadingStatus.setAttribute('aria-atomic', 'true')

    for (const tab of CHAT_TABS) {
      const button = createElement('button', 'kolnd-chat-tab')
      button.type = 'button'
      button.id = `kolnd-chat-tab-${screenId}-${tab.id}`
      button.dataset.chatTab = tab.id
      button.setAttribute('role', 'tab')
      button.setAttribute('aria-controls', `kolnd-chat-panel-${screenId}-${tab.id}`)
      button.setAttribute('aria-label', tab.label)
      button.title = tab.label
      const selected = tab.id === state.activeTabId
      button.setAttribute('aria-selected', selected ? 'true' : 'false')
      button.tabIndex = selected ? 0 : -1
      const labelEl = createElement('span', 'kolnd-chat-tab-label', tab.label)
      button.appendChild(labelEl)
      const badge = createChatUnreadBadge({ doc, className: 'kolnd-chat-tab-badge' })
      button.appendChild(badge.element)
      tabBadges.set(tab.id, badge)
      button.addEventListener('click', () => {
        if (state.services[tab.id] !== true) return
        unread.primeSound()
        void activateTab(tab.id, { focus: 'tab' })
      })
      tabButtons.set(tab.id, button)
      tablist.appendChild(button)
    }
    tablist.addEventListener('keydown', onTablistKeyDown)

    root.appendChild(tablist)
    root.appendChild(statusEl)
    root.appendChild(liveRegion)
    root.appendChild(loadingStatus)

    offlineBanner = createElement('div', 'kolnd-chat-offline')
    offlineBanner.setAttribute('role', 'status')
    offlineBanner.setAttribute('aria-live', 'polite')
    offlineBanner.setAttribute('aria-atomic', 'true')
    offlineBanner.appendChild(createElement('span', null, ''))
    offlineBanner.hidden = !shouldShowOfflineBanner({ offline: state.offline })
    root.appendChild(offlineBanner)

    const panelsContainer = createElement('div', 'kolnd-chat-panels')
    for (const tab of CHAT_TABS) {
      const panel = createElement('div', 'kolnd-chat-panel')
      panel.id = `kolnd-chat-panel-${screenId}-${tab.id}`
      panel.dataset.chatPanel = tab.id
      panel.setAttribute('role', 'tabpanel')
      panel.setAttribute('aria-labelledby', `kolnd-chat-tab-${screenId}-${tab.id}`)

      const host = createElement('div', 'kolnd-chat-host')
      host.dataset.chatHost = tab.partition
      host.id = `kolnd-chat-host-${screenId}-${tab.id}`
      host.dataset.chatOrigin = tab.origin
      const hostA11y = resolveChatHostA11y(tab)
      host.setAttribute('role', hostA11y.role)
      host.setAttribute('aria-label', hostA11y.ariaLabel)
      host.title = hostA11y.title
      panel.appendChild(host)

      const errorLayer = createElement('div', 'kolnd-chat-error-layer')
      errorLayer.dataset.chatError = tab.partition
      errorLayer.hidden = true
      panel.appendChild(errorLayer)
      errorLayers.set(tab.id, errorLayer)

      hosts.set(tab.id, host)
      panels.set(tab.id, panel)
      applyPanelA11y(tab.id)
      panelsContainer.appendChild(panel)
    }
    root.appendChild(panelsContainer)

    syncHeaderSubtitle()
    renderMuteButton()
    renderServiceToggles()
    syncTabButtonState()
    renderZoomControls()
    syncLoadingStatus()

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
    applyRootActive()
    if (typeof doc.addEventListener === 'function') {
      doc.addEventListener('click', onDocumentClick, true)
    }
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
      if (state.services[tab.id] !== true) continue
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
    if (!initial) {
      syncTabButtonState()
      syncHeaderSubtitle()
      syncLoadingStatus()
      return true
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
    state.menuOpen = false
    state.clearingSession = false
    closeClearSessionModal()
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
    if (typeof doc.removeEventListener === 'function') {
      doc.removeEventListener('click', onDocumentClick, true)
    }
    if (tablist) tablist.removeEventListener('keydown', onTablistKeyDown)
    if (optionsMenu) optionsMenu.removeEventListener('keydown', onMenuKeyDown)
    if (optionsButton) optionsButton.removeEventListener('keydown', onOptionsButtonKeyDown)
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
    // backend e é retomada na próxima montagem da tela. Esconde todas as
    // partições (não só as criadas aqui) para não deixar guest órfão visível.
    for (const tab of CHAT_TABS) {
      const payload = buildVisiblePayload(tab.partition, false)
      if (!payload || typeof invoke !== 'function') continue
      try {
        Promise.resolve(invoke(CHAT_COMMANDS.setVisible, { args: payload })).catch(() => {})
      } catch {
        // best-effort
      }
    }
    if (root && root.parentNode) root.parentNode.removeChild(root)
    root = null
    headerEl = null
    headingEl = null
    subtitleEl = null
    toolbarEl = null
    reloadButton = null
    homeButton = null
    loginButton = null
    muteButton = null
    serviceToggles.clear()
    zoomOutButton = null
    zoomResetButton = null
    zoomInButton = null
    optionsButton = null
    optionsMenu = null
    menuItems.clear()
    tablist = null
    statusEl = null
    liveRegion = null
    loadingStatus = null
    offlineBanner = null
    tabButtons.clear()
    tabBadges.clear()
    panels.clear()
    hosts.clear()
    errorLayers.clear()
  }

  function setPageActive(active) {
    const nextActive = active === true
    const changed = unread.setPageActive(nextActive)
    const wasActive = state.screenActive
    state.screenActive = nextActive
    applyRootActive()
    if (!nextActive) {
      closeMenu(false)
    } else if (!wasActive) {
      // Ao voltar para o Chat o foco vai ao cabeçalho, nunca ao site.
      focusHeading()
    }
    syncUnreadBadges()
    return changed
  }

  function setSoundEnabled(enabled) {
    const next = enabled === true
    const previous = state.soundEnabled
    state.soundEnabled = next
    const changed = unread.setSoundEnabled(next)
    renderMuteButton()
    if (next !== previous) {
      announce(next ? CHAT_MUTE_LABELS.activated : CHAT_MUTE_LABELS.silenced)
    }
    return changed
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
    const tab = getChatTab(state.activeTabId)
    return {
      activeTabId: state.activeTabId,
      created: [...state.created],
      lastBounds: Object.fromEntries(state.lastBounds),
      lastPath: state.lastPath,
      services: { ...state.services },
      unread: unread.getSnapshot(),
      status: state.status,
      errors: Object.fromEntries(state.errors),
      loadStates: Object.fromEntries(state.loadStates),
      offline: state.offline,
      zoom: state.zoom,
      soundEnabled: state.soundEnabled,
      muted: !state.soundEnabled,
      screenActive: state.screenActive,
      menuOpen: state.menuOpen,
      clearingSession: state.clearingSession,
      clearSessionOpen: Boolean(clearModal && clearModal.isOpen?.()),
      loadingMessage: chatLoadingMessage(tab, tab ? state.loadStates.get(tab.partition) : null),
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
    reload: reloadActiveChat,
    goHome: goHomeChat,
    goToLogin,
    openInBrowser,
    openClearSession: openClearSessionModal,
    closeClearSession: closeClearSessionModal,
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
    setServiceEnabled,
    isServiceEnabled,
    getServices: () => ({ ...state.services }),
    setZoom: applyZoom,
    zoomIn: () => zoomBy(1),
    zoomOut: () => zoomBy(-1),
    resetZoom: () => applyZoom(1),
    getZoom: () => state.zoom,
    focusHeading,
    openOptionsMenu: () => openMenu('first'),
    closeOptionsMenu: (restoreFocus = true) => closeMenu(restoreFocus),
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
