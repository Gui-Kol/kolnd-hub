// Toast — notificação efêmera do frontend do Kolnd Hub (Task 11).
//
// Tons: info (padrão, acento âmbar) | success (verde) | error (vermelho).
// Semântica por tom (mesmo contrato do Toast do `kolnd-hub/`):
//   - success/info → role="status" + aria-live="polite"
//   - error        → role="alert" + aria-live="assertive"
// Em todos os casos `aria-atomic="true"` para o leitor de tela anunciar a
// mensagem inteira. O padrão de feedback do Hub é 2 s (`DEFAULT_TOAST_DURATION`);
// `duration: 0` desliga o auto-dismiss (o toast fica até o botão fechar ou
// `close()` programático).
//
// O temporizador pausa enquanto o ponteiro ou o foco estão sobre o toast
// (diretriz WAI-ARIA de toasts) e retoma com o tempo restante.
//
// O componente monta o elemento e o insere em `container` (padrão: `doc.body`).
// Para empilhar vários toasts no canto inferior direito, use `createToastRegion`
// e passe o elemento retornado como `container`.
//
// Sem dependências e sem DOM no topo (testável no Node). Conteúdo só com
// createElement/textContent (sem innerHTML).

const SVG_NS = 'http://www.w3.org/2000/svg'

export const TOAST_KINDS = Object.freeze(['info', 'success', 'error'])
export const DEFAULT_TOAST_KIND = 'info'
export const DEFAULT_TOAST_DURATION = 2000
export const DEFAULT_TOAST_CLOSE_LABEL = 'Fechar aviso'
export const TOAST_CLASS = 'kolnd-toast'
export const TOAST_REGION_CLASS = 'kolnd-toast-region'

const ICON_ATTRIBUTES = Object.freeze({
  class: 'kolnd-toast__icon-svg',
  viewBox: '0 0 16 16',
  width: '16',
  height: '16',
  fill: 'none',
  'aria-hidden': 'true',
  focusable: 'false'
})

const CLOSE_ICON_ATTRIBUTES = Object.freeze({
  class: 'kolnd-toast__close-icon',
  viewBox: '0 0 16 16',
  width: '12',
  height: '12',
  fill: 'none',
  'aria-hidden': 'true',
  focusable: 'false'
})

/**
 * @param {unknown} kind
 * @returns {boolean}
 */
export function isValidToastKind(kind) {
  return typeof kind === 'string' && TOAST_KINDS.includes(kind)
}

/**
 * Tom inválido cai no padrão seguro `info`.
 *
 * @param {unknown} kind
 * @returns {'info' | 'success' | 'error'}
 */
export function resolveToastKind(kind) {
  return isValidToastKind(kind) ? kind : DEFAULT_TOAST_KIND
}

/**
 * Papel ARIA e modo de anúncio por tom.
 *
 * @param {unknown} kind
 * @returns {{ role: 'status' | 'alert', ariaLive: 'polite' | 'assertive' }}
 */
export function toastSemantics(kind) {
  return resolveToastKind(kind) === 'error'
    ? { role: 'alert', ariaLive: 'assertive' }
    : { role: 'status', ariaLive: 'polite' }
}

/**
 * Duração do auto-dismiss em ms. Ausente/inválido → 2000; <= 0 → 0 (desliga).
 *
 * @param {unknown} duration
 * @returns {number}
 */
export function resolveToastDuration(duration) {
  if (duration === undefined || duration === null) return DEFAULT_TOAST_DURATION
  const value = Number(duration)
  if (!Number.isFinite(value)) return DEFAULT_TOAST_DURATION
  if (value <= 0) return 0
  return Math.floor(value)
}

/**
 * @param {unknown} duration
 * @returns {boolean}
 */
export function shouldAutoDismiss(duration) {
  return resolveToastDuration(duration) > 0
}

/**
 * @param {unknown} message
 * @returns {string}
 */
export function normalizeToastMessage(message) {
  if (message === null || message === undefined) return ''
  return (typeof message === 'string' ? message : String(message)).trim()
}

/**
 * @param {unknown} closeLabel
 * @returns {string}
 */
export function resolveToastCloseLabel(closeLabel) {
  return typeof closeLabel === 'string' && closeLabel.trim()
    ? closeLabel.trim()
    : DEFAULT_TOAST_CLOSE_LABEL
}

/**
 * @param {{ kind?: unknown, className?: unknown }} [options]
 * @returns {string}
 */
export function toastClassNames(options = {}) {
  const { kind, className } = options
  const extra = typeof className === 'string' ? className.trim() : ''
  return [TOAST_CLASS, `${TOAST_CLASS}--${resolveToastKind(kind)}`, 'surface-toast', extra]
    .filter(Boolean)
    .join(' ')
}

/**
 * Tempo restante (ms) desde um deadline, nunca negativo — usado ao pausar o
 * temporizador no hover/foco.
 *
 * @param {number} deadline
 * @param {number} now
 * @returns {number}
 */
export function computeRemainingMs(deadline, now) {
  const d = Number(deadline)
  const n = Number(now)
  if (!Number.isFinite(d) || !Number.isFinite(n)) return 0
  return Math.max(0, Math.round(d - n))
}

/**
 * @param {Document} doc
 * @param {string} kind
 * @returns {SVGSVGElement}
 */
function createKindIcon(doc, kind) {
  const svg = doc.createElementNS(SVG_NS, 'svg')
  for (const [name, value] of Object.entries(ICON_ATTRIBUTES)) {
    svg.setAttribute(name, value)
  }
  if (kind === 'success') {
    const path = doc.createElementNS(SVG_NS, 'path')
    path.setAttribute('d', 'M3 8.5l3.2 3.2L13 4.8')
    path.setAttribute('stroke', 'currentColor')
    path.setAttribute('stroke-width', '1.6')
    path.setAttribute('stroke-linecap', 'round')
    path.setAttribute('stroke-linejoin', 'round')
    svg.append(path)
  } else if (kind === 'error') {
    const path = doc.createElementNS(SVG_NS, 'path')
    path.setAttribute('d', 'M8 1.8l6.4 11.4H1.6L8 1.8z')
    path.setAttribute('stroke', 'currentColor')
    path.setAttribute('stroke-width', '1.5')
    path.setAttribute('stroke-linejoin', 'round')
    const stem = doc.createElementNS(SVG_NS, 'path')
    stem.setAttribute('d', 'M8 6.2v3.4')
    stem.setAttribute('stroke', 'currentColor')
    stem.setAttribute('stroke-width', '1.5')
    stem.setAttribute('stroke-linecap', 'round')
    const dot = doc.createElementNS(SVG_NS, 'circle')
    dot.setAttribute('cx', '8')
    dot.setAttribute('cy', '11.6')
    dot.setAttribute('r', '0.8')
    dot.setAttribute('fill', 'currentColor')
    svg.append(path, stem, dot)
  } else {
    const circle = doc.createElementNS(SVG_NS, 'circle')
    circle.setAttribute('cx', '8')
    circle.setAttribute('cy', '8')
    circle.setAttribute('r', '6.2')
    circle.setAttribute('stroke', 'currentColor')
    circle.setAttribute('stroke-width', '1.5')
    const stem = doc.createElementNS(SVG_NS, 'path')
    stem.setAttribute('d', 'M8 7.2v3.6')
    stem.setAttribute('stroke', 'currentColor')
    stem.setAttribute('stroke-width', '1.5')
    stem.setAttribute('stroke-linecap', 'round')
    const dot = doc.createElementNS(SVG_NS, 'circle')
    dot.setAttribute('cx', '8')
    dot.setAttribute('cy', '4.9')
    dot.setAttribute('r', '0.8')
    dot.setAttribute('fill', 'currentColor')
    svg.append(circle, stem, dot)
  }
  return svg
}

/**
 * @param {Document} doc
 * @returns {SVGSVGElement}
 */
function createCloseIcon(doc) {
  const svg = doc.createElementNS(SVG_NS, 'svg')
  for (const [name, value] of Object.entries(CLOSE_ICON_ATTRIBUTES)) {
    svg.setAttribute(name, value)
  }
  const path = doc.createElementNS(SVG_NS, 'path')
  path.setAttribute('d', 'M3.5 3.5l9 9M12.5 3.5l-9 9')
  path.setAttribute('stroke', 'currentColor')
  path.setAttribute('stroke-width', '1.5')
  path.setAttribute('stroke-linecap', 'round')
  svg.append(path)
  return svg
}

/**
 * Cria a região fixa onde os toasts se empilham (canto inferior direito).
 *
 * @param {{ doc?: Document, container?: Element | null, className?: string }} [options]
 * @returns {HTMLDivElement}
 */
export function createToastRegion(options = {}) {
  const doc = options.doc ?? globalThis.document
  if (!doc) throw new TypeError('createToastRegion precisa de um document')
  const region = doc.createElement('div')
  const extra = typeof options.className === 'string' ? options.className.trim() : ''
  region.className = [TOAST_REGION_CLASS, extra].filter(Boolean).join(' ')
  region.dataset.kolndToastRegion = 'true'
  const parent = options.container ?? doc.body ?? doc.documentElement
  if (parent && typeof parent.append === 'function') parent.append(region)
  return region
}

/**
 * Cria e exibe um Toast. Retorna o controlador para fechar/destruir.
 *
 * @param {{
 *   doc?: Document,
 *   win?: Window,
 *   kind?: unknown,
 *   message?: unknown,
 *   title?: unknown,
 *   duration?: unknown,
 *   closeLabel?: string,
 *   className?: string,
 *   id?: string,
 *   container?: Element | null,
 *   onClose?: ((info: { id: string | null, kind: string, reason: string }) => void) | null
 * }} [options]
 */
export function createToast(options = {}) {
  const doc = options.doc ?? globalThis.document
  if (!doc) throw new TypeError('createToast precisa de um document')
  const win = options.win ?? doc.defaultView ?? globalThis.window ?? null

  const kind = resolveToastKind(options.kind)
  const message = normalizeToastMessage(options.message)
  if (!message) throw new TypeError('Toast precisa de message')
  const title = normalizeToastMessage(options.title)
  const duration = resolveToastDuration(options.duration)
  const closeLabel = resolveToastCloseLabel(options.closeLabel)
  const id = typeof options.id === 'string' && options.id.trim() ? options.id.trim() : null
  const semantics = toastSemantics(kind)
  const onCloseCallback = typeof options.onClose === 'function' ? options.onClose : null

  const toast = doc.createElement('div')
  toast.className = toastClassNames({ kind, className: options.className })
  toast.setAttribute('role', semantics.role)
  toast.setAttribute('aria-live', semantics.ariaLive)
  toast.setAttribute('aria-atomic', 'true')
  toast.dataset.kind = kind
  if (id) toast.id = id

  const icon = doc.createElement('span')
  icon.className = 'kolnd-toast__icon'
  icon.append(createKindIcon(doc, kind))

  const content = doc.createElement('div')
  content.className = 'kolnd-toast__content'
  if (title) {
    const titleEl = doc.createElement('p')
    titleEl.className = 'kolnd-toast__title'
    titleEl.textContent = title
    content.append(titleEl)
  }
  const messageEl = doc.createElement('p')
  messageEl.className = 'kolnd-toast__message'
  messageEl.textContent = message
  content.append(messageEl)

  const closeButton = doc.createElement('button')
  closeButton.type = 'button'
  closeButton.className = 'kolnd-toast__close'
  closeButton.setAttribute('aria-label', closeLabel)
  closeButton.append(createCloseIcon(doc))

  toast.append(icon, content, closeButton)

  const setTimeoutFn =
    win && typeof win.setTimeout === 'function' ? win.setTimeout.bind(win) : globalThis.setTimeout
  const clearTimeoutFn =
    win && typeof win.clearTimeout === 'function'
      ? win.clearTimeout.bind(win)
      : globalThis.clearTimeout
  const now = () =>
    win && win.Date && typeof win.Date.now === 'function' ? win.Date.now() : Date.now()

  let closed = false
  let timerId = null
  let deadline = 0
  let remaining = duration
  let hovered = false
  let focused = false

  function clearTimer() {
    if (timerId !== null) {
      clearTimeoutFn(timerId)
      timerId = null
    }
  }

  function scheduleTimer() {
    if (closed || timerId !== null || remaining <= 0) return
    deadline = now() + remaining
    timerId = setTimeoutFn(() => {
      timerId = null
      remaining = 0
      close('timeout')
    }, remaining)
  }

  function pause() {
    if (closed || timerId === null) return
    clearTimer()
    remaining = computeRemainingMs(deadline, now())
  }

  function resume() {
    if (closed || timerId !== null || remaining <= 0) return
    scheduleTimer()
  }

  function updatePaused() {
    if (hovered || focused) pause()
    else resume()
  }

  function handleMouseEnter() {
    hovered = true
    updatePaused()
  }

  function handleMouseLeave() {
    hovered = false
    updatePaused()
  }

  function handleFocusIn() {
    focused = true
    updatePaused()
  }

  function handleFocusOut() {
    focused = false
    updatePaused()
  }

  /**
   * Fecha e remove o toast. Idempotente.
   *
   * @param {string} [reason]
   * @returns {boolean}
   */
  function close(reason = 'dismiss') {
    if (closed) return false
    closed = true
    clearTimer()
    toast.removeEventListener('mouseenter', handleMouseEnter)
    toast.removeEventListener('mouseleave', handleMouseLeave)
    toast.removeEventListener('focusin', handleFocusIn)
    toast.removeEventListener('focusout', handleFocusOut)
    closeButton.removeEventListener('click', handleCloseClick)
    const parent = toast.parentNode
    if (parent && typeof parent.removeChild === 'function') parent.removeChild(toast)
    else if (typeof toast.remove === 'function') toast.remove()
    if (onCloseCallback) onCloseCallback({ id, kind, reason })
    return true
  }

  function handleCloseClick(event) {
    if (event && typeof event.preventDefault === 'function') event.preventDefault()
    close('button')
  }

  toast.addEventListener('mouseenter', handleMouseEnter)
  toast.addEventListener('mouseleave', handleMouseLeave)
  toast.addEventListener('focusin', handleFocusIn)
  toast.addEventListener('focusout', handleFocusOut)
  closeButton.addEventListener('click', handleCloseClick)

  const parent = options.container ?? doc.body ?? doc.documentElement
  if (parent && typeof parent.append === 'function') parent.append(toast)
  scheduleTimer()

  return {
    getElement: () => toast,
    close,
    pause,
    resume,
    isOpen: () => !closed,
    destroy: () => close('destroy')
  }
}
