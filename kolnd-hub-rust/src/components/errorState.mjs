// ErrorState — estado de erro recuperável do frontend do Kolnd Hub (Task 11).
//
// Vocabulário visual único para falhas de tela (mesmo padrão do ErrorState do
// `kolnd-hub/`): cartão `surface-card` com borda danger, ícone de alerta,
// título, mensagem amigável pt-BR, detalhe técnico opcional em bloco
// colapsável ("Detalhes técnicos") e ação de recuperação ("Tentar novamente"
// ou rótulo customizado como "Reiniciar").
//
// Acessibilidade:
//   - O contêiner é `role="alert"` com `aria-labelledby` (título) e
//     `aria-describedby` (mensagem), para o leitor de tela anunciar a falha.
//   - Quando há ação de recuperação, o foco vai para ela (comportamento padrão,
//     desligável com `autoFocus: false`); `focusAction()` permite refocar depois.
//   - O bloco "Detalhes técnicos" é um botão nativo com `aria-expanded` e
//     `aria-controls` ligado ao painel que ele mostra/oculta.
//   - Ícones são decorativos (`aria-hidden="true"`).
//
// O DOM é montado só com APIs de DOM (createElement/textContent), sem innerHTML.
// Sem dependências e sem DOM no topo (testável no Node). A ação reutiliza o
// Button da Task 09 (`createButton`), então `button.css` deve ser carregado
// antes de `errorState.css`.

import { createButton } from './button.mjs'

const SVG_NS = 'http://www.w3.org/2000/svg'

export const ERROR_STATE_CLASS = 'kolnd-error-state'
export const ERROR_STATE_DEFAULT_TITLE = 'Algo deu errado'
export const ERROR_STATE_DEFAULT_RETRY_LABEL = 'Tentar novamente'
export const ERROR_STATE_DEFAULT_RETRY_VARIANT = 'secondary'
export const ERROR_STATE_TECHNICAL_LABEL = 'Detalhes técnicos'

const ALERT_ICON_ATTRIBUTES = Object.freeze({
  class: 'kolnd-error-state__icon-svg',
  viewBox: '0 0 24 24',
  width: '32',
  height: '32',
  fill: 'none',
  'aria-hidden': 'true',
  focusable: 'false'
})

const CHEVRON_ICON_ATTRIBUTES = Object.freeze({
  class: 'kolnd-error-state__chevron',
  viewBox: '0 0 12 12',
  width: '12',
  height: '12',
  fill: 'none',
  'aria-hidden': 'true',
  focusable: 'false'
})

let errorStateSequence = 0

/**
 * @param {string} [prefix]
 * @returns {string}
 */
export function nextErrorStateId(prefix = 'kolnd-error-state') {
  errorStateSequence += 1
  return `${prefix}-${errorStateSequence}`
}

/**
 * @param {unknown} value
 * @returns {string}
 */
function trimText(value) {
  return typeof value === 'string' ? value.trim() : ''
}

/**
 * @param {unknown} title
 * @returns {string}
 */
export function resolveErrorStateTitle(title) {
  return trimText(title) || ERROR_STATE_DEFAULT_TITLE
}

/**
 * @param {unknown} retryLabel
 * @returns {string}
 */
export function resolveErrorRetryLabel(retryLabel) {
  return trimText(retryLabel) || ERROR_STATE_DEFAULT_RETRY_LABEL
}

/**
 * Detalhe técnico só é exibido quando há texto não vazio (o conteúdo bruto é
 * preservado, sem trim, para não alterar logs).
 *
 * @param {unknown} technical
 * @returns {string}
 */
export function resolveErrorTechnical(technical) {
  if (typeof technical !== 'string') return ''
  return technical.trim() ? technical : ''
}

/**
 * Ação de recuperação existe somente com handler.
 *
 * @param {{ onRetry?: unknown, retryLabel?: unknown }} [options]
 * @returns {{ label: string } | null}
 */
export function resolveErrorRetryAction(options = {}) {
  const { onRetry, retryLabel } = options
  if (typeof onRetry !== 'function') return null
  return { label: resolveErrorRetryLabel(retryLabel) }
}

/**
 * @param {boolean} expanded
 * @returns {boolean}
 */
export function nextTechnicalExpanded(expanded) {
  return !expanded
}

/**
 * @param {{ className?: unknown }} [options]
 * @returns {string}
 */
export function errorStateClassNames(options = {}) {
  const { className } = options
  const extra = typeof className === 'string' ? className.trim() : ''
  return [ERROR_STATE_CLASS, 'surface-card', extra].filter(Boolean).join(' ')
}

/**
 * @param {Document} doc
 * @returns {SVGSVGElement}
 */
function createAlertIcon(doc) {
  const svg = doc.createElementNS(SVG_NS, 'svg')
  for (const [name, value] of Object.entries(ALERT_ICON_ATTRIBUTES)) {
    svg.setAttribute(name, value)
  }
  const triangle = doc.createElementNS(SVG_NS, 'path')
  triangle.setAttribute('d', 'M12 3.2l9.2 16.1H2.8L12 3.2z')
  triangle.setAttribute('stroke', 'currentColor')
  triangle.setAttribute('stroke-width', '1.8')
  triangle.setAttribute('stroke-linejoin', 'round')
  const stem = doc.createElementNS(SVG_NS, 'path')
  stem.setAttribute('d', 'M12 9.2v4.4')
  stem.setAttribute('stroke', 'currentColor')
  stem.setAttribute('stroke-width', '1.8')
  stem.setAttribute('stroke-linecap', 'round')
  const dot = doc.createElementNS(SVG_NS, 'circle')
  dot.setAttribute('cx', '12')
  dot.setAttribute('cy', '16.5')
  dot.setAttribute('r', '1')
  dot.setAttribute('fill', 'currentColor')
  svg.append(triangle, stem, dot)
  return svg
}

/**
 * @param {Document} doc
 * @returns {SVGSVGElement}
 */
function createChevronIcon(doc) {
  const svg = doc.createElementNS(SVG_NS, 'svg')
  for (const [name, value] of Object.entries(CHEVRON_ICON_ATTRIBUTES)) {
    svg.setAttribute(name, value)
  }
  const path = doc.createElementNS(SVG_NS, 'path')
  path.setAttribute('d', 'M4 2l4 4-4 4')
  path.setAttribute('stroke', 'currentColor')
  path.setAttribute('stroke-width', '1.6')
  path.setAttribute('stroke-linecap', 'round')
  path.setAttribute('stroke-linejoin', 'round')
  svg.append(path)
  return svg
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
 * Cria o estado de erro com ação de recuperação opcional.
 *
 * @param {{
 *   doc?: Document,
 *   id?: string,
 *   title?: unknown,
 *   message: string,
 *   technical?: unknown,
 *   onRetry?: (() => void) | null,
 *   retryLabel?: unknown,
 *   retryVariant?: string,
 *   technicalLabel?: string,
 *   autoFocus?: boolean,
 *   className?: string
 * }} options
 */
export function createErrorState(options = {}) {
  const doc = options.doc ?? globalThis.document
  if (!doc) throw new TypeError('createErrorState precisa de um document')

  const message = trimText(options.message)
  if (!message) throw new TypeError('ErrorState precisa de message')

  const id =
    typeof options.id === 'string' && options.id.trim() ? options.id.trim() : nextErrorStateId()
  const titleId = `${id}-title`
  const messageId = `${id}-message`
  const technicalId = `${id}-technical`

  const titleText = resolveErrorStateTitle(options.title)
  const technical = resolveErrorTechnical(options.technical)
  const retry = resolveErrorRetryAction({
    onRetry: options.onRetry,
    retryLabel: options.retryLabel
  })
  const technicalLabel =
    typeof options.technicalLabel === 'string' && options.technicalLabel.trim()
      ? options.technicalLabel.trim()
      : ERROR_STATE_TECHNICAL_LABEL

  const root = doc.createElement('section')
  root.className = errorStateClassNames({ className: options.className })
  root.setAttribute('role', 'alert')
  root.setAttribute('aria-labelledby', titleId)
  root.setAttribute('aria-describedby', messageId)

  const icon = doc.createElement('div')
  icon.className = 'kolnd-error-state__icon'
  icon.append(createAlertIcon(doc))

  const title = doc.createElement('h3')
  title.id = titleId
  title.className = 'kolnd-error-state__title'
  title.textContent = titleText

  const messageEl = doc.createElement('p')
  messageEl.id = messageId
  messageEl.className = 'kolnd-error-state__message'
  messageEl.textContent = message

  root.append(icon, title, messageEl)

  let technicalExpanded = false
  let technicalToggle = null
  let technicalPanel = null

  function toggleTechnical() {
    if (!technicalToggle || !technicalPanel) return technicalExpanded
    technicalExpanded = nextTechnicalExpanded(technicalExpanded)
    technicalToggle.setAttribute('aria-expanded', technicalExpanded ? 'true' : 'false')
    technicalToggle.dataset.expanded = technicalExpanded ? 'true' : 'false'
    technicalPanel.hidden = !technicalExpanded
    return technicalExpanded
  }

  if (technical) {
    const technicalBlock = doc.createElement('div')
    technicalBlock.className = 'kolnd-error-state__technical-block'

    technicalToggle = doc.createElement('button')
    technicalToggle.type = 'button'
    technicalToggle.className = 'kolnd-error-state__technical-toggle'
    technicalToggle.setAttribute('aria-expanded', 'false')
    technicalToggle.setAttribute('aria-controls', technicalId)
    technicalToggle.dataset.expanded = 'false'
    technicalToggle.append(createChevronIcon(doc))
    const toggleText = doc.createElement('span')
    toggleText.textContent = technicalLabel
    technicalToggle.append(toggleText)
    technicalToggle.addEventListener('click', toggleTechnical)

    technicalPanel = doc.createElement('pre')
    technicalPanel.id = technicalId
    technicalPanel.className = 'kolnd-error-state__technical-pre'
    technicalPanel.hidden = true
    technicalPanel.textContent = technical

    technicalBlock.append(technicalToggle, technicalPanel)
    root.append(technicalBlock)
  }

  let retryButton = null
  if (retry) {
    const action = createButton({
      doc,
      label: retry.label,
      variant:
        typeof options.retryVariant === 'string' && options.retryVariant.trim()
          ? options.retryVariant.trim()
          : ERROR_STATE_DEFAULT_RETRY_VARIANT,
      onClick: (event) => {
        if (typeof options.onRetry === 'function') options.onRetry(event)
      }
    })
    retryButton = action.button
    const actions = doc.createElement('div')
    actions.className = 'kolnd-error-state__actions'
    actions.append(action)
    root.append(actions)
  }

  function focusAction() {
    if (!retryButton || retryButton.disabled === true) return false
    focusElement(retryButton)
    return true
  }

  let destroyed = false
  function destroy() {
    if (destroyed) return
    destroyed = true
    if (technicalToggle) technicalToggle.removeEventListener('click', toggleTechnical)
    const parent = root.parentNode
    if (parent && typeof parent.removeChild === 'function') parent.removeChild(root)
  }

  if (options.autoFocus !== false && retryButton) {
    // Tenta focar já; se o consumidor ainda for anexar o elemento ao DOM, a
    // microtarefa refoca depois da montagem síncrona.
    focusAction()
    if (typeof queueMicrotask === 'function') {
      queueMicrotask(() => {
        if (!destroyed && retryButton) focusAction()
      })
    }
  }

  return {
    getElement: () => root,
    getTitle: () => title,
    getMessage: () => messageEl,
    getRetryButton: () => retryButton,
    focusAction,
    isTechnicalExpanded: () => technicalExpanded,
    toggleTechnical,
    destroy
  }
}
