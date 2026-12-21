// Topbar da navegação principal do Kolnd Hub (Task 22).
//
// Vanilla ESM sem dependências. A topbar usa `MAIN_NAV_ITEMS` (fonte única em
// `navigation.mjs`), onde "IA" substitui o antigo item "Absolem". Os aliases
// legados `absolem` e `organizador` destacam "IA" (o Organizador agora é uma
// entrada do menu de IA do Absolem no mega menu, não um botão de topo).

import { MAIN_NAV_ITEMS, createNavIcon, resolvePageTarget } from './navigation.mjs'

export const TOPBAR_CLASS = 'kolnd-topbar'

/** Página destacada na topbar (aliases `absolem` e `organizador` caem em `ia`). */
export function resolveTopbarActivePage(currentPage) {
  const resolved = resolvePageTarget(currentPage)?.page ?? null
  return resolved === 'organizador' ? 'ia' : resolved
}

/**
 * Cria a topbar principal.
 *
 * @param {{
 *   doc?: Document,
 *   currentPage?: string,
 *   onNavigate?: ((page: string) => void) | null,
 *   onOpenSearch?: (() => void) | null,
 *   onToggleMenu?: (() => void) | null,
 *   menuOpen?: boolean,
 *   menuId?: string
 * }} [options]
 */
export function createTopbar(options = {}) {
  const doc = options.doc ?? (typeof document !== 'undefined' ? document : null)
  if (!doc) throw new TypeError('createTopbar precisa de um document')

  const state = {
    currentPage: resolveTopbarActivePage(options.currentPage ?? 'biblioteca'),
    menuOpen: options.menuOpen === true,
    destroyed: false
  }
  const menuId = options.menuId ?? 'kolnd-megamenu'
  const navButtons = new Map()
  const listeners = []

  const root = doc.createElement('header')
  root.className = TOPBAR_CLASS
  root.dataset.kolndTopbar = ''

  const nav = doc.createElement('nav')
  nav.className = 'kolnd-topbar__nav'
  nav.setAttribute('aria-label', 'Navegação principal')

  for (const item of MAIN_NAV_ITEMS) {
    const button = doc.createElement('button')
    button.type = 'button'
    button.className = 'kolnd-topbar__item'
    button.dataset.navId = item.id
    const itemIcon = createNavIcon(doc, item.icon, 'kolnd-nav-icon kolnd-topbar__item-icon')
    const itemLabel = doc.createElement('span')
    itemLabel.className = 'kolnd-topbar__item-label'
    itemLabel.textContent = item.label
    button.append(itemIcon, itemLabel)
    const onClick = () => {
      if (state.destroyed) return
      if (typeof options.onNavigate === 'function') options.onNavigate(item.id)
    }
    button.addEventListener('click', onClick)
    listeners.push(() => button.removeEventListener('click', onClick))
    navButtons.set(item.id, button)
    nav.append(button)
  }
  root.append(nav)

  const actions = doc.createElement('div')
  actions.className = 'kolnd-topbar__actions'

  if (typeof options.onOpenSearch === 'function') {
    const searchButton = doc.createElement('button')
    searchButton.type = 'button'
    searchButton.className = 'kolnd-topbar__action'
    searchButton.dataset.topbarAction = 'search'
    searchButton.setAttribute('aria-label', 'Buscar no Hub (atalho /)')
    searchButton.title = 'Buscar no Hub (atalho /)'
    const searchIcon = createNavIcon(doc, 'search', 'kolnd-nav-icon kolnd-topbar__icon')
    const searchLabel = doc.createElement('span')
    searchLabel.textContent = 'Buscar…'
    const kbd = doc.createElement('kbd')
    kbd.className = 'kolnd-topbar__kbd'
    kbd.setAttribute('aria-hidden', 'true')
    kbd.textContent = '/'
    searchButton.append(searchIcon, searchLabel, kbd)
    const onClick = () => {
      if (state.destroyed) return
      options.onOpenSearch()
    }
    searchButton.addEventListener('click', onClick)
    listeners.push(() => searchButton.removeEventListener('click', onClick))
    actions.append(searchButton)
  }

  let menuButton = null
  if (typeof options.onToggleMenu === 'function') {
    menuButton = doc.createElement('button')
    menuButton.type = 'button'
    menuButton.className = 'kolnd-topbar__action'
    menuButton.dataset.topbarAction = 'menu'
    menuButton.setAttribute('aria-haspopup', 'true')
    menuButton.setAttribute('aria-expanded', state.menuOpen ? 'true' : 'false')
    menuButton.setAttribute('aria-controls', menuId)
    const menuIcon = createNavIcon(doc, 'ellipsis', 'kolnd-nav-icon kolnd-topbar__icon')
    const menuLabel = doc.createElement('span')
    menuLabel.className = 'kolnd-topbar__item-label'
    menuLabel.textContent = 'Mais'
    menuButton.append(menuIcon, menuLabel)
    const onClick = () => {
      if (state.destroyed) return
      options.onToggleMenu()
    }
    menuButton.addEventListener('click', onClick)
    listeners.push(() => menuButton.removeEventListener('click', onClick))
    actions.append(menuButton)
  }

  root.append(actions)

  function sync() {
    for (const item of MAIN_NAV_ITEMS) {
      const button = navButtons.get(item.id)
      if (!button) continue
      const active = state.currentPage === item.id
      if (active) button.setAttribute('aria-current', 'page')
      else button.removeAttribute('aria-current')
      button.classList.toggle('kolnd-topbar__item--active', active)
    }
    if (menuButton) {
      menuButton.setAttribute('aria-expanded', state.menuOpen ? 'true' : 'false')
      menuButton.classList.toggle('kolnd-topbar__action--active', state.menuOpen)
    }
  }

  function setCurrentPage(page) {
    if (state.destroyed) return
    state.currentPage = resolveTopbarActivePage(page)
    sync()
  }

  function setMenuOpen(open) {
    if (state.destroyed) return
    state.menuOpen = open === true
    sync()
  }

  function getElement() {
    return root
  }

  function destroy() {
    if (state.destroyed) return
    state.destroyed = true
    for (const remove of listeners) remove()
    listeners.length = 0
    navButtons.clear()
    if (root.parentNode) root.parentNode.removeChild(root)
  }

  sync()
  if (options.container && typeof options.container.append === 'function') {
    options.container.append(root)
  }

  return {
    getElement,
    setCurrentPage,
    setMenuOpen,
    getState: () => ({ currentPage: state.currentPage, menuOpen: state.menuOpen }),
    destroy
  }
}
