// Modal — diálogo base do frontend do Kolnd Hub (Task 11).
//
// Mesmo contrato visual/comportamental do Modal/useFocusTrap do `kolnd-hub/`:
//   - Backdrop --bg-sunken translúcido + painel `surface-modal` (tema da Task 08).
//   - Painel `role="dialog"` + `aria-modal="true"`, com título (`aria-labelledby`)
//     e descrição (`aria-describedby`) vinculados; sem título, exige `ariaLabel`.
//   - Focus trap: Tab/Shift+Tab ciclam dentro do painel enquanto aberto.
//   - Foco inicial: elemento com `[data-autofocus]` se houver; senão a ação
//     primária (modal comum) ou Cancelar (modal destrutivo), configurável por
//     `initialFocus: 'primary' | 'cancel' | 'first'`.
//   - Esc fecha (quando `closeOnEsc` e `!disableClose`), clique no backdrop
//     fecha (quando `!disableClose`) e o botão X fecha; ao fechar o foco volta
//     ao elemento que abriu o modal (se ainda existir).
//   - `disableClose: true` desliga Esc, backdrop clicável e X (fluxos
//     destrutivos/críticos); `closeOnEsc: false` desliga só Esc/X.
//   - O foco preso ignora Tab enquanto um popover ActionHelp estiver aberto
//     dentro do modal (o ActionHelp tem trap próprio, acima do modal).
//
// Uso:
//   const modal = createModal({
//     title: 'Excluir jogo',
//     description: 'Essa ação não pode ser desfeita.',
//     destructive: true,
//     content: 'Remover "Jogo X" da biblioteca?',
//     actions: [
//       { key: 'cancel', label: 'Cancelar', variant: 'secondary', cancel: true },
//       { key: 'confirm', label: 'Excluir', variant: 'danger', closeOnClick: true, onClick: () => excluir() }
//     ],
//     onClose: ({ reason }) => {}
//   })
//   modal.open()
//
// Ações são formadas pelo Button da Task 09 (`createButton`), então
// `button.css` deve ser carregado antes de `modal.css`.
//
// Sem dependências e sem DOM no topo (testável no Node). DOM montado só com
// createElement/textContent (sem innerHTML).

import { createButton } from './button.mjs'

const SVG_NS = 'http://www.w3.org/2000/svg'

export const MODAL_CLASS = 'kolnd-modal'
export const MODAL_BACKDROP_CLASS = 'kolnd-modal__backdrop'
export const MODAL_PANEL_CLASS = 'kolnd-modal__panel'
export const MODAL_DEFAULT_CLOSE_LABEL = 'Fechar'
export const MODAL_INITIAL_FOCUS_OPTIONS = Object.freeze(['primary', 'cancel', 'first'])

/** Seletor de elementos focáveis usado no focus trap. */
export const MODAL_FOCUSABLE_SELECTOR = [
  'button:not([disabled])',
  'a[href]',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  'summary',
  '[tabindex]:not([tabindex="-1"])'
].join(', ')

const CLOSE_ICON_ATTRIBUTES = Object.freeze({
  class: 'kolnd-modal__close-icon',
  viewBox: '0 0 16 16',
  width: '12',
  height: '12',
  fill: 'none',
  'aria-hidden': 'true',
  focusable: 'false'
})

let modalSequence = 0

/**
 * @param {string} [prefix]
 * @returns {string}
 */
export function nextModalId(prefix = 'kolnd-modal') {
  modalSequence += 1
  return `${prefix}-${modalSequence}`
}

/**
 * @param {unknown} value
 * @returns {string}
 */
function trimText(value) {
  return typeof value === 'string' ? value.trim() : ''
}

/**
 * @param {unknown} closeLabel
 * @returns {string}
 */
export function resolveModalCloseLabel(closeLabel) {
  return trimText(closeLabel) || MODAL_DEFAULT_CLOSE_LABEL
}

/**
 * Preferência de foco inicial: `[data-autofocus]` sempre vence no DOM; sem ele,
 * um modal destrutivo foca Cancelar e um comum foca a ação primária, salvo
 * escolha explícita entre primary/cancel/first.
 *
 * @param {{ destructive?: unknown, initialFocus?: unknown }} [options]
 * @returns {'primary' | 'cancel' | 'first'}
 */
export function resolveFocusPreference(options = {}) {
  const { destructive, initialFocus } = options
  if (MODAL_INITIAL_FOCUS_OPTIONS.includes(initialFocus)) return initialFocus
  return destructive ? 'cancel' : 'primary'
}

/**
 * Calcula o alvo do Tab/Shift+Tab dentro do painel:
 *   - count <= 0 → previne e devolve index -1 (focar o painel);
 *   - foco fora do painel (index < 0) → previne e entra pela ponta certa;
 *   - primeira/última posição → previne e dá a volta;
 *   - posição interna → não previne (Tab nativo segue para o próximo item).
 *
 * @param {{ count?: unknown, currentIndex?: unknown, shiftKey?: unknown }} [options]
 * @returns {{ preventDefault: boolean, index: number | null }}
 */
export function resolveTabTrap(options = {}) {
  const { count, currentIndex, shiftKey } = options
  const total = Number.isInteger(count) ? count : 0
  const current = Number.isInteger(currentIndex) ? currentIndex : -1
  const backward = Boolean(shiftKey)
  if (total <= 0) return { preventDefault: true, index: -1 }
  if (current < 0 || current >= total) {
    return { preventDefault: true, index: backward ? total - 1 : 0 }
  }
  if (backward && current === 0) return { preventDefault: true, index: total - 1 }
  if (!backward && current === total - 1) return { preventDefault: true, index: 0 }
  return { preventDefault: false, index: null }
}

/**
 * @param {{ disableClose?: unknown, closeOnEsc?: unknown }} [options]
 * @returns {boolean}
 */
export function shouldCloseOnEscape(options = {}) {
  return !options.disableClose && options.closeOnEsc !== false
}

/**
 * @param {{ disableClose?: unknown }} [options]
 * @returns {boolean}
 */
export function shouldCloseOnBackdrop(options = {}) {
  return !options.disableClose
}

/**
 * @param {{ className?: unknown }} [options]
 * @returns {string}
 */
export function modalClassNames(options = {}) {
  const { className } = options
  const extra = typeof className === 'string' ? className.trim() : ''
  return [MODAL_PANEL_CLASS, 'surface-modal', extra].filter(Boolean).join(' ')
}

/**
 * Ação marcada como Cancelar (vira foco padrão de modais destrutivos).
 *
 * @param {unknown} action
 * @returns {boolean}
 */
export function isCancelAction(action) {
  if (!action || typeof action !== 'object') return false
  const a = /** @type {Record<string, unknown>} */ (action)
  return a.cancel === true || a.key === 'cancel' || a.role === 'cancel'
}

/**
 * Ação marcada como primária (foco padrão de modais comuns).
 *
 * @param {unknown} action
 * @returns {boolean}
 */
export function isPrimaryAction(action) {
  if (!action || typeof action !== 'object') return false
  const a = /** @type {Record<string, unknown>} */ (action)
  return a.primary === true || a.key === 'primary' || a.role === 'primary'
}

/**
 * Filtra e normaliza a lista de ações (precisa de `label` com conteúdo).
 *
 * @param {unknown} actions
 * @returns {Array<Record<string, any>>}
 */
export function normalizeModalActions(actions) {
  if (!Array.isArray(actions)) return []
  const normalized = []
  for (const raw of actions) {
    if (!raw || typeof raw !== 'object') continue
    const action = /** @type {Record<string, any>} */ (raw)
    const label = trimText(action.label)
    if (!label) continue
    normalized.push({ ...action, label })
  }
  return normalized
}

/**
 * Elementos focáveis, na ordem do DOM, dentro de `root`.
 *
 * @param {ParentNode | null | undefined} root
 * @returns {HTMLElement[]}
 */
export function getFocusableElements(root) {
  if (!root || typeof root.querySelectorAll !== 'function') return []
  return Array.from(root.querySelectorAll(MODAL_FOCUSABLE_SELECTOR)).filter((element) => {
    if (!element || element.disabled === true) return false
    if (typeof element.getAttribute === 'function') {
      if (element.getAttribute('hidden') !== null) return false
      if (element.getAttribute('aria-hidden') === 'true') return false
      const tabindex = element.getAttribute('tabindex')
      if (tabindex !== null && Number(tabindex) < 0) return false
    }
    return true
  })
}

/**
 * @param {Element | null | undefined} element
 */
function focusElement(element) {
  if (!element || typeof element.focus !== 'function') return
  try {
    element.focus()
  } catch {
    // Elemento pode ter saído do DOM; foco não deve derrubar a UI.
  }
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
 * @param {Document} doc
 * @param {Element} container
 * @param {unknown} content
 */
function appendModalContent(doc, container, content) {
  if (content === null || content === undefined) return
  if (typeof content === 'string') {
    if (!content.trim()) return
    const paragraph = doc.createElement('p')
    paragraph.className = 'kolnd-modal__text'
    paragraph.textContent = content
    container.append(paragraph)
    return
  }
  if (Array.isArray(content)) {
    for (const item of content) appendModalContent(doc, container, item)
    return
  }
  if (typeof content === 'object' && typeof content.nodeType === 'number') {
    container.append(content)
  }
}

/**
 * Cria um diálogo modal. Chame `open()` para montar e `close()` para fechar.
 *
 * @param {{
 *   doc?: Document,
 *   win?: Window,
 *   id?: string,
 *   title?: unknown,
 *   description?: unknown,
 *   ariaLabel?: unknown,
 *   closeLabel?: unknown,
 *   content?: unknown,
 *   actions?: unknown,
 *   destructive?: boolean,
 *   initialFocus?: unknown,
 *   disableClose?: boolean,
 *   closeOnEsc?: boolean,
 *   className?: string,
 *   onOpen?: ((info: { modal: unknown }) => void) | null,
 *   onClose?: ((info: { reason: string }) => void) | null
 * }} [options]
 */
export function createModal(options = {}) {
  const doc = options.doc ?? globalThis.document
  if (!doc) throw new TypeError('createModal precisa de um document')

  const titleText = trimText(options.title)
  const descriptionText = trimText(options.description)
  const ariaLabel = trimText(options.ariaLabel)
  if (!titleText && !ariaLabel) {
    throw new TypeError('Modal precisa de title ou ariaLabel (nome acessível)')
  }

  const disableClose = Boolean(options.disableClose)
  const closeOnEsc = options.closeOnEsc !== false
  const destructive = Boolean(options.destructive)
  const closeLabel = resolveModalCloseLabel(options.closeLabel)
  const id = typeof options.id === 'string' && options.id.trim() ? options.id.trim() : nextModalId()
  const titleId = `${id}-title`
  const descriptionId = `${id}-description`
  const onOpenCallback = typeof options.onOpen === 'function' ? options.onOpen : null
  const onCloseCallback = typeof options.onClose === 'function' ? options.onClose : null

  const root = doc.createElement('div')
  root.className = MODAL_CLASS

  let backdrop = null
  if (shouldCloseOnBackdrop({ disableClose })) {
    backdrop = doc.createElement('button')
    backdrop.type = 'button'
    backdrop.className = `${MODAL_BACKDROP_CLASS} ${MODAL_BACKDROP_CLASS}--button`
    backdrop.tabIndex = -1
    backdrop.setAttribute('aria-label', closeLabel)
    backdrop.addEventListener('click', () => {
      if (shouldCloseOnBackdrop({ disableClose })) closeModal('backdrop')
    })
  } else {
    backdrop = doc.createElement('div')
    backdrop.className = `${MODAL_BACKDROP_CLASS} ${MODAL_BACKDROP_CLASS}--static`
    backdrop.setAttribute('aria-hidden', 'true')
  }

  const panel = doc.createElement('div')
  panel.className = modalClassNames({ className: options.className })
  panel.setAttribute('role', 'dialog')
  panel.setAttribute('aria-modal', 'true')
  panel.setAttribute('tabindex', '-1')
  if (titleText) panel.setAttribute('aria-labelledby', titleId)
  else panel.setAttribute('aria-label', ariaLabel)
  if (descriptionText) panel.setAttribute('aria-describedby', descriptionId)

  if (titleText || descriptionText) {
    const header = doc.createElement('header')
    header.className = 'kolnd-modal__header'
    if (titleText) {
      const heading = doc.createElement('h2')
      heading.id = titleId
      heading.className = 'kolnd-modal__title'
      heading.textContent = titleText
      header.append(heading)
    }
    if (descriptionText) {
      const description = doc.createElement('p')
      description.id = descriptionId
      description.className = 'kolnd-modal__description'
      description.textContent = descriptionText
      header.append(description)
    }
    panel.append(header)
  }

  let closeButton = null
  if (!disableClose && closeOnEsc) {
    closeButton = doc.createElement('button')
    closeButton.type = 'button'
    closeButton.className = 'kolnd-modal__close'
    closeButton.setAttribute('aria-label', closeLabel)
    closeButton.append(createCloseIcon(doc))
    closeButton.addEventListener('click', () => closeModal('close-button'))
    panel.append(closeButton)
  }

  const body = doc.createElement('div')
  body.className = 'kolnd-modal__body'
  appendModalContent(doc, body, options.content)
  panel.append(body)

  const actionButtons = new Map()
  let cancelButton = null
  let primaryButton = null
  let lastNonCancelButton = null

  const actionList = normalizeModalActions(options.actions)
  if (actionList.length > 0) {
    const footer = doc.createElement('footer')
    footer.className = 'kolnd-modal__footer'

    for (let index = 0; index < actionList.length; index += 1) {
      const action = actionList[index]
      const actionKey =
        typeof action.key === 'string' && action.key.trim() ? action.key.trim() : `action-${index}`
      const shouldCloseOnClick =
        action.closeOnClick !== undefined ? Boolean(action.closeOnClick) : isCancelAction(action)

      const group = createButton({
        doc,
        label: action.label,
        variant: action.variant,
        size: action.size,
        disabled: Boolean(action.disabled),
        helpId: action.helpId,
        helpTitle: action.helpTitle,
        onClick: (event) => {
          let result
          if (typeof action.onClick === 'function') {
            result = action.onClick({
              event,
              action,
              close: (reason) => closeModal(reason ?? actionKey)
            })
          }
          if (shouldCloseOnClick && result !== false) closeModal(actionKey)
        }
      })
      const button = group.button
      if (action.autofocus === true || action.dataAutofocus === true) {
        button.setAttribute('data-autofocus', 'true')
      }
      actionButtons.set(actionKey, { action, button })
      if (isCancelAction(action) && !cancelButton) cancelButton = button
      if (isPrimaryAction(action) && !primaryButton) primaryButton = button
      if (!isCancelAction(action)) lastNonCancelButton = button
      footer.append(group)
    }
    panel.append(footer)
  }

  // Sem ação marcada como primária, a última ação não-Cancelar faz esse papel
  // (convenção do rodapé: ação principal à direita).
  if (!primaryButton) primaryButton = lastNonCancelButton

  root.append(backdrop, panel)

  let openFlag = false
  let destroyed = false
  let previouslyFocused = null

  function isActionHelpActive() {
    const active = doc.activeElement
    if (!active) return false
    if (typeof panel.contains === 'function' && panel.contains(active)) {
      // Popover ActionHelp fica dentro do body, não do painel; este ramo só
      // protege contra um popover aninhado hipotético.
      if (typeof active.closest === 'function' && active.closest('.kolnd-action-help')) return true
    }
    const popover =
      typeof doc.querySelector === 'function' ? doc.querySelector('.kolnd-action-help') : null
    if (!popover || typeof popover.contains !== 'function') return false
    return popover.contains(active)
  }

  function chooseInitialFocus() {
    if (typeof panel.querySelector === 'function') {
      const explicit = panel.querySelector('[data-autofocus]')
      if (explicit && explicit.disabled !== true && typeof explicit.focus === 'function') {
        return explicit
      }
    }
    const preference = resolveFocusPreference({
      destructive,
      initialFocus: options.initialFocus
    })
    const usable = (button) => Boolean(button) && button.disabled !== true
    let preferred = null
    if (preference === 'cancel') {
      preferred = usable(cancelButton) ? cancelButton : usable(primaryButton) ? primaryButton : null
    } else if (preference === 'primary') {
      preferred = usable(primaryButton) ? primaryButton : usable(cancelButton) ? cancelButton : null
    }
    if (preferred) return preferred
    const focusables = getFocusableElements(panel)
    return focusables[0] ?? panel
  }

  /**
   * @param {KeyboardEvent} event
   */
  function handleTabKey(event) {
    if (!openFlag || event.key !== 'Tab') return
    if (isActionHelpActive()) return
    const items = getFocusableElements(panel)
    const active = doc.activeElement
    const currentIndex = items.indexOf(active)
    const decision = resolveTabTrap({
      count: items.length,
      currentIndex,
      shiftKey: event.shiftKey
    })
    if (!decision.preventDefault) return
    if (typeof event.preventDefault === 'function') event.preventDefault()
    if (typeof event.stopPropagation === 'function') event.stopPropagation()
    if (decision.index === -1) focusElement(panel)
    else focusElement(items[decision.index])
  }

  /**
   * @param {KeyboardEvent} event
   */
  function handleEscapeKey(event) {
    if (!openFlag) return
    if (event.key !== 'Escape' && event.key !== 'Esc') return
    if (!shouldCloseOnEscape({ disableClose, closeOnEsc })) return
    if (typeof event.preventDefault === 'function') event.preventDefault()
    if (typeof event.stopPropagation === 'function') event.stopPropagation()
    closeModal('escape')
  }

  function attachListeners() {
    doc.addEventListener('keydown', handleTabKey, true)
    doc.addEventListener('keydown', handleEscapeKey)
  }

  function detachListeners() {
    doc.removeEventListener('keydown', handleTabKey, true)
    doc.removeEventListener('keydown', handleEscapeKey)
  }

  function restoreFocus(target) {
    if (!target || typeof target.focus !== 'function') return
    if (target.isConnected === false) return
    if (target.disabled === true) return
    focusElement(target)
  }

  function open() {
    if (destroyed) return false
    if (openFlag) return false
    const active = doc.activeElement
    previouslyFocused = active && active !== doc.body ? active : null
    const parent = doc.body ?? doc.documentElement
    if (parent && typeof parent.append === 'function') parent.append(root)
    openFlag = true
    root.dataset.state = 'open'
    attachListeners()
    focusElement(chooseInitialFocus())
    if (onOpenCallback) onOpenCallback({ modal: api })
    return true
  }

  /**
   * @param {string} [reason]
   * @param {{ restoreFocus?: boolean }} [closeOptions]
   * @returns {boolean}
   */
  function close(reason = 'programmatic', closeOptions = {}) {
    return closeModal(reason, closeOptions)
  }

  function closeModal(reason, closeOptions = {}) {
    if (!openFlag) return false
    openFlag = false
    detachListeners()
    const previous = previouslyFocused
    previouslyFocused = null
    const parent = root.parentNode
    if (parent && typeof parent.removeChild === 'function') parent.removeChild(root)
    else if (typeof root.remove === 'function') root.remove()
    if (closeOptions.restoreFocus !== false) restoreFocus(previous)
    if (onCloseCallback) onCloseCallback({ reason })
    return true
  }

  function destroy() {
    if (destroyed) return
    if (openFlag) closeModal('destroy', { restoreFocus: false })
    detachListeners()
    destroyed = true
  }

  const api = {
    open,
    close,
    destroy,
    isOpen: () => openFlag,
    getElement: () => root,
    getPanel: () => panel,
    getBackdrop: () => backdrop,
    getAction: (key) => {
      const entry = actionButtons.get(typeof key === 'string' ? key.trim() : key)
      return entry ? entry.button : null
    }
  }

  return api
}
