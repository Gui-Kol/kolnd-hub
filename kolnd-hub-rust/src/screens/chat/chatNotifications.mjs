// Não lidas, badge e som do Chat (Task 19) — espelho de `parseChatUnread`,
// `normalizeChatLastPath` e do badge do Electron, em vanilla ESM sem deps.
//
// Regras de ouro:
// - o título do site nunca sai daqui: `parseChatUnread` devolve só
//   `{ count, hasUnread }` e o backend também nunca manda o título;
// - badge: ponto (`•`) quando há algo novo sem número, número até 9 e `9+`
//   acima de 9; ignorado enquanto a página Chat está ativa e zerado ao navegar
//   para o Chat;
// - som local (`assets/sounds/chat-notification.wav`), sem telemetria; falha de
//   áudio é silenciosa e nunca quebra a navegação;
// - `lastPath` só pathname, sem query/hash, ≤ 300 caracteres, nunca
//   login/OAuth/convite.

export const CHAT_HOST = 'golive.nemtudo.me'
export const CHAT_URL = 'https://golive.nemtudo.me/groups'
export const CHAT_UNREAD_MAX = 99
export const CHAT_UNREAD_NONE = Object.freeze({ count: 0, hasUnread: false })
export const CHAT_LAST_PATH_MAX_LENGTH = 300

// Eventos emitidos pelo backend Rust (`chat/unread.rs`).
export const CHAT_UNREAD_EVENT = 'chat:unread'
export const CHAT_WHATSAPP_UNREAD_EVENT = 'chat:whatsapp-unread'

// Comandos Tauri equivalentes aos canais do Electron (Tauri não aceita `:`).
export const CHAT_PREFS_COMMANDS = Object.freeze({
  prefsGet: 'chat_prefs_get',
  unreadGet: 'chat_unread_get'
})

// Som de notificação local (arquivo no próprio app, sem rede/telemetria).
export const CHAT_NOTIFICATION_SOUND_SRC = new URL(
  '../../assets/sounds/chat-notification.wav',
  import.meta.url
).href

const CHAT_LAST_PATH_BLOCKED_SEGMENTS = new Set([
  'oauth',
  'oauth2',
  'auth',
  'callback',
  'login',
  'logout',
  'invite'
])

const CHAT_UNREAD_PREFIX = /^(?:\(\s*(\d{1,4})\s*\+?\s*\)|\[\s*(\d{1,4})\s*\+?\s*\])/
const CHAT_UNREAD_BULLET = /^[•*·●▪◦‣]/
const CHAT_UNREAD_MESSAGE_COUNT = /(\d{1,4})\s+mensage(?:m|ns)\b/i
const CHAT_UNREAD_NEW_MESSAGE = /\bnovas?\s+mensage(?:m|ns)\b/i

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value)
}

function unreadWithCount(rawCount) {
  const count = Number(rawCount)
  if (!Number.isFinite(count) || count <= 0) return { ...CHAT_UNREAD_NONE }
  return { count: Math.min(Math.trunc(count), CHAT_UNREAD_MAX), hasUnread: true }
}

/**
 * Lê o indicador de não lidas a partir do título do site (equivalente ao
 * `parseChatUnread` do Electron). Aceita `(N) …`, `[N] …`, `•`/`*`, `N
 * mensagens` e “nova mensagem”; ignora títulos comuns e números no meio.
 * Devolve no máximo 99 e nunca o título em si.
 */
export function parseChatUnread(title) {
  if (typeof title !== 'string') return { ...CHAT_UNREAD_NONE }

  const value = title.trim()
  if (!value) return { ...CHAT_UNREAD_NONE }

  const prefix = CHAT_UNREAD_PREFIX.exec(value)
  if (prefix) return unreadWithCount(prefix[1] ?? prefix[2])

  if (CHAT_UNREAD_BULLET.test(value)) return { count: 0, hasUnread: true }

  const messageCount = CHAT_UNREAD_MESSAGE_COUNT.exec(value)
  if (messageCount) return unreadWithCount(messageCount[1])

  if (CHAT_UNREAD_NEW_MESSAGE.test(value)) return { count: 0, hasUnread: true }

  return { ...CHAT_UNREAD_NONE }
}

/**
 * `true` só para https no host exato do Go Live (sem subdomínio nem porta
 * alternativa), equivalente ao `isChatUrl` do Electron.
 */
export function isChatUrl(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return false
  try {
    const url = new URL(raw.trim())
    return url.protocol === 'https:' && url.hostname === CHAT_HOST && url.port === ''
  } catch {
    return false
  }
}

/**
 * Normaliza o caminho da última sala do Chat: só string, resolve URL/base
 * contra `https://golive.nemtudo.me` e exige https no host exato (sem porta
 * alternativa/credenciais). Devolve só o `pathname`, começando com `/`, sem
 * query/hash; login/OAuth/convite, raiz, vazio e > 300 chars viram `''`.
 */
export function normalizeChatLastPath(raw) {
  if (typeof raw !== 'string') return ''

  const value = raw.trim()
  if (!value) return ''

  let url
  try {
    url = new URL(value, `https://${CHAT_HOST}`)
  } catch {
    return ''
  }

  if (url.protocol !== 'https:' || url.hostname !== CHAT_HOST || url.port !== '') return ''
  if (url.username !== '' || url.password !== '') return ''

  const pathname = url.pathname
  if (!pathname.startsWith('/') || pathname === '/') return ''
  if (pathname.length > CHAT_LAST_PATH_MAX_LENGTH) return ''

  const firstSegment = pathname.split('/')[1]?.toLowerCase() ?? ''
  if (CHAT_LAST_PATH_BLOCKED_SEGMENTS.has(firstSegment)) return ''

  return pathname
}

/** URL inicial do Go Live: `https://golive.nemtudo.me<lastPath>` ou `/groups`. */
export function goliveStartUrl(lastPath) {
  const normalized = normalizeChatLastPath(lastPath)
  return normalized ? `https://${CHAT_HOST}${normalized}` : CHAT_URL
}

/** Valida o payload `{ count, hasUnread }` vindo do backend; `null` = inválido. */
export function normalizeChatUnread(payload) {
  if (!isRecord(payload)) return null
  const { count, hasUnread } = payload
  if (!isFiniteNumber(count) || count < 0 || count > CHAT_UNREAD_MAX) return null
  if (typeof hasUnread !== 'boolean') return null
  if (!hasUnread) return { ...CHAT_UNREAD_NONE }
  return { count: Math.trunc(count), hasUnread: true }
}

/** Normaliza o snapshot `{ golive, whatsapp }` de `chat_unread_get`. */
export function normalizeChatUnreadSnapshot(payload) {
  if (!isRecord(payload)) {
    return { golive: { ...CHAT_UNREAD_NONE }, whatsapp: { ...CHAT_UNREAD_NONE } }
  }
  return {
    golive: normalizeChatUnread(payload.golive) ?? { ...CHAT_UNREAD_NONE },
    whatsapp: normalizeChatUnread(payload.whatsapp) ?? { ...CHAT_UNREAD_NONE }
  }
}

/**
 * Formata o badge: `null` sem não lidas, `{ kind: 'dot', text: '•' }` quando
 * há não lida sem contagem e `{ kind: 'count', text }` com número até 9 ou `9+`.
 */
export function formatChatUnreadBadge(unread) {
  if (!isRecord(unread) || unread.hasUnread !== true) return null
  const count = isFiniteNumber(unread.count) ? Math.max(0, Math.trunc(unread.count)) : 0
  if (count <= 0) return { kind: 'dot', text: '•' }
  return { kind: 'count', text: count > 9 ? '9+' : String(count) }
}

/** Badge só aparece fora da página Chat (ignorado enquanto ela está ativa). */
export function shouldShowChatUnreadBadge(unread, { pageActive = false } = {}) {
  if (pageActive === true) return false
  return formatChatUnreadBadge(unread) !== null
}

/** Rótulo acessível do item; `undefined` quando não há não lidas. */
export function chatUnreadAriaLabel(unread, label = 'Chat') {
  const name = typeof label === 'string' && label.trim() ? label.trim() : 'Chat'
  if (!isRecord(unread) || unread.hasUnread !== true) return undefined
  const count = isFiniteNumber(unread.count) ? Math.max(0, Math.trunc(unread.count)) : 0
  if (count <= 0) return `${name}, mensagens não lidas`
  return `${name}, ${count} não lida${count === 1 ? '' : 's'}`
}

/**
 * `true` quando a não lida aumentou em relação ao estado anterior. O primeiro
 * valor conhecido (`previous` vazio) com não lida nova conta como aumento; o
 * carregamento inicial do snapshot não toca som.
 */
export function didChatUnreadIncrease(previous, next) {
  if (!isRecord(next) || next.hasUnread !== true) return false
  if (!isRecord(previous)) return true
  if (previous.hasUnread !== true) return true
  const nextCount = isFiniteNumber(next.count) ? Math.max(0, Math.trunc(next.count)) : 0
  const prevCount = isFiniteNumber(previous.count) ? Math.max(0, Math.trunc(previous.count)) : 0
  return nextCount > prevCount
}

/**
 * Decide se o som de notificação toca: só quando a não lida aumentou, o som
 * está ligado e o usuário não está olhando exatamente aquela aba com a página
 * Chat ativa.
 */
export function shouldPlayChatNotification({
  increased,
  soundEnabled = true,
  pageActive = false,
  partitionActive = false
}) {
  if (increased !== true) return false
  if (soundEnabled === false) return false
  if (pageActive === true && partitionActive === true) return false
  return true
}

/** Aplica `aria-label` do badge à aba, preservando o rótulo base sem não lidas. */
export function applyChatUnreadAriaLabel(element, unread, baseLabel) {
  if (!element || typeof element.setAttribute !== 'function') return undefined
  const label = chatUnreadAriaLabel(unread, baseLabel)
  element.setAttribute('aria-label', label ?? String(baseLabel ?? 'Chat'))
  return label
}

/** Inscreve em um evento Tauri 2 quando disponível; devolve cancelar ou `null`. */
export function listenTauriEvent(win, name, handler) {
  const listen = win?.__TAURI__?.event?.listen
  if (typeof listen !== 'function') return null
  let unlisten = null
  let cancelled = false
  try {
    const pending = listen.call(win.__TAURI__.event, name, handler)
    if (pending && typeof pending.then === 'function') {
      pending
        .then((fn) => {
          if (typeof fn !== 'function') return
          if (cancelled) fn()
          else unlisten = fn
        })
        .catch(() => {})
    } else if (typeof pending === 'function') {
      unlisten = pending
    }
  } catch {
    return null
  }
  return () => {
    cancelled = true
    if (typeof unlisten === 'function') {
      try {
        unlisten()
      } catch {
        // best-effort
      }
      unlisten = null
    }
  }
}

/**
 * Controlador do som local do Chat. Usa `window.Audio` (ou `<audio>`), toca
 * no máximo uma vez por evento e nunca lança: áudio bloqueado/ausente é
 * silencioso. `prime()` deve ser chamado num gesto do usuário para liberar o
 * autoplay no WebView.
 */
export function createChatNotificationSound({
  win,
  doc,
  src = CHAT_NOTIFICATION_SOUND_SRC,
  volume = 0.45
} = {}) {
  let audio = null
  const safeVolume = isFiniteNumber(volume) ? Math.min(1, Math.max(0, volume)) : 0.45

  function ensureAudio() {
    if (audio) return audio
    try {
      const Ctor = typeof win?.Audio === 'function' ? win.Audio : null
      if (Ctor) {
        audio = new Ctor(src)
      } else if (doc && typeof doc.createElement === 'function') {
        audio = doc.createElement('audio')
        audio.src = src
      }
    } catch {
      audio = null
    }
    if (audio) {
      try {
        audio.preload = 'auto'
        audio.volume = safeVolume
      } catch {
        // player mínimo em teste/jsdom: segue sem propriedades extras
      }
    }
    return audio
  }

  function prime() {
    const player = ensureAudio()
    if (!player || typeof player.play !== 'function') return false
    try {
      const wasMuted = player.muted === true
      player.muted = true
      const pending = player.play()
      if (pending && typeof pending.catch === 'function') pending.catch(() => {})
      if (typeof player.pause === 'function') player.pause()
      try {
        player.currentTime = 0
      } catch {
        // player sem currentTime programável
      }
      player.muted = wasMuted
      return true
    } catch {
      return false
    }
  }

  function play() {
    const player = ensureAudio()
    if (!player || typeof player.play !== 'function') return false
    try {
      try {
        player.currentTime = 0
      } catch {
        // player sem currentTime programável
      }
      const pending = player.play()
      if (pending && typeof pending.catch === 'function') pending.catch(() => {})
      return true
    } catch {
      return false
    }
  }

  function destroy() {
    if (audio && typeof audio.pause === 'function') {
      try {
        audio.pause()
      } catch {
        // best-effort
      }
    }
    audio = null
  }

  return {
    play,
    prime,
    destroy,
    getElement: () => audio,
    getSrc: () => src
  }
}

const CHAT_NOTIFICATION_PARTITIONS = ['golive', 'whatsapp']

function normalizePartitionId(partition) {
  if (partition === 'golive' || partition === 'persist:golive') return 'golive'
  if (partition === 'whatsapp' || partition === 'persist:whatsapp') return 'whatsapp'
  return null
}

/** Serviços ligados por padrão (o toggle desliga explicitamente). */
function normalizeChatServices(input) {
  const result = { golive: true, whatsapp: true }
  if (!isRecord(input)) return result
  if (typeof input.golive === 'boolean') result.golive = input.golive
  if (typeof input.whatsapp === 'boolean') result.whatsapp = input.whatsapp
  return result
}

function unwrapIpcData(response) {
  if (!isRecord(response) || response.success !== true) return null
  return response.data
}

/**
 * Controlador de não lidas e notificações do Chat. Assina `chat:unread`
 * (Go Live) e `chat:whatsapp-unread` (WhatsApp), valida o payload (só
 * `{ count, hasUnread }`), atualiza o badge e toca o som local quando a não
 * lida aumenta.
 *
 * - `pageActive`: enquanto a página Chat está ativa o badge externo fica
 *   ignorado (`getChatTabBadge()` → `null`) e o som é suprimido na aba ativa;
 * - `setPageActive(true)` zera o estado (equivalente a `navigate('chat')`);
 * - o título do site nunca passa por aqui.
 */
export function createChatUnreadController({
  win,
  doc,
  invoke,
  listenEvent,
  sound,
  soundSrc = CHAT_NOTIFICATION_SOUND_SRC,
  soundEnabled = true,
  pageActive = false,
  activePartition = null,
  servicesEnabled = null,
  label = 'Chat',
  onUnreadChange
} = {}) {
  const state = {
    golive: { ...CHAT_UNREAD_NONE },
    whatsapp: { ...CHAT_UNREAD_NONE },
    pageActive: pageActive === true,
    activePartition: normalizePartitionId(activePartition),
    servicesEnabled: normalizeChatServices(servicesEnabled),
    soundEnabled: soundEnabled !== false,
    destroyed: false
  }
  const unsubscribers = []
  let soundController = sound ?? null
  let ownsSound = !sound

  function getSnapshot() {
    return {
      golive: state.servicesEnabled.golive ? { ...state.golive } : { ...CHAT_UNREAD_NONE },
      whatsapp: state.servicesEnabled.whatsapp ? { ...state.whatsapp } : { ...CHAT_UNREAD_NONE }
    }
  }

  function notify(meta) {
    if (typeof onUnreadChange !== 'function') return
    try {
      onUnreadChange(getSnapshot(), meta)
    } catch {
      // callback da UI nunca derruba o controlador
    }
  }

  function getSound() {
    if (!soundController) {
      soundController = createChatNotificationSound({ win, doc, src: soundSrc })
      ownsSound = true
    }
    return soundController
  }

  function receive(partition, payload) {
    const id = normalizePartitionId(partition)
    if (!id || state.destroyed || state.servicesEnabled[id] !== true) return null
    const next = normalizeChatUnread(payload)
    if (!next) return null

    const previous = state[id]
    const changed = previous.count !== next.count || previous.hasUnread !== next.hasUnread
    const increased = didChatUnreadIncrease(previous, next)
    if (changed) {
      state[id] = next
    }

    const partitionActive =
      state.pageActive && (state.activePartition === null || state.activePartition === id)
    if (
      shouldPlayChatNotification({
        increased,
        soundEnabled: state.soundEnabled,
        pageActive: state.pageActive,
        partitionActive
      })
    ) {
      getSound().play()
    }

    if (changed) {
      notify({ partition: id, previous, next, increased })
    }
    return next
  }

  function clear() {
    const changed =
      state.golive.count !== 0 ||
      state.golive.hasUnread ||
      state.whatsapp.count !== 0 ||
      state.whatsapp.hasUnread
    state.golive = { ...CHAT_UNREAD_NONE }
    state.whatsapp = { ...CHAT_UNREAD_NONE }
    if (changed) notify({ partition: null, previous: null, next: null, increased: false })
    return changed
  }

  function setPageActive(active) {
    const next = active === true
    if (next === state.pageActive) return false
    state.pageActive = next
    // Navegar para o Chat zera o contador do Hub; o próximo título do site
    // reflete a leitura real.
    if (next) clear()
    notify({ partition: null, previous: null, next: null, increased: false })
    return true
  }

  function setActivePartition(partition) {
    const id = normalizePartitionId(partition)
    state.activePartition = id && state.servicesEnabled[id] ? id : null
    return state.activePartition
  }

  /**
   * Liga/desliga o controle de não lidas de um serviço: desligado ignora
   * eventos daquela partição (WebView desmontado/oculto) e zera o badge/som.
   */
  function setServiceEnabled(partition, enabled) {
    const id = normalizePartitionId(partition)
    if (!id) return false
    const next = enabled === true
    state.servicesEnabled[id] = next
    if (!next) {
      const previous = state[id]
      const hadUnread = previous.count !== 0 || previous.hasUnread
      state[id] = { ...CHAT_UNREAD_NONE }
      if (state.activePartition === id) state.activePartition = null
      if (hadUnread) {
        notify({ partition: id, previous, next: state[id], increased: false, disabled: true })
      }
    }
    return next
  }

  function isServiceEnabled(partition) {
    const id = normalizePartitionId(partition)
    return Boolean(id && state.servicesEnabled[id] === true)
  }

  function setSoundEnabled(enabled) {
    state.soundEnabled = enabled === true
    return state.soundEnabled
  }

  async function start() {
    if (state.destroyed) return false
    const subscribe =
      typeof listenEvent === 'function'
        ? listenEvent
        : (name, handler) => listenTauriEvent(win, name, handler)

    for (const [name, partition] of [
      [CHAT_UNREAD_EVENT, 'golive'],
      [CHAT_WHATSAPP_UNREAD_EVENT, 'whatsapp']
    ]) {
      try {
        const unsubscribe = subscribe(name, (event) => {
          const payload = isRecord(event) && 'payload' in event ? event.payload : event
          receive(partition, payload)
        })
        if (typeof unsubscribe === 'function') unsubscribers.push(unsubscribe)
      } catch {
        // sem barramento de eventos (ex.: preview/jsdom): segue só com o snapshot
      }
    }

    if (typeof invoke === 'function') {
      try {
        const response = await invoke(CHAT_PREFS_COMMANDS.unreadGet)
        const snapshot = normalizeChatUnreadSnapshot(unwrapIpcData(response))
        state.golive = state.servicesEnabled.golive
          ? snapshot.golive
          : { ...CHAT_UNREAD_NONE }
        state.whatsapp = state.servicesEnabled.whatsapp
          ? snapshot.whatsapp
          : { ...CHAT_UNREAD_NONE }
        notify({ partition: null, previous: null, next: null, increased: false })
      } catch {
        // Snapshot é opcional: o próximo evento atualiza o estado.
      }
    }
    return true
  }

  function destroy() {
    if (state.destroyed) return
    state.destroyed = true
    for (const unsubscribe of unsubscribers) {
      try {
        unsubscribe()
      } catch {
        // best-effort
      }
    }
    unsubscribers.length = 0
    if (ownsSound && soundController && typeof soundController.destroy === 'function') {
      soundController.destroy()
    }
    soundController = null
  }

  function getUnread(partition) {
    const id = normalizePartitionId(partition)
    if (!id || state.servicesEnabled[id] !== true) return { ...CHAT_UNREAD_NONE }
    return { ...state[id] }
  }

  function getTabBadge(partition) {
    return formatChatUnreadBadge(getUnread(partition))
  }

  /**
   * Badge externo (item Chat do Hub): Go Live, ignorado enquanto a página
   * Chat está ativa.
   */
  function getChatTabBadge() {
    if (state.pageActive || state.servicesEnabled.golive !== true) return null
    return formatChatUnreadBadge(state.golive)
  }

  function getChatTabAriaLabel() {
    if (state.pageActive) return label
    const golive = state.servicesEnabled.golive ? state.golive : CHAT_UNREAD_NONE
    return chatUnreadAriaLabel(golive, label) ?? label
  }

  function primeSound() {
    if (state.destroyed) return false
    return getSound().prime()
  }

  function getState() {
    return {
      ...getSnapshot(),
      pageActive: state.pageActive,
      activePartition: state.activePartition,
      servicesEnabled: { ...state.servicesEnabled },
      soundEnabled: state.soundEnabled,
      destroyed: state.destroyed,
      partitions: [...CHAT_NOTIFICATION_PARTITIONS]
    }
  }

  return {
    start,
    receive,
    clear,
    setPageActive,
    setActivePartition,
    setServiceEnabled,
    isServiceEnabled,
    setSoundEnabled,
    destroy,
    primeSound,
    getUnread,
    getSnapshot,
    getTabBadge,
    getChatTabBadge,
    getChatTabAriaLabel,
    getState
  }
}

/**
 * Cria o elemento visual do badge (`.kolnd-chat-unread-badge`): escondido sem
 * não lidas ou com a página ativa; `•` sem contagem; número até 9; `9+` acima.
 * `aria-hidden` porque o rótulo acessível vai na aba (`applyChatUnreadAriaLabel`).
 */
export function createChatUnreadBadge({ doc, className = 'kolnd-chat-unread-badge' } = {}) {
  if (!doc || typeof doc.createElement !== 'function') {
    throw new Error('createChatUnreadBadge requer doc')
  }
  const element = doc.createElement('span')
  element.setAttribute('aria-hidden', 'true')
  element.hidden = true

  function update(unread, options = {}) {
    const visible = shouldShowChatUnreadBadge(unread, {
      pageActive: options.pageActive === true
    })
    const badge = visible ? formatChatUnreadBadge(unread) : null
    if (!badge) {
      element.hidden = true
      element.textContent = ''
      element.removeAttribute('data-unread-kind')
      element.className = className
      return null
    }
    element.hidden = false
    element.textContent = badge.text
    element.setAttribute('data-unread-kind', badge.kind)
    element.className = `${className} ${className}--${badge.kind}`
    return badge
  }

  update(null)
  return {
    element,
    update,
    getElement: () => element
  }
}
