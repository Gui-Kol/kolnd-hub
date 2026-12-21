// Testes de lógica pura da navegação principal (Task 22): topbar, mega menu,
// busca e continuidade do controle local (Absolem → IA > Absolem).

import test from 'node:test'
import assert from 'node:assert/strict'

import {
  CONTROL_PAGE_IDS,
  MAIN_NAV_ITEMS,
  MAIN_PAGE_IDS,
  MEGA_MENU_NAV_ITEMS,
  SEARCH_TARGETS,
  buildIaSubmenuItems,
  buildMegaMenuNavItems,
  createNavIcon,
  filterNavigationSearch,
  handleControlPageOpen,
  isControlPage,
  isMainPage,
  navigateToTarget,
  normalizeNavigationText,
  resolveControlNavigation,
  resolveNavigationTarget,
  resolvePageTarget
} from './navigation.mjs'
import { createTopbar, resolveTopbarActivePage } from './topbar.mjs'
import { GLOBAL_SEARCH_CLASS, createGlobalSearch } from './globalSearch.mjs'
import { createFakeDocument } from '../test/fakeDom.mjs'

test('topbar mostra IA no lugar de Absolem e mantém a ordem das demais páginas', () => {
  assert.deepEqual(
    MAIN_NAV_ITEMS.map((item) => item.id),
    ['biblioteca', 'chat', 'inicializacao', 'ia', 'settings']
  )
  assert.equal(MAIN_NAV_ITEMS.find((item) => item.id === 'ia').label, 'IA')
  assert.equal(
    MAIN_NAV_ITEMS.some((item) => item.id === 'absolem' || item.label === 'Absolem'),
    false
  )
  assert.equal(isMainPage('ia'), true)
  assert.equal(isMainPage('absolem'), false)
})

test('mega menu inclui IA no lugar de Absolem, aceita o nome do PC e agrupa o Organizador sob IA', () => {
  const ids = MEGA_MENU_NAV_ITEMS.map((item) => item.id)
  assert.deepEqual(ids, ['dashboard', 'biblioteca', 'chat', 'inicializacao', 'ia', 'settings'])
  assert.equal(
    MEGA_MENU_NAV_ITEMS.some((item) => item.id === 'organizador'),
    false
  )
  const ia = MEGA_MENU_NAV_ITEMS.find((item) => item.id === 'ia')
  assert.equal(ia.label, 'IA')
  assert.equal(ia.description, 'Absolem e OpenCode')
  assert.equal(ia.page, 'ia')
  assert.equal(ia.children.length, 1)
  const organizador = ia.children.find((item) => item.id === 'organizador')
  assert.equal(organizador.page, 'organizador')
  assert.match(organizador.description, /Kanban/)
  assert.equal(organizador.iaTab, null)
  assert.equal(organizador.absolemTab, null)
  assert.equal(
    MEGA_MENU_NAV_ITEMS.some((item) => item.id === 'absolem' || item.label === 'Absolem'),
    false
  )
  const customized = buildMegaMenuNavItems({ pcName: 'PC da Sala' })
  assert.equal(customized.find((item) => item.id === 'inicializacao').label, 'PC da Sala')
  assert.equal(customized.find((item) => item.id === 'ia').label, 'IA')
  assert.equal(buildMegaMenuNavItems({ pcName: '   ' }).find((item) => item.id === 'inicializacao').label, 'Meu PC')
  assert.equal(buildMegaMenuNavItems().find((item) => item.id === 'inicializacao').label, 'Meu PC')
  const submenu = buildIaSubmenuItems()
  assert.deepEqual(
    submenu.map((item) => item.id),
    ['organizador']
  )
  assert.notEqual(submenu[0], ia.children[0])
})

test('resolvePageTarget mantém absolem como alias de IA + sub-aba Absolem', () => {
  assert.deepEqual(resolvePageTarget('absolem'), {
    page: 'ia',
    iaTab: 'absolem',
    absolemTab: null
  })
  assert.deepEqual(resolvePageTarget('organizador'), {
    page: 'organizador',
    iaTab: null,
    absolemTab: null
  })
  assert.equal(isMainPage('organizador'), true)
  assert.deepEqual(resolvePageTarget('ia'), { page: 'ia', iaTab: null, absolemTab: null })
  assert.deepEqual(resolvePageTarget('biblioteca'), {
    page: 'biblioteca',
    iaTab: null,
    absolemTab: null
  })
  assert.equal(resolvePageTarget('chat-invalido'), null)
  assert.equal(resolvePageTarget(null), null)
})

test('resolveNavigationTarget valida sub-abas e alvos de busca', () => {
  assert.deepEqual(resolveNavigationTarget('ia'), { page: 'ia', iaTab: null, absolemTab: null })
  assert.deepEqual(resolveNavigationTarget({ page: 'ia', iaTab: 'opencode' }), {
    page: 'ia',
    iaTab: 'opencode',
    absolemTab: null
  })
  assert.deepEqual(resolveNavigationTarget({ page: 'ia', iaTab: 'invalida' }), {
    page: 'ia',
    iaTab: 'absolem',
    absolemTab: null
  })
  assert.equal(resolveNavigationTarget({ page: 'desconhecida' }), null)
  assert.equal(resolveNavigationTarget(42), null)
})

test('contrato do controle local permanece espelhado e proíbe chat', () => {
  assert.deepEqual(CONTROL_PAGE_IDS, [
    'dashboard',
    'biblioteca',
    'inicializacao',
    'absolem',
    'organizador',
    'settings'
  ])
  assert.equal(isControlPage('absolem'), true)
  assert.equal(isControlPage('organizador'), true)
  assert.equal(isControlPage('chat'), false)
  assert.equal(isControlPage('ia'), false)
  assert.equal(isControlPage(null), false)
})

test('resolveControlNavigation converte page.open absolem em IA > Absolem', () => {
  assert.deepEqual(resolveControlNavigation({ kind: 'page.open', page: 'absolem' }), {
    page: 'ia',
    iaTab: 'absolem',
    absolemTab: null
  })
  assert.deepEqual(resolveControlNavigation({ kind: 'page.open', page: 'organizador' }), {
    page: 'organizador',
    iaTab: null,
    absolemTab: null
  })
  assert.deepEqual(resolveControlNavigation({ kind: 'page.open', page: 'biblioteca' }), {
    page: 'biblioteca',
    iaTab: null,
    absolemTab: null
  })
  assert.equal(resolveControlNavigation({ kind: 'page.open', page: 'chat' }), null)
  assert.equal(resolveControlNavigation({ kind: 'page.open', page: 'x' }), null)
  assert.equal(resolveControlNavigation({ kind: 'settings.open', page: 'absolem' }), null)
  assert.equal(resolveControlNavigation(null), null)
})

test('normalização de busca ignora acentos e caixa', () => {
  assert.equal(normalizeNavigationText('  Configurações  '), 'configuracoes')
  assert.equal(normalizeNavigationText('Inteligência Artificial'), 'inteligencia artificial')
  assert.equal(normalizeNavigationText(null), '')
})

test('busca acha IA, Absolem e OpenCode com destino correto', () => {
  assert.deepEqual(filterNavigationSearch(''), [])
  assert.deepEqual(filterNavigationSearch('   '), [])

  const iaResults = filterNavigationSearch('ia')
  assert.equal(iaResults[0].id, 'ia')
  assert.equal(iaResults[0].page, 'ia')
  assert.equal(iaResults[0].iaTab, 'absolem')
  assert.equal(
    iaResults.some((result) => result.id === 'ia-absolem'),
    true
  )
  assert.equal(
    iaResults.some((result) => result.id === 'ia-opencode'),
    true
  )

  const absolem = filterNavigationSearch('absolem')
  assert.equal(absolem[0].id, 'ia-absolem')
  assert.equal(
    absolem.some((result) => result.id === 'ia'),
    true
  )

  const opencode = filterNavigationSearch('opencode')
  assert.equal(opencode[0].id, 'ia-opencode')
  assert.equal(opencode[0].kind, 'subtab')
  assert.equal(opencode[0].page, 'ia')
  assert.equal(opencode[0].iaTab, 'opencode')
  assert.equal(
    opencode.some((result) => result.id === 'ia'),
    true
  )

  const config = filterNavigationSearch('configuracoes')
  assert.equal(config[0].id, 'settings')
  assert.equal(config[0].page, 'settings')

  const organizer = filterNavigationSearch('kanban')
  assert.equal(organizer[0].id, 'organizador')
  assert.equal(organizer[0].page, 'organizador')

  const pcName = filterNavigationSearch('meu pc')
  assert.equal(
    pcName.some((result) => result.id === 'inicializacao'),
    true
  )

  const limited = filterNavigationSearch('a', { limit: 2 })
  assert.equal(limited.length, 2)
  assert.equal(filterNavigationSearch('a', { limit: 99 }).length <= 8, true)
  assert.equal(SEARCH_TARGETS.length >= 3, true)
})

test('navigateToTarget aplica sub-aba no controlador da página IA', () => {
  const calls = []
  const selected = []
  const target = navigateToTarget(
    { page: 'ia', iaTab: 'opencode' },
    {
      navigate: (page, details) => calls.push([page, details]),
      iaPage: { selectTab: (tab, opts) => selected.push([tab, opts]) }
    }
  )
  assert.deepEqual(target, { page: 'ia', iaTab: 'opencode', absolemTab: null })
  assert.deepEqual(calls, [['ia', { iaTab: 'opencode', absolemTab: null, source: 'ui' }]])
  assert.deepEqual(selected, [['opencode', { focus: false, source: 'ui' }]])
})

test('topbar tem IA no lugar de Absolem/Organizador, navega, busca, abre o menu e marca a página ativa', () => {
  const doc = createFakeDocument()
  const container = doc.createElement('div')
  const clicks = []
  const topbar = createTopbar({
    doc,
    container,
    currentPage: 'organizador',
    menuOpen: true,
    menuId: 'menu-teste',
    onNavigate: (page) => clicks.push(`nav:${page}`),
    onOpenSearch: () => clicks.push('search'),
    onToggleMenu: () => clicks.push('menu')
  })
  assert.equal(container.children[0], topbar.getElement())
  assert.equal(resolveTopbarActivePage('organizador'), 'ia')
  assert.equal(resolveTopbarActivePage('absolem'), 'ia')
  assert.equal(resolveTopbarActivePage('desconhecida'), null)

  const navButtons = topbar.getElement().querySelectorAll('.kolnd-topbar__item')
  assert.deepEqual(
    navButtons.map((item) => item.dataset.navId),
    ['biblioteca', 'chat', 'inicializacao', 'ia', 'settings']
  )
  assert.equal(
    navButtons.some((item) => item.dataset.navId === 'organizador' || item.dataset.navId === 'absolem'),
    false
  )
  assert.equal(
    topbar
      .getElement()
      .querySelectorAll('button')
      .some((item) => item.getAttribute('data-topbar-action') === 'organizador'),
    false
  )
  const iaButton = navButtons.find((item) => item.dataset.navId === 'ia')
  assert.equal(iaButton.getAttribute('aria-current'), 'page')
  assert.equal(iaButton.classList.contains('kolnd-topbar__item--active'), true)
  navButtons.find((item) => item.dataset.navId === 'biblioteca').click()
  iaButton.click()
  assert.deepEqual(clicks, ['nav:biblioteca', 'nav:ia'])

  const searchButton = topbar
    .getElement()
    .querySelectorAll('button')
    .find((item) => item.getAttribute('data-topbar-action') === 'search')
  assert.ok(searchButton)
  assert.equal(searchButton.getAttribute('aria-label'), 'Buscar no Hub (atalho /)')
  searchButton.click()
  assert.deepEqual(clicks, ['nav:biblioteca', 'nav:ia', 'search'])

  const menuButton = topbar
    .getElement()
    .querySelectorAll('button')
    .find((item) => item.getAttribute('data-topbar-action') === 'menu')
  assert.ok(menuButton)
  assert.equal(menuButton.getAttribute('aria-expanded'), 'true')
  assert.equal(menuButton.getAttribute('aria-controls'), 'menu-teste')
  assert.equal(menuButton.classList.contains('kolnd-topbar__action--active'), true)
  menuButton.click()
  assert.deepEqual(clicks, ['nav:biblioteca', 'nav:ia', 'search', 'menu'])

  assert.deepEqual(topbar.getState(), { currentPage: 'ia', menuOpen: true })
  topbar.setMenuOpen(false)
  assert.equal(menuButton.getAttribute('aria-expanded'), 'false')
  assert.equal(menuButton.classList.contains('kolnd-topbar__action--active'), false)
  assert.equal(iaButton.getAttribute('aria-current'), 'page')
  topbar.setCurrentPage('biblioteca')
  assert.equal(iaButton.getAttribute('aria-current'), null)
  assert.equal(iaButton.classList.contains('kolnd-topbar__item--active'), false)
  const bibliotecaButton = navButtons.find((item) => item.dataset.navId === 'biblioteca')
  assert.equal(bibliotecaButton.getAttribute('aria-current'), 'page')
  topbar.setCurrentPage('invalida')
  assert.equal(bibliotecaButton.getAttribute('aria-current'), null)
  assert.deepEqual(topbar.getState(), { currentPage: null, menuOpen: false })

  topbar.setMenuOpen(true)
  assert.equal(menuButton.getAttribute('aria-expanded'), 'true')
  topbar.destroy()
  assert.equal(topbar.getElement().parentNode, null)
  topbar.setCurrentPage('ia')
  topbar.setMenuOpen(false)
  topbar.destroy()
  assert.deepEqual(topbar.getState(), { currentPage: null, menuOpen: true })
})

test('createTopbar e createNavIcon validam document e caem no ícone padrão', () => {
  assert.throws(() => createTopbar(), /precisa de um document/)
  const doc = createFakeDocument()
  const noCallbacks = createTopbar({ doc, currentPage: 'invalida' })
  assert.equal(noCallbacks.getElement().querySelectorAll('[data-topbar-action]').length, 0)
  assert.equal(noCallbacks.getState().currentPage, null)
  noCallbacks.getElement().querySelector('[data-nav-id="biblioteca"]').click()
  noCallbacks.destroy()

  const alias = createNavIcon(doc, 'list-checks')
  assert.equal(alias.tagName, 'SVG')
  assert.equal(alias.getAttribute('aria-hidden'), 'true')
  const fallback = createNavIcon(doc, 'icone-desconhecido', 'classe-x')
  assert.equal(fallback.getAttribute('class'), 'classe-x')
  assert.equal(fallback.children.length, 2)
})

test('navegação aplica sub-aba IA sem derrubar quando o controlador lança', () => {
  assert.deepEqual(resolveNavigationTarget('absolem'), {
    page: 'ia',
    iaTab: 'absolem',
    absolemTab: null
  })
  assert.equal(resolveNavigationTarget('inexistente'), null)
  assert.deepEqual(
    resolveNavigationTarget({ page: 'ia', iaTab: 'absolem', absolemTab: 'historico' }),
    { page: 'ia', iaTab: 'absolem', absolemTab: 'historico' }
  )
  assert.deepEqual(resolveNavigationTarget({ page: 'ia', iaTab: '' }), {
    page: 'ia',
    iaTab: null,
    absolemTab: null
  })
  const calls = []
  const result = navigateToTarget(
    { page: 'ia', iaTab: 'opencode' },
    {
      navigate: (page, details) => calls.push([page, details]),
      iaPage: {
        selectTab: () => {
          throw new Error('controlador indisponível')
        }
      }
    }
  )
  assert.deepEqual(result, { page: 'ia', iaTab: 'opencode', absolemTab: null })
  assert.deepEqual(calls, [['ia', { iaTab: 'opencode', absolemTab: null, source: 'ui' }]])
  assert.equal(navigateToTarget('pagina-invalida'), null)
  assert.deepEqual(
    navigateToTarget('biblioteca', { source: 'megamenu' }),
    { page: 'biblioteca', iaTab: null, absolemTab: null }
  )
})

test('pedido de aba do Absolem (controle) navega para IA e abre a sub-aba Absolem', () => {
  const calls = []
  const selected = []
  const resolved = handleControlPageOpen(
    { kind: 'page.open', page: 'absolem' },
    {
      navigate: (page, details) => calls.push([page, details]),
      iaPage: { selectTab: (tab, opts) => selected.push([tab, opts]) }
    }
  )
  assert.deepEqual(resolved, { page: 'ia', iaTab: 'absolem', absolemTab: null })
  assert.deepEqual(calls, [['ia', { iaTab: 'absolem', absolemTab: null, source: 'control' }]])
  assert.deepEqual(selected, [['absolem', { focus: false, source: 'control' }]])

  const organizerCalls = []
  const organizerSelected = []
  const organizer = handleControlPageOpen(
    { kind: 'page.open', page: 'organizador' },
    {
      navigate: (page, details) => organizerCalls.push([page, details]),
      iaPage: { selectTab: (tab) => organizerSelected.push(tab) }
    }
  )
  assert.deepEqual(organizer, { page: 'organizador', iaTab: null, absolemTab: null })
  assert.deepEqual(organizerCalls, [
    ['organizador', { iaTab: null, absolemTab: null, source: 'control' }]
  ])
  assert.deepEqual(organizerSelected, [])

  // Páginas proibidas/inválidas não navegam nem trocam de sub-aba.
  let navigated = false
  let selectedTab = false
  assert.equal(
    handleControlPageOpen(
      { kind: 'page.open', page: 'chat' },
      {
        navigate: () => {
          navigated = true
        },
        iaPage: {
          selectTab: () => {
            selectedTab = true
          }
        }
      }
    ),
    null
  )
  assert.equal(navigated, false)
  assert.equal(selectedTab, false)
})

test('busca global exige document e renderiza estado vazio e resultados', () => {
  assert.throws(() => createGlobalSearch(), /precisa de um document/)
  const doc = createFakeDocument()
  const container = doc.createElement('div')
  const closed = []
  const navigated = []
  const search = createGlobalSearch({
    doc,
    container,
    onNavigate: (page, details) => navigated.push([page, details]),
    onClose: (reason) => closed.push(reason)
  })
  const root = search.getElement()
  assert.equal(container.children[0], root)
  assert.equal(root.className, GLOBAL_SEARCH_CLASS)
  assert.equal(root.getAttribute('role'), 'presentation')
  assert.match(root.dataset.kolndGlobalSearch, /^\d+$/)
  assert.equal(search.getQuery(), '')
  assert.deepEqual(search.getResults(), [])
  const input = search.getInput()
  assert.equal(input.placeholder, 'Buscar no Hub…')
  assert.equal(input.getAttribute('role'), 'combobox')
  assert.equal(input.getAttribute('aria-label'), 'Busca global')
  assert.equal(input.getAttribute('aria-expanded'), 'true')
  assert.equal(input.getAttribute('aria-controls'), null)
  const empty = root.querySelector('[role="status"]')
  assert.equal(empty.textContent, 'Digite para buscar páginas e abas…')
  assert.equal(root.querySelector('.kolnd-global-search__hints').textContent, '↑ ↓ navegar · Enter abrir · Esc fechar')
  assert.equal(root.querySelector('.kolnd-global-search__backdrop').getAttribute('aria-label'), 'Fechar busca')

  search.setQuery('ia')
  assert.equal(search.getQuery(), 'ia')
  assert.equal(input.value, 'ia')
  const options = root.querySelectorAll('[role="option"]')
  assert.equal(options.length > 0, true)
  assert.equal(options[0].getAttribute('aria-selected'), 'true')
  assert.equal(options[0].classList.contains('kolnd-global-search__option--active'), true)
  assert.equal(input.getAttribute('aria-activedescendant'), options[0].id)
  const subOption = options.find((option) => option.dataset.searchResult === 'ia-opencode')
  assert.ok(subOption)
  assert.equal(subOption.querySelector('.kolnd-global-search__option-badge').textContent, 'Sub-aba')
  const pageOption = options.find((option) => option.dataset.searchResult === 'biblioteca')
  assert.equal(pageOption, undefined)
  const iaOption = options.find((option) => option.dataset.searchResult === 'ia')
  assert.equal(iaOption.querySelector('.kolnd-global-search__option-badge').textContent, 'Página')
  assert.match(iaOption.textContent, /Absolem e OpenCode/)

  search.setQuery('zzzzzz')
  assert.equal(root.querySelectorAll('[role="option"]').length, 0)
  assert.equal(root.querySelector('[role="status"]').textContent, "Nada encontrado para 'zzzzzz'")
  assert.equal(input.getAttribute('aria-activedescendant'), null)
  assert.equal(input.getAttribute('aria-controls'), null)

  search.setQuery(123)
  assert.equal(search.getQuery(), '123')
  search.setQuery(null)
  assert.equal(search.getQuery(), '')
  assert.equal(input.value, '')

  // input/change disparam a mesma atualização de consulta.
  input.value = 'open'
  input.dispatch('input')
  assert.equal(search.getQuery(), 'open')
  assert.equal(root.querySelectorAll('[role="option"]').length > 0, true)
  input.value = 'chat'
  input.dispatch('change')
  assert.equal(search.getQuery(), 'chat')
  search.destroy()
  search.destroy()
  assert.equal(container.children.length, 0)
  assert.equal(search.focus(), false)
  assert.equal(search.close('x'), false)
})

test('busca global navega por teclado, escolhe resultado e fecha com motivo', () => {
  const doc = createFakeDocument()
  const closed = []
  const navigated = []
  const search = createGlobalSearch({
    doc,
    initialQuery: 'ia',
    onClose: (reason) => closed.push(reason),
    onNavigate: (page, details) => navigated.push([page, details])
  })
  const root = search.getElement()
  const input = search.getInput()
  assert.equal(doc.body.children[0], root)

  // Evento inválido é ignorado sem alterar o índice ativo.
  root.dispatch('keydown', { key: 123 })
  assert.equal(search.getActiveIndex(), 0)

  const count = search.getResults().length
  const downEvent = root.dispatch('keydown', { key: 'ArrowDown' })
  assert.equal(downEvent.defaultPrevented, true)
  assert.equal(search.getActiveIndex(), 1)
  const upEvent = root.dispatch('keydown', { key: 'ArrowUp' })
  assert.equal(upEvent.defaultPrevented, true)
  assert.equal(search.getActiveIndex(), 0)
  root.dispatch('keydown', { key: 'ArrowUp' })
  assert.equal(search.getActiveIndex(), count - 1)
  root.dispatch('keydown', { key: 'Home' })
  assert.equal(search.getActiveIndex(), 0)
  const endEvent = root.dispatch('keydown', { key: 'End' })
  assert.equal(endEvent.defaultPrevented, true)
  assert.equal(search.getActiveIndex(), count - 1)

  // Hover/troca de seleção e mousedown sem navegar.
  const options = root.querySelectorAll('[role="option"]')
  options[1].dispatch('mouseenter')
  assert.equal(search.getActiveIndex(), 1)
  assert.equal(options[1].getAttribute('aria-selected'), 'true')
  assert.equal(options[0].getAttribute('aria-selected'), 'false')
  const mouseDown = {}
  options[1].dispatch('mousedown', mouseDown)
  assert.equal(options[1].getAttribute('aria-selected'), 'true')

  root.dispatch('keydown', { key: 'Home' })
  const enterEvent = root.dispatch('keydown', { key: 'Enter' })
  assert.equal(enterEvent.defaultPrevented, true)
  assert.equal(closed[0], 'select')
  assert.deepEqual(navigated[0], [
    'ia',
    { iaTab: 'absolem', absolemTab: null, source: 'search' }
  ])
  assert.equal(root.parentNode, null)
  assert.equal(search.focus(), false)
  assert.equal(search.close('depois'), false)
})

test('busca global escolhe por clique, fecha por Esc/backdrop e tolera callback que lança', () => {
  const doc = createFakeDocument()
  const closed = []
  const search = createGlobalSearch({
    doc,
    initialQuery: 'absolem',
    onClose: (reason) => {
      closed.push(reason)
      throw new Error('callback com erro')
    }
  })
  const root = search.getElement()
  const option = root.querySelector('[data-search-result="ia-absolem"]')
  assert.ok(option)
  assert.doesNotThrow(() => option.click())
  assert.deepEqual(closed, ['select'])
  assert.equal(root.parentNode, null)

  const backdropClosed = []
  const second = createGlobalSearch({
    doc,
    container: doc.createElement('div'),
    onClose: (reason) => backdropClosed.push(reason)
  })
  second.getElement().querySelector('[data-search-action="backdrop"]').click()
  assert.deepEqual(backdropClosed, ['backdrop'])

  const thirdClosed = []
  const third = createGlobalSearch({
    doc,
    initialQuery: 'chat',
    onClose: (reason) => thirdClosed.push(reason)
  })
  const keyEvent = third.getElement().dispatch('keydown', { key: 'Escape' })
  assert.equal(keyEvent.defaultPrevented, true)
  assert.equal(keyEvent.propagationStopped, true)
  assert.deepEqual(thirdClosed, ['escape'])
  assert.equal(third.close('repetido'), false)

  // Sem callback de navegação ainda fecha; container que não é appendable não lança.
  const fourth = createGlobalSearch({ doc, initialQuery: 'chat', container: { append: 1 } })
  assert.equal(fourth.getElement().parentNode, null)
  fourth.getElement().querySelector('[role="option"]').click()
  assert.equal(fourth.getElement().parentNode, null)
  assert.equal(fourth.close(), false)

  const fifth = createGlobalSearch({ doc, container: null })
  assert.equal(doc.body.children[doc.body.children.length - 1], fifth.getElement())
  assert.equal(fifth.focus(), true)
  assert.equal(doc.activeElement, fifth.getInput())
  fifth.destroy()
  fifth.getElement().dispatch('keydown', { key: 'Escape' })
  assert.equal(doc.body.children.includes(fifth.getElement()), false)
})
