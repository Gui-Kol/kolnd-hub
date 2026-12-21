// ActionHelp — popover de ajuda contextual do frontend do Kolnd Hub (Task 10).
//
// Consome o evento `kolnd:action-help` emitido pelo gatilho "?" do Button
// (Task 09): escuta no document, chama `preventDefault()` (para o Button não
// acionar o fallback `onHelpRequest`) e abre um popover ancorado no gatilho com
// o conteúdo de `actionHelpContent` (Task 10) pelo id da ação. Sem entrada no
// catálogo, mostra um fallback em pt-BR com o título enviado pelo botão.
//
// Acessibilidade (contrato):
//   - Clique/Enter/Espaço no "?" abrem (o "?" é um <button> nativo); acionar o
//     mesmo "?" de novo fecha (toggle).
//   - Escape e clique fora do popover fecham.
//   - Ao fechar, o foco volta para o gatilho de origem (se ainda existir).
//   - O foco inicial vai para o primeiro elemento interativo do popover
//     (o botão "Fechar ajuda" do cabeçalho).
//   - Tab/Shift+Tab percorrem os controles com foco preso ao popover; setas
//     ↑/↓ e Home/End alternam entre eles quando há mais de um.
//   - `aria-expanded` é atualizado via `setHelpExpanded` e `aria-controls` é
//     ligado ao id do popover enquanto ele está aberto.
//   - O popover é `role="dialog"` com título (`aria-labelledby`) e resumo
//     (`aria-describedby`) vinculados.
//
// O módulo não usa dependências, não acessa DOM no topo (importável no Node
// para os testes de lógica pura) e monta o conteúdo só com APIs de DOM
// (textContent/createElement, sem innerHTML — CSP estrita continua viável).

import { ACTION_HELP_EVENT, setHelpExpanded } from './button.mjs'
import {
  ACTION_HELP_CATEGORY_LABELS,
  actionHelpContent,
  resolveActionHelpContent
} from '../content/actionHelpContent.mjs'

export const ACTION_HELP_POPOVER_ID = 'kolnd-action-help-popover'
export const ACTION_HELP_CLASS = 'kolnd-action-help'
export const ACTION_HELP_GAP = 8
export const ACTION_HELP_VIEWPORT_MARGIN = 8

/** Seletor de elementos focáveis usado no trap e na navegação por setas. */
export const ACTION_HELP_FOCUSABLE_SELECTOR = [
  'button:not([disabled])',
  'a[href]',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  'summary',
  '[tabindex]:not([tabindex="-1"])'
].join(', ')

const SVG_NS = 'http://www.w3.org/2000/svg'

const CLOSE_ICON_ATTRIBUTES = Object.freeze({
  class: 'kolnd-action-help__close-icon',
  viewBox: '0 0 16 16',
  width: '12',
  height: '12',
  fill: 'none',
  'aria-hidden': 'true',
  focusable: 'false'
})

const CLOSE_ICON_PATH = 'M3.5 3.5l9 9M12.5 3.5l-9 9'

/**
 * @param {unknown} actionId
 * @returns {string}
 */
export function normalizeActionHelpId(actionId) {
  return typeof actionId === 'string' ? actionId.trim() : ''
}

/**
 * @typedef {{
 *   actionId: string,
 *   title: string,
 *   trigger: Element | null
 * }} ActionHelpRequest
 */

/**
 * Normaliza o `detail` do evento `kolnd:action-help` (ou um pedido de `open`).
 * Sem `actionId` não há o que abrir; `title` é opcional (fallback do catálogo).
 *
 * @param {unknown} detail
 * @returns {ActionHelpRequest | null}
 */
export function normalizeActionHelpRequest(detail) {
  if (!detail || typeof detail !== 'object') return null
  const raw = /** @type {Record<string, unknown>} */ (detail)
  const actionId = normalizeActionHelpId(raw.actionId)
  if (!actionId) return null
  const title = typeof raw.title === 'string' ? raw.title.trim() : ''
  const trigger =
    raw.trigger && typeof raw.trigger === 'object' ? /** @type {Element} */ (raw.trigger) : null
  return { actionId, title, trigger }
}

/**
 * Mesmo gatilho de origem? Dois botões diferentes com o mesmo `helpId` são
 * origens distintas (trocar de âncora), por isso a identidade do gatilho manda
 * quando os dois lados a têm.
 *
 * @param {{ actionId?: unknown, trigger?: unknown } | null | undefined} current
 * @param {{ actionId?: unknown, trigger?: unknown } | null | undefined} next
 * @returns {boolean}
 */
export function isSameHelpSource(current, next) {
  if (!current || !next) return false
  if (current.trigger && next.trigger) return current.trigger === next.trigger
  return normalizeActionHelpId(current.actionId) === normalizeActionHelpId(next.actionId)
}

/**
 * Decide o que um pedido de ajuda faz com o popover atual:
 * - `noop`: pedido inválido;
 * - `close`: mesmo gatilho (toggle);
 * - `open`: abre ou troca a âncora/conteúdo.
 *
 * @param {{ actionId?: unknown, trigger?: unknown } | null | undefined} current
 * @param {{ actionId?: unknown, trigger?: unknown } | null | undefined} next
 * @returns {'noop' | 'open' | 'close'}
 */
export function resolveHelpTriggerAction(current, next) {
  if (!next || !normalizeActionHelpId(next.actionId)) return 'noop'
  if (current && isSameHelpSource(current, next)) return 'close'
  return 'open'
}

/**
 * Calcula a posição fixa do popover ancorado no gatilho (em px inteiros).
 * Tenta abrir abaixo; quando não cabe, abre acima (se houver mais espaço), e
 * sempre mantém o popover dentro da viewport com margem. Sem gatilho (ou sem
 * medidas), centraliza na viewport.
 *
 * @param {{
 *   triggerRect?: { top: number, bottom: number, left: number, width: number } | null,
 *   viewportWidth: number,
 *   viewportHeight: number,
 *   popoverWidth: number,
 *   popoverHeight: number,
 *   gap?: number,
 *   margin?: number
 * }} options
 * @returns {{ top: number, left: number, placement: 'top' | 'bottom' }}
 */
export function computePopoverPosition(options) {
  const {
    triggerRect = null,
    viewportWidth,
    viewportHeight,
    popoverWidth,
    popoverHeight,
    gap = ACTION_HELP_GAP,
    margin = ACTION_HELP_VIEWPORT_MARGIN
  } = options

  const viewportW = Math.max(0, Number(viewportWidth) || 0)
  const viewportH = Math.max(0, Number(viewportHeight) || 0)
  const popoverW = Math.max(0, Number(popoverWidth) || 0)
  const popoverH = Math.max(0, Number(popoverHeight) || 0)
  const clamp = (value, min, max) => Math.min(Math.max(value, min), Math.max(min, max))

  if (!triggerRect || typeof triggerRect !== 'object') {
    return {
      top: Math.round(clamp((viewportH - popoverH) / 2, margin, viewportH - popoverH - margin)),
      left: Math.round(clamp((viewportW - popoverW) / 2, margin, viewportW - popoverW - margin)),
      placement: 'bottom'
    }
  }

  const triggerTop = Number(triggerRect.top) || 0
  const triggerBottom = Number(triggerRect.bottom) || 0
  const triggerLeft = Number(triggerRect.left) || 0
  const triggerWidth = Number(triggerRect.width) || 0

  const spaceBelow = viewportH - triggerBottom - margin - gap
  const spaceAbove = triggerTop - margin - gap
  const placeAbove = spaceBelow < popoverH && spaceAbove > spaceBelow

  const rawTop = placeAbove ? triggerTop - gap - popoverH : triggerBottom + gap
  const rawLeft = triggerLeft + triggerWidth / 2 - popoverW / 2

  return {
    top: Math.round(clamp(rawTop, margin, viewportH - popoverH - margin)),
    left: Math.round(clamp(rawLeft, margin, viewportW - popoverW - margin)),
    placement: placeAbove ? 'top' : 'bottom'
  }
}

/**
 * Próximo índice em uma lista circular de `count` itens, partindo de
 * `currentIndex` com passo `step`. Índice fora da faixa/ausente entra pela
 * ponta correspondente ao sentido; `count <= 0` devolve -1.
 *
 * @param {number} currentIndex
 * @param {number} count
 * @param {number} [step]
 * @returns {number}
 */
export function cycleFocusIndex(currentIndex, count, step = 1) {
  if (!Number.isInteger(count) || count <= 0) return -1
  const delta = Number.isInteger(step) ? step : 1
  const current = Number.isInteger(currentIndex) ? currentIndex : -1
  let start = current
  if (current < 0 || current >= count) start = delta >= 0 ? -1 : 0
  return (((start + delta) % count) + count) % count
}

/**
 * @param {unknown} container
 * @param {unknown} node
 * @returns {boolean}
 */
function containsNode(container, node) {
  if (!container || !node) return false
  if (container === node) return true
  if (typeof container.contains === 'function') return container.contains(node)
  return false
}

/**
 * Clique/evento fora do popover e fora do gatilho de origem? Cliques dentro do
 * popover ou no próprio "?" não fecham por "clique fora" (o "?" alterna via
 * evento de ajuda).
 *
 * @param {{ target: unknown, popover?: unknown, trigger?: unknown }} options
 * @returns {boolean}
 */
export function isOutsideActionHelp(options) {
  const { target, popover = null, trigger = null } = options || {}
  if (!target) return false
  if (containsNode(popover, target)) return false
  if (containsNode(trigger, target)) return false
  return true
}

/**
 * Elementos focáveis, na ordem do DOM, dentro de `root`.
 *
 * @param {ParentNode | null | undefined} root
 * @returns {HTMLElement[]}
 */
export function getFocusableElements(root) {
  if (!root || typeof root.querySelectorAll !== 'function') return []
  return Array.from(root.querySelectorAll(ACTION_HELP_FOCUSABLE_SELECTOR)).filter((element) => {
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
    // Elemento pode ter sumido entre a checagem e o foco; não deve derrubar a UI.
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
  path.setAttribute('d', CLOSE_ICON_PATH)
  path.setAttribute('stroke', 'currentColor')
  path.setAttribute('stroke-width', '1.5')
  path.setAttribute('stroke-linecap', 'round')
  svg.append(path)
  return svg
}

/**
 * Monta o popover completo (DOM apenas, conteúdo como texto).
 *
 * @param {Document} doc
 * @param {{
 *   id: string,
 *   content: ReturnType<typeof resolveActionHelpContent>,
 *   onClose: (reason: string) => void
 * }} options
 * @returns {HTMLDivElement}
 */
function buildPopoverElement(doc, { id, content, onClose }) {
  const block = ACTION_HELP_CLASS
  const popover = doc.createElement('div')
  popover.id = id
  popover.className = `${block} surface-popover`
  popover.setAttribute('role', 'dialog')
  popover.setAttribute('aria-labelledby', `${id}-title`)
  popover.setAttribute('aria-describedby', `${id}-summary`)
  popover.setAttribute('tabindex', '-1')
  popover.dataset.actionId = content.id || 'desconhecida'
  popover.dataset.category = content.category

  const header = doc.createElement('div')
  header.className = `${block}__header`

  const heading = doc.createElement('div')
  heading.className = `${block}__heading`

  const category = doc.createElement('span')
  category.className = `${block}__category`
  category.textContent = ACTION_HELP_CATEGORY_LABELS[content.category] ?? 'Ajuda'

  const title = doc.createElement('h2')
  title.id = `${id}-title`
  title.className = `${block}__title`
  title.textContent = content.title
  heading.append(category, title)

  const headerClose = doc.createElement('button')
  headerClose.type = 'button'
  headerClose.className = `${block}__close`
  headerClose.setAttribute('aria-label', 'Fechar ajuda')
  headerClose.append(createCloseIcon(doc))
  headerClose.addEventListener('click', () => onClose('button'))

  header.append(heading, headerClose)

  const summary = doc.createElement('p')
  summary.id = `${id}-summary`
  summary.className = `${block}__summary`
  summary.textContent = content.summary

  popover.append(header, summary)

  if (Array.isArray(content.details) && content.details.length > 0) {
    const list = doc.createElement('ul')
    list.className = `${block}__details`
    let rendered = 0
    for (const detail of content.details) {
      if (typeof detail !== 'string' || !detail.trim()) continue
      const item = doc.createElement('li')
      item.className = `${block}__detail`
      item.textContent = detail
      list.append(item)
      rendered += 1
    }
    if (rendered > 0) popover.append(list)
  }

  if (typeof content.shortcut === 'string' && content.shortcut.trim()) {
    const shortcut = doc.createElement('p')
    shortcut.className = `${block}__shortcut`
    const label = doc.createElement('span')
    label.textContent = 'Atalho: '
    const kbd = doc.createElement('kbd')
    kbd.className = `${block}__kbd`
    kbd.textContent = content.shortcut
    shortcut.append(label, kbd)
    popover.append(shortcut)
  }

  const footer = doc.createElement('div')
  footer.className = `${block}__footer`

  const hint = doc.createElement('span')
  hint.className = `${block}__hint`
  hint.textContent = 'Esc para fechar'

  const dismiss = doc.createElement('button')
  dismiss.type = 'button'
  dismiss.className = `kolnd-btn kolnd-btn--secondary kolnd-btn--sm ${block}__dismiss`
  const dismissLabel = doc.createElement('span')
  dismissLabel.className = 'kolnd-btn-label'
  dismissLabel.textContent = 'Fechar'
  dismiss.append(dismissLabel)
  dismiss.addEventListener('click', () => onClose('button'))

  footer.append(hint, dismiss)
  popover.append(footer)

  return popover
}

/**
 * Cria o controlador do popover ActionHelp. Por padrão já escuta
 * `kolnd:action-help` no `document` (crie uma instância global no app).
 *
 * @param {{
 *   doc?: Document,
 *   win?: Window,
 *   id?: string,
 *   catalog?: Readonly<Record<string, Readonly<import('../content/actionHelpContent.mjs').ActionHelpContentEntry>>>,
 *   onOpen?: ((info: { actionId: string, title: string, trigger: Element | null }) => void) | null,
 *   onClose?: ((info: { actionId: string, title: string, reason: string }) => void) | null
 * }} [options]
 */
export function createActionHelp(options = {}) {
  const doc = options.doc ?? globalThis.document
  if (!doc) throw new TypeError('createActionHelp precisa de um document')
  const win = options.win ?? options.window ?? doc.defaultView ?? globalThis.window ?? null
  const catalog = options.catalog ?? actionHelpContent
  const popoverId =
    typeof options.id === 'string' && options.id.trim() ? options.id.trim() : ACTION_HELP_POPOVER_ID
  const onOpenCallback = typeof options.onOpen === 'function' ? options.onOpen : null
  const onCloseCallback = typeof options.onClose === 'function' ? options.onClose : null

  /**
   * @type {{
   *   actionId: string,
   *   title: string,
   *   trigger: Element | null,
   *   popover: HTMLElement | null,
   *   previousControls: string | null,
   *   hadControls: boolean
   * } | null}
   */
  let current = null
  let destroyed = false

  function positionPopover() {
    if (!current || !current.popover) return
    const popover = current.popover
    const trigger = current.trigger
    const viewportWidth =
      win && Number.isFinite(win.innerWidth) && win.innerWidth > 0 ? win.innerWidth : 1280
    const viewportHeight =
      win && Number.isFinite(win.innerHeight) && win.innerHeight > 0 ? win.innerHeight : 800

    let popoverRect = null
    if (typeof popover.getBoundingClientRect === 'function') {
      try {
        popoverRect = popover.getBoundingClientRect()
      } catch {
        popoverRect = null
      }
    }
    const popoverWidth = popoverRect?.width || popover.offsetWidth || 320
    const popoverHeight = popoverRect?.height || popover.offsetHeight || 180

    let triggerRect = null
    if (trigger && typeof trigger.getBoundingClientRect === 'function') {
      try {
        triggerRect = trigger.getBoundingClientRect()
      } catch {
        triggerRect = null
      }
    }

    const { top, left, placement } = computePopoverPosition({
      triggerRect,
      viewportWidth,
      viewportHeight,
      popoverWidth,
      popoverHeight
    })
    popover.style.left = `${left}px`
    popover.style.top = `${top}px`
    popover.dataset.placement = placement
  }

  function handleKeyDown(event) {
    if (!current || !current.popover) return
    const popover = current.popover

    if (event.key === 'Escape' || event.key === 'Esc') {
      if (typeof event.preventDefault === 'function') event.preventDefault()
      if (typeof event.stopPropagation === 'function') event.stopPropagation()
      closeInternal({ restoreFocus: true, reason: 'escape' })
      return
    }

    if (event.key === 'Tab') {
      const items = getFocusableElements(popover)
      if (items.length === 0) {
        if (typeof event.preventDefault === 'function') event.preventDefault()
        focusElement(popover)
        return
      }
      const currentIndex = items.indexOf(doc.activeElement)
      const step = event.shiftKey ? -1 : 1
      if (currentIndex === -1) {
        if (typeof event.preventDefault === 'function') event.preventDefault()
        focusElement(items[step > 0 ? 0 : items.length - 1])
        return
      }
      const nextIndex = currentIndex + step
      if (nextIndex < 0 || nextIndex >= items.length) {
        if (typeof event.preventDefault === 'function') event.preventDefault()
        focusElement(items[cycleFocusIndex(currentIndex, items.length, step)])
      }
      // Próximo ainda dentro do popover: o Tab nativo segue normalmente.
      return
    }

    if (
      event.key === 'ArrowDown' ||
      event.key === 'ArrowUp' ||
      event.key === 'Home' ||
      event.key === 'End'
    ) {
      if (!popover.contains || !popover.contains(doc.activeElement)) return
      const items = getFocusableElements(popover)
      if (items.length < 2) return
      const currentIndex = items.indexOf(doc.activeElement)
      if (currentIndex === -1) return
      let nextIndex = currentIndex
      if (event.key === 'ArrowDown') nextIndex = cycleFocusIndex(currentIndex, items.length, 1)
      else if (event.key === 'ArrowUp') nextIndex = cycleFocusIndex(currentIndex, items.length, -1)
      else if (event.key === 'Home') nextIndex = 0
      else nextIndex = items.length - 1
      if (typeof event.preventDefault === 'function') event.preventDefault()
      focusElement(items[nextIndex])
    }
  }

  function handleDocumentClick(event) {
    if (!current) return
    if (
      !isOutsideActionHelp({
        target: event.target,
        popover: current.popover,
        trigger: current.trigger
      })
    ) {
      return
    }
    closeInternal({ restoreFocus: true, reason: 'outside' })
  }

  function handleViewportChange() {
    if (!current) return
    if (current.trigger && current.trigger.isConnected === false) {
      closeInternal({ restoreFocus: false, reason: 'detached' })
      return
    }
    positionPopover()
  }

  function attachOpenListeners() {
    doc.addEventListener('keydown', handleKeyDown, true)
    doc.addEventListener('click', handleDocumentClick, true)
    if (win && typeof win.addEventListener === 'function') {
      win.addEventListener('resize', handleViewportChange)
      win.addEventListener('scroll', handleViewportChange, true)
    }
  }

  function detachOpenListeners() {
    doc.removeEventListener('keydown', handleKeyDown, true)
    doc.removeEventListener('click', handleDocumentClick, true)
    if (win && typeof win.removeEventListener === 'function') {
      win.removeEventListener('resize', handleViewportChange)
      win.removeEventListener('scroll', handleViewportChange, true)
    }
  }

  /**
   * @param {Element | null} trigger
   * @param {string | null} previousControls
   * @param {boolean} hadControls
   */
  function restoreTriggerAria(trigger, previousControls, hadControls) {
    if (!trigger) return
    setHelpExpanded(trigger, false)
    if (typeof trigger.setAttribute !== 'function') return
    if (hadControls && typeof previousControls === 'string') {
      trigger.setAttribute('aria-controls', previousControls)
    } else if (typeof trigger.removeAttribute === 'function') {
      trigger.removeAttribute('aria-controls')
    }
  }

  /**
   * @param {Element | null} trigger
   */
  function restoreTriggerFocus(trigger) {
    if (!trigger || typeof trigger.focus !== 'function') return
    if (trigger.isConnected === false) return
    if (trigger.disabled === true) return
    focusElement(trigger)
  }

  /**
   * @param {{ restoreFocus: boolean, reason: string }} options
   */
  function closeInternal({ restoreFocus, reason }) {
    if (!current) return
    const previous = current
    current = null
    detachOpenListeners()

    const { popover, trigger } = previous
    if (popover) {
      const parent = popover.parentNode
      if (parent && typeof parent.removeChild === 'function') parent.removeChild(popover)
      else if (typeof popover.remove === 'function') popover.remove()
    }
    restoreTriggerAria(trigger, previous.previousControls, previous.hadControls)
    if (restoreFocus) restoreTriggerFocus(trigger)
    if (onCloseCallback) {
      onCloseCallback({ actionId: previous.actionId, title: previous.title, reason })
    }
  }

  /**
   * @param {ActionHelpRequest} request
   */
  function openRequest(request) {
    if (destroyed) return
    if (current) closeInternal({ restoreFocus: false, reason: 'switch' })

    const content = resolveActionHelpContent(
      { actionId: request.actionId, title: request.title },
      catalog
    )
    const popover = buildPopoverElement(doc, {
      id: popoverId,
      content,
      onClose: (reason) => closeInternal({ restoreFocus: true, reason })
    })
    const trigger = request.trigger

    let previousControls = null
    let hadControls = false
    if (trigger && typeof trigger.setAttribute === 'function') {
      if (typeof trigger.getAttribute === 'function') {
        const existing = trigger.getAttribute('aria-controls')
        hadControls = typeof existing === 'string'
        previousControls = hadControls ? existing : null
      }
      trigger.setAttribute('aria-controls', popoverId)
    }
    setHelpExpanded(trigger, true)

    current = {
      actionId: request.actionId,
      title: content.title,
      trigger,
      popover,
      previousControls,
      hadControls
    }

    const parent = doc.body ?? doc.documentElement
    if (parent && typeof parent.append === 'function') parent.append(popover)
    attachOpenListeners()
    positionPopover()
    focusElement(getFocusableElements(popover)[0] ?? popover)

    if (onOpenCallback) {
      onOpenCallback({ actionId: request.actionId, title: content.title, trigger })
    }
  }

  function handleActionHelpEvent(event) {
    if (destroyed) return
    const detail = event && typeof event === 'object' ? event.detail : null
    const request = normalizeActionHelpRequest(detail)
    if (!request) return
    if (typeof event.preventDefault === 'function') event.preventDefault()
    const action = resolveHelpTriggerAction(current, request)
    if (action === 'close') closeInternal({ restoreFocus: true, reason: 'toggle' })
    else if (action === 'open') openRequest(request)
  }

  /**
   * Abre o popover programaticamente (mesmo formato do `detail` do evento).
   *
   * @param {unknown} request
   * @returns {boolean}
   */
  function open(request) {
    if (destroyed) return false
    const normalized = normalizeActionHelpRequest(request)
    if (!normalized) return false
    openRequest(normalized)
    return true
  }

  /**
   * Fecha o popover. `restoreFocus` (padrão true) devolve o foco ao gatilho.
   *
   * @param {{ restoreFocus?: boolean, reason?: string }} [closeOptions]
   */
  function close(closeOptions = {}) {
    const optionsObject =
      closeOptions && typeof closeOptions === 'object' ? closeOptions : /** @type {any} */ ({})
    const restoreFocus = optionsObject.restoreFocus !== false
    const reason = typeof optionsObject.reason === 'string' ? optionsObject.reason : 'programmatic'
    closeInternal({ restoreFocus, reason })
  }

  function destroy() {
    if (destroyed) return
    if (current) closeInternal({ restoreFocus: false, reason: 'destroy' })
    destroyed = true
    doc.removeEventListener(ACTION_HELP_EVENT, handleActionHelpEvent)
  }

  doc.addEventListener(ACTION_HELP_EVENT, handleActionHelpEvent)

  return {
    open,
    close,
    destroy,
    isOpen: () => current !== null,
    getActionId: () => (current ? current.actionId : null),
    getTrigger: () => (current ? current.trigger : null),
    getElement: () => (current ? current.popover : null)
  }
}
