// Testes do mega menu ("Mais") da navegação principal do Kolnd Hub (Task 22).
//
// Usa o fake DOM próprio (`../test/fakeDom.mjs`) e cobre renderização das
// seções, agrupamento do Organizador sob IA, ações, estados ativos e destroy.

import test from 'node:test'
import assert from 'node:assert/strict'

import { IA_SUBMENU_LABEL, MEGA_MENU_NAV_ITEMS } from './navigation.mjs'
import { MEGA_MENU_CLASS, createMegaMenu } from './megaMenu.mjs'
import { createFakeDocument } from '../test/fakeDom.mjs'

function findButtonByMenuItem(root, id) {
  return root.querySelector(`[data-menu-item="${id}"]`)
}

test('createMegaMenu exige document', () => {
  assert.throws(() => createMegaMenu(), /precisa de um document/)
})

test('renderiza navegação, Organizador sob a seção IA, ações e rodapé de versão', () => {
  const doc = createFakeDocument()
  const container = doc.createElement('div')
  const events = []
  const menu = createMegaMenu({
    doc,
    container,
    id: 'menu-teste',
    currentPage: 'biblioteca',
    pcName: 'PC da Sala',
    version: ' 1.5.0 ',
    onNavigate: (page, details) => events.push(['navigate', page, details]),
    onOpenSearch: () => events.push(['search']),
    onExit: () => events.push(['exit']),
    onClose: () => events.push(['close'])
  })

  const root = menu.getElement()
  assert.equal(container.children[0], root)
  assert.equal(root.id, 'menu-teste')
  assert.equal(root.className, `${MEGA_MENU_CLASS} surface-popover`)
  assert.equal(root.dataset.kolndMegamenu, '')
  assert.equal(root.getAttribute('role'), 'region')
  assert.equal(root.getAttribute('aria-label'), 'Mais opções do Hub')

  const navSection = root.querySelectorAll('.kolnd-megamenu__column')[0]
  assert.equal(navSection.querySelector('.kolnd-megamenu__heading').textContent, 'Navegação')
  const topLevelIds = root
    .querySelectorAll('.kolnd-megamenu__item')
    .filter((button) => !button.classList.contains('kolnd-megamenu__item--sub'))
    .map((button) => button.dataset.menuItem)
  assert.deepEqual(topLevelIds, [
    'dashboard',
    'biblioteca',
    'chat',
    'inicializacao',
    'ia',
    'settings',
    'search',
    'exit'
  ])
  assert.equal(
    MEGA_MENU_NAV_ITEMS.some((item) => item.id === 'organizador'),
    false
  )
  assert.equal(findButtonByMenuItem(root, 'inicializacao').textContent.includes('PC da Sala'), true)
  assert.equal(findButtonByMenuItem(root, 'ia').dataset.navigationId, 'ia')
  assert.equal(
    findButtonByMenuItem(root, 'ia').textContent.includes('Absolem e OpenCode'),
    true
  )
  assert.equal(findButtonByMenuItem(root, 'search').hasAttribute('data-navigation-id'), false)
  assert.equal(findButtonByMenuItem(root, 'search').querySelector('kbd').textContent, '/')
  assert.equal(findButtonByMenuItem(root, 'search').querySelector('kbd').getAttribute('aria-hidden'), 'true')
  assert.equal(
    findButtonByMenuItem(root, 'exit').classList.contains('kolnd-megamenu__item--danger'),
    true
  )

  // Organizador é filho da seção IA do mega menu — nunca item de nível superior.
  const group = root.querySelector('[data-megamenu-group="ia"]')
  assert.ok(group)
  const subnav = group.querySelector('[data-megamenu-subnav="ia"]')
  assert.ok(subnav)
  assert.equal(subnav.getAttribute('role'), 'group')
  const subheading = subnav.querySelector('.kolnd-megamenu__subheading')
  assert.equal(subheading.textContent, IA_SUBMENU_LABEL)
  assert.equal(subnav.getAttribute('aria-labelledby'), `${root.id}-subheading-ia`)
  assert.equal(group.querySelector('[data-menu-item="ia"]'), findButtonByMenuItem(root, 'ia'))

  const organizer = group.querySelector('[data-megamenu-subitem="organizador"]')
  assert.ok(organizer)
  assert.equal(organizer.dataset.parentItem, 'ia')
  assert.equal(organizer.getAttribute('role'), 'button')
  assert.equal(organizer.getAttribute('aria-label'), 'Organizador: Kanban, plano diário e revisões')
  assert.equal(organizer.classList.contains('kolnd-megamenu__item--sub'), true)
  assert.equal(organizer.textContent.includes('Organizador'), true)
  assert.equal(
    root
      .querySelectorAll('[data-menu-item="organizador"]')
      .some((button) => !button.classList.contains('kolnd-megamenu__item--sub')),
    false
  )

  assert.equal(root.querySelector('.kolnd-megamenu__footer').textContent, 'Kolnd Hub · v1.5.0')

  // Ações: `onClose` roda antes da navegação/ação.
  organizer.click()
  assert.deepEqual(events[0], ['close'])
  assert.deepEqual(events[1], [
    'navigate',
    'organizador',
    { iaTab: null, absolemTab: null, source: 'megamenu' }
  ])
  findButtonByMenuItem(root, 'ia').click()
  assert.deepEqual(events[3], ['navigate', 'ia', { iaTab: null, absolemTab: null, source: 'megamenu' }])
  findButtonByMenuItem(root, 'search').click()
  assert.deepEqual(events.slice(4), [['close'], ['search']])
  findButtonByMenuItem(root, 'exit').click()
  assert.deepEqual(events.slice(6), [['close'], ['exit']])
})

test('estado ativo acompanha IA (incluindo filho Organizador e alias absolem)', () => {
  const doc = createFakeDocument()
  const menu = createMegaMenu({ doc, currentPage: 'ia' })
  const root = menu.getElement()
  const iaButton = findButtonByMenuItem(root, 'ia')
  const organizer = root.querySelector('[data-megamenu-subitem="organizador"]')
  const biblioteca = findButtonByMenuItem(root, 'biblioteca')

  assert.deepEqual(menu.getState(), { currentPage: 'ia' })
  assert.equal(iaButton.getAttribute('aria-current'), 'page')
  assert.equal(iaButton.classList.contains('kolnd-megamenu__item--active'), true)
  assert.equal(organizer.getAttribute('aria-current'), null)
  assert.equal(organizer.classList.contains('kolnd-megamenu__item--active'), false)
  assert.equal(biblioteca.getAttribute('aria-current'), null)

  menu.setCurrentPage('organizador')
  assert.deepEqual(menu.getState(), { currentPage: 'organizador' })
  assert.equal(iaButton.getAttribute('aria-current'), null)
  assert.equal(iaButton.classList.contains('kolnd-megamenu__item--active'), true)
  assert.equal(organizer.getAttribute('aria-current'), 'page')
  assert.equal(organizer.classList.contains('kolnd-megamenu__item--active'), true)
  assert.equal(biblioteca.getAttribute('aria-current'), null)

  menu.setCurrentPage('absolem')
  assert.deepEqual(menu.getState(), { currentPage: 'ia' })
  assert.equal(iaButton.getAttribute('aria-current'), 'page')
  assert.equal(organizer.getAttribute('aria-current'), null)
  assert.equal(organizer.classList.contains('kolnd-megamenu__item--active'), false)

  menu.setCurrentPage('pagina-invalida')
  assert.deepEqual(menu.getState(), { currentPage: null })
  assert.equal(iaButton.getAttribute('aria-current'), null)
  assert.equal(iaButton.classList.contains('kolnd-megamenu__item--active'), false)
  assert.equal(organizer.getAttribute('aria-current'), null)

  menu.setCurrentPage('biblioteca')
  assert.equal(biblioteca.getAttribute('aria-current'), 'page')
  assert.equal(biblioteca.classList.contains('kolnd-megamenu__item--active'), true)
})

test('opções mínimas, container inválido, destroy e alias de página', () => {
  const doc = createFakeDocument()
  const defaultMenu = createMegaMenu({ doc })
  assert.deepEqual(defaultMenu.getState(), { currentPage: 'biblioteca' })
  assert.equal(defaultMenu.getElement().querySelectorAll('.kolnd-megamenu__footer').length, 0)
  assert.equal(defaultMenu.getElement().querySelectorAll('.kolnd-megamenu__kbd').length, 0)
  assert.equal(
    defaultMenu.getElement().querySelectorAll('.kolnd-megamenu__item--danger').length,
    0
  )
  assert.equal(
    defaultMenu
      .getElement()
      .querySelectorAll('button')
      .some((button) => button.dataset.menuItem === 'search' || button.dataset.menuItem === 'exit'),
    false
  )
  // Sem callbacks, clicar não lança.
  defaultMenu.getElement().querySelector('[data-menu-item="chat"]').click()
  defaultMenu.getElement().querySelector('[data-megamenu-subitem="organizador"]').click()
  // Destroy sem container/destroy repetido é no-op.
  defaultMenu.destroy()
  defaultMenu.destroy()
  defaultMenu.setCurrentPage('ia')
  assert.deepEqual(defaultMenu.getState(), { currentPage: 'biblioteca' })

  const container = { append: 'nao-e-funcao' }
  const aliased = createMegaMenu({
    doc,
    container,
    currentPage: 'absolem',
    version: '   '
  })
  assert.deepEqual(aliased.getState(), { currentPage: 'ia' })
  assert.equal(aliased.getElement().parentNode, null)
  assert.equal(aliased.getElement().querySelector('.kolnd-megamenu__footer'), null)

  const parent = doc.createElement('div')
  parent.append(aliased.getElement())
  assert.equal(parent.children.length, 1)
  aliased.destroy()
  assert.equal(parent.children.length, 0)
  // Listener removido no destroy: clique posterior não dispara mais nada.
  const callsAfterDestroy = []
  const removedListener = createMegaMenu({
    doc,
    currentPage: 'biblioteca',
    onNavigate: (page) => callsAfterDestroy.push(page)
  })
  const chatButton = removedListener.getElement().querySelector('[data-menu-item="chat"]')
  removedListener.destroy()
  chatButton.click()
  assert.deepEqual(callsAfterDestroy, [])
})
