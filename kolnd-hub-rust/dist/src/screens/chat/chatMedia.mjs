// Mídia do Chat (Task 18): controles de microfone, câmera e compartilhamento
// de tela + integração com o seletor de fontes.
//
// Vanilla ESM sem dependências (mesma decisão das Tasks 08–17). O backend Rust
// (`src-tauri/src/chat/media.rs` + `src-tauri/src/ipc/chat_media.rs`) valida as
// permissões, lista fontes (miniaturas estáticas 320×180, até 50), mantém o
// pedido pendente com timeout de 30 s e resolve a escolha. O renderer nunca
// captura tela/áudio: só abre o seletor (Modal da Task 11), devolve o id da
// fonte escolhida ou `sourceId: null` ao cancelar, e reflete os estados de
// permissão (`allowed`/`blocked`/`prompt`) e a disponibilidade do loopback.
//
// Sem telemetria: nada sai da máquina.

import { createButton } from '../../components/button.mjs'
import { createShareSourceModal, SHARE_MODAL_EMPTY_ERROR } from './shareSourceModal.mjs'
import { createTauriInvoke, unwrapIpcResponse } from './chatScreen.mjs'

export const CHAT_MEDIA_COMMANDS = Object.freeze({
  status: 'chat_media_status',
  permissionGet: 'chat_media_permission_get',
  permissionSet: 'chat_media_permission_set',
  listSources: 'chat_media_list_sources',
  respondDisplay: 'chat_media_respond_display'
})

export const CHAT_DISPLAY_MAX_SOURCES = 50
export const CHAT_DISPLAY_THUMBNAIL_WIDTH = 320
export const CHAT_DISPLAY_THUMBNAIL_HEIGHT = 180
export const CHAT_DISPLAY_MAX_THUMBNAIL_CHARS = 512 * 1024
export const CHAT_DISPLAY_MAX_ICON_CHARS = 128 * 1024
export const CHAT_DISPLAY_REQUEST_TIMEOUT_MS = 30_000
export const CHAT_DISPLAY_MAX_REQUEST_ID = 200
export const CHAT_DISPLAY_MAX_SOURCE_ID = 256
export const CHAT_DISPLAY_MAX_SOURCE_NAME = 120
export const CHAT_DISPLAY_MAX_DISPLAY_ID = 64

export const MEDIA_PERMISSION_KINDS = Object.freeze(['microphone', 'camera'])
export const MEDIA_PERMISSION_STATES = Object.freeze(['allowed', 'blocked', 'prompt'])

export const MEDIA_PERMISSION_LABELS = Object.freeze({
  microphone: 'Microfone',
  camera: 'Câmera'
})

export const MEDIA_PERMISSION_STATE_LABELS = Object.freeze({
  allowed: 'Permitido',
  blocked: 'Bloqueado',
  prompt: 'Perguntar ao site'
})

export const CHAT_MEDIA_PERMISSION_EVENT = 'chat:media-permission-request'

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isValidPermissionKind(value) {
  return typeof value === 'string' && MEDIA_PERMISSION_KINDS.includes(value)
}

function isValidPermissionState(value) {
  return typeof value === 'string' && MEDIA_PERMISSION_STATES.includes(value)
}

function isSafeDataUrl(value, maxChars) {
  if (typeof value !== 'string') return false
  if (!value.startsWith('data:image/')) return false
  if (value.length > maxChars) return false
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index)
    if (code <= 0x20 || code === 0x7f) return false
  }
  return true
}

/**
 * Limpa o nome visível da fonte (remove controle, colapsa espaços e trunca em
 * 120 caracteres com reticências), espelhando o backend Rust.
 *
 * @param {unknown} raw
 * @param {boolean} isScreen
 * @returns {string}
 */
export function sanitizeSourceName(raw, isScreen) {
  const text = typeof raw === 'string' ? raw : ''
  const chars = []
  let pendingSpace = false
  for (const ch of text.trim()) {
    const code = ch.codePointAt(0) ?? 0
    const isControl = code < 0x20 || code === 0x7f
    const isSpace = /\s/.test(ch)
    if (isControl || isSpace) {
      if (chars.length > 0) pendingSpace = true
      continue
    }
    if (pendingSpace) {
      chars.push(' ')
      pendingSpace = false
    }
    chars.push(ch)
  }
  if (chars.length === 0) return isScreen ? 'Tela' : 'Janela'
  if (chars.length > CHAT_DISPLAY_MAX_SOURCE_NAME) {
    return `${chars.slice(0, CHAT_DISPLAY_MAX_SOURCE_NAME - 1).join('')}…`
  }
  return chars.join('')
}

/**
 * Normaliza e limita fontes recebidas do backend (nunca confia no payload):
 * ids vazios/duplicados/inválidos são descartados, nomes saneados, data URLs
 * só `data:image/…` dentro do limite e no máximo 50 fontes.
 *
 * @param {unknown} input
 * @returns {Array<Record<string, any>>}
 */
export function normalizeChatDisplaySources(input) {
  if (!Array.isArray(input)) return []
  const result = []
  const seen = new Set()
  for (const item of input) {
    if (result.length >= CHAT_DISPLAY_MAX_SOURCES) break
    if (!isRecord(item)) continue
    const rawId = typeof item.id === 'string' ? item.id.trim() : ''
    if (
      !rawId ||
      rawId.length > CHAT_DISPLAY_MAX_SOURCE_ID ||
      /[\s\u0000-\u001f\u007f]/.test(rawId) ||
      seen.has(rawId)
    ) {
      continue
    }
    const isScreen =
      typeof item.isScreen === 'boolean' ? item.isScreen : rawId.startsWith('screen:')
    const name = sanitizeSourceName(item.name, isScreen)
    const thumbnailDataUrl = isSafeDataUrl(item.thumbnailDataUrl, CHAT_DISPLAY_MAX_THUMBNAIL_CHARS)
      ? item.thumbnailDataUrl
      : null
    const iconDataUrl = isSafeDataUrl(item.iconDataUrl, CHAT_DISPLAY_MAX_ICON_CHARS)
      ? item.iconDataUrl
      : null
    const rawDisplayId = typeof item.displayId === 'string' ? item.displayId.trim() : ''
    const displayId =
      isScreen &&
      rawDisplayId.length > 0 &&
      rawDisplayId.length <= CHAT_DISPLAY_MAX_DISPLAY_ID &&
      !/[\s\u0000-\u001f\u007f]/.test(rawDisplayId)
        ? rawDisplayId
        : null
    const source = {
      id: rawId,
      name,
      thumbnailDataUrl,
      iconDataUrl,
      isScreen,
      thumbnailWidth: CHAT_DISPLAY_THUMBNAIL_WIDTH,
      thumbnailHeight: CHAT_DISPLAY_THUMBNAIL_HEIGHT
    }
    if (displayId) source.displayId = displayId
    result.push(source)
    seen.add(rawId)
  }
  return result
}

/**
 * Valida o payload de `chat_media_list_sources` (pedido de compartilhamento).
 * Lança `Error` para payload malformado.
 *
 * @param {unknown} payload
 */
export function validateDisplayRequestPayload(payload) {
  if (!isRecord(payload)) throw new Error('Resposta inválida do seletor de tela.')
  const requestId = typeof payload.requestId === 'string' ? payload.requestId.trim() : ''
  if (
    !requestId ||
    requestId.length > CHAT_DISPLAY_MAX_REQUEST_ID ||
    /[\s\u0000-\u001f\u007f]/.test(requestId)
  ) {
    throw new Error('Resposta inválida do seletor de tela.')
  }
  if (typeof payload.audioAvailable !== 'boolean') {
    throw new Error('Resposta inválida do seletor de tela.')
  }
  if (!Array.isArray(payload.sources)) {
    throw new Error('Resposta inválida do seletor de tela.')
  }
  const sources = normalizeChatDisplaySources(payload.sources)
  const error =
    typeof payload.error === 'string' && payload.error.trim() ? payload.error.trim() : null
  return { requestId, sources, audioAvailable: payload.audioAvailable, error }
}

/**
 * Monta o objeto estrito `{ requestId, sourceId, audio }` de
 * `chat_media_respond_display`. Cancelar vira `sourceId: null` e áudio `false`;
 * áudio só fica `true` com fonte escolhida e loopback disponível.
 *
 * @param {string} requestId
 * @param {string | null} sourceId
 * @param {boolean} audio
 * @param {boolean} audioAvailable
 */
export function buildDisplayResponseArgs(requestId, sourceId, audio, audioAvailable) {
  const validRequestId =
    typeof requestId === 'string' &&
    requestId.length > 0 &&
    requestId.length <= CHAT_DISPLAY_MAX_REQUEST_ID &&
    !/[\s\u0000-\u001f\u007f]/.test(requestId)
  if (!validRequestId) throw new Error('Pedido de compartilhamento inválido.')
  if (sourceId === null || sourceId === undefined) {
    return { requestId, sourceId: null, audio: false }
  }
  if (
    typeof sourceId !== 'string' ||
    !sourceId ||
    sourceId.length > CHAT_DISPLAY_MAX_SOURCE_ID ||
    /[\s\u0000-\u001f\u007f]/.test(sourceId)
  ) {
    throw new Error('Fonte de compartilhamento inválida.')
  }
  return {
    requestId,
    sourceId,
    audio: audioAvailable === true && audio === true
  }
}

/** Valida a resolução devolvida pelo backend. */
export function validateDisplayResolution(data) {
  if (!isRecord(data)) throw new Error('Resposta inválida do compartilhamento de tela.')
  if (typeof data.requestId !== 'string' || !data.requestId) {
    throw new Error('Resposta inválida do compartilhamento de tela.')
  }
  if (data.sourceId !== null && (typeof data.sourceId !== 'string' || !data.sourceId)) {
    throw new Error('Resposta inválida do compartilhamento de tela.')
  }
  if (typeof data.audio !== 'boolean' || typeof data.cancelled !== 'boolean') {
    throw new Error('Resposta inválida do compartilhamento de tela.')
  }
  const cancelled = data.cancelled
  const sourceId = data.sourceId
  if ((cancelled && sourceId !== null) || (!cancelled && sourceId === null)) {
    throw new Error('Resposta inválida do compartilhamento de tela.')
  }
  return {
    requestId: data.requestId,
    sourceId,
    audio: cancelled ? false : data.audio,
    cancelled
  }
}

/** Valida o snapshot de permissões (`chat_media_permission_get/set`). */
export function validatePermissionSnapshot(data) {
  if (!isRecord(data)) throw new Error('Resposta inválida de permissões de mídia.')
  if (!isValidPermissionState(data.microphone) || !isValidPermissionState(data.camera)) {
    throw new Error('Resposta inválida de permissões de mídia.')
  }
  if (typeof data.loopbackAvailable !== 'boolean') {
    throw new Error('Resposta inválida de permissões de mídia.')
  }
  return {
    microphone: data.microphone,
    camera: data.camera,
    loopbackAvailable: data.loopbackAvailable
  }
}

/** Valida o status completo de mídia (`chat_media_status`). */
export function validateMediaStatus(data) {
  const snapshot = validatePermissionSnapshot(data)
  if (!isRecord(data)) throw new Error('Resposta inválida de mídia.')
  const numbers = ['maxSources', 'thumbnailWidth', 'thumbnailHeight', 'requestTimeoutMs']
  for (const key of numbers) {
    if (typeof data[key] !== 'number' || !Number.isFinite(data[key]) || data[key] < 0) {
      throw new Error('Resposta inválida de mídia.')
    }
  }
  return {
    ...snapshot,
    maxSources: data.maxSources,
    thumbnailWidth: data.thumbnailWidth,
    thumbnailHeight: data.thumbnailHeight,
    requestTimeoutMs: data.requestTimeoutMs
  }
}

/** Monta o objeto estrito `{ kind, state }` de `chat_media_permission_set`. */
export function buildPermissionSetArgs(kind, state) {
  if (!isValidPermissionKind(kind) || !isValidPermissionState(state)) {
    throw new Error('Permissão de mídia inválida.')
  }
  return { kind, state }
}

/** Estado seguinte ao alternar o controle do usuário (permitido ↔ bloqueado). */
export function nextTogglePermissionState(current) {
  return current === 'allowed' ? 'blocked' : 'allowed'
}

/** Rótulo do botão de permissão para o estado atual. */
export function permissionToggleLabel(kind, state) {
  const label = MEDIA_PERMISSION_LABELS[kind] ?? 'Mídia'
  return state === 'allowed' ? `Bloquear ${label.toLowerCase()}` : `Permitir ${label.toLowerCase()}`
}

/** Rótulo pt-BR do estado de permissão. */
export function permissionStateLabel(state) {
  return MEDIA_PERMISSION_STATE_LABELS[state] ?? MEDIA_PERMISSION_STATE_LABELS.prompt
}

let nextMediaControllerId = 0

/**
 * Cria os controles de mídia do Chat (microfone, câmera e compartilhar tela).
 *
 * @param {{
 *   doc: Document,
 *   win?: Window,
 *   container: Element,
 *   invoke?: (command: string, args?: unknown) => Promise<unknown>,
 *   onShare?: (resolution: { requestId: string, sourceId: string | null, audio: boolean, cancelled: boolean }) => void,
 *   onError?: (message: string) => void
 * }} options
 */
export function createChatMediaController(options = {}) {
  const { doc, win, container } = options
  if (!doc || !container) {
    throw new Error('createChatMediaController requer doc e container')
  }
  const invoke = typeof options.invoke === 'function' ? options.invoke : createTauriInvoke(win)
  const onShare = typeof options.onShare === 'function' ? options.onShare : null
  const onError = typeof options.onError === 'function' ? options.onError : null
  const controllerId = ++nextMediaControllerId

  const state = {
    loaded: false,
    microphone: 'prompt',
    camera: 'prompt',
    loopbackAvailable: false,
    maxSources: CHAT_DISPLAY_MAX_SOURCES,
    thumbnailWidth: CHAT_DISPLAY_THUMBNAIL_WIDTH,
    thumbnailHeight: CHAT_DISPLAY_THUMBNAIL_HEIGHT,
    requestTimeoutMs: CHAT_DISPLAY_REQUEST_TIMEOUT_MS,
    lastResolution: null,
    statusMessage: '',
    busy: false,
    pickerOpen: false,
    destroyed: false
  }

  let root = null
  let statusEl = null
  let loopbackEl = null
  let picker = null
  let activePickerPromise = null
  const stateEls = new Map()
  const permissionButtons = new Map()

  function reportError(message) {
    state.statusMessage =
      typeof message === 'string' ? message : 'Não foi possível concluir a ação.'
    render()
    if (onError) {
      try {
        onError(state.statusMessage)
      } catch {
        // Callback do shell nunca derruba a tela.
      }
    }
  }

  function setStatusMessage(message, isError) {
    state.statusMessage = typeof message === 'string' ? message : ''
    if (statusEl) {
      statusEl.textContent = state.statusMessage
      statusEl.hidden = state.statusMessage.length === 0
      statusEl.dataset.tone = isError ? 'error' : 'info'
    }
  }

  function errorMessage(error, fallback) {
    return error instanceof Error && error.message ? error.message : fallback
  }

  async function resolveInvoke(command, args) {
    if (typeof invoke !== 'function') {
      throw new Error('Mídia indisponível: integração com o aplicativo não encontrada.')
    }
    return args === undefined ? invoke(command) : invoke(command, args)
  }

  function applySnapshot(snapshot) {
    state.microphone = snapshot.microphone
    state.camera = snapshot.camera
    state.loopbackAvailable = snapshot.loopbackAvailable
    state.loaded = true
  }

  function render() {
    if (!root) return
    for (const kind of MEDIA_PERMISSION_KINDS) {
      const current = state[kind]
      const valueEl = stateEls.get(kind)
      if (valueEl) {
        valueEl.textContent = state.loaded ? permissionStateLabel(current) : 'Verificando…'
        valueEl.dataset.state = current
      }
      const button = permissionButtons.get(kind)
      if (button) {
        const label = permissionToggleLabel(kind, current)
        button.textContent = label
        button.title = label
        button.disabled = state.destroyed
      }
    }
    if (loopbackEl) {
      loopbackEl.textContent = !state.loaded
        ? 'Áudio do sistema: verificando…'
        : state.loopbackAvailable
          ? 'Áudio do sistema disponível'
          : 'Áudio do sistema indisponível'
      loopbackEl.dataset.available = state.loaded && state.loopbackAvailable ? 'true' : 'false'
    }
    if (shareButton) {
      shareButton.disabled = state.destroyed || state.busy
    }
    if (statusEl) {
      statusEl.textContent = state.statusMessage
      statusEl.hidden = state.statusMessage.length === 0
    }
  }

  let shareButton = null

  function buildDom() {
    root = doc.createElement('section')
    root.className = 'kolnd-chat-media'
    root.dataset.mediaController = String(controllerId)
    root.setAttribute('role', 'group')
    root.setAttribute('aria-label', 'Mídia do Chat')

    for (const kind of MEDIA_PERMISSION_KINDS) {
      const row = doc.createElement('div')
      row.className = 'kolnd-chat-media__row'

      const label = doc.createElement('span')
      label.className = 'kolnd-chat-media__label'
      label.textContent = MEDIA_PERMISSION_LABELS[kind]

      const value = doc.createElement('span')
      value.className = 'kolnd-chat-media__state'
      value.id = `kolnd-chat-media-state-${controllerId}-${kind}`
      value.dataset.mediaState = kind
      value.setAttribute('role', 'status')
      value.setAttribute('aria-live', 'polite')
      value.textContent = 'Verificando…'

      const buttonLabel = `Permitir ${MEDIA_PERMISSION_LABELS[kind].toLowerCase()}`
      const group = createButton({
        doc,
        label: buttonLabel,
        title: buttonLabel,
        variant: 'secondary',
        size: 'sm',
        onClick: () => {
          void togglePermission(kind)
        }
      })
      group.button.dataset.mediaPermission = kind
      group.button.setAttribute('aria-describedby', value.id)
      stateEls.set(kind, value)
      permissionButtons.set(kind, group.button)

      row.append(label, value, group)
      root.append(row)
    }

    const actions = doc.createElement('div')
    actions.className = 'kolnd-chat-media__actions'

    const shareGroup = createButton({
      doc,
      label: 'Compartilhar tela',
      title: 'Compartilhar tela',
      variant: 'primary',
      size: 'sm',
      onClick: () => {
        void openSourcePicker()
      }
    })
    shareButton = shareGroup.button
    shareButton.dataset.mediaAction = 'share'
    actions.append(shareGroup)

    loopbackEl = doc.createElement('span')
    loopbackEl.className = 'kolnd-chat-media__loopback'
    loopbackEl.dataset.mediaLoopback = ''
    loopbackEl.setAttribute('role', 'status')
    loopbackEl.setAttribute('aria-live', 'polite')
    actions.append(loopbackEl)
    root.append(actions)

    statusEl = doc.createElement('p')
    statusEl.className = 'kolnd-chat-media__status'
    statusEl.dataset.mediaStatus = ''
    statusEl.setAttribute('role', 'status')
    statusEl.setAttribute('aria-live', 'polite')
    statusEl.setAttribute('aria-atomic', 'true')
    statusEl.hidden = true
    root.append(statusEl)

    if (typeof container.appendChild === 'function') container.appendChild(root)
    render()
  }

  async function loadStatus() {
    if (state.destroyed) return null
    try {
      const response = await resolveInvoke(CHAT_MEDIA_COMMANDS.status)
      const status = validateMediaStatus(unwrapIpcResponse(response))
      applySnapshot(status)
      state.maxSources = status.maxSources
      state.thumbnailWidth = status.thumbnailWidth
      state.thumbnailHeight = status.thumbnailHeight
      state.requestTimeoutMs = status.requestTimeoutMs
      render()
      return getState()
    } catch (error) {
      const message = errorMessage(error, 'Não foi possível carregar o estado da mídia.')
      reportError(message)
      return null
    }
  }

  async function refreshPermissions() {
    if (state.destroyed) return null
    try {
      const response = await resolveInvoke(CHAT_MEDIA_COMMANDS.permissionGet)
      const snapshot = validatePermissionSnapshot(unwrapIpcResponse(response))
      applySnapshot(snapshot)
      render()
      return snapshot
    } catch (error) {
      reportError(errorMessage(error, 'Não foi possível carregar as permissões de mídia.'))
      return null
    }
  }

  async function setPermission(kind, permissionState) {
    if (state.destroyed) return null
    let args
    try {
      args = buildPermissionSetArgs(kind, permissionState)
    } catch (error) {
      reportError(errorMessage(error, 'Permissão de mídia inválida.'))
      return null
    }
    try {
      const response = await resolveInvoke(CHAT_MEDIA_COMMANDS.permissionSet, { args })
      const snapshot = validatePermissionSnapshot(unwrapIpcResponse(response))
      applySnapshot(snapshot)
      render()
      return snapshot
    } catch (error) {
      reportError(errorMessage(error, 'Não foi possível atualizar a permissão de mídia.'))
      return null
    }
  }

  async function togglePermission(kind) {
    if (!isValidPermissionKind(kind)) return null
    return setPermission(kind, nextTogglePermissionState(state[kind]))
  }

  async function respondDisplay(payload, sourceId, audio) {
    try {
      const args = buildDisplayResponseArgs(
        payload.requestId,
        sourceId,
        audio === true,
        payload.audioAvailable
      )
      const response = await resolveInvoke(CHAT_MEDIA_COMMANDS.respondDisplay, { args })
      const resolution = validateDisplayResolution(unwrapIpcResponse(response))
      state.lastResolution = resolution
      state.pickerOpen = false
      setStatusMessage(
        resolution.cancelled
          ? 'Compartilhamento de tela cancelado.'
          : resolution.audio
            ? 'Tela compartilhada com áudio do sistema.'
            : 'Tela compartilhada.',
        false
      )
      render()
      if (onShare) {
        try {
          onShare(resolution)
        } catch {
          // Callback do shell nunca derruba o controlador.
        }
      }
      return resolution
    } catch (error) {
      state.pickerOpen = false
      reportError(errorMessage(error, 'Não foi possível responder ao seletor de tela.'))
      return null
    }
  }

  async function runPicker() {
    let payload
    try {
      const response = await resolveInvoke(CHAT_MEDIA_COMMANDS.listSources)
      payload = validateDisplayRequestPayload(unwrapIpcResponse(response))
    } catch (error) {
      const message = errorMessage(error, 'Não foi possível listar telas e janelas.')
      setStatusMessage(message, true)
      render()
      if (onError) {
        try {
          onError(message)
        } catch {
          // ignora
        }
      }
      return null
    }

    if (state.destroyed) return null

    return new Promise((resolve) => {
      let settled = false
      const finish = (sourceId, audio) => {
        if (settled) return
        settled = true
        state.pickerOpen = false
        if (state.destroyed) {
          resolve(null)
          return
        }
        if (payload.sources.length === 0) {
          const resolution = {
            requestId: payload.requestId,
            sourceId: null,
            audio: false,
            cancelled: true
          }
          state.lastResolution = resolution
          setStatusMessage(payload.error ?? SHARE_MODAL_EMPTY_ERROR, true)
          render()
          resolve(resolution)
          return
        }
        void respondDisplay(payload, sourceId, audio).then((resolution) => resolve(resolution))
      }

      picker = createShareSourceModal({
        doc,
        request: payload,
        onCancel: () => finish(null, false),
        onShare: (choice) => finish(choice.sourceId, choice.audio)
      })
      state.pickerOpen = true
      picker.open()
      render()
    })
  }

  function openSourcePicker() {
    if (state.destroyed) return Promise.resolve(null)
    if (activePickerPromise) return activePickerPromise
    state.busy = true
    render()
    activePickerPromise = runPicker().finally(() => {
      activePickerPromise = null
      state.busy = false
      state.pickerOpen = false
      if (picker) {
        try {
          picker.destroy()
        } catch {
          // Modal já fechado/destruído.
        }
      }
      picker = null
      render()
    })
    return activePickerPromise
  }

  function cancelPicker() {
    if (!picker || !state.pickerOpen) return false
    const closed = picker.close('cancel')
    return closed
  }

  function getState() {
    return {
      loaded: state.loaded,
      microphone: state.microphone,
      camera: state.camera,
      loopbackAvailable: state.loopbackAvailable,
      maxSources: state.maxSources,
      thumbnailWidth: state.thumbnailWidth,
      thumbnailHeight: state.thumbnailHeight,
      requestTimeoutMs: state.requestTimeoutMs,
      lastResolution: state.lastResolution ? { ...state.lastResolution } : null,
      statusMessage: state.statusMessage,
      busy: state.busy,
      pickerOpen: state.pickerOpen,
      destroyed: state.destroyed
    }
  }

  function destroy() {
    if (state.destroyed) return
    state.destroyed = true
    if (picker) {
      try {
        picker.destroy()
      } catch {
        // ignora
      }
    }
    picker = null
    if (root && root.parentNode) root.parentNode.removeChild(root)
    root = null
    statusEl = null
    loopbackEl = null
    shareButton = null
    stateEls.clear()
    permissionButtons.clear()
  }

  buildDom()

  return {
    start: loadStatus,
    loadStatus,
    refreshPermissions,
    setPermission,
    togglePermission,
    openSourcePicker,
    cancelPicker,
    getState,
    getElement: () => root,
    destroy
  }
}
