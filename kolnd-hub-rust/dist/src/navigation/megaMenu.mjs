// Mega menu ("Mais") da navegação principal do Kolnd Hub (Task 22).
//
// Vanilla ESM sem dependências. Reutiliza `MEGA_MENU_NAV_ITEMS` de
// `navigation.mjs` (com "IA" no lugar de "Absolem") e ações reais do app:
// Buscar no Hub e Encerrar Hub (opcional). Não é modal:
// sem scrim e sem focus trap; o shell fecha no Esc/clique fora e devolve o foco.

import {
  IA_SUBMENU_LABEL,
  buildMegaMenuNavItems,
  createNavIcon,
  resolvePageTarget
} from './navigation.mjs'

export const MEGA_MENU_CLASS = 'kolnd-megamenu'

/**
 * Cria o mega menu.
 *
 * @param {{
 *   doc?: Document,
 *   id?: string,
 *   currentPage?: string,
 *   pcName?: string | null,
 *   version?: string | null,
 *   onNavigate?: ((page: string) => void) | null,
 *   onOpenSearch?: (() => void) | null,
 *   onExit?: (() => void) | null,
 *   onClose?: (() => void) | null,
 *   container?: Element | null
 * }} [options]
 */
export function createMegaMenu(options = {}) {
  const doc = options.doc ?? (typeof document !== 'undefined' ? document : null)
  if (!doc) throw new TypeError('createMegaMenu precisa de um document')

  const state = {
    currentPage: resolvePageTarget(options.currentPage ?? 'biblioteca')?.page ?? null,
    destroyed: false
  }
  const navButtons = new Map()
  const navItems = new Map()
  const subButtons = new Map()
  const listeners = []

  const root = doc.createElement('div')
  root.className = `${MEGA_MENU_CLASS} surface-popover`
  root.id = options.id ?? 'kolnd-megamenu'
  root.dataset.kolndMegamenu = ''
  root.setAttribute('role', 'region')
  root.setAttribute('aria-label', 'Mais opções do Hub')

  function createEl(tag, className, text) {
    const element = doc.createElement(tag)
    if (className) element.className = className
    if (typeof text === 'string') element.textContent = text
    return element
  }

  function runAfterClose(action) {
    if (state.destroyed) return
    if (typeof options.onClose === 'function') options.onClose()
    if (typeof action === 'function') action()
  }

  function createItem(item, { tone = 'default', kbd = null, icon = null, onActivate } = {}) {
    const button = doc.createElement('button')
    button.type = 'button'
    button.className = 'kolnd-megamenu__item'
    if (tone === 'danger') button.classList.add('kolnd-megamenu__item--danger')
    button.dataset.menuItem = item.id
    if (item.page) button.dataset.navigationId = item.id

    const iconTile = createEl('span', 'kolnd-megamenu__item-icon')
    iconTile.setAttribute('aria-hidden', 'true')
    iconTile.append(createNavIcon(doc, icon ?? item.icon ?? 'monitor', 'kolnd-nav-icon'))

    const textWrap = createEl('span', 'kolnd-megamenu__item-text')
    textWrap.append(createEl('span', 'kolnd-megamenu__item-label', item.label))
    if (item.description) {
      textWrap.append(createEl('span', 'kolnd-megamenu__item-description', item.description))
    }
    button.append(iconTile, textWrap)
    if (kbd) {
      const kbdEl = createEl('kbd', 'kolnd-megamenu__kbd', kbd)
      kbdEl.setAttribute('aria-hidden', 'true')
      button.append(kbdEl)
    }

    const onClick = () => runAfterClose(onActivate)
    button.addEventListener('click', onClick)
    listeners.push(() => button.removeEventListener('click', onClick))
    return button
  }

  const columns = createEl('div', 'kolnd-megamenu__columns')

  function navigateToItem(item) {
    if (typeof options.onNavigate !== 'function') return
    options.onNavigate(item.page, {
      iaTab: item.iaTab ?? null,
      absolemTab: item.absolemTab ?? null,
      source: 'megamenu'
    })
  }

  // ── Navegação ──────────────────────────────────────────────────────────
  const navColumn = createEl('section', 'kolnd-megamenu__column')
  navColumn.append(createEl('p', 'kolnd-megamenu__heading', 'Navegação'))
  const navList = createEl('div', 'kolnd-megamenu__list')
  for (const item of buildMegaMenuNavItems({ pcName: options.pcName })) {
    const button = createItem(item, {
      onActivate: () => navigateToItem(item)
    })
    navButtons.set(item.id, button)
    navItems.set(item.id, item)
    if (Array.isArray(item.children) && item.children.length > 0) {
      // Seção de IA do Absolem: sub-entradas (ex.: Organizador) agrupadas sob
      // o item IA em vez de virarem itens de nível superior.
      const group = createEl('div', 'kolnd-megamenu__group')
      group.dataset.megamenuGroup = item.id
      const subnav = createEl('div', 'kolnd-megamenu__list kolnd-megamenu__subnav')
      subnav.dataset.megamenuSubnav = item.id
      const subheading = createEl(
        'p',
        'kolnd-megamenu__heading kolnd-megamenu__subheading',
        IA_SUBMENU_LABEL
      )
      subheading.id = `${root.id}-subheading-${item.id}`
      subnav.setAttribute('role', 'group')
      subnav.setAttribute('aria-labelledby', subheading.id)
      subnav.append(subheading)
      for (const child of item.children) {
        const childButton = createItem(child, {
          onActivate: () => navigateToItem(child)
        })
        childButton.classList.add('kolnd-megamenu__item--sub')
        childButton.dataset.megamenuSubitem = child.id
        childButton.dataset.parentItem = item.id
        // Acessibilidade: botão nativo + rótulo explícito (o foco visível vem
        // de `.kolnd-megamenu__item:focus-visible` em `navigation.css`).
        childButton.setAttribute('role', 'button')
        childButton.setAttribute(
          'aria-label',
          child.description ? `${child.label}: ${child.description}` : child.label
        )
        subButtons.set(child.id, childButton)
        subnav.append(childButton)
      }
      group.append(button, subnav)
      navList.append(group)
    } else {
      navList.append(button)
    }
  }
  navColumn.append(navList)
  columns.append(navColumn)

  // ── Ações ──────────────────────────────────────────────────────────────
  const actionsColumn = createEl('section', 'kolnd-megamenu__column')
  actionsColumn.append(createEl('p', 'kolnd-megamenu__heading', 'Ações'))
  const actionsList = createEl('div', 'kolnd-megamenu__list')

  if (typeof options.onOpenSearch === 'function') {
    actionsList.append(
      createItem(
        { id: 'search', label: 'Buscar no Hub', description: 'Páginas, apps e jogos' },
        { icon: 'search', kbd: '/', onActivate: options.onOpenSearch }
      )
    )
  }
  if (typeof options.onExit === 'function') {
    actionsList.append(
      createItem(
        { id: 'exit', label: 'Encerrar Hub', description: 'Fecha tudo e encerra' },
        { tone: 'danger', icon: 'power', onActivate: options.onExit }
      )
    )
  }
  actionsColumn.append(actionsList)
  columns.append(actionsColumn)

  root.append(columns)
  if (typeof options.version === 'string' && options.version.trim()) {
    root.append(createEl('p', 'kolnd-megamenu__footer', `Kolnd Hub · v${options.version.trim()}`))
  }

  function sync() {
    for (const [id, button] of navButtons) {
      const item = navItems.get(id)
      const current = state.currentPage === id
      const hasActiveChild =
        Array.isArray(item?.children) &&
        item.children.some((child) => child.id === state.currentPage)
      if (current) button.setAttribute('aria-current', 'page')
      else button.removeAttribute('aria-current')
      button.classList.toggle('kolnd-megamenu__item--active', current || hasActiveChild)
    }
    for (const [id, button] of subButtons) {
      const active = state.currentPage === id
      if (active) button.setAttribute('aria-current', 'page')
      else button.removeAttribute('aria-current')
      button.classList.toggle('kolnd-megamenu__item--active', active)
    }
  }

  function setCurrentPage(page) {
    if (state.destroyed) return
    state.currentPage = resolvePageTarget(page)?.page ?? null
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
    navItems.clear()
    subButtons.clear()
    if (root.parentNode) root.parentNode.removeChild(root)
  }

  sync()
  if (options.container && typeof options.container.append === 'function') {
    options.container.append(root)
  }

  return {
    getElement,
    setCurrentPage,
    getState: () => ({ currentPage: state.currentPage }),
    destroy
  }
}
