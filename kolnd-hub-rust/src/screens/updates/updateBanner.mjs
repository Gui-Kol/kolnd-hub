// Banner de atualização do Kolnd Hub (Task 15).
//
// Vanilla ESM sem dependências (mesma decisão das Tasks 08-14), consumindo o
// componente Button e os tokens do tema. O download/execução acontece no
// backend Rust (`updates_check`/`updates_install`/`updates_cancel`); aqui só
// refletimos o progresso do evento `update:progress` e, quando o Hub vai
// encerrar para o Setup substituir os arquivos, mostramos o aviso final.
//
// O renderer nunca informa URL de download: devolve apenas o ID numérico da
// release que o backend mostrou em `updates_check`. O banner some só para a
// sessão em "Depois" (estado em memória; a próxima abertura avisa de novo).
// Falha de rede é silenciosa: nenhum banner, nenhum toast.

import { createButton, setButtonDisabled } from '../../components/button.mjs'

export const UPDATE_BANNER_CLASS = 'kolnd-update-banner'
export const UPDATE_PROGRESS_EVENT = 'update:progress'
export const UPDATE_PHASES = Object.freeze(['idle', 'downloading', 'installing', 'error'])
export const MAX_RELEASE_TAG_LENGTH = 64
export const MAX_RELEASE_NOTES_LENGTH = 4000
export const MAX_RELEASE_URL_LENGTH = 2048
export const UPDATE_REPO = 'Gui-Kol/kolnd-hub'
export const MAX_INSTALLER_BYTES = 800 * 1024 * 1024

const SHA256_DIGEST_PATTERN = /^sha256:[0-9a-f]{64}$/i
const RELEASE_PAGE_PREFIX = `https://github.com/${UPDATE_REPO}/releases/`
const RELEASE_DOWNLOAD_PREFIX = `https://github.com/${UPDATE_REPO}/releases/download/`

// ── Lógica pura (testada em `updateBanner.test.mjs`) ──────────────────────

/** Valida a resposta estruturada do IPC: devolve `data` ou lança `Error`. */
export function unwrapIpcResponse(response) {
  if (!response || typeof response !== 'object') {
    throw new Error('Resposta inválida do aplicativo.')
  }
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

/** Inscreve em um evento Tauri 2 quando disponível; devolve função de cancelar ou `null`. */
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

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isAllowedReleasePageUrl(value) {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= MAX_RELEASE_URL_LENGTH &&
    !/\s/.test(value) &&
    value.startsWith(RELEASE_PAGE_PREFIX)
  )
}

function isAllowedDownloadUrl(value) {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > MAX_RELEASE_URL_LENGTH ||
    /\s/.test(value)
  ) {
    return false
  }
  if (value.startsWith(RELEASE_DOWNLOAD_PREFIX)) return true
  try {
    const url = new URL(value)
    return (
      url.protocol === 'https:' &&
      url.hostname.toLowerCase().endsWith('.githubusercontent.com') &&
      url.hostname.length > '.githubusercontent.com'.length
    )
  } catch {
    return false
  }
}

/**
 * Valida o asset de instalador recebido do backend; qualquer campo inválido
 * descarta o asset (nunca confiar no formato sem checar).
 */
export function validateReleaseAsset(value) {
  if (!isRecord(value)) return null
  const name = typeof value.name === 'string' ? value.name.trim() : ''
  if (!name || name.length > 200) return null
  if (!isAllowedDownloadUrl(value.downloadUrl)) return null
  const size =
    typeof value.size === 'number' && Number.isFinite(value.size) && value.size >= 0
      ? Math.trunc(value.size)
      : 0
  if (size > MAX_INSTALLER_BYTES) return null
  const rawDigest = typeof value.digest === 'string' ? value.digest.trim() : ''
  const digest = SHA256_DIGEST_PATTERN.test(rawDigest) ? rawDigest.toLowerCase() : null
  return { name, size, downloadUrl: value.downloadUrl, digest }
}

/**
 * Valida a release devolvida por `updates_check`/`updates_install`. Devolve
 * `null` para formatos inesperados (o chamador ignora sem quebrar a UI).
 */
export function validateReleaseInfo(value) {
  if (!isRecord(value)) return null
  if (!Number.isSafeInteger(value.id) || value.id <= 0) return null
  const tag = typeof value.tag === 'string' ? value.tag.trim() : ''
  if (!tag || tag.length > MAX_RELEASE_TAG_LENGTH) return null
  if (!isAllowedReleasePageUrl(value.pageUrl)) return null
  const rawName = typeof value.name === 'string' ? value.name.trim() : ''
  const name = rawName || tag
  const publishedAt =
    typeof value.publishedAt === 'string' && value.publishedAt.trim()
      ? value.publishedAt.trim().slice(0, 40)
      : null
  const notes =
    typeof value.notes === 'string' ? value.notes.slice(0, MAX_RELEASE_NOTES_LENGTH) : ''
  const installer =
    value.installer === null || value.installer === undefined
      ? null
      : validateReleaseAsset(value.installer)
  return { id: value.id, tag, name, pageUrl: value.pageUrl, publishedAt, notes, installer }
}

/**
 * Normaliza o resultado de `updates_check`. Formato inválido → `null`, que o
 * controlador trata como "sem atualização" (falha silenciosa).
 */
export function normalizeCheckResult(value) {
  if (!isRecord(value) || typeof value.ok !== 'boolean') return null
  if (typeof value.updateAvailable !== 'boolean') return null
  if (typeof value.canAutoInstall !== 'boolean') return null
  const release =
    value.release === null || value.release === undefined
      ? null
      : validateReleaseInfo(value.release)
  if (value.release !== null && value.release !== undefined && !release) return null
  const error = typeof value.error === 'string' && value.error.trim() ? value.error.trim() : null
  return {
    ok: value.ok,
    release,
    updateAvailable: value.updateAvailable,
    canAutoInstall: value.canAutoInstall,
    error
  }
}

/** Normaliza o resultado de `updates_install`; formato inválido → `null`. */
export function validateInstallResult(value) {
  if (!isRecord(value) || typeof value.ok !== 'boolean') return null
  const action = value.action === 'installer' || value.action === 'page' ? value.action : undefined
  const pageUrl =
    typeof value.pageUrl === 'string' && value.pageUrl.trim() ? value.pageUrl.trim() : undefined
  const cancelled = value.cancelled === true
  const error =
    typeof value.error === 'string' && value.error.trim() ? value.error.trim() : undefined
  return { ok: value.ok, action, pageUrl, cancelled, error }
}

/**
 * Motivo (pt-BR) do lado da release para não instalar pelo próprio app: asset
 * ausente ou sem `digest` SHA-256 publicado. Igual ao backend/Electron.
 */
export function releaseInstallBlocker(release) {
  if (!release || !release.installer) {
    return 'Esta release não tem um instalador .exe anexado. Abra a página do release para baixar manualmente.'
  }
  if (!release.installer.digest) {
    return 'Esta release não publicou o hash SHA-256 do instalador. Por segurança, baixe pela página do release.'
  }
  return null
}

/** `true` quando o backend pode baixar/executar sozinho (build + hash). */
export function isReleaseInstallable(canAutoInstall, release) {
  return Boolean(canAutoInstall) && releaseInstallBlocker(release) === null
}

/** Tamanho legível em MB; vazio para valores inválidos/zero. */
export function formatUpdateSize(bytes) {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes <= 0) return ''
  const mb = bytes / (1024 * 1024)
  return mb >= 100 ? `${Math.round(mb)} MB` : `${mb.toFixed(1)} MB`
}

/** Percentual 0–100 arredondado (para barra e rótulo). */
export function clampPercent(value) {
  const number = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(number)) return 0
  return Math.max(0, Math.min(100, Math.round(number)))
}

/** Normaliza o payload de `update:progress`; formato inválido → `null`. */
export function normalizeProgress(payload) {
  if (!isRecord(payload)) return null
  const received =
    typeof payload.received === 'number' &&
    Number.isFinite(payload.received) &&
    payload.received >= 0
      ? Math.floor(payload.received)
      : null
  const bytesTotal =
    typeof payload.bytesTotal === 'number' &&
    Number.isFinite(payload.bytesTotal) &&
    payload.bytesTotal >= 0
      ? Math.floor(payload.bytesTotal)
      : null
  if (received === null || bytesTotal === null) return null
  return { received, bytesTotal, percent: clampPercent(payload.percent) }
}

/** Mostra o banner apenas quando a checagem deu certo, há versão nova e não foi dispensado. */
export function shouldShowBanner(checkResult, dismissed) {
  return Boolean(
    !dismissed &&
    checkResult &&
    checkResult.ok === true &&
    checkResult.updateAvailable === true &&
    checkResult.release
  )
}

/** Texto de detalhe do banner conforme a fase (pt-BR). */
export function formatBannerDetail(options) {
  const {
    phase = 'idle',
    progress = null,
    canInstallNow = false,
    blocker = null,
    error = null
  } = options ?? {}
  if (phase === 'downloading') {
    const totalLabel = progress ? formatUpdateSize(progress.bytesTotal) : ''
    const percent = progress ? clampPercent(progress.percent) : 0
    return `Baixando instalador${totalLabel ? ` (${totalLabel})` : ''}… ${percent}%`
  }
  if (phase === 'installing') {
    return 'Instalador aberto — o Hub vai fechar para concluir. Abra o Hub de novo em seguida.'
  }
  if (phase === 'error') {
    return error || 'Falha ao baixar a atualização.'
  }
  if (canInstallNow) {
    return 'Baixe e instale por cima da versão atual — seus dados e configurações são preservados.'
  }
  return (
    blocker ||
    'Este build não pode se atualizar sozinho. Abra a página do release para baixar o instalador.'
  )
}

/** Rótulo do botão principal conforme a fase. */
export function primaryActionLabel(options) {
  const { phase = 'idle', canInstallNow = false, progress = null } = options ?? {}
  if (phase === 'downloading') {
    return `Baixando… ${progress ? clampPercent(progress.percent) : 0}%`
  }
  if (phase === 'installing') return 'Instalando…'
  if (phase === 'error') return 'Tentar novamente'
  return canInstallNow ? 'Atualizar agora' : 'Abrir página do release'
}

/** Cria um elemento com classe e texto (sem `innerHTML`). */
function createEl(doc, tag, className, text) {
  const node = doc.createElement(tag)
  if (className) node.className = className
  if (text !== undefined) node.textContent = text
  return node
}

function createUpdateIcon(doc) {
  const ns = 'http://www.w3.org/2000/svg'
  const svg = doc.createElementNS(ns, 'svg')
  svg.setAttribute('class', 'kolnd-update-banner__icon')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('width', '20')
  svg.setAttribute('height', '20')
  svg.setAttribute('fill', 'none')
  svg.setAttribute('stroke', 'currentColor')
  svg.setAttribute('stroke-width', '2')
  svg.setAttribute('stroke-linecap', 'round')
  svg.setAttribute('stroke-linejoin', 'round')
  svg.setAttribute('aria-hidden', 'true')
  svg.setAttribute('focusable', 'false')
  const circle = doc.createElementNS(ns, 'circle')
  circle.setAttribute('cx', '12')
  circle.setAttribute('cy', '12')
  circle.setAttribute('r', '9')
  const stem = doc.createElementNS(ns, 'path')
  stem.setAttribute('d', 'M12 16V8')
  const head = doc.createElementNS(ns, 'path')
  head.setAttribute('d', 'M8 12l4-4 4 4')
  svg.append(circle, stem, head)
  return svg
}

function setHidden(node, hidden) {
  if (!node) return
  if (hidden) node.setAttribute('hidden', '')
  else node.removeAttribute('hidden')
}

/**
 * Cria o controlador do banner de atualização. Chame `start()` para consultar
 * `updates_check` uma vez e mostrar o banner se houver versão nova.
 *
 * @param {{
 *   doc?: Document,
 *   win?: Window,
 *   container?: Element | null,
 *   invoke?: ((command: string, args?: object) => Promise<unknown>) | null,
 *   onDismiss?: (() => void) | null,
 *   autoCheck?: boolean
 * }} [options]
 */
export function createUpdateBanner(options = {}) {
  const doc = options.doc ?? globalThis.document
  if (!doc) throw new TypeError('createUpdateBanner precisa de um document')
  const win = options.win ?? globalThis.window
  const invoke = options.invoke ?? createTauriInvoke(win)
  const onDismiss = typeof options.onDismiss === 'function' ? options.onDismiss : null
  const autoCheck = options.autoCheck !== false

  let container = options.container ?? null
  let root = null
  let pageGroup = null
  let primaryGroup = null
  let cancelGroup = null
  let dismissGroup = null
  let detailEl = null
  let progressEl = null
  let progressBarEl = null
  let tagEl = null
  let unlistenProgress = null

  const state = {
    phase: 'idle',
    release: null,
    canAutoInstall: false,
    blocker: null,
    progress: null,
    error: null,
    dismissed: false,
    visible: false,
    started: false,
    loading: false,
    destroyed: false,
    cancelling: false
  }

  function canInstallNow() {
    return isReleaseInstallable(state.canAutoInstall, state.release)
  }

  function buildBanner() {
    root = createEl(doc, 'div', UPDATE_BANNER_CLASS)
    root.setAttribute('data-testid', 'update-banner')
    root.setAttribute('role', 'region')
    root.setAttribute('aria-label', 'Atualização do Kolnd Hub')
    root.append(createUpdateIcon(doc))

    const content = createEl(doc, 'div', 'kolnd-update-banner__content')
    const title = createEl(doc, 'p', 'kolnd-update-banner__title')
    const status = createEl(doc, 'span', '', 'Nova atualização disponível')
    status.setAttribute('role', 'status')
    status.setAttribute('aria-live', 'polite')
    tagEl = createEl(doc, 'span', 'kolnd-update-banner__tag', '')
    title.append(status, tagEl)
    detailEl = createEl(doc, 'p', 'kolnd-update-banner__detail', '')
    progressEl = createEl(doc, 'div', 'kolnd-update-banner__progress')
    progressEl.setAttribute('role', 'progressbar')
    progressEl.setAttribute('aria-label', 'Progresso do download da atualização')
    progressEl.setAttribute('aria-valuemin', '0')
    progressEl.setAttribute('aria-valuemax', '100')
    progressEl.setAttribute('aria-valuenow', '0')
    progressBarEl = createEl(doc, 'div', 'kolnd-update-banner__progress-bar')
    progressEl.append(progressBarEl)
    content.append(title, detailEl, progressEl)

    const actions = createEl(doc, 'div', 'kolnd-update-banner__actions')
    pageGroup = createButton({
      doc,
      label: 'Ver no GitHub',
      variant: 'ghost',
      size: 'sm',
      onClick: () => void openReleasePage()
    })
    primaryGroup = createButton({
      doc,
      label: 'Atualizar agora',
      variant: 'primary',
      size: 'sm',
      onClick: () => void handlePrimary()
    })
    cancelGroup = createButton({
      doc,
      label: 'Cancelar',
      variant: 'secondary',
      size: 'sm',
      onClick: () => void handleCancel()
    })
    dismissGroup = createButton({
      doc,
      label: 'Depois',
      variant: 'secondary',
      size: 'sm',
      onClick: () => dismiss()
    })
    actions.append(pageGroup, primaryGroup, cancelGroup, dismissGroup)
    root.append(content, actions)
    setButtonDisabled(primaryGroup, false)
    return root
  }

  function setPrimaryLabel(label) {
    if (!primaryGroup) return
    const labelEl = primaryGroup.button?.querySelector?.('.kolnd-btn-label')
    if (labelEl) labelEl.textContent = label
  }

  function render() {
    if (!root || !state.release) return
    const phase = state.phase
    const busy = phase === 'downloading' || phase === 'installing'
    const installable = canInstallNow()
    const progress = state.progress

    tagEl.textContent = state.release.tag
    detailEl.textContent = formatBannerDetail({
      phase,
      progress,
      canInstallNow: installable,
      blocker: state.blocker,
      error: state.error
    })
    detailEl.className =
      phase === 'error'
        ? 'kolnd-update-banner__detail kolnd-update-banner__detail--error'
        : 'kolnd-update-banner__detail'
    if (phase === 'error') detailEl.setAttribute('role', 'alert')
    else detailEl.removeAttribute('role')

    const percent = progress ? clampPercent(progress.percent) : 0
    setHidden(progressEl, phase !== 'downloading')
    if (phase === 'downloading') {
      progressEl.setAttribute('aria-valuenow', String(percent))
      progressEl.setAttribute('aria-valuetext', `${percent}%`)
      progressBarEl.style.width = `${percent}%`
    }

    setButtonDisabled(pageGroup, busy)
    setHidden(primaryGroup, phase === 'installing')
    setButtonDisabled(primaryGroup, busy)
    setPrimaryLabel(
      primaryActionLabel({
        phase,
        canInstallNow: installable,
        progress
      })
    )

    setHidden(cancelGroup, phase !== 'downloading')
    setButtonDisabled(cancelGroup, state.cancelling)

    setHidden(dismissGroup, phase === 'downloading' || phase === 'installing')
    setButtonDisabled(dismissGroup, busy)
  }

  function mount(target) {
    if (state.destroyed) return
    if (target) container = target
    if (!container || !root) return
    if (root.parentNode !== container) container.append(root)
  }

  function teardownRoot() {
    if (root?.parentNode) root.parentNode.removeChild(root)
  }

  function show(release, canAutoInstall) {
    if (state.destroyed || state.dismissed) return false
    const normalized = validateReleaseInfo(release)
    if (!normalized) return false
    state.release = normalized
    state.canAutoInstall = Boolean(canAutoInstall)
    state.blocker = releaseInstallBlocker(normalized)
    state.phase = 'idle'
    state.progress = null
    state.error = null
    state.cancelling = false
    state.visible = true
    if (!root) buildBanner()
    render()
    mount()
    return true
  }

  function hide() {
    state.visible = false
    teardownRoot()
  }

  async function check() {
    if (state.destroyed) return null
    if (typeof invoke !== 'function') return null
    state.loading = true
    let result = null
    try {
      const response = await invoke('updates_check')
      result = normalizeCheckResult(unwrapIpcResponse(response))
    } catch {
      // Verificação é opcional: falha de rede é silenciosa.
      result = null
    } finally {
      state.loading = false
    }
    if (state.destroyed) return result
    if (!shouldShowBanner(result, state.dismissed)) return result
    show(result.release, result.canAutoInstall)
    return result
  }

  function fail(message) {
    state.phase = 'error'
    state.error = message || 'Não foi possível baixar a atualização.'
    state.progress = null
    state.cancelling = false
    render()
  }

  async function openReleasePage() {
    const url = state.release?.pageUrl
    if (!url || typeof invoke !== 'function') return
    try {
      await invoke('updates_open_release_page', { url })
    } catch {
      // best-effort: abrir o navegador é ação auxiliar
    }
  }

  async function handlePrimary() {
    if (state.destroyed || !state.release) return
    if (state.phase === 'downloading' || state.phase === 'installing') return
    if (!canInstallNow()) {
      await openReleasePage()
      return
    }
    if (typeof invoke !== 'function') {
      fail('Não foi possível baixar a atualização.')
      return
    }

    state.error = null
    state.phase = 'downloading'
    state.cancelling = false
    state.progress = {
      received: 0,
      bytesTotal: state.release.installer?.size ?? 0,
      percent: 0
    }
    render()

    let data = null
    try {
      const response = await invoke('updates_install', { releaseId: state.release.id })
      data = validateInstallResult(unwrapIpcResponse(response))
    } catch (err) {
      data = {
        ok: false,
        cancelled: false,
        error: err instanceof Error ? err.message : null
      }
    }
    if (state.destroyed) return
    if (!data) {
      fail('Não foi possível baixar a atualização.')
      return
    }
    if (data.cancelled) {
      state.progress = null
      state.error = null
      state.cancelling = false
      state.phase = 'idle'
      render()
      return
    }
    if (!data.ok) {
      fail(data.error ?? 'Não foi possível baixar a atualização.')
      return
    }
    state.cancelling = false
    state.phase = 'installing'
    render()
  }

  async function handleCancel() {
    if (state.destroyed || state.phase !== 'downloading' || state.cancelling) return
    state.cancelling = true
    render()
    if (typeof invoke !== 'function') return
    try {
      await invoke('updates_cancel')
    } catch {
      // Se o cancelamento falhar, o fluxo de instalação decide o desfecho.
      if (!state.destroyed && state.phase === 'downloading') {
        state.cancelling = false
        render()
      }
    }
  }

  function dismiss() {
    if (state.phase === 'downloading' || state.phase === 'installing') return
    if (state.dismissed) return
    state.dismissed = true
    state.visible = false
    hide()
    state.release = null
    state.phase = 'idle'
    state.progress = null
    state.error = null
    if (onDismiss) onDismiss()
  }

  function handleProgressEvent(event) {
    const progress = normalizeProgress(event?.payload)
    if (!progress) return
    if (state.phase !== 'downloading') return
    state.progress = progress
    render()
  }

  async function start() {
    if (state.destroyed || state.started) return null
    state.started = true
    const unlisten = listenTauriEvent(win, UPDATE_PROGRESS_EVENT, handleProgressEvent)
    if (typeof unlisten === 'function') unlistenProgress = unlisten
    if (!autoCheck) return null
    return check()
  }

  function destroy() {
    if (state.destroyed) return
    state.destroyed = true
    if (typeof unlistenProgress === 'function') {
      try {
        unlistenProgress()
      } catch {
        // best-effort
      }
      unlistenProgress = null
    }
    hide()
    root = null
    pageGroup = null
    primaryGroup = null
    cancelGroup = null
    dismissGroup = null
    state.release = null
  }

  return {
    getElement: () => root,
    mount,
    start,
    check,
    show,
    dismiss,
    hide,
    destroy,
    isVisible: () => Boolean(state.visible && root),
    isDismissed: () => state.dismissed,
    getState: () => state,
    canInstallNow
  }
}
