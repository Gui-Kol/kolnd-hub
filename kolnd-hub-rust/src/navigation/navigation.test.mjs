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
  buildMegaMenuNavItems,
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

test('mega menu inclui IA no lugar de Absolem e aceita o nome do PC', () => {
  const ids = MEGA_MENU_NAV_ITEMS.map((item) => item.id)
  assert.deepEqual(ids, ['dashboard', 'biblioteca', 'chat', 'inicializacao', 'ia', 'settings'])
  const ia = MEGA_MENU_NAV_ITEMS.find((item) => item.id === 'ia')
  assert.equal(ia.label, 'IA')
  assert.equal(ia.description, 'Absolem e OpenCode')
  assert.equal(ia.page, 'ia')
  assert.equal(
    MEGA_MENU_NAV_ITEMS.some((item) => item.id === 'absolem' || item.label === 'Absolem'),
    false
  )
  const customized = buildMegaMenuNavItems({ pcName: 'PC da Sala' })
  assert.equal(customized.find((item) => item.id === 'inicializacao').label, 'PC da Sala')
  assert.equal(customized.find((item) => item.id === 'ia').label, 'IA')
})

test('resolvePageTarget mantém absolem como alias de IA + sub-aba Absolem', () => {
  assert.deepEqual(resolvePageTarget('absolem'), {
    page: 'ia',
    iaTab: 'absolem',
    absolemTab: null
  })
  assert.deepEqual(resolvePageTarget('organizador'), {
    page: 'ia',
    iaTab: 'absolem',
    absolemTab: 'tasks'
  })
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
    page: 'ia',
    iaTab: 'absolem',
    absolemTab: 'tasks'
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
  assert.deepEqual(organizer, { page: 'ia', iaTab: 'absolem', absolemTab: 'tasks' })
  assert.deepEqual(organizerCalls, [
    ['ia', { iaTab: 'absolem', absolemTab: 'tasks', source: 'control' }]
  ])
  assert.deepEqual(organizerSelected, ['absolem'])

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
