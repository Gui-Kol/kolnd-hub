// Button — primitivo único de botão do frontend do Kolnd Hub (Task 09).
//
// Variantes (mesma hierarquia visual do `kolnd-hub/` Electron):
//   primary        — acento âmbar sólido (--accent) com texto --accent-contrast.
//   secondary      — superfície 2 + borda forte; hover sobe para superfície 3.
//   ghost          — sem borda/fundo; hover ganha superfície 2 discreta.
//   danger         — ação destrutiva FORTE visível: texto+borda danger sobre
//                    fundo translúcido (--danger-muted, nunca vermelho sólido).
//   subtle-danger  — destrutiva DISCRETA: texto danger; fundo/borda danger só
//                    no hover.
//
// Tamanhos: sm (32 px) | md (40 px, padrão).
// Estados: hover, active (scale 0.98), disabled (opacity 50%, sem hover) e
// focus-visible (anel global de 2 px --focus-ring definido em styles/base.css).
//
// Ajuda contextual "?": quando `helpId` é informado, o botão principal ganha um
// gatilho IRMÃO (nunca aninhado, para não gerar interativo dentro de interativo)
// dentro de `.kolnd-button-group`. O gatilho é um <button type="button"> nativo
// (Enter/Espaço funcionam de graça), tem nome acessível "Ajuda: <título>",
// `aria-haspopup="dialog"` e `aria-expanded="false"`. Ao acionar, o clique não
// propaga para o botão principal/card/linha e dispara o CustomEvent
// `kolnd:action-help` (bubbles + composed) com `detail` = `{ actionId, title,
// trigger }`. A Task 10 (popover ActionHelp) escuta esse evento, chama
// `event.preventDefault()` e atualiza `aria-expanded`/`aria-controls`.
//
// Exemplo:
//   const grupo = createButton({
//     label: 'Salvar',
//     variant: 'primary',
//     helpId: 'common.save',
//     helpTitle: 'Salvar alterações',
//     onClick: () => salvar()
//   })
//   grupo.button       // <button class="kolnd-btn ...">
//   grupo.helpButton   // <button class="kolnd-btn-help"> ou null
//
// O módulo não usa dependências e não acessa DOM no topo (importável em Node
// para os testes de lógica pura em `button.test.mjs`).

import { createHelpIcon } from './helpIcon.mjs'

export const BUTTON_VARIANTS = Object.freeze([
  'primary',
  'secondary',
  'ghost',
  'danger',
  'subtle-danger'
])
export const BUTTON_SIZES = Object.freeze(['sm', 'md'])
export const DEFAULT_BUTTON_VARIANT = 'secondary'
export const DEFAULT_BUTTON_SIZE = 'md'
export const BUTTON_BASE_CLASS = 'kolnd-btn'
export const BUTTON_GROUP_CLASS = 'kolnd-button-group'
export const HELP_TRIGGER_CLASS = 'kolnd-btn-help'

/** Evento de ajuda contextual (Task 10 escuta no document). */
export const ACTION_HELP_EVENT = 'kolnd:action-help'

/** @param {unknown} value */
export function isValidButtonVariant(value) {
  return typeof value === 'string' && BUTTON_VARIANTS.includes(value)
}

/** @param {unknown} value */
export function isValidButtonSize(value) {
  return typeof value === 'string' && BUTTON_SIZES.includes(value)
}

/**
 * Variante inválida cai no padrão seguro `secondary` (ação neutra), em vez de
 * renderizar um botão sem esquema visual.
 *
 * @param {unknown} variant
 * @returns {'primary' | 'secondary' | 'ghost' | 'danger' | 'subtle-danger'}
 */
export function resolveButtonVariant(variant) {
  return isValidButtonVariant(variant) ? variant : DEFAULT_BUTTON_VARIANT
}

/**
 * @param {unknown} size
 * @returns {'sm' | 'md'}
 */
export function resolveButtonSize(size) {
  return isValidButtonSize(size) ? size : DEFAULT_BUTTON_SIZE
}

/**
 * Monta a lista de classes do botão principal.
 *
 * @param {{ variant?: unknown, size?: unknown, className?: unknown }} [options]
 * @returns {string}
 */
export function buttonClassNames(options = {}) {
  const { variant, size, className } = options
  const variantClass = `${BUTTON_BASE_CLASS}--${resolveButtonVariant(variant)}`
  const sizeClass = `${BUTTON_BASE_CLASS}--${resolveButtonSize(size)}`
  const extra = typeof className === 'string' ? className.trim() : ''
  return [BUTTON_BASE_CLASS, variantClass, sizeClass, extra].filter(Boolean).join(' ')
}

/**
 * Estado normalizado do botão (lógica pura de variantes/estados/ajuda).
 *
 * @param {{ variant?: unknown, size?: unknown, disabled?: unknown, helpId?: unknown }} [options]
 */
export function resolveButtonState(options = {}) {
  const { variant, size, disabled, helpId } = options
  return Object.freeze({
    variant: resolveButtonVariant(variant),
    size: resolveButtonSize(size),
    disabled: Boolean(disabled),
    hasHelp: shouldShowHelp(helpId)
  })
}

/**
 * @param {unknown} helpId
 * @returns {string}
 */
export function normalizeHelpId(helpId) {
  return typeof helpId === 'string' ? helpId.trim() : ''
}

/**
 * Só existe gatilho "?" quando há uma explicação associada (id não vazio).
 *
 * @param {unknown} helpId
 */
export function shouldShowHelp(helpId) {
  return normalizeHelpId(helpId) !== ''
}

/**
 * Título curto da ação usado no nome acessível do "?" e no `detail` do evento.
 *
 * @param {{ helpTitle?: unknown, label?: unknown, ariaLabel?: unknown }} [options]
 * @returns {string}
 */
export function resolveHelpTitle(options = {}) {
  const { helpTitle, label, ariaLabel } = options
  for (const candidate of [helpTitle, ariaLabel, label]) {
    if (typeof candidate === 'string' && candidate.trim()) return candidate.trim()
  }
  return ''
}

/**
 * Nome acessível do gatilho: "Ajuda: <título da ação>" (pt-BR).
 *
 * @param {{ helpTitle?: unknown, label?: unknown, ariaLabel?: unknown }} [options]
 * @returns {string}
 */
export function helpTriggerAriaLabel(options = {}) {
  const title = resolveHelpTitle(options)
  return title ? `Ajuda: ${title}` : 'Ajuda'
}

/**
 * Detalhe do pedido de ajuda consumido pela Task 10 (ActionHelp).
 *
 * @param {{ helpId?: unknown, helpTitle?: unknown, label?: unknown, ariaLabel?: unknown, trigger?: unknown }} [options]
 */
export function createHelpRequestDetail(options = {}) {
  const { helpId, helpTitle, label, ariaLabel, trigger = null } = options
  return {
    actionId: normalizeHelpId(helpId),
    title: resolveHelpTitle({ helpTitle, label, ariaLabel }),
    trigger
  }
}

/**
 * Atualiza `aria-expanded` no gatilho "?" (usado pelo ActionHelp da Task 10).
 *
 * @param {Element | null | undefined} trigger
 * @param {boolean} expanded
 */
export function setHelpExpanded(trigger, expanded) {
  if (!trigger || typeof trigger.setAttribute !== 'function') return
  trigger.setAttribute('aria-expanded', expanded ? 'true' : 'false')
}

/**
 * Liga/desliga o botão principal a partir do grupo ou do próprio botão.
 *
 * @param {HTMLElement | null | undefined} target
 * @param {boolean} disabled
 */
export function setButtonDisabled(target, disabled) {
  if (!target) return
  const group = target.button ? target : null
  const control = group ? group.button : target
  const value = Boolean(disabled)
  if (control && typeof control === 'object' && 'disabled' in control) {
    control.disabled = value
  }
  if (group && group.dataset) {
    if (value) group.dataset.disabled = 'true'
    else delete group.dataset.disabled
  }
}

/**
 * Cria o botão (com grupo + gatilho "?" quando `helpId` existe).
 *
 * Sempre devolve o grupo `<span class="kolnd-button-group">` com as propriedades
 * `button` (o `<button>` principal) e `helpButton` (o gatilho "?" ou null).
 *
 * @param {{
 *   label?: unknown,
 *   variant?: unknown,
 *   size?: unknown,
 *   type?: string,
 *   disabled?: boolean,
 *   className?: string,
 *   id?: string,
 *   name?: string,
 *   value?: string,
 *   title?: string,
 *   ariaLabel?: string,
 *   icon?: Node | null,
 *   helpId?: unknown,
 *   helpTitle?: string,
 *   helpAriaLabel?: string,
 *   onClick?: ((event: MouseEvent) => void) | null,
 *   onHelpRequest?: ((detail: { actionId: string, title: string, trigger: Element | null }) => void) | null,
 *   doc?: Document
 * }} [options]
 * @returns {HTMLSpanElement & { button: HTMLButtonElement, helpButton: HTMLButtonElement | null }}
 */
export function createButton(options = {}) {
  const doc = options.doc ?? globalThis.document
  if (!doc) throw new TypeError('createButton precisa de um document')

  const {
    label = '',
    variant,
    size,
    type = 'button',
    disabled = false,
    className = '',
    id,
    name,
    value,
    title,
    ariaLabel,
    icon = null,
    helpId,
    helpTitle,
    helpAriaLabel,
    onClick = null,
    onHelpRequest = null
  } = options

  const labelText = typeof label === 'string' ? label : String(label ?? '')
  const accessibleLabel = typeof ariaLabel === 'string' ? ariaLabel.trim() : ''
  if (!labelText.trim() && !accessibleLabel) {
    throw new TypeError('Button precisa de label ou ariaLabel (nome acessível)')
  }

  const resolvedVariant = resolveButtonVariant(variant)
  const resolvedSize = resolveButtonSize(size)

  const button = doc.createElement('button')
  button.type = type || 'button'
  button.className = buttonClassNames({ variant: resolvedVariant, size: resolvedSize, className })
  if (id) button.id = id
  if (name) button.name = name
  if (value !== undefined) button.value = String(value)
  if (disabled) button.disabled = true
  if (typeof title === 'string' && title.trim()) button.title = title
  if (accessibleLabel) button.setAttribute('aria-label', accessibleLabel)
  if (icon) button.append(icon)
  if (labelText) {
    const labelEl = doc.createElement('span')
    labelEl.className = 'kolnd-btn-label'
    labelEl.textContent = labelText
    button.append(labelEl)
  }
  if (typeof onClick === 'function') button.addEventListener('click', onClick)

  const normalizedHelpId = normalizeHelpId(helpId)
  let helpButton = null

  if (normalizedHelpId) {
    const detailBase = { helpId: normalizedHelpId, helpTitle, label: labelText, ariaLabel }
    helpButton = doc.createElement('button')
    helpButton.type = 'button'
    helpButton.className = HELP_TRIGGER_CLASS
    helpButton.setAttribute(
      'aria-label',
      typeof helpAriaLabel === 'string' && helpAriaLabel.trim()
        ? helpAriaLabel.trim()
        : helpTriggerAriaLabel(detailBase)
    )
    helpButton.setAttribute('aria-haspopup', 'dialog')
    helpButton.setAttribute('aria-expanded', 'false')
    helpButton.dataset.helpId = normalizedHelpId
    helpButton.append(createHelpIcon(doc))

    helpButton.addEventListener('click', (event) => {
      // O "?" nunca executa a ação principal nem propaga para card/linha/backdrop.
      event.preventDefault()
      event.stopPropagation()
      const detail = createHelpRequestDetail({ ...detailBase, trigger: helpButton })
      const notHandled = helpButton.dispatchEvent(
        new CustomEvent(ACTION_HELP_EVENT, {
          bubbles: true,
          composed: true,
          cancelable: true,
          detail
        })
      )
      // Listener do ActionHelp chamou preventDefault()? Então já foi tratado.
      if (notHandled && typeof onHelpRequest === 'function') onHelpRequest(detail)
    })
  }

  const group = doc.createElement('span')
  group.className = BUTTON_GROUP_CLASS
  group.dataset.variant = resolvedVariant
  group.dataset.size = resolvedSize
  if (disabled) group.dataset.disabled = 'true'
  group.append(button)
  if (helpButton) group.append(helpButton)

  // Atalhos para o consumidor acessar o controle principal e o gatilho sem querySelector.
  group.button = button
  group.helpButton = helpButton

  return group
}
