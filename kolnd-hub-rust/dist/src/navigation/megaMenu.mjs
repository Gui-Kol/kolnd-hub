// Mega menu ("Mais") da navegação principal do Kolnd Hub (Task 22).
//
// Vanilla ESM sem dependências. Reutiliza `MEGA_MENU_NAV_ITEMS` de
// `navigation.mjs` (com "IA" no lugar de "Absolem") e ações reais do app:
// Big Picture (opcional), Buscar no Hub e Encerrar Hub (opcional). Não é modal:
// sem scrim e sem focus trap; o shell fecha no Esc/clique fora e devolve o foco.

import { buildMegaMenuNavItems, resolvePageTarget } from './navigation.mjs'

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
 *   onEnterBigPicture?: (() => void) | null,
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

  function createItem(item, { tone = 'default', kbd = null, onActivate } = {}) {
    const button = doc.createElement('button')
    button.type = 'button'
    button.className = 'kolnd-megamenu__item'
    if (tone === 'danger') button.classList.add('kolnd-megamenu__item--danger')
    button.dataset.menuItem = item.id
    if (item.page) button.dataset.navigationId = item.id

    const textWrap = createEl('span', 'kolnd-megamenu__item-text')
    textWrap.append(createEl('span', 'kolnd-megamenu__item-label', item.label))
    if (item.description) {
      textWrap.append(createEl('span', 'kolnd-megamenu__item-description', item.description))
    }
    button.append(textWrap)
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

  // ── Navegação ──────────────────────────────────────────────────────────
  const navColumn = createEl('section', 'kolnd-megamenu__column')
  navColumn.append(createEl('p', 'kolnd-megamenu__heading', 'Navegação'))
  const navList = createEl('div', 'kolnd-megamenu__list')
  for (const item of buildMegaMenuNavItems({ pcName: options.pcName })) {
    const button = createItem(item, {
      onActivate: () => {
        if (typeof options.onNavigate === 'function') options.onNavigate(item.page)
      }
    })
    navButtons.set(item.id, button)
    navList.append(button)
  }
  navColumn.append(navList)
  columns.append(navColumn)

  // ── Ações ──────────────────────────────────────────────────────────────
  const actionsColumn = createEl('section', 'kolnd-megamenu__column')
  actionsColumn.append(createEl('p', 'kolnd-megamenu__heading', 'Ações'))
  const actionsList = createEl('div', 'kolnd-megamenu__list')

  if (typeof options.onEnterBigPicture === 'function') {
    actionsList.append(
      createItem(
        { id: 'big-picture', label: 'Big Picture', description: 'Modo tela cheia para jogar' },
        { onActivate: options.onEnterBigPicture }
      )
    )
  }
  if (typeof options.onOpenSearch === 'function') {
    actionsList.append(
      createItem(
        { id: 'search', label: 'Buscar no Hub', description: 'Páginas, apps e jogos' },
        { kbd: '/', onActivate: options.onOpenSearch }
      )
    )
  }
  if (typeof options.onExit === 'function') {
    actionsList.append(
      createItem(
        { id: 'exit', label: 'Encerrar Hub', description: 'Fecha tudo e encerra' },
        { tone: 'danger', onActivate: options.onExit }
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
