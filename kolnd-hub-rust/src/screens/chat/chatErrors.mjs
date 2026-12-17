// Erros de carga, tela de erro, recarga e offline do Chat (Task 20).
//
// Espelha o comportamento do Chat do Electron, em vanilla ESM sem deps:
// - o backend Rust classifica a falha e emite `chat:load-error` com
//   `{ partition, kind, reason, title, message, retryable, retries }`;
// - a tela valida o payload (defesa em profundidade) e mostra a tela de erro
//   em pt-BR com "Tentar novamente" (carga), "Reiniciar Chat" (recria o
//   WebView na mesma partição/sessão) e "Abrir no navegador" (URL fixa, sem
//   query — o backend é quem abre);
// - eventos `online`/`offline` só atualizam a faixa de status; uma página já
//   carregada NUNCA é recarregada por evento tardio — a única recuperação é
//   para um carregamento preso offline, uma vez por transição.
//
// O DOM é montado só com createElement/textContent (sem innerHTML), reusando
// o ErrorState/Button das Tasks 09/11.

import { createButton } from '../../components/button.mjs'
import { createErrorState } from '../../components/errorState.mjs'

export const CHAT_LOAD_ERROR_EVENT = 'chat:load-error'
export const CHAT_LOAD_STATE_EVENT = 'chat:load-state'

export const CHAT_LOAD_TIMEOUT_MS = 45000
export const CHAT_AUTO_RETRY_DELAY_MS = 1500
export const CHAT_MAX_AUTO_RETRIES = 2

export const CHAT_OFFLINE_BANNER_TEXT =
  'Você está sem conexão. O Chat tentará reconectar quando a rede voltar.'

export const CHAT_ERROR_PARTITIONS = Object.freeze(['persist:golive', 'persist:whatsapp'])
export const CHAT_FAILURE_KINDS = Object.freeze(['load', 'crash'])
export const CHAT_ERROR_REASONS = Object.freeze([
  'offline',
  'dns',
  'timeout',
  'refused',
  'cert',
  'blocked',
  'unknown',
  'aborted',
  'crash'
])
export const CHAT_LOAD_STATES = Object.freeze(['idle', 'loading', 'retrying', 'loaded', 'error'])

export const CHAT_ERROR_ACTION_LABELS = Object.freeze({
  retry: 'Tentar novamente',
  restart: 'Reiniciar Chat',
  openBrowser: 'Abrir no navegador'
})

export const CHAT_ERROR_TITLES = Object.freeze({
  load: 'Não foi possível abrir o Chat',
  crash: 'O Chat parou de responder'
})

export const CHAT_ERROR_FALLBACK_MESSAGES = Object.freeze({
  offline: 'Você está sem conexão. Verifique sua rede e tente novamente.',
  dns: 'Não foi possível encontrar o Go Live. Verifique sua conexão ou o DNS e tente novamente.',
  timeout: 'O Go Live demorou para responder. Verifique sua conexão e tente novamente.',
  refused: 'O servidor do Go Live recusou a conexão. Tente novamente em instantes.',
  cert: 'Não foi possível validar o certificado de segurança do Go Live. Verifique a data e a hora do Windows ou abra no navegador.',
  blocked:
    'O acesso ao Go Live foi bloqueado (extensão, antivírus ou política da rede). Tente novamente ou abra no navegador.',
  unknown: 'Não foi possível carregar o Go Live. Verifique sua conexão e tente novamente.',
  aborted: 'O carregamento anterior foi cancelado.',
  crash:
    'A página do Go Live foi encerrada inesperadamente. Reinicie o Chat para voltar a usar a sala.'
})

const CHAT_ERROR_TEXT_MAX = 500

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value)
}

function cleanText(value, fallback) {
  if (typeof value !== 'string') return fallback
  const trimmed = value.trim()
  if (!trimmed) return fallback
  return trimmed.length > CHAT_ERROR_TEXT_MAX
    ? `${trimmed.slice(0, CHAT_ERROR_TEXT_MAX - 1)}…`
    : trimmed
}

/** Normaliza `'golive'`/`'persist:golive'` para a partição do contrato. */
export function normalizeChatErrorPartition(value) {
  if (value === 'persist:golive' || value === 'golive') return 'persist:golive'
  if (value === 'persist:whatsapp' || value === 'whatsapp') return 'persist:whatsapp'
  return null
}

/**
 * Valida o payload de `chat:load-error` (defesa em profundidade). Devolve
 * `null` quando não é um erro reconhecível; campos opcionais inválidos caem
 * em defaults seguros em pt-BR.
 */
export function normalizeChatErrorPayload(raw) {
  if (!isRecord(raw)) return null
  const partition = normalizeChatErrorPartition(raw.partition)
  if (!partition) return null
  const kind = CHAT_FAILURE_KINDS.includes(raw.kind)
    ? raw.kind
    : raw.reason === 'crash'
      ? 'crash'
      : null
  if (!kind) return null
  const reason =
    typeof raw.reason === 'string' && CHAT_ERROR_REASONS.includes(raw.reason)
      ? raw.reason
      : kind === 'crash'
        ? 'crash'
        : 'unknown'
  const title = cleanText(raw.title, CHAT_ERROR_TITLES[kind])
  const message = cleanText(raw.message, CHAT_ERROR_FALLBACK_MESSAGES[reason])
  const retryable = kind === 'crash' ? false : raw.retryable !== false
  let retries = 0
  if (isFiniteNumber(raw.retries) && raw.retries > 0) {
    retries = Math.min(CHAT_MAX_AUTO_RETRIES, Math.trunc(raw.retries))
  }
  return { partition, kind, reason, title, message, retryable, retries }
}

/** Valida o payload `{ partition, state }` de `chat:load-state`. */
export function normalizeChatLoadStateEvent(raw) {
  if (!isRecord(raw)) return null
  const partition = normalizeChatErrorPartition(raw.partition)
  if (!partition) return null
  if (typeof raw.state !== 'string' || !CHAT_LOAD_STATES.includes(raw.state)) return null
  return { partition, state: raw.state }
}

/** Normaliza o snapshot de `chat_error_state_get`; `null` se inválido. */
export function normalizeChatErrorSnapshot(raw) {
  if (!isRecord(raw)) return null
  const partition = normalizeChatErrorPartition(raw.partition)
  if (!partition) return null
  const state =
    typeof raw.state === 'string' && CHAT_LOAD_STATES.includes(raw.state) ? raw.state : 'idle'
  let retries = 0
  if (isFiniteNumber(raw.retries) && raw.retries > 0) {
    retries = Math.min(CHAT_MAX_AUTO_RETRIES, Math.trunc(raw.retries))
  }
  const error = normalizeChatErrorPayload(raw.error)
  return {
    partition,
    state,
    retries,
    error: error && error.partition === partition ? error : null
  }
}

/**
 * Ações da tela de erro, na ordem exibida:
 * - carga: "Tentar novamente" (secundária), "Reiniciar Chat" e
 *   "Abrir no navegador" (fantasma);
 * - crash: "Reiniciar Chat" (secundária) e "Abrir no navegador" (fantasma).
 */
export function resolveChatErrorActions(error) {
  if (!isRecord(error)) return []
  if (error.kind !== 'load' && error.kind !== 'crash') return []
  if (error.kind === 'crash') {
    return [
      { id: 'restart', label: CHAT_ERROR_ACTION_LABELS.restart, variant: 'secondary' },
      { id: 'open-browser', label: CHAT_ERROR_ACTION_LABELS.openBrowser, variant: 'ghost' }
    ]
  }
  return [
    { id: 'retry', label: CHAT_ERROR_ACTION_LABELS.retry, variant: 'secondary' },
    { id: 'restart', label: CHAT_ERROR_ACTION_LABELS.restart, variant: 'ghost' },
    { id: 'open-browser', label: CHAT_ERROR_ACTION_LABELS.openBrowser, variant: 'ghost' }
  ]
}

/** Faixa de status offline: nunca aparece em tela cheia do guest. */
export function shouldShowOfflineBanner({ offline = false, active = true } = {}) {
  return offline === true && active !== false
}

/**
 * Recuperação de carregamento preso: só quando a rede VOLTOU depois de ter
 * caído, a página ainda está carregando e a recuperação não foi usada nesta
 * transição. Página já carregada nunca é recarregada.
 */
export function shouldRecoverOnOnline({
  wasOffline = false,
  loading = false,
  alreadyRecovered = false
} = {}) {
  return wasOffline === true && loading === true && alreadyRecovered !== true
}

function clearElement(element) {
  if (!element) return
  while (element.firstChild) element.removeChild(element.firstChild)
}

/**
 * Cria o painel visual da tela de erro (ErrorState + ações). Reutiliza
 * `createErrorState` para o cartão/ícone/título/mensagem e `createButton` para
 * as ações extras, sem innerHTML. Callbacks são opcionais.
 */
export function createChatErrorPanel({ doc, error, onRetry, onRestart, onOpenInBrowser } = {}) {
  if (!doc) throw new TypeError('createChatErrorPanel precisa de um document')
  const normalized = normalizeChatErrorPayload(error)
  if (!normalized) throw new TypeError('createChatErrorPanel precisa de um erro válido')

  const specs = resolveChatErrorActions(normalized)
  const retrySpec = specs.find((spec) => spec.id === 'retry')
  const handlers = {
    retry: onRetry,
    restart: onRestart,
    'open-browser': onOpenInBrowser
  }

  const state = createErrorState({
    doc,
    title: normalized.title,
    message: normalized.message,
    className: 'kolnd-chat-error-panel',
    onRetry: retrySpec
      ? (event) => {
          if (typeof onRetry === 'function') onRetry(event)
        }
      : undefined,
    retryLabel: retrySpec?.label,
    autoFocus: Boolean(retrySpec)
  })
  const root = state.getElement()

  const extraButtons = []
  const extraSpecs = specs.filter((spec) => spec.id !== 'retry')
  if (extraSpecs.length > 0) {
    let actions =
      typeof root.querySelector === 'function'
        ? root.querySelector('.kolnd-error-state__actions')
        : null
    const ownsActions = !actions
    if (!actions) {
      actions = doc.createElement('div')
      actions.className = 'kolnd-error-state__actions kolnd-chat-error__actions'
    }
    for (const spec of extraSpecs) {
      const handler = handlers[spec.id]
      const group = createButton({
        doc,
        label: spec.label,
        variant: spec.variant,
        onClick: (event) => {
          if (typeof handler === 'function') handler(event)
        }
      })
      extraButtons.push(group.button)
      actions.appendChild(group)
    }
    if (ownsActions) root.appendChild(actions)
  }

  let destroyed = false

  function focusPrimary() {
    if (destroyed) return false
    if (retrySpec && state.focusAction()) return true
    const first = extraButtons[0]
    if (!first || typeof first.focus !== 'function') return false
    try {
      first.focus()
    } catch {
      return false
    }
    return true
  }

  function destroy() {
    if (destroyed) return
    destroyed = true
    state.destroy()
    extraButtons.length = 0
  }

  return {
    element: root,
    actions: specs.map((spec) => spec.id),
    focusPrimary,
    destroy
  }
}

export { clearElement }
