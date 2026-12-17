// SearchInput — campo de busca do frontend do Kolnd Hub (Task 11).
//
// Estrutura: <div class="kolnd-search"> com <label for="id"> associado
// (visível por padrão, ou apenas para leitores de tela com `hideLabel: true`),
// ícone de lupa decorativo, <input type="search"> e botão "Limpar busca" que
// só aparece quando há texto.
//
// Comportamento:
//   - Digitar chama `onInput(value, event)` (ou `onChange`, aceito como
//     alias) com o valor atual; o botão limpar aparece/some automaticamente.
//   - Clicar no botão limpar (ou pressionar Esc com texto) limpa o campo,
//     devolve o foco ao input e chama `onClear(value)`; sem `onClear`, cai no
//     callback de digitação com valor ''.
//   - Esc com o campo vazio não é consumido (segue para o Modal, se houver).
//   - `setValue`, `clear`, `focus`, `setDisabled`, `setInvalid` permitem
//     controlar o componente programaticamente.
//
// Acessibilidade: label associado por `for`/`id`, ícones `aria-hidden`,
// botão limpar com `aria-label`, `aria-invalid` no estado inválido e anel de
// foco visível no campo (`.kolnd-search__field:focus-within`).
//
// Sem dependências e sem acesso a DOM no topo (importável no Node para os
// testes de lógica pura em `searchInput.test.mjs`). O DOM é montado só com
// createElement/textContent (sem innerHTML).

const SVG_NS = 'http://www.w3.org/2000/svg'

export const SEARCH_INPUT_CLASS = 'kolnd-search'
export const SEARCH_INPUT_DEFAULT_LABEL = 'Buscar'
export const SEARCH_INPUT_DEFAULT_CLEAR_LABEL = 'Limpar busca'

const SEARCH_ICON_ATTRIBUTES = Object.freeze({
  class: 'kolnd-search__icon',
  viewBox: '0 0 16 16',
  width: '14',
  height: '14',
  fill: 'none',
  'aria-hidden': 'true',
  focusable: 'false'
})

const CLEAR_ICON_ATTRIBUTES = Object.freeze({
  class: 'kolnd-search__clear-icon',
  viewBox: '0 0 16 16',
  width: '12',
  height: '12',
  fill: 'none',
  'aria-hidden': 'true',
  focusable: 'false'
})

let searchInputSequence = 0

/**
 * Gera um id único estável para associar label e input.
 *
 * @param {string} [prefix]
 * @returns {string}
 */
export function nextSearchInputId(prefix = 'kolnd-search') {
  searchInputSequence += 1
  return `${prefix}-${searchInputSequence}`
}

/**
 * Converte qualquer valor em texto de busca (null/undefined → '').
 *
 * @param {unknown} value
 * @returns {string}
 */
export function normalizeSearchValue(value) {
  if (value === null || value === undefined) return ''
  return typeof value === 'string' ? value : String(value)
}

/**
 * O botão limpar só aparece quando há texto no campo.
 *
 * @param {unknown} value
 * @returns {boolean}
 */
export function isSearchInputClearable(value) {
  return normalizeSearchValue(value).length > 0
}

/**
 * Texto obrigatório do label associado (fallback: placeholder → "Buscar").
 *
 * @param {{ label?: unknown, placeholder?: unknown }} [options]
 * @returns {string}
 */
export function resolveSearchLabelText(options = {}) {
  const { label, placeholder } = options
  if (typeof label === 'string' && label.trim()) return label.trim()
  if (typeof placeholder === 'string' && placeholder.trim()) return placeholder.trim()
  return SEARCH_INPUT_DEFAULT_LABEL
}

/**
 * @param {unknown} clearLabel
 * @returns {string}
 */
export function resolveSearchClearLabel(clearLabel) {
  return typeof clearLabel === 'string' && clearLabel.trim()
    ? clearLabel.trim()
    : SEARCH_INPUT_DEFAULT_CLEAR_LABEL
}

/**
 * Ação de teclado no input: Esc limpa somente quando há texto.
 *
 * @param {{ key?: unknown, value?: unknown }} [options]
 * @returns {'clear' | 'none'}
 */
export function resolveSearchKeyAction(options = {}) {
  const { key, value } = options
  if ((key === 'Escape' || key === 'Esc') && isSearchInputClearable(value)) return 'clear'
  return 'none'
}

/**
 * @param {{ disabled?: unknown, invalid?: unknown }} [options]
 */
export function resolveSearchFieldState(options = {}) {
  const { disabled, invalid } = options
  return Object.freeze({
    disabled: Boolean(disabled),
    invalid: Boolean(invalid)
  })
}

/**
 * @param {{ className?: unknown }} [options]
 * @returns {string}
 */
export function searchInputClassNames(options = {}) {
  const { className } = options
  const extra = typeof className === 'string' ? className.trim() : ''
  return [SEARCH_INPUT_CLASS, extra].filter(Boolean).join(' ')
}

/**
 * @param {Document} doc
 * @returns {SVGSVGElement}
 */
function createSearchIcon(doc) {
  const svg = doc.createElementNS(SVG_NS, 'svg')
  for (const [name, value] of Object.entries(SEARCH_ICON_ATTRIBUTES)) {
    svg.setAttribute(name, value)
  }
  const circle = doc.createElementNS(SVG_NS, 'circle')
  circle.setAttribute('cx', '7')
  circle.setAttribute('cy', '7')
  circle.setAttribute('r', '4.5')
  circle.setAttribute('stroke', 'currentColor')
  circle.setAttribute('stroke-width', '1.5')
  const handle = doc.createElementNS(SVG_NS, 'path')
  handle.setAttribute('d', 'M10.4 10.4L13.5 13.5')
  handle.setAttribute('stroke', 'currentColor')
  handle.setAttribute('stroke-width', '1.5')
  handle.setAttribute('stroke-linecap', 'round')
  svg.append(circle, handle)
  return svg
}

/**
 * @param {Document} doc
 * @returns {SVGSVGElement}
 */
function createClearIcon(doc) {
  const svg = doc.createElementNS(SVG_NS, 'svg')
  for (const [name, value] of Object.entries(CLEAR_ICON_ATTRIBUTES)) {
    svg.setAttribute(name, value)
  }
  const path = doc.createElementNS(SVG_NS, 'path')
  path.setAttribute('d', 'M4 4l8 8M12 4l-8 8')
  path.setAttribute('stroke', 'currentColor')
  path.setAttribute('stroke-width', '1.5')
  path.setAttribute('stroke-linecap', 'round')
  svg.append(path)
  return svg
}

/**
 * @param {Element | null | undefined} element
 * @param {unknown} [focusOptions]
 */
function focusElement(element, focusOptions) {
  if (!element || typeof element.focus !== 'function') return
  try {
    element.focus(focusOptions)
  } catch {
    // Elemento pode ter saído do DOM; foco não deve derrubar a UI.
  }
}

/**
 * Cria o campo de busca com label associado, lupa e botão limpar.
 *
 * @param {{
 *   doc?: Document,
 *   id?: string,
 *   name?: string,
 *   label?: string,
 *   hideLabel?: boolean,
 *   placeholder?: string,
 *   value?: unknown,
 *   disabled?: boolean,
 *   invalid?: boolean,
 *   maxLength?: number,
 *   clearLabel?: string,
 *   className?: string,
 *   ariaDescribedBy?: string,
 *   onInput?: ((value: string, event: Event | null) => void) | null,
 *   onChange?: ((value: string, event: Event | null) => void) | null,
 *   onClear?: ((value: string) => void) | null,
 *   onKeyDown?: ((event: KeyboardEvent, value: string) => void) | null
 * }} [options]
 */
export function createSearchInput(options = {}) {
  const doc = options.doc ?? globalThis.document
  if (!doc) throw new TypeError('createSearchInput precisa de um document')

  const id =
    typeof options.id === 'string' && options.id.trim() ? options.id.trim() : nextSearchInputId()
  const labelText = resolveSearchLabelText(options)
  const clearLabel = resolveSearchClearLabel(options.clearLabel)
  const initialState = resolveSearchFieldState(options)
  let disabled = initialState.disabled
  let invalid = initialState.invalid
  const inputCallback =
    typeof options.onInput === 'function'
      ? options.onInput
      : typeof options.onChange === 'function'
        ? options.onChange
        : null
  const clearCallback = typeof options.onClear === 'function' ? options.onClear : null
  const keyDownCallback = typeof options.onKeyDown === 'function' ? options.onKeyDown : null

  const wrapper = doc.createElement('div')
  wrapper.className = searchInputClassNames({ className: options.className })

  const label = doc.createElement('label')
  label.className = options.hideLabel ? 'kolnd-search__label sr-only' : 'kolnd-search__label'
  label.htmlFor = id
  label.textContent = labelText

  const field = doc.createElement('div')
  field.className = 'kolnd-search__field'

  const input = doc.createElement('input')
  input.type = 'search'
  input.id = id
  input.className = 'kolnd-search__input'
  input.autocomplete = 'off'
  input.spellcheck = false
  input.setAttribute('enterkeyhint', 'search')
  if (typeof options.name === 'string' && options.name.trim()) input.name = options.name.trim()
  if (typeof options.placeholder === 'string' && options.placeholder) {
    input.placeholder = options.placeholder
  }
  if (typeof options.ariaDescribedBy === 'string' && options.ariaDescribedBy.trim()) {
    input.setAttribute('aria-describedby', options.ariaDescribedBy.trim())
  }
  if (typeof options.maxLength === 'number' && Number.isFinite(options.maxLength)) {
    input.maxLength = Math.max(0, Math.floor(options.maxLength))
  }
  input.value = normalizeSearchValue(options.value)
  input.disabled = disabled
  if (invalid) input.setAttribute('aria-invalid', 'true')

  const clearButton = doc.createElement('button')
  clearButton.type = 'button'
  clearButton.className = 'kolnd-search__clear'
  clearButton.setAttribute('aria-label', clearLabel)
  clearButton.append(createClearIcon(doc))

  function syncClearState() {
    const clearable = isSearchInputClearable(input.value)
    clearButton.hidden = !clearable
    clearButton.disabled = disabled
    wrapper.dataset.hasValue = clearable ? 'true' : 'false'
    if (disabled) wrapper.dataset.disabled = 'true'
    else delete wrapper.dataset.disabled
    if (invalid) wrapper.dataset.invalid = 'true'
    else delete wrapper.dataset.invalid
  }

  function notifyValue(event) {
    if (inputCallback) inputCallback(input.value, event)
  }

  /**
   * Limpa o campo. Por padrão devolve o foco ao input e dispara o callback.
   *
   * @param {{ focus?: boolean, notify?: boolean }} [clearOptions]
   */
  function clear(clearOptions = {}) {
    const focusAfter = clearOptions.focus !== false
    const notify = clearOptions.notify !== false
    input.value = ''
    syncClearState()
    if (notify) {
      if (clearCallback) clearCallback('')
      else notifyValue(null)
    }
    if (focusAfter) focusElement(input)
  }

  function handleInput(event) {
    syncClearState()
    notifyValue(event)
  }

  function handleClearClick(event) {
    if (event && typeof event.preventDefault === 'function') event.preventDefault()
    if (disabled) return
    clear({ focus: true, notify: true })
  }

  function handleKeyDown(event) {
    const action = resolveSearchKeyAction({ key: event.key, value: input.value })
    if (action === 'clear') {
      if (typeof event.preventDefault === 'function') event.preventDefault()
      if (typeof event.stopPropagation === 'function') event.stopPropagation()
      clear({ focus: true, notify: true })
    }
    if (keyDownCallback) keyDownCallback(event, input.value)
  }

  input.addEventListener('input', handleInput)
  input.addEventListener('keydown', handleKeyDown)
  clearButton.addEventListener('click', handleClearClick)

  field.append(createSearchIcon(doc), input, clearButton)
  wrapper.append(label, field)
  syncClearState()

  /**
   * @param {unknown} value
   * @param {{ notify?: boolean }} [setOptions]
   */
  function setValue(value, setOptions = {}) {
    input.value = normalizeSearchValue(value)
    syncClearState()
    if (setOptions.notify) notifyValue(null)
  }

  /** @param {unknown} value */
  function setDisabled(value) {
    disabled = Boolean(value)
    input.disabled = disabled
    syncClearState()
  }

  /** @param {unknown} value */
  function setInvalid(value) {
    invalid = Boolean(value)
    if (invalid) input.setAttribute('aria-invalid', 'true')
    else if (typeof input.removeAttribute === 'function') input.removeAttribute('aria-invalid')
    syncClearState()
  }

  function destroy() {
    input.removeEventListener('input', handleInput)
    input.removeEventListener('keydown', handleKeyDown)
    clearButton.removeEventListener('click', handleClearClick)
    const parent = wrapper.parentNode
    if (parent && typeof parent.removeChild === 'function') parent.removeChild(wrapper)
  }

  return {
    getElement: () => wrapper,
    getInput: () => input,
    getLabel: () => label,
    getClearButton: () => clearButton,
    getValue: () => input.value,
    setValue,
    clear,
    focus: (focusOptions) => focusElement(input, focusOptions),
    setDisabled,
    setInvalid,
    destroy
  }
}
