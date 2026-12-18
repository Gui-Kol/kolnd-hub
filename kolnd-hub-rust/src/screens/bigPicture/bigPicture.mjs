// Modo Big Picture do Kolnd Hub (frontend vanilla ESM zero-dep).
//
// Paridade razoável com o `components/bigPicture/*` do Electron:
// - overlay em tela cheia (role=dialog) sobre o shell, com carrossel dos jogos
//   da biblioteca (capas/ícones do backend, foco em destaque, nome/origem/tempo
//   de jogo, indicador de jogo em execução) e fundo com a arte real do jogo
//   em foco (capa escolhida → banner online da Steam por appid → ícone
//   desfocado → gradiente) com blur, scrims e crossfade;
// - navegação por teclado (←/→/Home/End/Enter/Esc/B/M), gamepad via Gamepad
//   API quando presente (degrada sem quebrar) e mouse;
// - tela de opções (Continuar / Configurações do Big Picture / Sair) com
//   submenu de monitor, botão do HUD (0..15) e sons, persistidos por
//   `big_picture_set_prefs` com feedback acessível;
// - iniciar/encerrar jogo reutilizando `games_launch`/`games_stop`/`games_get`;
// - eventos do backend (`big-picture:entered`/`exited`/`fullscreen-changed`/
//   `enter-requested`) mantêm o overlay coerente com o atalho global;
// - transição CSS leve (fade/zoom) e SFX sintetizados via WebAudio (sem
//   assets binários novos). WebGL/partículas da transição do Electron ficam
//   fora desta versão.
//
// O backend Rust cuida da janela (tela cheia no monitor, snapshot/restauração)
// e dos monitores reais; aqui só desenhamos e chamamos o IPC. O `invoke` e o
// `listenEvent` são injetáveis para testes/preview.

export const BIG_PICTURE_CLASS = 'kolnd-bp'
export const BIG_PICTURE_DEFAULT_HUD_BUTTON = 11
export const BIG_PICTURE_MAX_HUD_BUTTON = 15
export const BIG_PICTURE_DEFAULT_PREFS = Object.freeze({
  monitorId: null,
  hudButton: BIG_PICTURE_DEFAULT_HUD_BUTTON,
  sounds: true
})

export const BIG_PICTURE_COMMANDS = Object.freeze({
  getPrefs: 'big_picture_get_prefs',
  setPrefs: 'big_picture_set_prefs',
  getMonitors: 'big_picture_get_monitors',
  enter: 'big_picture_enter',
  exit: 'big_picture_exit',
  status: 'big_picture_status',
  gamesGet: 'games_get',
  gamesRunning: 'games_running',
  gamesLaunch: 'games_launch',
  gamesStop: 'games_stop',
  gamesGetIcon: 'games_get_icon',
  gamesGetCover: 'games_get_cover'
})

export const BIG_PICTURE_EVENTS = Object.freeze({
  entered: 'big-picture:entered',
  exited: 'big-picture:exited',
  fullscreenChanged: 'big-picture:fullscreen-changed',
  enterRequested: 'big-picture:enter-requested',
  toggle: 'big-picture:toggle'
})

export const BIG_PICTURE_LABELS = Object.freeze({
  dialog: 'Big Picture',
  settings: 'Configurações do Big Picture',
  exit: 'Sair do Big Picture',
  options: 'Opções do Big Picture',
  carousel: 'Jogos da biblioteca',
  primaryPlay: 'Jogar',
  primaryStop: 'Encerrar',
  retry: 'Tentar novamente',
  emptyTitle: 'Nenhum jogo na biblioteca',
  emptyHint: 'Adicione jogos na Biblioteca para usar o Big Picture.',
  loading: 'Carregando biblioteca…',
  running: 'Em execução',
  loadError: 'Não foi possível carregar a biblioteca.',
  unavailable: 'Big Picture indisponível: integração com o aplicativo não encontrada.',
  saveError: 'Não foi possível salvar. Tente de novo.',
  saved: 'Ajuste salvo.'
})

const ORIGIN_LABELS = Object.freeze({
  steam: 'Steam',
  epic: 'Epic Games',
  minecraft: 'Minecraft',
  custom: 'Personalizado'
})

const AUTOMATIC_MONITOR_LABEL = 'Monitor principal (automático)'
const UNAVAILABLE_MONITOR_LABEL = 'Indisponível (monitor salvo não conectado)'
// Duração do crossfade do fundo (alinhada à transição de 0,4 s do Electron).
const BACKGROUND_FADE_MS = 400
// Banner online: só a arte horizontal da Steam por appid numérico, espelhando
// o `main/games/banners.ts` do Electron (`library_hero.jpg` → `header.jpg`).
// A URL é sempre montada aqui a partir do appid inteiro (nunca vem do
// renderer) e o host é fixo; nenhum outro domínio é consultado.
const STEAM_CDN_ORIGIN = 'https://cdn.cloudflare.steamstatic.com'
const STEAM_BANNER_FILES = Object.freeze(['library_hero.jpg', 'header.jpg'])
const STEAM_BANNER_URL_RE =
  /^https:\/\/cdn\.cloudflare\.steamstatic\.com\/steam\/apps\/(\d{1,12})\/(?:library_hero|header)\.jpg$/

// Rótulos dos botões do gamepad no perfil padrão/Xbox (0–15).
const HUD_BUTTON_LABELS = Object.freeze([
  'A',
  'B',
  'X',
  'Y',
  'LB',
  'RB',
  'LT',
  'RT',
  'View (Back)',
  'Menu (Start)',
  'L3',
  'R3',
  'D-pad ↑',
  'D-pad ↓',
  'D-pad ←',
  'D-pad →'
])

const SVG_NS = 'http://www.w3.org/2000/svg'
const GAMEPAD_PATH =
  'M6.5 7h-3v1.5h1v1H6v1h1v-1h1V8.5H7V7Zm7.3.6a.9.9 0 1 0 0 1.8.9.9 0 0 0 0-1.8Zm-1.9-1.4a.9.9 0 1 0 0 1.8.9.9 0 0 0 0-1.8ZM14.6 4H9.4a3 3 0 0 0-2.2 1L3 9.4A2.4 2.4 0 0 0 6.9 12l.5-.7h5.2l.5.7a2.4 2.4 0 0 0 3.9-2.6l-4.2-4.4A3 3 0 0 0 14.6 4Z'
const SETTINGS_PATH =
  'M8 5.2A2.8 2.8 0 1 0 8 10.8 2.8 2.8 0 0 0 8 5.2Zm6.4 3.7v-1.8l-1.5-.3a4.9 4.9 0 0 0-.5-1.1l.8-1.3-1.3-1.3-1.3.8a4.9 4.9 0 0 0-1.1-.5L9.2 1.9H7.4l-.3 1.5a4.9 4.9 0 0 0-1.1.5L4.7 3.1 3.4 4.4l.8 1.3a4.9 4.9 0 0 0-.5 1.1l-1.5.3v1.8l1.5.3c.1.4.3.8.5 1.1l-.8 1.3 1.3 1.3 1.3-.8c.3.2.7.4 1.1.5l.3 1.5h1.8l.3-1.5c.4-.1.8-.3 1.1-.5l1.3.8 1.3-1.3-.8-1.3c.2-.3.4-.7.5-1.1l1.5-.3Z'
const LOGOUT_PATH =
  'M6.5 2H3.8A1.8 1.8 0 0 0 2 3.8v8.4A1.8 1.8 0 0 0 3.8 14h2.7v-1.5H3.8a.3.3 0 0 1-.3-.3V3.8a.3.3 0 0 1 .3-.3h2.7V2Zm4.6 2.1L9.9 5.2 11 6.3H6.5V8H11l-1.1 1.1 1.2 1.1L14 8.2l-2.9-2.9Z'
const PLAY_PATH = 'M5 3.5v9l7.5-4.5L5 3.5Z'
const STOP_PATH = 'M4.5 4.5h7v7h-7v-7Z'
const BACK_PATH = 'M9.5 3.5 5 8l4.5 4.5 1.1-1.1L7.2 8l3.4-3.4-1.1-1.1Z'
const CHECK_PATH = 'M6.4 11.2 3.4 8.2l1.1-1.1 1.9 1.9 4.1-4.1 1.1 1.1-5.2 5.2Z'

// ── Helpers puros (testados em `bigPicture.test.mjs`) ─────────────────────

export function clampIndex(index, length) {
  const size = Number.isFinite(length) ? Math.max(0, Math.floor(length)) : 0
  if (size === 0) return 0
  if (!Number.isFinite(index)) return 0
  return Math.min(Math.max(Math.trunc(index), 0), size - 1)
}

export function stepIndex(index, delta, length) {
  const size = Number.isFinite(length) ? Math.max(0, Math.floor(length)) : 0
  if (size === 0) return 0
  const from = clampIndex(index, size)
  const step = Number.isFinite(delta) ? Math.trunc(delta) : 0
  return clampIndex(from + step, size)
}

export function prefetchRange(index, length, radius) {
  const size = Number.isFinite(length) ? Math.max(0, Math.floor(length)) : 0
  if (size === 0) return []
  const focus = clampIndex(index, size)
  const reach = Number.isFinite(radius) ? Math.max(0, Math.floor(radius)) : 0
  const start = Math.max(0, focus - reach)
  const end = Math.min(size - 1, focus + reach)
  const indices = []
  for (let current = start; current <= end; current += 1) indices.push(current)
  return indices
}

export function formatPlaytime(seconds) {
  const total = Number(seconds)
  if (!Number.isFinite(total) || total <= 0) return 'Sem tempo registrado'
  const whole = Math.floor(total)
  if (whole < 60) return 'Menos de 1 min'
  const minutes = Math.floor(whole / 60)
  if (minutes < 60) return `${minutes} min`
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  return rest > 0 ? `${hours} h ${rest} min` : `${hours} h`
}

export function gameInitials(name) {
  const tokens = String(name ?? '')
    .trim()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
  if (tokens.length === 0) return '?'
  const symbols = tokens.map((token) => Array.from(token))
  const letters =
    symbols.length === 1 ? symbols[0].slice(0, 2) : [symbols[0][0], symbols[symbols.length - 1][0]]
  return letters.join('').toLocaleUpperCase('pt-BR')
}

export function formatGameMeta(game) {
  const meta = [ORIGIN_LABELS[game?.origin] ?? ORIGIN_LABELS.custom]
  if (typeof game?.playtimeSeconds === 'number' && game.playtimeSeconds > 0) {
    meta.push(`${formatPlaytime(game.playtimeSeconds)} no total`)
  }
  if (game?.lastPlayedAt) {
    const at = Date.parse(game.lastPlayedAt)
    if (!Number.isNaN(at)) {
      meta.push(`Jogado em ${new Date(at).toLocaleDateString('pt-BR')}`)
    }
  }
  return meta
}

/** Appid Steam inteiro e positivo (único dado do jogo que entra na URL). */
export function steamAppIdOf(game) {
  const value = game?.steamAppId
  return typeof value === 'number' && Number.isInteger(value) && value > 0 && value <= 999999999999
    ? value
    : null
}

/**
 * URLs candidatas do banner online (Steam CDN por appid): `library_hero.jpg`
 * (arte horizontal ideal) e `header.jpg` (plano B). Sem appid válido → [].
 */
export function steamBannerUrls(game) {
  const appId = steamAppIdOf(game)
  if (!appId) return []
  return STEAM_BANNER_FILES.map((file) => `${STEAM_CDN_ORIGIN}/steam/apps/${appId}/${file}`)
}

/** Aceita somente uma URL exata de banner da Steam (defesa em profundidade). */
export function isAllowedSteamBannerUrl(url) {
  return typeof url === 'string' && STEAM_BANNER_URL_RE.test(url)
}

export function isValidHudButton(value) {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= 0 &&
    value <= BIG_PICTURE_MAX_HUD_BUTTON
  )
}

/** Normaliza prefs recebidas do backend (o renderer não confia cegamente). */
export function normalizeBigPictureConfig(input) {
  const raw = input && typeof input === 'object' && !Array.isArray(input) ? input : {}
  const rawMonitorId = raw.monitorId
  const monitorId =
    typeof rawMonitorId === 'string' &&
    /^-?\d{1,20}$/.test(rawMonitorId) &&
    rawMonitorId.length <= 32
      ? rawMonitorId
      : null
  const rawHudButton = raw.hudButton
  const hudButton =
    rawHudButton === null
      ? null
      : isValidHudButton(rawHudButton)
        ? rawHudButton
        : BIG_PICTURE_DEFAULT_HUD_BUTTON
  const sounds = typeof raw.sounds === 'boolean' ? raw.sounds : true
  return { monitorId, hudButton, sounds }
}

export function describeHudShortcut(hudButton) {
  if (hudButton === null || !isValidHudButton(hudButton)) return 'Desativado'
  return HUD_BUTTON_LABELS[hudButton] ?? `Botão ${hudButton}`
}

export function nextHudButton(current) {
  return isValidHudButton(current) ? (current + 1) % (BIG_PICTURE_MAX_HUD_BUTTON + 1) : 0
}

export function monitorOptions(monitors, savedId) {
  const options = [
    {
      value: '',
      label: AUTOMATIC_MONITOR_LABEL,
      automatic: true,
      primary: false,
      unavailable: false
    }
  ]
  const list = Array.isArray(monitors) ? monitors : []
  for (const monitor of list) {
    if (!monitor || typeof monitor.id !== 'string' || !monitor.id) continue
    const primary = monitor.primary === true ? ' (Principal)' : ''
    const label =
      typeof monitor.label === 'string' && monitor.label.trim() ? monitor.label.trim() : 'Monitor'
    options.push({
      value: monitor.id,
      label: `${label} — ${Number(monitor.width) || 0}×${Number(monitor.height) || 0}${primary}`,
      automatic: false,
      primary: monitor.primary === true,
      unavailable: false
    })
  }
  const hasSavedId = typeof savedId === 'string' && savedId !== ''
  const savedMissing = hasSavedId && !list.some((monitor) => monitor?.id === savedId)
  if (savedMissing) {
    options.push({
      value: savedId,
      label: UNAVAILABLE_MONITOR_LABEL,
      automatic: false,
      primary: false,
      unavailable: true
    })
  }
  return { options, savedMissing }
}

export function nextMonitorValue(options, current) {
  const list = Array.isArray(options) ? options : []
  if (list.length === 0) return current
  const index = list.findIndex((option) => option.value === current)
  if (index < 0) return list[0].value
  return list[(index + 1) % list.length].value
}

/** Traduz ação semântica do controle em intenção (mesmas regras do Electron). */
export function actionToIntent(action, context = {}) {
  const optionsOpen = context.optionsOpen === true
  const index = context.index ?? 0
  const length = context.length ?? 0
  const hasGames = Number.isFinite(length) && length > 0
  const none = { type: 'none' }
  switch (action) {
    case 'left':
      if (optionsOpen) return { type: 'move-option', delta: -1 }
      return hasGames ? { type: 'move', delta: -1 } : none
    case 'right':
      if (optionsOpen) return { type: 'move-option', delta: 1 }
      return hasGames ? { type: 'move', delta: 1 } : none
    case 'tab_prev':
      return !optionsOpen && hasGames ? { type: 'move', delta: -5 } : none
    case 'tab_next':
      return !optionsOpen && hasGames ? { type: 'move', delta: 5 } : none
    case 'up':
      return optionsOpen ? { type: 'move-option', delta: -1 } : none
    case 'down':
      return optionsOpen ? { type: 'move-option', delta: 1 } : none
    case 'confirm':
      if (optionsOpen) return { type: 'confirm-option' }
      return hasGames ? { type: 'launch', index: clampIndex(index, length) } : none
    case 'back':
      return optionsOpen ? { type: 'back-options' } : { type: 'exit' }
    case 'menu':
      return { type: 'toggle-options' }
    default:
      return none
  }
}

/** Lê um snapshot do estado do gamepad (botões/analógico) de forma pura. */
export function readGamepadSnapshot(pad) {
  if (!pad || typeof pad !== 'object') return null
  const buttons = Array.isArray(pad.buttons)
    ? pad.buttons.map((button) =>
        Boolean(button && (button.pressed === true || button.value > 0.5))
      )
    : []
  const axes = Array.isArray(pad.axes)
    ? pad.axes.map((value) => (Number.isFinite(value) ? value : 0))
    : []
  const axisX = Math.abs(axes[0] ?? 0) > 0.5 ? Math.sign(axes[0]) : 0
  const axisY = Math.abs(axes[1] ?? 0) > 0.5 ? Math.sign(axes[1]) : 0
  return { id: typeof pad.id === 'string' ? pad.id : '', buttons, axisX, axisY }
}

const GAMEPAD_BUTTON_ACTIONS = Object.freeze({
  0: 'confirm',
  1: 'back',
  4: 'tab_prev',
  5: 'tab_next',
  8: 'options',
  9: 'menu',
  12: 'up',
  13: 'down',
  14: 'left',
  15: 'right'
})

/**
 * Resolve a ação a partir da transição entre dois snapshots (borda de aperto
 * e direção do analógico), sem disparo repetido enquanto o botão está solto.
 */
export function resolveGamepadAction(previous, next, context = {}) {
  if (!next) {
    return { action: 'disconnected', state: null }
  }
  const prev = previous ?? { buttons: [], axisX: 0, axisY: 0 }
  const pressed = (index) => next.buttons[index] === true
  const wasPressed = (index) => prev.buttons?.[index] === true
  const hudButton = Number.isInteger(context.hudButton) ? context.hudButton : null
  for (let index = 0; index < next.buttons.length; index += 1) {
    if (!pressed(index) || wasPressed(index)) continue
    if (hudButton !== null && index === hudButton) return { action: 'toggle_hud', state: next }
    const action = GAMEPAD_BUTTON_ACTIONS[index]
    if (action) return { action, state: next }
  }
  if (next.axisX !== 0 && next.axisX !== (prev.axisX ?? 0)) {
    return { action: next.axisX < 0 ? 'left' : 'right', state: next }
  }
  if (next.axisY !== 0 && next.axisY !== (prev.axisY ?? 0)) {
    return { action: next.axisY < 0 ? 'up' : 'down', state: next }
  }
  return { action: null, state: next }
}

/**
 * Inscreve em evento Tauri 2 quando disponível e devolve `{ cancel, ready }`.
 * `ready` resolve quando o backend confirmou o ouvinte (ou falha em silêncio):
 * aguardar antes de sincronizar o estado elimina a corrida em que o backend
 * emite `big-picture:entered` (ex.: `--bigpicture`/atalho no boot) antes de o
 * listener existir e o overlay não abre.
 */
export function listenTauriEventReady(win, name, handler) {
  const listen = win?.__TAURI__?.event?.listen
  if (typeof listen !== 'function') {
    return { cancel: () => {}, ready: Promise.resolve(false) }
  }
  let unlisten = null
  let cancelled = false
  let settled = false
  let resolveReady
  const ready = new Promise((resolve) => {
    resolveReady = resolve
  })
  const finish = (ok) => {
    if (settled) return
    settled = true
    resolveReady(ok)
  }
  try {
    const pending = listen.call(win.__TAURI__.event, name, handler)
    if (pending && typeof pending.then === 'function') {
      pending
        .then((fn) => {
          if (typeof fn !== 'function') {
            finish(false)
            return
          }
          if (cancelled) {
            try {
              fn()
            } catch {
              // best-effort
            }
            finish(false)
            return
          }
          unlisten = fn
          finish(true)
        })
        .catch(() => {
          finish(false)
        })
    } else if (typeof pending === 'function') {
      unlisten = pending
      finish(true)
    } else {
      finish(false)
    }
  } catch {
    finish(false)
  }
  const cancel = () => {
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
  return { cancel, ready }
}

/** Inscreve em evento Tauri 2 quando disponível; devolve cancelar ou `null`. */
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

/** Resolve o `invoke` do Tauri 2 (global ou internals). */
export function createTauriInvoke(win) {
  const globalTauri = win?.__TAURI__
  if (globalTauri && typeof globalTauri.core?.invoke === 'function') {
    return (command, args) =>
      args === undefined
        ? Promise.resolve(globalTauri.core.invoke(command))
        : Promise.resolve(globalTauri.core.invoke(command, args))
  }
  const internals = win?.__TAURI_INTERNALS__
  if (internals && typeof internals.invoke === 'function') {
    return (command, args) =>
      args === undefined
        ? Promise.resolve(internals.invoke(command))
        : Promise.resolve(internals.invoke(command, args))
  }
  return null
}

/** Valida a resposta estruturada do IPC: devolve `data` ou lança `Error`. */
export function unwrapIpcResponse(response) {
  if (!response || typeof response !== 'object') {
    throw new Error('Resposta inválida do aplicativo.')
  }
  if (response.success !== true) {
    const message =
      response.error && typeof response.error.message === 'string' && response.error.message.trim()
        ? response.error.message.trim()
        : 'Não foi possível concluir a operação.'
    throw new Error(message)
  }
  return response.data
}

/** Reports do payload de evento (Tauri 2 embrulha em `{ payload }`). */
export function eventPayload(event) {
  if (event && typeof event === 'object' && 'payload' in event) return event.payload
  return event
}

/** SFX leves via WebAudio (sem assets): falha silenciosa se não houver áudio. */
export function createBigPictureSfx(win) {
  let context = null
  const tones = {
    focus: { frequency: 520, duration: 0.04, type: 'sine', gain: 0.05 },
    confirm: { frequency: 740, duration: 0.09, type: 'triangle', gain: 0.07 },
    back: { frequency: 330, duration: 0.07, type: 'sine', gain: 0.05 },
    error: { frequency: 180, duration: 0.16, type: 'sawtooth', gain: 0.06 }
  }
  function ensureContext() {
    if (context) return context
    const Ctor = win?.AudioContext || win?.webkitAudioContext
    if (typeof Ctor !== 'function') return null
    try {
      context = new Ctor()
    } catch {
      context = null
    }
    return context
  }
  function play(kind, enabled = true) {
    if (!enabled) return false
    const tone = tones[kind] ?? tones.focus
    const ctx = ensureContext()
    if (!ctx || typeof ctx.createOscillator !== 'function') return false
    try {
      const osc = ctx.createOscillator()
      const gain = ctx.createGain()
      osc.type = tone.type
      osc.frequency.value = tone.frequency
      gain.gain.value = tone.gain
      osc.connect(gain)
      gain.connect(ctx.destination)
      const start = typeof ctx.currentTime === 'number' ? ctx.currentTime : 0
      osc.start(start)
      osc.stop(start + tone.duration)
      return true
    } catch {
      return false
    }
  }
  return { play }
}

// ── Controlador do overlay ────────────────────────────────────────────────

/**
 * Cria o controlador do Big Picture.
 *
 * @param {{
 *   doc?: Document,
 *   win?: Window,
 *   container?: Element | null,
 *   invoke?: ((command: string, args?: object) => Promise<unknown>) | null,
 *   listenEvent?: ((name: string, handler: (event: unknown) => void) => (() => void) | null) | null,
 *   onOpen?: ((state: { monitorId: string | null }) => void) | null,
 *   onClose?: (() => void) | null,
 *   onError?: ((message: string) => void) | null,
 *   sound?: { play: (kind: string, enabled?: boolean) => boolean } | null
 * }} [options]
 */
export function createBigPicture(options = {}) {
  const doc = options.doc ?? (typeof document !== 'undefined' ? document : null)
  if (!doc) throw new TypeError('createBigPicture precisa de um document')
  const win = options.win ?? doc.defaultView ?? (typeof window !== 'undefined' ? window : null)
  const container = options.container ?? doc.body ?? doc.documentElement
  const invoke = typeof options.invoke === 'function' ? options.invoke : createTauriInvoke(win)
  const sfx = options.sound ?? createBigPictureSfx(win)

  const state = {
    destroyed: false,
    open: false,
    entryPending: false,
    exitPending: false,
    monitorId: null,
    games: [],
    loading: false,
    error: null,
    icons: new Map(),
    covers: new Map(),
    banners: new Map(),
    failedIcons: new Set(),
    failedCovers: new Set(),
    failedBanners: new Set(),
    pendingIcons: new Set(),
    pendingCovers: new Set(),
    pendingBanners: new Set(),
    running: new Set(),
    index: 0,
    busy: false,
    prefs: normalizeBigPictureConfig(null),
    monitors: [],
    optionsOpen: false,
    optionsScreen: 'main',
    optionsActive: 0,
    optionsLoading: false,
    optionsMessage: null,
    optionsBusy: false,
    optionsLoaded: false,
    gamepadConnected: false,
    gamepadName: null,
    toast: null,
    liveMessage: ''
  }

  let root = null
  let bgEl = null
  let scrimVerticalEl = null
  let scrimRadialEl = null
  let bgCurrentKey = null
  const bgTimers = new Set()
  let carouselEl = null
  let infoEl = null
  let infoNameEl = null
  let infoMetaEl = null
  let infoRunningEl = null
  let primaryButton = null
  let emptyEl = null
  let errorEl = null
  let errorTextEl = null
  let loadingEl = null
  let hintsEl = null
  let liveEl = null
  let toastEl = null
  let optionsHost = null
  let optionsPanel = null
  let optionButtons = []
  let previousFocus = null
  let keydownHandler = null
  let focusHandler = null
  let gamepadPrev = null
  let gamepadPollHandle = 0
  let gamepadPollKind = null
  let runningPollHandle = 0
  let toastTimer = 0
  let enteringTimer = 0
  const eventUnsubscribers = []

  function focusedGame() {
    if (state.games.length === 0) return null
    return state.games[clampIndex(state.index, state.games.length)] ?? null
  }

  function errorMessage(err) {
    if (err && typeof err.message === 'string' && err.message.trim()) return err.message.trim()
    if (typeof err === 'string' && err.trim()) return err.trim()
    return 'erro desconhecido'
  }

  function reportError(message) {
    const text = String(message ?? '').trim() || 'Não foi possível concluir a operação.'
    if (state.open) setToast('error', text)
    if (typeof options.onError === 'function') {
      try {
        options.onError(text)
      } catch {
        // callback externo nunca derruba o modo
      }
    }
  }

  function playSfx(kind) {
    try {
      sfx.play(kind, state.prefs.sounds)
    } catch {
      // áudio é acessório
    }
  }

  async function callIpc(command, args) {
    if (typeof invoke !== 'function') {
      throw new Error('Integração com o aplicativo indisponível.')
    }
    const response = await (args === undefined ? invoke(command) : invoke(command, args))
    return unwrapIpcResponse(response)
  }

  function createElement(tag, className, text) {
    const element = doc.createElement(tag)
    if (className) element.className = className
    if (typeof text === 'string') element.textContent = text
    return element
  }

  function createIcon(kind, size = 16) {
    const svg = doc.createElementNS(SVG_NS, 'svg')
    svg.setAttribute('class', `kolnd-bp__icon kolnd-bp__icon--${kind}`)
    svg.setAttribute('viewBox', '0 0 16 16')
    svg.setAttribute('width', String(size))
    svg.setAttribute('height', String(size))
    svg.setAttribute('fill', 'currentColor')
    svg.setAttribute('aria-hidden', 'true')
    svg.setAttribute('focusable', 'false')
    const path = doc.createElementNS(SVG_NS, 'path')
    const paths = {
      gamepad: GAMEPAD_PATH,
      settings: SETTINGS_PATH,
      exit: LOGOUT_PATH,
      play: PLAY_PATH,
      stop: STOP_PATH,
      back: BACK_PATH,
      check: CHECK_PATH
    }
    path.setAttribute('d', paths[kind] ?? PLAY_PATH)
    svg.append(path)
    return svg
  }

  function setStyleVar(element, name, value) {
    if (!element) return
    if (element.style && typeof element.style.setProperty === 'function') {
      element.style.setProperty(name, String(value))
    } else if (element.style) {
      element.style[name] = String(value)
    }
  }

  function focusElement(element) {
    if (!element || typeof element.focus !== 'function') return
    try {
      element.focus()
    } catch {
      // foco é best-effort
    }
  }

  function announce(message) {
    const text = typeof message === 'string' ? message : ''
    state.liveMessage = text
    if (!liveEl) return
    liveEl.textContent = ''
    if (text) liveEl.textContent = text
  }

  function setToast(kind, text) {
    state.toast = { kind: kind === 'error' ? 'error' : 'info', text: String(text ?? '') }
    if (!toastEl) return
    toastEl.textContent = state.toast.text
    toastEl.hidden = !state.toast.text
    toastEl.setAttribute('role', state.toast.kind === 'error' ? 'alert' : 'status')
    toastEl.setAttribute('aria-live', state.toast.kind === 'error' ? 'assertive' : 'polite')
    toastEl.className =
      state.toast.kind === 'error' ? 'kolnd-bp__toast kolnd-bp__toast--error' : 'kolnd-bp__toast'
    if (toastTimer && win && typeof win.clearTimeout === 'function') {
      win.clearTimeout(toastTimer)
      toastTimer = 0
    }
    if (win && typeof win.setTimeout === 'function') {
      toastTimer = win.setTimeout(() => {
        toastTimer = 0
        if (!state.open || !toastEl) return
        toastEl.hidden = true
        toastEl.textContent = ''
        state.toast = null
      }, 4000)
    }
  }

  // ── Domínio: jogo em foco, iniciar/encerrar, arte ───────────────────────

  function setIndex(next, { silent = false } = {}) {
    const clamped = clampIndex(next, state.games.length)
    if (clamped === state.index) return false
    state.index = clamped
    if (!silent) playSfx('focus')
    const game = focusedGame()
    if (game) announce(`Jogo selecionado: ${game.name}`)
    renderBackground()
    renderCarousel()
    updateInfo()
    prefetchAround()
    return true
  }

  function moveIndex(delta) {
    return setIndex(stepIndex(state.index, delta, state.games.length))
  }

  /**
   * Testa uma imagem fora do DOM (preload) e chama `onLoad`/`onError` uma
   * única vez. Nunca lança: falha de rede vira `onError`.
   */
  function probeImage(url, { onLoad, onError }) {
    let settled = false
    const img = doc.createElement('img')
    const cleanup = () => {
      img.removeEventListener('load', handleLoad)
      img.removeEventListener('error', handleError)
    }
    const finish = (ok) => {
      if (settled) return
      settled = true
      cleanup()
      if (ok) onLoad()
      else onError()
    }
    const handleLoad = () => finish(true)
    const handleError = () => finish(false)
    img.addEventListener('load', handleLoad)
    img.addEventListener('error', handleError)
    img.alt = ''
    img.decoding = 'async'
    img.setAttribute('draggable', 'false')
    img.setAttribute('referrerpolicy', 'no-referrer')
    img.referrerPolicy = 'no-referrer'
    img.src = url
  }

  /**
   * Busca o banner online (arte da Steam por appid) em segundo plano. Tenta
   * `library_hero.jpg` e cai para `header.jpg` em erro; só entra no estado se
   * a URL for exatamente a esperada. Nunca quebra o overlay por falha de rede.
   */
  function requestBanner(game) {
    if (!game || typeof game !== 'object' || typeof game.id !== 'string') return
    const id = game.id
    if (
      state.banners.has(id) ||
      state.failedBanners.has(id) ||
      state.pendingBanners.has(id)
    ) {
      return
    }
    const urls = steamBannerUrls(game)
    if (urls.length === 0) return
    state.pendingBanners.add(id)
    let attempt = 0
    const fail = () => {
      if (state.destroyed) return
      state.pendingBanners.delete(id)
      state.failedBanners.add(id)
    }
    const succeed = (url) => {
      if (state.destroyed) return
      state.pendingBanners.delete(id)
      state.banners.set(id, url)
      if (state.open) renderBackground()
    }
    const tryNext = () => {
      if (state.destroyed) return
      const url = urls[attempt]
      attempt += 1
      probeImage(url, {
        onLoad: () => succeed(url),
        onError: () => (attempt < urls.length ? tryNext() : fail())
      })
    }
    tryNext()
  }

  function ensureArtwork(game) {
    if (!game || typeof game !== 'object' || typeof game.id !== 'string') return
    const id = game.id
    // Capa e ícone vêm do backend pelo id (o backend resolve o caminho do
    // store, extrai do .exe ou gera o SVG): busca sempre, mesmo quando o
    // jogo ainda não tem `coverPath`/`iconPath` persistidos. O banner online
    // (arte da Steam por appid) entra entre a capa e o ícone; a prioridade do
    // fundo/card é capa → banner → ícone → fallback (ver `backgroundSpecFor`).
    if (
      !state.covers.has(id) &&
      !state.failedCovers.has(id) &&
      !state.pendingCovers.has(id) &&
      typeof invoke === 'function'
    ) {
      state.pendingCovers.add(id)
      Promise.resolve()
        .then(() => callIpc(BIG_PICTURE_COMMANDS.gamesGetCover, { id }))
        .then((url) => {
          if (typeof url === 'string' && url) state.covers.set(id, url)
          else state.failedCovers.add(id)
        })
        .catch(() => state.failedCovers.add(id))
        .finally(() => {
          state.pendingCovers.delete(id)
          if (state.open) {
            renderBackground()
            renderCarousel()
          }
        })
    }
    if (
      !state.icons.has(id) &&
      !state.failedIcons.has(id) &&
      !state.pendingIcons.has(id) &&
      typeof invoke === 'function'
    ) {
      state.pendingIcons.add(id)
      Promise.resolve()
        .then(() => callIpc(BIG_PICTURE_COMMANDS.gamesGetIcon, { id }))
        .then((url) => {
          if (typeof url === 'string' && url) state.icons.set(id, url)
          else state.failedIcons.add(id)
        })
        .catch(() => state.failedIcons.add(id))
        .finally(() => {
          state.pendingIcons.delete(id)
          if (state.open) {
            renderBackground()
            renderCarousel()
          }
        })
    }
    requestBanner(game)
  }

  function prefetchAround() {
    if (state.games.length === 0) return
    for (const position of prefetchRange(state.index, state.games.length, 2)) {
      ensureArtwork(state.games[position])
    }
  }

  async function loadGames() {
    state.loading = true
    state.error = null
    renderState()
    try {
      const [games, running] = await Promise.all([
        callIpc(BIG_PICTURE_COMMANDS.gamesGet),
        callIpc(BIG_PICTURE_COMMANDS.gamesRunning).catch(() => [])
      ])
      if (!state.open || state.destroyed) return
      state.games = Array.isArray(games)
        ? games.filter((game) => game && typeof game === 'object' && typeof game.id === 'string')
        : []
      state.running = new Set(
        (Array.isArray(running) ? running : [])
          .map((entry) => entry?.id)
          .filter((id) => typeof id === 'string')
      )
      state.index = clampIndex(state.index, state.games.length)
      state.loading = false
      renderAll()
      prefetchAround()
      const game = focusedGame()
      announce(game ? `Jogo selecionado: ${game.name}` : 'Nenhum jogo na biblioteca.')
    } catch (err) {
      if (!state.open || state.destroyed) return
      state.loading = false
      state.error = `${BIG_PICTURE_LABELS.loadError} ${errorMessage(err)}`
      renderAll()
    }
  }

  async function refreshRunning() {
    if (!state.open || state.destroyed || typeof invoke !== 'function') return
    try {
      const running = await callIpc(BIG_PICTURE_COMMANDS.gamesRunning)
      if (!state.open || state.destroyed) return
      const next = new Set(
        (Array.isArray(running) ? running : [])
          .map((entry) => entry?.id)
          .filter((id) => typeof id === 'string')
      )
      const changed =
        next.size !== state.running.size || [...next].some((id) => !state.running.has(id))
      if (!changed) return
      state.running = next
      renderCarousel()
      updateInfo()
    } catch {
      // status de execução é acessório
    }
  }

  async function launchOrStop(game) {
    if (!game || state.busy) return
    const running = state.running.has(game.id)
    state.busy = true
    updateInfo()
    renderCarousel()
    try {
      if (running) {
        try {
          const result = await callIpc(BIG_PICTURE_COMMANDS.gamesStop, { id: game.id })
          state.running.delete(game.id)
          playSfx('confirm')
          const extra =
            result && typeof result.playtimeSeconds === 'number' && result.playtimeSeconds > 0
              ? ` (${formatPlaytime(result.playtimeSeconds)})`
              : ''
          const text = `${game.name} encerrado${extra}.`
          setToast('info', text)
          announce(`${game.name} encerrado.`)
        } catch (err) {
          playSfx('error')
          throw new Error(`Não foi possível encerrar ${game.name}: ${errorMessage(err)}`)
        }
      } else {
        try {
          const result = await callIpc(BIG_PICTURE_COMMANDS.gamesLaunch, { id: game.id })
          state.running.add(game.id)
          playSfx('confirm')
          const text = result?.alreadyRunning
            ? `${game.name} já está em execução — aguarde a janela.`
            : `Iniciando ${game.name}…`
          setToast('info', text)
          announce(text)
        } catch (err) {
          playSfx('error')
          throw new Error(`Não foi possível iniciar ${game.name}: ${errorMessage(err)}`)
        }
      }
    } catch (err) {
      const message = errorMessage(err)
      setToast('error', message)
      announce(message)
    } finally {
      state.busy = false
      if (state.open) {
        renderCarousel()
        updateInfo()
      }
    }
  }

  function handlePrimaryAction() {
    const game = focusedGame()
    if (!game || state.busy) return
    void launchOrStop(game)
  }

  // ── Preferências ───────────────────────────────────────────────────────

  async function loadPrefs() {
    if (typeof invoke !== 'function') return state.prefs
    try {
      const prefs = await callIpc(BIG_PICTURE_COMMANDS.getPrefs)
      state.prefs = normalizeBigPictureConfig(prefs)
      if (state.open) updateHints()
    } catch {
      // defaults já aplicados
    }
    return state.prefs
  }

  async function loadOptionsData() {
    if (state.optionsLoading) return
    state.optionsLoading = true
    state.optionsMessage = null
    renderOptions()
    try {
      if (typeof invoke !== 'function') {
        throw new Error('Integração com o aplicativo indisponível.')
      }
      const [prefsResult, monitorsResult] = await Promise.allSettled([
        callIpc(BIG_PICTURE_COMMANDS.getPrefs),
        callIpc(BIG_PICTURE_COMMANDS.getMonitors)
      ])
      if (!state.open) return
      if (prefsResult.status === 'fulfilled') {
        state.prefs = normalizeBigPictureConfig(prefsResult.value)
      } else {
        state.optionsMessage = {
          kind: 'error',
          text: 'Não foi possível carregar as preferências do Big Picture. Tente de novo.'
        }
      }
      if (monitorsResult.status === 'fulfilled' && Array.isArray(monitorsResult.value)) {
        state.monitors = monitorsResult.value.filter(
          (monitor) =>
            monitor &&
            typeof monitor === 'object' &&
            typeof monitor.id === 'string' &&
            monitor.id.length > 0
        )
      } else {
        state.monitors = []
        if (prefsResult.status === 'fulfilled') {
          state.optionsMessage = {
            kind: 'error',
            text: 'Não foi possível listar os monitores. Você ainda pode ajustar o botão do HUD e os sons.'
          }
        }
      }
      state.optionsLoaded = true
      state.optionsLoading = false
      if (state.open && state.optionsOpen) {
        renderOptions()
        updateHints()
      }
    } catch (err) {
      if (!state.open) return
      state.optionsLoading = false
      state.optionsMessage = {
        kind: 'error',
        text: `Não foi possível carregar as configurações do Big Picture: ${errorMessage(err)}`
      }
      if (state.optionsOpen) renderOptions()
    }
  }

  async function applyPref(patch) {
    if (state.optionsBusy) return false
    if (typeof invoke !== 'function') {
      state.optionsMessage = {
        kind: 'error',
        text: 'Não foi possível salvar as configurações do Big Picture.'
      }
      if (state.optionsOpen) renderOptions()
      return false
    }
    state.optionsBusy = true
    state.optionsMessage = null
    if (state.optionsOpen) renderOptions()
    try {
      const result = await callIpc(BIG_PICTURE_COMMANDS.setPrefs, { patch })
      if (!state.open) return false
      state.prefs = normalizeBigPictureConfig(result ?? { ...state.prefs, ...patch })
      state.optionsMessage = { kind: 'success', text: BIG_PICTURE_LABELS.saved }
      updateHints()
      return true
    } catch (err) {
      if (state.open) {
        state.optionsMessage = {
          kind: 'error',
          text: errorMessage(err) || BIG_PICTURE_LABELS.saveError
        }
      }
      return false
    } finally {
      state.optionsBusy = false
      if (state.open && state.optionsOpen) renderOptions()
    }
  }

  // ── Renderização do overlay ─────────────────────────────────────────────

  function buildOverlay() {
    root = createElement('div', `${BIG_PICTURE_CLASS} kolnd-bp--entering`)
    root.id = 'big-picture-overlay'
    root.setAttribute('role', 'dialog')
    root.setAttribute('aria-modal', 'true')
    root.setAttribute('aria-label', BIG_PICTURE_LABELS.dialog)
    root.setAttribute('tabindex', '-1')
    root.setAttribute('data-bp-phase', 'active')
    root.addEventListener('dragstart', (event) => {
      if (typeof event.preventDefault === 'function') event.preventDefault()
    })

    // Fundo em tela cheia: arte do jogo em foco (capa → ícone → gradiente)
    // desfocada/ampliada + dois scrims de leitura (vertical e vinheta radial),
    // igual ao BigPictureCarousel do Electron. Tudo decorativo (aria-hidden).
    bgEl = createElement('div', 'kolnd-bp__bg')
    bgEl.setAttribute('aria-hidden', 'true')
    bgEl.setAttribute('data-bp-bg-kind', 'none')
    bgEl.setAttribute('data-bp-bg-game', '')
    root.append(bgEl)

    scrimVerticalEl = createElement('div', 'kolnd-bp__scrim kolnd-bp__scrim--vertical')
    scrimVerticalEl.setAttribute('aria-hidden', 'true')
    scrimVerticalEl.hidden = true
    scrimRadialEl = createElement('div', 'kolnd-bp__scrim kolnd-bp__scrim--radial')
    scrimRadialEl.setAttribute('aria-hidden', 'true')
    scrimRadialEl.hidden = true
    root.append(scrimVerticalEl, scrimRadialEl)

    const header = createElement('header', 'kolnd-bp__header')
    const brand = createElement('div', 'kolnd-bp__brand')
    brand.append(
      createIcon('gamepad', 18),
      createElement('span', 'kolnd-bp__brand-text', 'Big Picture')
    )
    const corner = createElement('div', 'kolnd-bp__corner')

    const settingsButton = createElement('button', 'kolnd-bp__corner-btn')
    settingsButton.type = 'button'
    settingsButton.setAttribute('data-bp-action', 'settings')
    settingsButton.setAttribute('aria-label', BIG_PICTURE_LABELS.settings)
    settingsButton.title = BIG_PICTURE_LABELS.settings
    settingsButton.append(createIcon('settings', 15), createElement('span', '', 'Configurações'))
    settingsButton.addEventListener('click', () => {
      playSfx('confirm')
      openOptions('settings')
    })

    const exitButton = createElement('button', 'kolnd-bp__corner-btn')
    exitButton.type = 'button'
    exitButton.setAttribute('data-bp-action', 'exit')
    exitButton.setAttribute('aria-label', BIG_PICTURE_LABELS.exit)
    exitButton.title = BIG_PICTURE_LABELS.exit
    exitButton.append(createIcon('exit', 15), createElement('span', '', 'Sair'))
    exitButton.addEventListener('click', () => {
      playSfx('back')
      void requestExit()
    })

    corner.append(settingsButton, exitButton)
    header.append(brand, corner)
    root.append(header)

    const stage = createElement('main', 'kolnd-bp__stage')

    loadingEl = createElement('p', 'kolnd-bp__loading', BIG_PICTURE_LABELS.loading)
    loadingEl.setAttribute('role', 'status')

    errorEl = createElement('section', 'kolnd-bp__state kolnd-bp__state--error')
    errorEl.setAttribute('role', 'alert')
    errorTextEl = createElement('p', 'kolnd-bp__state-text', BIG_PICTURE_LABELS.loadError)
    const retryButton = createElement('button', 'kolnd-bp__btn', BIG_PICTURE_LABELS.retry)
    retryButton.type = 'button'
    retryButton.setAttribute('data-bp-action', 'retry')
    retryButton.addEventListener('click', () => {
      void loadGames()
    })
    errorEl.append(errorTextEl, retryButton)

    emptyEl = createElement('section', 'kolnd-bp__state')
    const emptyTitle = createElement('h2', 'kolnd-bp__state-title', BIG_PICTURE_LABELS.emptyTitle)
    const emptyHint = createElement('p', 'kolnd-bp__state-text', BIG_PICTURE_LABELS.emptyHint)
    emptyEl.append(emptyTitle, emptyHint)

    carouselEl = createElement('div', 'kolnd-bp__carousel')
    carouselEl.setAttribute('role', 'listbox')
    carouselEl.setAttribute('aria-label', BIG_PICTURE_LABELS.carousel)

    infoEl = createElement('section', 'kolnd-bp__info')
    infoNameEl = createElement('h2', 'kolnd-bp__game-name')
    infoMetaEl = createElement('p', 'kolnd-bp__game-meta')
    infoRunningEl = createElement('p', 'kolnd-bp__running', BIG_PICTURE_LABELS.running)
    infoRunningEl.setAttribute('role', 'status')
    primaryButton = createElement(
      'button',
      'kolnd-bp__btn kolnd-bp__btn--primary',
      BIG_PICTURE_LABELS.primaryPlay
    )
    primaryButton.type = 'button'
    primaryButton.setAttribute('data-bp-action', 'primary')
    primaryButton.addEventListener('click', () => {
      handlePrimaryAction()
    })
    const actionRow = createElement('div', 'kolnd-bp__actions')
    actionRow.append(primaryButton)
    infoEl.append(infoNameEl, infoMetaEl, infoRunningEl, actionRow)

    stage.append(loadingEl, errorEl, emptyEl, carouselEl, infoEl)
    root.append(stage)

    hintsEl = createElement('footer', 'kolnd-bp__hints')
    root.append(hintsEl)

    liveEl = createElement('p', 'kolnd-bp__live sr-only')
    liveEl.setAttribute('aria-live', 'polite')
    liveEl.setAttribute('aria-atomic', 'true')
    root.append(liveEl)

    toastEl = createElement('div', 'kolnd-bp__toast')
    toastEl.hidden = true
    toastEl.setAttribute('role', 'status')
    root.append(toastEl)

    optionsHost = createElement('div', 'kolnd-bp__options-host')
    root.append(optionsHost)

    if (container && typeof container.append === 'function') container.append(root)
  }

  /**
   * Decide a arte do fundo do jogo em foco, espelhando o Electron:
   * capa escolhida → banner online (Steam) → ícone → gradiente → nada.
   */
  function backgroundSpecFor(game) {
    if (!game || typeof game.id !== 'string') {
      return { kind: 'none', gameId: null, url: null }
    }
    const cover = state.covers.get(game.id) || null
    if (cover) return { kind: 'cover', gameId: game.id, url: cover }
    const banner = state.banners.get(game.id) || null
    if (banner && isAllowedSteamBannerUrl(banner)) {
      return { kind: 'banner', gameId: game.id, url: banner }
    }
    const icon = state.icons.get(game.id) || null
    if (icon) return { kind: 'icon', gameId: game.id, url: icon }
    return { kind: 'fallback', gameId: game.id, url: null }
  }

  function clearBackgroundTimers() {
    for (const timer of bgTimers) {
      try {
        if (win && typeof win.clearTimeout === 'function') win.clearTimeout(timer)
      } catch {
        // best-effort
      }
    }
    bgTimers.clear()
  }

  function removeNode(node) {
    if (!node) return
    if (typeof node.remove === 'function') {
      node.remove()
      return
    }
    if (node.parentNode && typeof node.parentNode.removeChild === 'function') {
      node.parentNode.removeChild(node)
    }
  }

  function createBackgroundLayer(spec) {
    const layer = createElement('div', 'kolnd-bp__bg-layer kolnd-bp__bg-layer--current')
    layer.setAttribute('data-bp-bg-layer', spec.gameId ?? '')
    layer.setAttribute('data-bp-bg-kind', spec.kind)
    if (spec.kind === 'cover' || spec.kind === 'banner' || spec.kind === 'icon') {
      // Capa/banner são arte de tela cheia: blur leve (2 px), opacidade alta
      // (85%) e escala 1.02. O ícone é arte pequena: blur forte (34 px),
      // opacidade 35% e escala 1.15, como no Electron.
      const img = createElement('img', `kolnd-bp__bg-art kolnd-bp__bg-art--${spec.kind}`)
      img.src = spec.url
      img.alt = ''
      img.draggable = false
      img.setAttribute('draggable', 'false')
      img.setAttribute('loading', 'lazy')
      img.setAttribute('decoding', 'async')
      img.setAttribute('referrerpolicy', 'no-referrer')
      layer.append(img)
    } else {
      layer.append(createElement('div', 'kolnd-bp__bg-fallback'))
    }
    return layer
  }

  function renderBackground() {
    if (!bgEl) return
    const game = focusedGame()
    const spec = backgroundSpecFor(game)
    const hasGame = Boolean(game)
    if (scrimVerticalEl) scrimVerticalEl.hidden = !hasGame
    if (scrimRadialEl) scrimRadialEl.hidden = !hasGame
    bgEl.setAttribute('data-bp-bg-kind', spec.kind)
    bgEl.setAttribute('data-bp-bg-game', spec.gameId ?? '')
    const key = spec.kind === 'none' ? 'none' : `${spec.gameId}|${spec.kind}|${spec.url ?? ''}`
    // Re-renderizações com o mesmo foco/arte não recriam a camada (evita
    // piscar a cada atualização de estado ou carregamento de vizinhos).
    if (key === bgCurrentKey) return
    bgCurrentKey = key

    const previous = Array.from(bgEl.children ?? [])
    if (spec.kind === 'none' || !hasGame) {
      clearBackgroundTimers()
      for (const layer of previous) removeNode(layer)
      return
    }

    for (const layer of previous) {
      layer.className = 'kolnd-bp__bg-layer kolnd-bp__bg-layer--leaving'
      if (win && typeof win.setTimeout === 'function') {
        const timer = win.setTimeout(() => {
          bgTimers.delete(timer)
          removeNode(layer)
        }, BACKGROUND_FADE_MS)
        bgTimers.add(timer)
      } else {
        removeNode(layer)
      }
    }
    bgEl.append(createBackgroundLayer(spec))
  }

  function renderCardArtwork(art, game) {
    // `replaceChildren` limpa o conteúdo anterior antes de montar a mídia.
    if (typeof art.replaceChildren === 'function') art.replaceChildren()
    const cover = state.covers.get(game.id)
    const icon = state.icons.get(game.id)
    if (cover) {
      const img = doc.createElement('img')
      img.className = 'kolnd-bp__art-cover'
      img.src = cover
      img.alt = ''
      img.setAttribute('draggable', 'false')
      art.append(img)
    } else if (icon) {
      const img = doc.createElement('img')
      img.className = 'kolnd-bp__art-icon'
      img.src = icon
      img.alt = ''
      img.setAttribute('draggable', 'false')
      art.append(img)
    } else {
      art.append(createElement('span', 'kolnd-bp__art-initials', gameInitials(game.name)))
    }
  }

  function renderCarousel() {
    if (!carouselEl) return
    if (typeof carouselEl.replaceChildren === 'function') carouselEl.replaceChildren()
    const length = state.games.length
    for (let position = 0; position < length; position += 1) {
      const game = state.games[position]
      const delta = position - state.index
      const distance = Math.abs(delta)
      const card = createElement('button', 'kolnd-bp__card')
      card.type = 'button'
      card.setAttribute('role', 'option')
      card.setAttribute('data-bp-index', String(position))
      card.setAttribute('data-bp-game-id', game.id)
      card.setAttribute('aria-selected', distance === 0 ? 'true' : 'false')
      card.setAttribute('tabindex', '-1')
      card.setAttribute(
        'aria-label',
        `${game.name}${state.running.has(game.id) ? `, ${BIG_PICTURE_LABELS.running}` : ''}`
      )
      if (distance === 0) card.className += ' kolnd-bp__card--focused'
      else if (distance === 1) card.className += ' kolnd-bp__card--neighbor'
      else if (distance === 2) card.className += ' kolnd-bp__card--far'
      else card.className += ' kolnd-bp__card--hidden'
      if (state.running.has(game.id)) card.className += ' kolnd-bp__card--running'
      setStyleVar(card, '--bp-delta', delta)

      const art = createElement('div', 'kolnd-bp__art')
      renderCardArtwork(art, game)
      card.append(art)
      card.append(createElement('span', 'kolnd-bp__card-name', game.name))
      card.append(createElement('span', 'kolnd-bp__card-origin', formatGameMeta(game)[0]))
      if (state.running.has(game.id)) {
        const badge = createElement('span', 'kolnd-bp__card-running', BIG_PICTURE_LABELS.running)
        card.append(badge)
      }
      card.addEventListener('click', () => {
        if (position !== state.index) setIndex(position)
        else handlePrimaryAction()
      })
      carouselEl.append(card)
    }
  }

  function updateInfo() {
    if (!infoEl) return
    const game = focusedGame()
    if (!game) {
      infoNameEl.textContent = ''
      infoMetaEl.textContent = ''
      infoRunningEl.hidden = true
      primaryButton.hidden = true
      primaryButton.disabled = true
      return
    }
    const running = state.running.has(game.id)
    infoNameEl.textContent = game.name
    infoMetaEl.textContent = formatGameMeta(game).join(' · ')
    infoRunningEl.hidden = !running
    infoRunningEl.textContent = running ? BIG_PICTURE_LABELS.running : ''
    primaryButton.hidden = false
    primaryButton.disabled = state.busy
    primaryButton.textContent = ''
    if (typeof primaryButton.replaceChildren === 'function') primaryButton.replaceChildren()
    primaryButton.append(
      createIcon(running ? 'stop' : 'play', 15),
      createElement(
        'span',
        '',
        running ? BIG_PICTURE_LABELS.primaryStop : BIG_PICTURE_LABELS.primaryPlay
      )
    )
    const label = `${running ? BIG_PICTURE_LABELS.primaryStop : BIG_PICTURE_LABELS.primaryPlay} ${game.name}`
    primaryButton.setAttribute('aria-label', label)
    primaryButton.title = label
  }

  function updateHints() {
    if (!hintsEl) return
    if (typeof hintsEl.replaceChildren === 'function') hintsEl.replaceChildren()
    const hint = (key, label) => {
      const item = createElement('span', 'kolnd-bp__hint')
      item.append(
        createElement('kbd', 'kolnd-bp__kbd', key),
        createElement('span', '', ` ${label}`)
      )
      return item
    }
    hintsEl.append(
      hint('← →', 'Navegar'),
      hint('Enter', 'Jogar/Encerrar'),
      hint('M', 'Opções'),
      hint('Esc / B', 'Sair')
    )
    const hud = describeHudShortcut(state.prefs.hudButton)
    if (state.prefs.hudButton !== null) {
      hintsEl.append(hint(hud, 'HUD'))
    }
    if (state.gamepadConnected) {
      const name = state.gamepadName ? `: ${state.gamepadName}` : ''
      hintsEl.append(
        createElement('span', 'kolnd-bp__hint kolnd-bp__hint--pad', `Controle conectado${name}`)
      )
    }
    hintsEl.setAttribute('data-bp-gamepad', state.gamepadConnected ? 'connected' : 'disconnected')
  }

  function renderState() {
    if (!root) return
    const hasGames = state.games.length > 0
    if (loadingEl) loadingEl.hidden = !(state.loading && !state.error && !hasGames)
    if (errorEl) errorEl.hidden = !state.error
    if (errorTextEl) errorTextEl.textContent = state.error ?? ''
    if (emptyEl) emptyEl.hidden = !(state.loading === false && !state.error && !hasGames)
    if (carouselEl) carouselEl.hidden = !hasGames || Boolean(state.error)
    if (infoEl) infoEl.hidden = !(hasGames && focusedGame() && !state.error)
    renderBackground()
    renderCarousel()
    updateInfo()
    updateHints()
  }

  function renderAll() {
    renderState()
    if (state.optionsOpen) renderOptions()
  }

  // ── Tela de opções ──────────────────────────────────────────────────────

  function optionItems() {
    if (state.optionsScreen === 'settings') {
      const monitorChoice = monitorOptions(state.monitors, state.prefs.monitorId)
      const currentValue = state.prefs.monitorId ?? ''
      const monitorLabel =
        monitorChoice.options.find((option) => option.value === currentValue)?.label ??
        AUTOMATIC_MONITOR_LABEL
      const hudLabel = describeHudShortcut(state.prefs.hudButton)
      const soundsLabel = state.prefs.sounds ? 'Ligados' : 'Desligados'
      const busy = state.optionsLoading || state.optionsBusy
      return [
        {
          id: 'settings-monitor',
          icon: 'settings',
          label: 'Monitor',
          value: state.optionsLoading ? 'Carregando…' : monitorLabel,
          ariaLabel: `Monitor: ${monitorLabel}. Enter ou A cicla.`,
          disabled: busy,
          action: () => {
            if (busy) return
            const next = nextMonitorValue(monitorChoice.options, currentValue)
            if (next === currentValue) return
            void applyPref({ monitorId: next === '' ? null : next })
          }
        },
        {
          id: 'settings-hud-button',
          icon: 'gamepad',
          label: 'Botão do HUD',
          value: state.optionsLoading ? 'Carregando…' : hudLabel,
          ariaLabel: `Botão do HUD: ${hudLabel}. Enter ou A cicla entre 0 e 15.`,
          disabled: busy,
          action: () => {
            if (busy) return
            void applyPref({ hudButton: nextHudButton(state.prefs.hudButton) })
          }
        },
        {
          id: 'settings-sounds',
          icon: 'settings',
          label: 'Sons',
          value: state.optionsLoading ? 'Carregando…' : soundsLabel,
          ariaLabel: `Sons: ${soundsLabel}. Enter ou A alterna.`,
          disabled: busy,
          action: () => {
            if (busy) return
            void applyPref({ sounds: !state.prefs.sounds })
          }
        },
        {
          id: 'settings-back',
          icon: 'back',
          label: 'Voltar',
          value: '',
          ariaLabel: 'Voltar ao menu de opções',
          disabled: false,
          action: () => {
            state.optionsScreen = 'main'
            state.optionsActive = 0
            state.optionsMessage = null
            renderOptions()
          }
        }
      ]
    }
    return [
      {
        id: 'continue',
        icon: 'play',
        label: 'Continuar',
        value: '',
        ariaLabel: 'Continuar no Big Picture',
        danger: false,
        disabled: false,
        action: () => closeOptions()
      },
      {
        id: 'settings',
        icon: 'settings',
        label: 'Configurações do Big Picture',
        value: '',
        ariaLabel: 'Configurações do Big Picture',
        danger: false,
        disabled: false,
        action: () => {
          state.optionsScreen = 'settings'
          state.optionsActive = 0
          state.optionsMessage = null
          state.optionsLoading = false
          void loadOptionsData()
        }
      },
      {
        id: 'exit',
        icon: 'exit',
        label: 'Sair do Big Picture',
        value: '',
        ariaLabel: 'Sair do Big Picture',
        danger: true,
        disabled: false,
        action: () => {
          closeOptions()
          void requestExit()
        }
      }
    ]
  }

  function renderOptions() {
    if (!optionsHost) return
    if (typeof optionsHost.replaceChildren === 'function') optionsHost.replaceChildren()
    optionsPanel = null
    optionButtons = []
    if (!state.optionsOpen) return

    const dialog = createElement('div', 'kolnd-bp__options')
    dialog.setAttribute('role', 'dialog')
    dialog.setAttribute('aria-modal', 'true')
    dialog.setAttribute('aria-label', BIG_PICTURE_LABELS.options)

    const backdrop = createElement('button', 'kolnd-bp__options-backdrop')
    backdrop.type = 'button'
    backdrop.setAttribute('aria-label', 'Fechar opções')
    backdrop.setAttribute('tabindex', '-1')
    backdrop.addEventListener('click', () => backOptions())
    dialog.append(backdrop)

    const panel = createElement('div', 'kolnd-bp__options-panel surface-modal')
    const headingText = state.optionsScreen === 'settings' ? 'Configurações' : 'Opções'
    const subtitleText =
      state.optionsScreen === 'settings' ? 'Enter ou A aplica · Esc ou B volta' : 'Esc ou B fecha'
    panel.append(createElement('h2', 'kolnd-bp__options-heading', headingText))
    panel.append(createElement('p', 'kolnd-bp__options-subtitle', subtitleText))

    const statusText = state.optionsLoading
      ? 'Carregando configurações…'
      : (state.optionsMessage?.text ?? '')
    const status = createElement('p', 'kolnd-bp__options-status', statusText)
    status.setAttribute('role', state.optionsMessage?.kind === 'error' ? 'alert' : 'status')
    status.setAttribute('aria-live', 'polite')
    if (state.optionsMessage?.kind === 'error')
      status.className += ' kolnd-bp__options-status--error'
    if (statusText) status.hidden = false
    else status.hidden = true
    panel.append(status)

    const items = optionItems()
    if (state.optionsActive > items.length - 1) state.optionsActive = 0
    items.forEach((item, position) => {
      const button = createElement('button', 'kolnd-bp__option')
      button.type = 'button'
      button.setAttribute('data-option-id', item.id)
      button.setAttribute('aria-label', item.ariaLabel ?? item.label)
      if (item.danger) button.className += ' kolnd-bp__option--danger'
      if (position === state.optionsActive) button.className += ' kolnd-bp__option--active'
      if (item.disabled) {
        button.disabled = true
        button.setAttribute('aria-disabled', 'true')
      }
      button.append(createIcon(item.icon, 16))
      button.append(createElement('span', 'kolnd-bp__option-label', item.label))
      if (item.value) {
        button.append(createElement('span', 'kolnd-bp__option-value', item.value))
      }
      button.addEventListener('focus', () => {
        if (state.optionsActive !== position) {
          state.optionsActive = position
          syncOptionHighlight()
        }
      })
      button.addEventListener('click', () => {
        state.optionsActive = position
        runOption(items, position)
      })
      optionButtons.push(button)
      panel.append(button)
    })

    optionsPanel = panel
    dialog.append(panel)
    optionsHost.append(dialog)
    focusElement(optionButtons[state.optionsActive] ?? null)
  }

  function syncOptionHighlight() {
    for (let position = 0; position < optionButtons.length; position += 1) {
      const button = optionButtons[position]
      const base = 'kolnd-bp__option'
      if (position === state.optionsActive) {
        const danger = button.className.includes('kolnd-bp__option--danger')
        button.className = danger
          ? `${base} ${base}--danger ${base}--active`
          : `${base} ${base}--active`
      } else {
        const danger = button.className.includes('kolnd-bp__option--danger')
        button.className = danger ? `${base} ${base}--danger` : base
      }
    }
  }

  function runOption(items, position) {
    const item = items[position]
    if (!item || item.disabled) return
    item.action()
  }

  function moveOption(delta) {
    if (!state.optionsOpen) return
    const items = optionItems()
    if (items.length === 0) return
    state.optionsActive = (state.optionsActive + delta + items.length) % items.length
    playSfx('focus')
    syncOptionHighlight()
    focusElement(optionButtons[state.optionsActive] ?? null)
  }

  function activateOption() {
    if (!state.optionsOpen) return
    const items = optionItems()
    runOption(items, state.optionsActive)
  }

  function openOptions(screen = 'main') {
    if (!state.open || state.destroyed) return
    state.optionsOpen = true
    state.optionsScreen = screen === 'settings' ? 'settings' : 'main'
    state.optionsActive = 0
    state.optionsMessage = null
    if (state.optionsScreen === 'settings') {
      state.optionsLoading = false
      renderOptions()
      void loadOptionsData()
    } else {
      renderOptions()
    }
  }

  function closeOptions() {
    if (!state.optionsOpen) return
    state.optionsOpen = false
    state.optionsMessage = null
    if (optionsHost && typeof optionsHost.replaceChildren === 'function') {
      optionsHost.replaceChildren()
    }
    optionsPanel = null
    optionButtons = []
    focusElement(root)
  }

  function backOptions() {
    if (!state.optionsOpen) return
    if (state.optionsScreen === 'settings') {
      playSfx('back')
      state.optionsScreen = 'main'
      state.optionsActive = 0
      state.optionsMessage = null
      renderOptions()
      return
    }
    playSfx('back')
    closeOptions()
  }

  function toggleOptions() {
    if (state.optionsOpen) closeOptions()
    else openOptions('main')
  }

  // ── Foco (trap) ────────────────────────────────────────────────────────

  function focusableIn(scope) {
    if (!scope || typeof scope.querySelectorAll !== 'function') return []
    const candidates = scope.querySelectorAll('button, a, input, select, textarea')
    return candidates.filter((node) => {
      if (!node) return false
      if (node.disabled === true || node.hidden === true) return false
      if (node.getAttribute && node.getAttribute('tabindex') === '-1') return false
      return true
    })
  }

  function trapTab(event, scope) {
    const items = focusableIn(scope)
    if (items.length === 0) {
      if (typeof event.preventDefault === 'function') event.preventDefault()
      focusElement(scope)
      return
    }
    const current = items.indexOf(doc.activeElement)
    const backwards = event.shiftKey === true
    let nextIndex
    if (current < 0) nextIndex = backwards ? items.length - 1 : 0
    else
      nextIndex = backwards
        ? (current - 1 + items.length) % items.length
        : (current + 1) % items.length
    if (typeof event.preventDefault === 'function') event.preventDefault()
    focusElement(items[nextIndex])
  }

  // ── Teclado ────────────────────────────────────────────────────────────

  function onKeyDown(event) {
    if (!state.open || state.destroyed) return
    const key = event.key
    if (typeof key !== 'string') return
    const stop = () => {
      if (typeof event.preventDefault === 'function') event.preventDefault()
      if (typeof event.stopPropagation === 'function') event.stopPropagation()
    }

    if (key === 'Tab') {
      trapTab(event, state.optionsOpen && optionsPanel ? optionsPanel : root)
      return
    }

    if (state.optionsOpen) {
      if (key === 'Escape' || key === 'b' || key === 'B') {
        stop()
        backOptions()
      } else if (key === 'ArrowUp' || key === 'ArrowLeft' || key === 'a' || key === 'A') {
        stop()
        moveOption(-1)
      } else if (key === 'ArrowDown' || key === 'ArrowRight' || key === 'd' || key === 'D') {
        stop()
        moveOption(1)
      } else if (key === 'Enter' || key === ' ') {
        stop()
        activateOption()
      } else if (key === 'm' || key === 'M') {
        stop()
        closeOptions()
      }
      return
    }

    const target = event.target
    const isButtonTarget =
      target &&
      typeof target === 'object' &&
      String(target.tagName ?? '').toUpperCase() === 'BUTTON'

    switch (key) {
      case 'ArrowLeft':
        stop()
        moveIndex(-1)
        break
      case 'ArrowRight':
        stop()
        moveIndex(1)
        break
      case 'Home':
        stop()
        setIndex(0)
        break
      case 'End':
        stop()
        setIndex(state.games.length - 1)
        break
      case 'Enter':
      case ' ':
        if (isButtonTarget) return
        stop()
        handlePrimaryAction()
        break
      case 'm':
      case 'M':
        stop()
        playSfx('confirm')
        openOptions('main')
        break
      case 'Escape':
      case 'b':
      case 'B':
        stop()
        playSfx('back')
        void requestExit()
        break
      default:
        break
    }
  }

  // ── Gamepad ────────────────────────────────────────────────────────────

  function pollGamepad() {
    if (state.destroyed || !state.open) return
    let pad = null
    const nav = win && win.navigator
    if (nav && typeof nav.getGamepads === 'function') {
      try {
        const pads = nav.getGamepads() || []
        for (const candidate of pads) {
          if (candidate) {
            pad = candidate
            break
          }
        }
      } catch {
        pad = null
      }
    }
    if (!pad) {
      if (state.gamepadConnected) {
        state.gamepadConnected = false
        state.gamepadName = null
        gamepadPrev = null
        updateHints()
        announce('Controle desconectado. Use o teclado ou o mouse.')
      }
      return
    }
    const snapshot = readGamepadSnapshot(pad)
    if (!snapshot) return
    if (!state.gamepadConnected || state.gamepadName !== snapshot.id || gamepadPrev === null) {
      // Primeiro quadro do controle só registra o estado (sem disparar ação):
      // um botão já pressionado/ruído na conexão não pode sair do modo.
      const changed = !state.gamepadConnected || state.gamepadName !== snapshot.id
      state.gamepadConnected = true
      state.gamepadName = snapshot.id || null
      gamepadPrev = snapshot
      updateHints()
      if (changed) {
        announce(`Controle conectado${state.gamepadName ? `: ${state.gamepadName}` : ''}`)
      }
      return
    }
    const { action, state: nextState } = resolveGamepadAction(gamepadPrev, snapshot, {
      hudButton: state.prefs.hudButton
    })
    gamepadPrev = nextState
    if (!action || action === 'disconnected' || action === 'toggle_hud' || action === 'options') {
      return
    }
    handleGamepadAction(action)
  }

  function handleGamepadAction(action) {
    const intent = actionToIntent(action, {
      optionsOpen: state.optionsOpen,
      index: state.index,
      length: state.games.length
    })
    switch (intent.type) {
      case 'move':
        if (state.open && !state.optionsOpen) moveIndex(intent.delta)
        break
      case 'launch':
        if (state.open && !state.optionsOpen) handlePrimaryAction()
        break
      case 'move-option':
        if (state.optionsOpen) {
          moveOption(intent.delta)
          break
        }
        return
      case 'confirm-option':
        if (state.optionsOpen) activateOption()
        break
      case 'back-options':
        if (state.optionsOpen) backOptions()
        break
      case 'toggle-options':
        if (!state.optionsOpen) openOptions('main')
        else closeOptions()
        break
      case 'exit':
        if (state.open && !state.optionsOpen) void requestExit()
        break
      default:
        break
    }
  }

  function onGamepadConnected(event) {
    state.gamepadConnected = true
    const id = event?.gamepad?.id
    state.gamepadName = typeof id === 'string' && id ? id : null
    gamepadPrev = readGamepadSnapshot(event?.gamepad)
    if (state.open) {
      updateHints()
      announce(`Controle conectado${state.gamepadName ? `: ${state.gamepadName}` : ''}`)
    }
  }

  function onGamepadDisconnected() {
    if (!state.gamepadConnected) return
    state.gamepadConnected = false
    state.gamepadName = null
    gamepadPrev = null
    if (state.open) {
      updateHints()
      announce('Controle desconectado. Use o teclado ou o mouse.')
    }
  }

  function startGamepadPolling() {
    if (gamepadPollHandle || gamepadPollKind) return
    if (!win) return
    if (typeof win.requestAnimationFrame === 'function') {
      gamepadPollKind = 'raf'
      const loop = () => {
        if (!state.open || state.destroyed) {
          gamepadPollHandle = 0
          return
        }
        pollGamepad()
        gamepadPollHandle = win.requestAnimationFrame(loop)
      }
      gamepadPollHandle = win.requestAnimationFrame(loop)
    } else if (typeof win.setInterval === 'function') {
      gamepadPollKind = 'interval'
      gamepadPollHandle = win.setInterval(() => pollGamepad(), 100)
    }
  }

  function stopGamepadPolling() {
    if (!gamepadPollHandle && !gamepadPollKind) return
    try {
      if (gamepadPollKind === 'raf' && typeof win?.cancelAnimationFrame === 'function') {
        win.cancelAnimationFrame(gamepadPollHandle)
      } else if (gamepadPollKind === 'interval' && typeof win?.clearInterval === 'function') {
        win.clearInterval(gamepadPollHandle)
      }
    } catch {
      // best-effort
    }
    gamepadPollHandle = 0
    gamepadPollKind = null
  }

  // ── Entrar/sair e eventos ──────────────────────────────────────────────

  function openOverlay({ monitorId = null } = {}) {
    if (state.open || state.destroyed) return
    state.open = true
    state.monitorId = typeof monitorId === 'string' ? monitorId : null
    state.exitPending = false
    state.optionsOpen = false
    state.optionsScreen = 'main'
    state.optionsActive = 0
    state.optionsMessage = null
    state.optionsLoaded = false
    state.toast = null
    state.games = []
    state.running = new Set()
    state.index = 0
    state.loading = false
    state.error = null
    state.busy = false
    state.gamepadConnected = false
    state.gamepadName = null
    gamepadPrev = null
    previousFocus = doc.activeElement ?? null
    buildOverlay()
    renderAll()
    keydownHandler = onKeyDown
    if (win && typeof win.addEventListener === 'function') {
      win.addEventListener('keydown', keydownHandler, true)
      win.addEventListener('gamepadconnected', onGamepadConnected)
      win.addEventListener('gamepaddisconnected', onGamepadDisconnected)
    }
    focusElement(root)
    playSfx('confirm')
    if (win && typeof win.setTimeout === 'function') {
      enteringTimer = win.setTimeout(() => {
        enteringTimer = 0
        if (root) {
          root.className = BIG_PICTURE_CLASS
        }
      }, 320)
    } else if (root) {
      root.className = BIG_PICTURE_CLASS
    }
    if (typeof options.onOpen === 'function') {
      try {
        options.onOpen({ monitorId: state.monitorId })
      } catch {
        // callback externo nunca derruba o modo
      }
    }
    void loadPrefs()
    void loadGames()
    startGamepadPolling()
    if (win && typeof win.setInterval === 'function') {
      runningPollHandle = win.setInterval(() => {
        void refreshRunning()
      }, 3000)
    }
  }

  function closeOverlay() {
    if (!state.open) return
    state.open = false
    state.exitPending = false
    state.optionsOpen = false
    state.optionsMessage = null
    state.toast = null
    stopGamepadPolling()
    if (runningPollHandle && win && typeof win.clearInterval === 'function') {
      try {
        win.clearInterval(runningPollHandle)
      } catch {
        // best-effort
      }
    }
    runningPollHandle = 0
    if (enteringTimer && win && typeof win.clearTimeout === 'function') {
      try {
        win.clearTimeout(enteringTimer)
      } catch {
        // best-effort
      }
    }
    enteringTimer = 0
    if (toastTimer && win && typeof win.clearTimeout === 'function') {
      try {
        win.clearTimeout(toastTimer)
      } catch {
        // best-effort
      }
    }
    toastTimer = 0
    if (win && typeof win.removeEventListener === 'function') {
      if (keydownHandler) win.removeEventListener('keydown', keydownHandler, true)
      win.removeEventListener('gamepadconnected', onGamepadConnected)
      win.removeEventListener('gamepaddisconnected', onGamepadDisconnected)
    }
    keydownHandler = null
    clearBackgroundTimers()
    bgCurrentKey = null
    if (root && typeof root.remove === 'function') root.remove()
    root = null
    bgEl = null
    scrimVerticalEl = null
    scrimRadialEl = null
    carouselEl = null
    infoEl = null
    infoNameEl = null
    infoMetaEl = null
    infoRunningEl = null
    primaryButton = null
    emptyEl = null
    errorEl = null
    errorTextEl = null
    loadingEl = null
    hintsEl = null
    liveEl = null
    toastEl = null
    optionsHost = null
    optionsPanel = null
    optionButtons = []
    gamepadPrev = null
    if (typeof options.onClose === 'function') {
      try {
        options.onClose()
      } catch {
        // callback externo nunca derruba o fechamento
      }
    }
    const target = previousFocus
    previousFocus = null
    if (target && target.isConnected !== false) focusElement(target)
  }

  async function enter() {
    if (state.destroyed || state.open || state.entryPending) return false
    state.entryPending = true
    try {
      if (typeof invoke !== 'function') {
        reportError(BIG_PICTURE_LABELS.unavailable)
        return false
      }
      const data = await callIpc(BIG_PICTURE_COMMANDS.enter)
      if (!data || data.ok !== true) {
        throw new Error(data?.error || 'Não foi possível abrir o Big Picture.')
      }
      if (!state.open && !state.destroyed) {
        openOverlay({ monitorId: data?.monitorId ?? null })
      }
      return true
    } catch (err) {
      reportError(`Não foi possível abrir o Big Picture: ${errorMessage(err)}`)
      return false
    } finally {
      state.entryPending = false
    }
  }

  async function requestExit() {
    if (!state.open) return false
    if (state.exitPending) return true
    state.exitPending = true
    closeOverlay()
    try {
      if (typeof invoke === 'function') {
        await callIpc(BIG_PICTURE_COMMANDS.exit)
      }
      return true
    } catch (err) {
      reportError(`Não foi possível restaurar a janela: ${errorMessage(err)}`)
      return false
    } finally {
      state.exitPending = false
    }
  }

  function handleEntered(payload) {
    if (state.destroyed) return
    if (payload?.active === false) return
    if (!state.open) {
      openOverlay({ monitorId: payload?.monitorId ?? null })
    } else if (payload && typeof payload.monitorId === 'string') {
      state.monitorId = payload.monitorId
    }
  }

  function handleExited() {
    if (state.destroyed) return
    if (state.open) closeOverlay()
  }

  function handleFullscreenChanged(payload) {
    if (state.destroyed) return
    if (payload?.active === false) {
      if (state.open) closeOverlay()
    } else if (payload?.active === true) {
      if (!state.open) openOverlay({ monitorId: payload?.monitorId ?? null })
    }
  }

  /**
   * Reconciliação barata ao ganhar foco: se o backend entrou/saiu do modo
   * (atalho global, `--bigpicture` ou saída detectada pelo sistema) sem o
   * evento chegar, o overlay se alinha ao status real.
   */
  function bindFocusSync() {
    if (focusHandler || !win || typeof win.addEventListener !== 'function') return
    focusHandler = () => {
      if (state.destroyed) return
      void syncStatus()
    }
    win.addEventListener('focus', focusHandler)
  }

  /**
   * Inscreve nos eventos do backend e devolve uma Promise que resolve quando
   * todos os ouvintes estão registrados (ou falharam em silêncio). O
   * `start()` espera essa Promise antes de sincronizar o status: assim não
   * existe a janela em que o backend entra/sai (atalho global ou
   * `--bigpicture`) antes de o listener existir e nem o evento nem o status
   * chegam ao overlay.
   */
  function subscribeEvents() {
    const waiters = []
    const entries = [
      [BIG_PICTURE_EVENTS.entered, (event) => handleEntered(eventPayload(event))],
      [BIG_PICTURE_EVENTS.exited, () => handleExited()],
      [
        BIG_PICTURE_EVENTS.fullscreenChanged,
        (event) => handleFullscreenChanged(eventPayload(event))
      ],
      [BIG_PICTURE_EVENTS.enterRequested, () => handleEntered({ monitorId: null })]
    ]
    for (const [name, handler] of entries) {
      if (typeof options.listenEvent === 'function') {
        try {
          const result = options.listenEvent(name, handler)
          if (typeof result === 'function') {
            eventUnsubscribers.push(result)
          } else if (result && typeof result.then === 'function') {
            let cancelled = false
            eventUnsubscribers.push(() => {
              cancelled = true
            })
            waiters.push(
              Promise.resolve(result)
                .then((unsubscribe) => {
                  if (typeof unsubscribe !== 'function') return
                  if (cancelled || state.destroyed) {
                    try {
                      unsubscribe()
                    } catch {
                      // best-effort
                    }
                  } else {
                    eventUnsubscribers.push(unsubscribe)
                  }
                })
                .catch(() => {})
            )
          }
        } catch {
          // sem barramento de eventos: segue pelos retornos de IPC/status
        }
        continue
      }
      const subscription = listenTauriEventReady(win, name, handler)
      eventUnsubscribers.push(subscription.cancel)
      waiters.push(subscription.ready)
    }
    return Promise.all(waiters).then(() => undefined)
  }

  async function syncStatus() {
    if (state.destroyed || typeof invoke !== 'function') return null
    try {
      const status = await callIpc(BIG_PICTURE_COMMANDS.status)
      if (state.destroyed) return status
      if (status?.active === true && !state.open) {
        openOverlay({ monitorId: status.monitorId ?? null })
      } else if (status?.active === false && state.open) {
        closeOverlay()
      }
      return status ?? null
    } catch {
      return null
    }
  }

  function start() {
    if (state.destroyed) return Promise.resolve()
    const subscribed = subscribeEvents()
    bindFocusSync()
    void loadPrefs()
    const queryFlag = bigPictureRequestedByQuery(win)
    return subscribed
      .catch(() => {})
      .then(() => syncStatus())
      .then(async () => {
        if (queryFlag && !state.open && !state.destroyed) {
          await enter()
        }
      })
  }

  function destroy() {
    if (state.destroyed) return
    if (state.open) closeOverlay()
    state.destroyed = true
    if (focusHandler && win && typeof win.removeEventListener === 'function') {
      try {
        win.removeEventListener('focus', focusHandler)
      } catch {
        // best-effort
      }
    }
    focusHandler = null
    for (const unsubscribe of eventUnsubscribers) {
      try {
        unsubscribe()
      } catch {
        // best-effort
      }
    }
    eventUnsubscribers.length = 0
  }

  function getState() {
    const background = backgroundSpecFor(focusedGame())
    return {
      open: state.open,
      phase: state.open ? 'active' : 'hidden',
      monitorId: state.monitorId,
      index: state.index,
      gamesCount: state.games.length,
      focusedId: focusedGame()?.id ?? null,
      background: { kind: background.kind, gameId: background.gameId },
      optionsOpen: state.optionsOpen,
      optionsScreen: state.optionsScreen,
      optionsMessage: state.optionsMessage ? { ...state.optionsMessage } : null,
      optionsLoading: state.optionsLoading,
      loading: state.loading,
      error: state.error,
      running: [...state.running],
      busy: state.busy,
      prefs: { ...state.prefs },
      monitors: state.monitors.map((monitor) => ({ ...monitor })),
      gamepadConnected: state.gamepadConnected,
      liveMessage: state.liveMessage
    }
  }

  return {
    start,
    enter,
    exit: requestExit,
    syncStatus,
    getState,
    getElement: () => root,
    openOptions,
    closeOptions,
    destroy
  }
}

/** `?bigpicture=1` na URL (também usado pelo shell em preview/teste). */
export function bigPictureRequestedByQuery(win) {
  try {
    const search = win?.location?.search
    if (typeof search !== 'string') return false
    const params = new URLSearchParams(search)
    return params.get('bigpicture') === '1' || params.get('big-picture') === '1'
  } catch {
    return false
  }
}
