// Busca global da navegação do Kolnd Hub (Task 22).
//
// Vanilla ESM sem dependências. Busca páginas e sub-abas da IA (Absolem e
// OpenCode) via `filterNavigationSearch` — a nova entrada "IA" e suas sub-abas
// são alvos da busca; escolher um resultado navega para a página e abre a
// sub-aba correspondente. Atalho `/` fica a cargo do shell (abre este overlay).

import { filterNavigationSearch, resolveNavigationTarget } from './navigation.mjs'

export const GLOBAL_SEARCH_CLASS = 'kolnd-global-search'

let nextSearchId = 0

/**
 * Cria o overlay de busca global.
 *
 * @param {{
 *   doc?: Document,
 *   win?: Window,
 *   container?: Element | null,
 *   initialQuery?: string,
 *   onNavigate?: ((page: string, details?: { iaTab: string | null, absolemTab: string | null, source: string }) => void) | null,
 *   onClose?: ((reason: string) => void) | null
 * }} [options]
 */
export function createGlobalSearch(options = {}) {
  const doc = options.doc ?? (typeof document !== 'undefined' ? document : null)
  if (!doc) throw new TypeError('createGlobalSearch precisa de um document')

  const searchId = ++nextSearchId
  const listId = `kolnd-global-search-list-${searchId}`
  const state = {
    query: typeof options.initialQuery === 'string' ? options.initialQuery : '',
    activeIndex: 0,
    results: [],
    destroyed: false
  }
  const listeners = []

  function createEl(tag, className, text) {
    const element = doc.createElement(tag)
    if (className) element.className = className
    if (typeof text === 'string') element.textContent = text
    return element
  }

  const root = createEl('div', GLOBAL_SEARCH_CLASS)
  root.dataset.kolndGlobalSearch = String(searchId)
  root.setAttribute('role', 'presentation')

  const backdrop = createEl('button', 'kolnd-global-search__backdrop')
  backdrop.type = 'button'
  backdrop.setAttribute('aria-label', 'Fechar busca')
  backdrop.dataset.searchAction = 'backdrop'
  const onBackdropClick = () => close('backdrop')
  backdrop.addEventListener('click', onBackdropClick)
  listeners.push(() => backdrop.removeEventListener('click', onBackdropClick))

  const panel = createEl('div', 'kolnd-global-search__panel surface-popover')
  panel.setAttribute('role', 'search')

  const field = createEl('div', 'kolnd-global-search__field')
  const input = createEl('input', 'kolnd-global-search__input')
  input.type = 'text'
  input.id = `kolnd-global-search-input-${searchId}`
  input.value = state.query
  input.placeholder = 'Buscar no Hub…'
  input.spellcheck = false
  input.autocomplete = 'off'
  input.setAttribute('role', 'combobox')
  input.setAttribute('aria-label', 'Busca global')
  input.setAttribute('aria-expanded', 'true')
  input.setAttribute('aria-controls', listId)
  input.setAttribute('aria-autocomplete', 'list')
  const escKbd = createEl('kbd', 'kolnd-global-search__kbd', 'Esc')
  escKbd.setAttribute('aria-hidden', 'true')
  field.append(input, escKbd)
  panel.append(field)

  const resultsHost = createEl('div', 'kolnd-global-search__results')
  panel.append(resultsHost)

  const footer = createEl('div', 'kolnd-global-search__footer')
  footer.append(
    createEl('p', 'kolnd-global-search__hints', '↑ ↓ navegar · Enter abrir · Esc fechar')
  )
  panel.append(footer)
  root.append(backdrop, panel)

  function resultOptionId(index) {
    return `kolnd-global-search-option-${searchId}-${index}`
  }

  function resultLabel(kind) {
    return kind === 'subtab' ? 'Sub-aba' : 'Página'
  }

  function updateSelection() {
    const options = resultsHost.querySelectorAll('[role="option"]')
    let activeId = null
    for (let index = 0; index < options.length; index += 1) {
      const option = options[index]
      const active = index === state.activeIndex
      option.setAttribute('aria-selected', active ? 'true' : 'false')
      option.classList.toggle('kolnd-global-search__option--active', active)
      if (active) activeId = option.id
    }
    if (activeId) input.setAttribute('aria-activedescendant', activeId)
    else input.removeAttribute('aria-activedescendant')
  }

  function renderResults() {
    while (resultsHost.firstChild) resultsHost.removeChild(resultsHost.firstChild)
    state.results = filterNavigationSearch(state.query)
    if (state.activeIndex >= state.results.length) state.activeIndex = 0
    if (state.results.length === 0) {
      input.removeAttribute('aria-activedescendant')
      input.removeAttribute('aria-controls')
      const trimmed = state.query.trim()
      const message = trimmed
        ? `Nada encontrado para '${trimmed}'`
        : 'Digite para buscar páginas e abas…'
      const empty = createEl('p', 'kolnd-global-search__empty', message)
      empty.setAttribute('role', 'status')
      resultsHost.append(empty)
      return
    }

    input.setAttribute('aria-controls', listId)
    const list = createEl('ul', 'kolnd-global-search__list')
    list.id = listId
    list.setAttribute('role', 'listbox')
    list.setAttribute('aria-label', 'Resultados da busca')
    state.results.forEach((result, index) => {
      const option = createEl('li', 'kolnd-global-search__option')
      option.id = resultOptionId(index)
      option.dataset.searchResult = result.id
      option.setAttribute('role', 'option')
      option.setAttribute('aria-selected', 'false')

      const textWrap = createEl('span', 'kolnd-global-search__option-text')
      textWrap.append(createEl('span', 'kolnd-global-search__option-label', result.label))
      if (result.subtitle) {
        textWrap.append(createEl('span', 'kolnd-global-search__option-subtitle', result.subtitle))
      }
      const badge = createEl('span', 'kolnd-global-search__option-badge', resultLabel(result.kind))
      option.append(textWrap, badge)

      const onMouseDown = (event) => {
        if (typeof event.preventDefault === 'function') event.preventDefault()
      }
      const onClick = () => choose(result)
      const onMouseEnter = () => {
        state.activeIndex = index
        updateSelection()
      }
      option.addEventListener('mousedown', onMouseDown)
      option.addEventListener('click', onClick)
      option.addEventListener('mouseenter', onMouseEnter)
      listeners.push(() => {
        option.removeEventListener('mousedown', onMouseDown)
        option.removeEventListener('click', onClick)
        option.removeEventListener('mouseenter', onMouseEnter)
      })
      list.append(option)
    })
    resultsHost.append(list)
    updateSelection()
  }

  function choose(result) {
    if (state.destroyed) return false
    const target = resolveNavigationTarget(result)
    if (!target) return false
    close('select')
    if (typeof options.onNavigate === 'function') {
      options.onNavigate(target.page, {
        iaTab: target.iaTab,
        absolemTab: target.absolemTab,
        source: 'search'
      })
    }
    return true
  }

  function setQuery(value) {
    if (state.destroyed) return
    const next = typeof value === 'string' ? value : String(value ?? '')
    state.query = next
    if (input.value !== next) input.value = next
    state.activeIndex = 0
    renderResults()
  }

  function onRootKeyDown(event) {
    if (!event || typeof event.key !== 'string' || state.destroyed) return
    if (event.key === 'Escape') {
      if (typeof event.preventDefault === 'function') event.preventDefault()
      if (typeof event.stopPropagation === 'function') event.stopPropagation()
      close('escape')
      return
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      if (state.results.length === 0) return
      if (typeof event.preventDefault === 'function') event.preventDefault()
      const delta = event.key === 'ArrowDown' ? 1 : -1
      state.activeIndex = (state.activeIndex + delta + state.results.length) % state.results.length
      updateSelection()
      return
    }
    if (event.key === 'Home' || event.key === 'End') {
      if (state.results.length === 0) return
      if (typeof event.preventDefault === 'function') event.preventDefault()
      state.activeIndex = event.key === 'Home' ? 0 : state.results.length - 1
      updateSelection()
      return
    }
    if (event.key === 'Enter') {
      if (state.results.length === 0) return
      if (typeof event.preventDefault === 'function') event.preventDefault()
      const active = state.results[Math.min(state.activeIndex, state.results.length - 1)]
      if (active) choose(active)
    }
  }

  const onInput = () => setQuery(input.value)
  input.addEventListener('input', onInput)
  input.addEventListener('change', onInput)
  listeners.push(() => {
    input.removeEventListener('input', onInput)
    input.removeEventListener('change', onInput)
  })
  const onRootKeyDownBound = (event) => onRootKeyDown(event)
  root.addEventListener('keydown', onRootKeyDownBound)
  listeners.push(() => root.removeEventListener('keydown', onRootKeyDownBound))

  function focus() {
    if (state.destroyed || typeof input.focus !== 'function') return false
    try {
      input.focus()
      return true
    } catch {
      return false
    }
  }

  function destroy() {
    if (state.destroyed) return
    state.destroyed = true
    for (const remove of listeners) remove()
    listeners.length = 0
    state.results = []
    if (root.parentNode) root.parentNode.removeChild(root)
  }

  function close(reason = 'close') {
    if (state.destroyed) return false
    destroy()
    if (typeof options.onClose === 'function') {
      try {
        options.onClose(reason)
      } catch {
        // callback do shell nunca derruba a busca
      }
    }
    return true
  }

  renderResults()
  const targetContainer = options.container ?? doc.body
  if (targetContainer && typeof targetContainer.append === 'function') {
    targetContainer.append(root)
  }
  focus()

  return {
    getElement: () => root,
    getInput: () => input,
    getResults: () => [...state.results],
    getActiveIndex: () => state.activeIndex,
    getQuery: () => state.query,
    setQuery,
    focus,
    close,
    destroy
  }
}
