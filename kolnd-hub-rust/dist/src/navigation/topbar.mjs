// Topbar da navegação principal do Kolnd Hub (Task 22).
//
// Vanilla ESM sem dependências. A topbar usa `MAIN_NAV_ITEMS` (fonte única em
// `navigation.mjs`), onde "IA" substitui o antigo item "Absolem". O item ativo
// também reconhece o alias legado `absolem` (destaca "IA").

import { MAIN_NAV_ITEMS, resolvePageTarget } from './navigation.mjs'

export const TOPBAR_CLASS = 'kolnd-topbar'

/** Página destacada na topbar (aliases como `absolem` caem em `ia`). */
export function resolveTopbarActivePage(currentPage) {
  return resolvePageTarget(currentPage)?.page ?? null
}

/**
 * Cria a topbar principal.
 *
 * @param {{
 *   doc?: Document,
 *   currentPage?: string,
 *   onNavigate?: ((page: string) => void) | null,
 *   onOpenSearch?: (() => void) | null,
 *   onOpenOrganizer?: (() => void) | null,
 *   onEnterBigPicture?: (() => void) | null,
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
    button.textContent = item.label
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

  // Big Picture: ícone + rótulo; abaixo de 1100 px o texto some e o
  // aria-label mantém o nome acessível (mesmo comportamento do Electron).
  if (typeof options.onEnterBigPicture === 'function') {
    const bpButton = doc.createElement('button')
    bpButton.type = 'button'
    bpButton.className = 'kolnd-topbar__action kolnd-topbar__action--bigpicture'
    bpButton.dataset.topbarAction = 'big-picture'
    bpButton.setAttribute('aria-label', 'Abrir Big Picture')
    bpButton.title = 'Abrir Big Picture'
    const svg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg')
    svg.setAttribute('class', 'kolnd-topbar__icon')
    svg.setAttribute('viewBox', '0 0 16 16')
    svg.setAttribute('width', '15')
    svg.setAttribute('height', '15')
    svg.setAttribute('fill', 'currentColor')
    svg.setAttribute('aria-hidden', 'true')
    svg.setAttribute('focusable', 'false')
    const path = doc.createElementNS('http://www.w3.org/2000/svg', 'path')
    path.setAttribute(
      'd',
      'M6.5 7h-3v1.5h1v1H6v1h1v-1h1V8.5H7V7Zm7.3.6a.9.9 0 1 0 0 1.8.9.9 0 0 0 0-1.8Zm-1.9-1.4a.9.9 0 1 0 0 1.8.9.9 0 0 0 0-1.8ZM14.6 4H9.4a3 3 0 0 0-2.2 1L3 9.4A2.4 2.4 0 0 0 6.9 12l.5-.7h5.2l.5.7a2.4 2.4 0 0 0 3.9-2.6l-4.2-4.4A3 3 0 0 0 14.6 4Z'
    )
    svg.append(path)
    const bpLabel = doc.createElement('span')
    bpLabel.className = 'kolnd-topbar__bp-label'
    bpLabel.textContent = 'Big Picture'
    bpButton.append(svg, bpLabel)
    const onBpClick = () => {
      if (state.destroyed) return
      options.onEnterBigPicture()
    }
    bpButton.addEventListener('click', onBpClick)
    listeners.push(() => bpButton.removeEventListener('click', onBpClick))
    actions.append(bpButton)
  }

  if (typeof options.onOpenSearch === 'function') {
    const searchButton = doc.createElement('button')
    searchButton.type = 'button'
    searchButton.className = 'kolnd-topbar__action'
    searchButton.dataset.topbarAction = 'search'
    searchButton.setAttribute('aria-label', 'Buscar no Hub (atalho /)')
    searchButton.title = 'Buscar no Hub (atalho /)'
    const searchLabel = doc.createElement('span')
    searchLabel.textContent = 'Buscar…'
    const kbd = doc.createElement('kbd')
    kbd.className = 'kolnd-topbar__kbd'
    kbd.setAttribute('aria-hidden', 'true')
    kbd.textContent = '/'
    searchButton.append(searchLabel, kbd)
    const onClick = () => {
      if (state.destroyed) return
      options.onOpenSearch()
    }
    searchButton.addEventListener('click', onClick)
    listeners.push(() => searchButton.removeEventListener('click', onClick))
    actions.append(searchButton)
  }

  let organizerButton = null
  if (typeof options.onOpenOrganizer === 'function') {
    organizerButton = doc.createElement('button')
    organizerButton.type = 'button'
    organizerButton.className = 'kolnd-topbar__action kolnd-topbar__action--organizer'
    organizerButton.dataset.topbarAction = 'organizador'
    organizerButton.setAttribute('aria-label', 'Abrir Organizador')
    organizerButton.title = 'Organizador — Kanban, plano e revisões'
    organizerButton.textContent = 'Organizador'
    const onOrganizerClick = () => {
      if (state.destroyed) return
      options.onOpenOrganizer()
    }
    organizerButton.addEventListener('click', onOrganizerClick)
    listeners.push(() => organizerButton.removeEventListener('click', onOrganizerClick))
    actions.append(organizerButton)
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
    menuButton.textContent = 'Mais'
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
    if (organizerButton) {
      const active = state.currentPage === 'organizador'
      if (active) organizerButton.setAttribute('aria-current', 'page')
      else organizerButton.removeAttribute('aria-current')
      organizerButton.classList.toggle('kolnd-topbar__action--active', active)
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
