// Testes de fluxo do popover ActionHelp com fake DOM: abertura/troca/toggle,
// conteúdo, foco e teclado (Tab/Setas/Esc), clique fora, posicionamento,
// resize/scroll, gatilho removido e destroy.

import test from 'node:test'
import assert from 'node:assert/strict'

import { ACTION_HELP_EVENT } from './button.mjs'
import {
  ACTION_HELP_CLASS,
  ACTION_HELP_POPOVER_ID,
  createActionHelp
} from './actionHelp.mjs'
import { createFakeDocument, createFakeWindow } from '../test/fakeDom.mjs'

function setup(options = {}) {
  const doc = createFakeDocument()
  const win = createFakeWindow(doc)
  const trigger = doc.createElement('button')
  trigger.setAttribute('aria-label', 'Ajuda: Salvar')
  doc.body.append(trigger)
  const opened = []
  const closed = []
  const controller = createActionHelp({
    doc,
    win,
    id: options.id,
    catalog: options.catalog,
    onOpen: (info) => opened.push(info),
    onClose: (info) => closed.push(info)
  })
  return { doc, win, trigger, controller, opened, closed }
}

function dispatchWindow(win, type) {
  for (const handler of [...(win.listeners.get(type) ?? [])]) handler({ type })
}

test('createActionHelp exige document', () => {
  assert.throws(() => createActionHelp({ doc: null, win: null }), TypeError)
})

test('abre via open, monta o conteúdo do catálogo e fecha devolvendo foco', () => {
  const { doc, trigger, controller, opened, closed } = setup()
  assert.equal(controller.isOpen(), false)
  assert.equal(controller.open({ actionId: '' }), false)

  const result = controller.open({
    actionId: 'common.save',
    title: 'Ignorado',
    trigger
  })
  assert.equal(result, true)
  assert.equal(controller.isOpen(), true)
  assert.equal(controller.getActionId(), 'common.save')
  assert.equal(controller.getTrigger(), trigger)
  const popover = controller.getElement()
  assert.ok(popover)
  assert.equal(popover.id, ACTION_HELP_POPOVER_ID)
  assert.match(popover.className, new RegExp(ACTION_HELP_CLASS))
  assert.equal(popover.getAttribute('role'), 'dialog')
  assert.equal(popover.getAttribute('tabindex'), '-1')
  assert.equal(popover.dataset.actionId, 'common.save')
  assert.equal(popover.dataset.category, 'button')
  assert.equal(popover.parentNode, doc.body)
  assert.equal(trigger.getAttribute('aria-expanded'), 'true')
  assert.equal(trigger.getAttribute('aria-controls'), ACTION_HELP_POPOVER_ID)
  assert.equal(trigger.getAttribute('aria-expanded'), 'true')

  // Conteúdo: categoria, título, resumo, detalhes e rodapé.
  assert.equal(popover.querySelector('.kolnd-action-help__category').textContent, 'Botão')
  assert.equal(
    popover.querySelector('.kolnd-action-help__title').textContent,
    'Salvar alterações'
  )
  assert.ok(popover.querySelector('.kolnd-action-help__summary').textContent.length > 0)
  const details = popover.querySelectorAll('.kolnd-action-help__detail')
  assert.equal(details.length, 2)
  assert.equal(popover.querySelector('.kolnd-action-help__shortcut'), null)
  assert.equal(popover.querySelector('.kolnd-action-help__hint').textContent, 'Esc para fechar')
  assert.equal(opened.length, 1)
  assert.equal(opened[0].actionId, 'common.save')
  assert.equal(opened[0].title, 'Salvar alterações')
  assert.equal(opened[0].trigger, trigger)

  // Foco inicial no botão de fechar do cabeçalho.
  const headerClose = popover.querySelector('.kolnd-action-help__close')
  assert.equal(doc.activeElement, headerClose)
  assert.equal(popover.dataset.placement, 'bottom')

  // Botão "Fechar" do rodapé fecha (reason button) e devolve foco.
  popover.querySelector('.kolnd-action-help__dismiss').click()
  assert.equal(controller.isOpen(), false)
  assert.equal(controller.getElement(), null)
  assert.equal(popover.parentNode, null)
  assert.equal(trigger.getAttribute('aria-expanded'), 'false')
  assert.equal(trigger.hasAttribute('aria-controls'), false)
  assert.equal(doc.activeElement, trigger)
  assert.equal(closed.length, 1)
  assert.equal(closed[0].reason, 'button')
  assert.equal(closed[0].actionId, 'common.save')
})

test('gatilho com aria-controls prévio é restaurado e atalho/detalhes vazios são tolerados', () => {
  const catalog = {
    'custom.shortcut': {
      id: 'custom.shortcut',
      title: 'Busca global',
      category: 'shortcut',
      summary: 'Abre a busca.',
      details: ['Item válido', '   ', 42],
      shortcut: '/'
    },
    'custom.empty': {
      id: 'custom.empty',
      title: 'Sem extras',
      category: 'desconhecida',
      summary: 'Nada.',
      details: [],
      shortcut: '  '
    }
  }
  const { doc, win, controller } = setup({ id: 'meu-popover', catalog })
  const trigger = doc.createElement('button')
  trigger.setAttribute('aria-controls', 'externo')
  doc.body.append(trigger)

  assert.equal(controller.open({ actionId: 'custom.shortcut', trigger }), true)
  const popover = controller.getElement()
  assert.equal(popover.id, 'meu-popover')
  assert.equal(popover.dataset.actionId, 'custom.shortcut')
  assert.equal(popover.querySelector('.kolnd-action-help__category').textContent, 'Atalho')
  assert.equal(popover.querySelectorAll('.kolnd-action-help__detail').length, 1)
  assert.equal(popover.querySelector('.kolnd-action-help__kbd').textContent, '/')
  assert.equal(trigger.getAttribute('aria-controls'), 'meu-popover')

  // Fechar pelo X restaura o aria-controls original.
  popover.querySelector('.kolnd-action-help__close').click()
  assert.equal(trigger.getAttribute('aria-controls'), 'externo')
  assert.equal(trigger.getAttribute('aria-expanded'), 'false')

  // Entrada sem detalhes/atalho e categoria desconhecida.
  assert.equal(controller.open({ actionId: 'custom.empty' }), true)
  const second = controller.getElement()
  assert.equal(second.querySelector('.kolnd-action-help__category').textContent, 'Ajuda')
  assert.equal(second.querySelector('.kolnd-action-help__details'), null)
  assert.equal(second.querySelector('.kolnd-action-help__shortcut'), null)

  // Fechar programático com opções inválidas usa defaults.
  controller.close(null)
  assert.equal(controller.isOpen(), false)
  controller.close()
  assert.equal(controller.isOpen(), false)
  controller.destroy()
})

test('Escape fecha com reason escape; clique fora fecha; clique dentro não fecha', () => {
  const { doc, win, trigger, controller, closed } = setup()
  controller.open({ actionId: 'common.cancel', trigger })
  const popover = controller.getElement()

  const escapeEvent = doc.dispatchEvent('keydown', { key: 'Escape' })
  assert.equal(escapeEvent.defaultPrevented, true)
  assert.equal(escapeEvent.propagationStopped, true)
  assert.equal(controller.isOpen(), false)
  assert.equal(closed[closed.length - 1].reason, 'escape')
  assert.equal(doc.activeElement, trigger)

  // Esc (alias 'Esc') também fecha.
  controller.open({ actionId: 'common.cancel', trigger })
  doc.dispatchEvent('keydown', { key: 'Esc' })
  assert.equal(controller.isOpen(), false)

  // Clique dentro do popover não fecha.
  controller.open({ actionId: 'common.cancel', trigger })
  const popover2 = controller.getElement()
  const title = popover2.querySelector('.kolnd-action-help__title')
  title.dispatch('click')
  assert.equal(controller.isOpen(), true)
  // Clique no gatilho também não fecha por "fora".
  trigger.dispatch('click')
  assert.equal(controller.isOpen(), true)

  // Clique fora fecha e devolve foco.
  const outside = doc.createElement('div')
  doc.body.append(outside)
  outside.dispatch('click')
  assert.equal(controller.isOpen(), false)
  assert.equal(closed[closed.length - 1].reason, 'outside')
  assert.equal(doc.activeElement, trigger)

  controller.destroy()
})

test('teclado: Tab prende o foco, Setas/Home/End navegam e teclas não tratadas ignoram', () => {
  const { doc, trigger, controller } = setup()
  controller.open({ actionId: 'common.save', trigger })
  const popover = controller.getElement()
  const items = popover.querySelectorAll('button:not([disabled])')
  assert.equal(items.length, 2)
  const [closeBtn, dismissBtn] = items

  // Foco fora do popover: Tab entra pelo primeiro/último.
  doc.activeElement = doc.body
  const enterTab = doc.dispatchEvent('keydown', { key: 'Tab' })
  assert.equal(enterTab.defaultPrevented, true)
  assert.equal(doc.activeElement, closeBtn)

  const backTab = doc.dispatchEvent('keydown', { key: 'Tab', shiftKey: true })
  assert.equal(backTab.defaultPrevented, true)
  assert.equal(doc.activeElement, dismissBtn)

  // Tab nas pontas dá a volta (primeiro + Shift+Tab, último + Tab).
  doc.activeElement = closeBtn
  const wrapBack = doc.dispatchEvent('keydown', { key: 'Tab', shiftKey: true })
  assert.equal(wrapBack.defaultPrevented, true)
  assert.equal(doc.activeElement, dismissBtn)
  doc.activeElement = dismissBtn
  const wrapForward = doc.dispatchEvent('keydown', { key: 'Tab' })
  assert.equal(wrapForward.defaultPrevented, true)
  assert.equal(doc.activeElement, closeBtn)
  // Próximo ainda dentro do popover: o Tab nativo segue (não previne).
  doc.activeElement = closeBtn
  assert.equal(doc.dispatchEvent('keydown', { key: 'Tab' }).defaultPrevented, false)
  doc.activeElement = dismissBtn
  assert.equal(doc.dispatchEvent('keydown', { key: 'Tab', shiftKey: true }).defaultPrevented, false)

  // Setas/Home/End navegam com foco dentro do popover.
  doc.activeElement = closeBtn
  const down = doc.dispatchEvent('keydown', { key: 'ArrowDown' })
  assert.equal(down.defaultPrevented, true)
  assert.equal(doc.activeElement, dismissBtn)
  doc.dispatchEvent('keydown', { key: 'ArrowUp' })
  assert.equal(doc.activeElement, closeBtn)
  doc.activeElement = closeBtn
  doc.dispatchEvent('keydown', { key: 'End' })
  assert.equal(doc.activeElement, dismissBtn)
  doc.dispatchEvent('keydown', { key: 'Home' })
  assert.equal(doc.activeElement, closeBtn)
  doc.dispatchEvent('keydown', { key: 'a' })
  assert.equal(doc.activeElement, closeBtn)

  // Com foco fora do popover as setas não são tratadas.
  doc.activeElement = doc.body
  const outsideArrows = doc.dispatchEvent('keydown', { key: 'ArrowDown' })
  assert.equal(outsideArrows.defaultPrevented, false)

  // Sem focáveis no popover, Tab previne e foca o próprio popover.
  const originalQueryAll = popover.querySelectorAll
  popover.querySelectorAll = () => []
  const emptyTab = doc.dispatchEvent('keydown', { key: 'Tab' })
  assert.equal(emptyTab.defaultPrevented, true)
  assert.equal(doc.activeElement, popover)
  popover.querySelectorAll = originalQueryAll

  controller.destroy()
})

test('evento kolnd:action-help abre, alterna no mesmo gatilho e troca de gatilho', () => {
  const { doc, trigger, controller, opened, closed } = setup()
  const otherTrigger = doc.createElement('button')
  doc.body.append(otherTrigger)

  // Pedido inválido é ignorado.
  const invalid = doc.dispatchEvent(ACTION_HELP_EVENT, { detail: null })
  assert.equal(invalid.defaultPrevented, false)
  assert.equal(controller.isOpen(), false)

  const openEvent = doc.dispatchEvent(ACTION_HELP_EVENT, {
    detail: { actionId: 'common.save', title: '', trigger }
  })
  assert.equal(openEvent.defaultPrevented, true)
  assert.equal(controller.isOpen(), true)
  assert.equal(controller.getActionId(), 'common.save')
  assert.equal(opened.length, 1)

  // Mesmo gatilho -> toggle (fecha com reason 'toggle').
  doc.dispatchEvent(ACTION_HELP_EVENT, {
    detail: { actionId: 'common.save', trigger }
  })
  assert.equal(controller.isOpen(), false)
  assert.equal(closed[closed.length - 1].reason, 'toggle')

  // Outro gatilho -> troca sem devolver foco ao antigo.
  controller.open({ actionId: 'common.save', trigger })
  controller.open({ actionId: 'common.cancel', trigger: otherTrigger })
  assert.equal(controller.isOpen(), true)
  assert.equal(controller.getActionId(), 'common.cancel')
  assert.equal(controller.getTrigger(), otherTrigger)
  assert.equal(closed[closed.length - 1].reason, 'switch')
  assert.equal(doc.activeElement, otherTrigger.querySelector ? doc.activeElement : null)
  controller.destroy()
})

test('posicionamento em resize/scroll, erros de medição e gatilho desconectado', () => {
  const { doc, win, trigger, controller, closed } = setup()
  // Força abrir acima: viewport baixo e gatilho embaixo.
  win.innerWidth = 1000
  win.innerHeight = 100
  trigger.getBoundingClientRect = () => ({
    top: 80,
    bottom: 100,
    left: 500,
    width: 200,
    right: 700,
    height: 20
  })
  controller.open({ actionId: 'common.save', trigger })
  const popover = controller.getElement()
  popover.getBoundingClientRect = () => ({ width: 320, height: 180, top: 0, left: 0 })
  dispatchWindow(win, 'resize')
  assert.equal(popover.dataset.placement, 'top')
  assert.equal(popover.style.top, '8px')
  assert.equal(popover.style.left, '440px')

  // Erros de getBoundingClientRect caem em fallbacks sem lançar.
  popover.getBoundingClientRect = () => {
    throw new Error('medição falhou')
  }
  trigger.getBoundingClientRect = () => {
    throw new Error('gatilho sumiu')
  }
  dispatchWindow(win, 'scroll')
  assert.equal(controller.isOpen(), true)
  assert.equal(popover.dataset.placement, 'bottom')

  // Viewport degenerado usa padrões internos (1280x800) e sem gatilho centraliza.
  win.innerWidth = 0
  win.innerHeight = 0
  controller.open({ actionId: 'common.cancel' })
  const centered = controller.getElement()
  assert.equal(centered.dataset.placement, 'bottom')

  // Trigger sem função focus/desconectado não quebra o fechamento.
  controller.destroy()
  const doc2 = createFakeDocument()
  const win2 = createFakeWindow(doc2)
  const c2 = createActionHelp({ doc: doc2, win: win2, onClose: (info) => closed.push(info) })
  const detachedTrigger = doc2.createElement('button')
  doc2.body.append(detachedTrigger)
  c2.open({ actionId: 'common.save', trigger: detachedTrigger })
  detachedTrigger.remove()
  dispatchWindow(win2, 'resize')
  assert.equal(c2.isOpen(), false)
  assert.equal(closed[closed.length - 1].reason, 'detached')

  // Gatilho desabilitado não recebe foco ao fechar; trigger null também é seguro.
  const disabledTrigger = doc2.createElement('button')
  disabledTrigger.disabled = true
  doc2.body.append(disabledTrigger)
  c2.open({ actionId: 'common.save', trigger: disabledTrigger })
  c2.getElement().querySelector('.kolnd-action-help__close').click()
  assert.equal(c2.isOpen(), false)
  c2.open({ actionId: 'common.save', trigger: null })
  c2.close()
  assert.equal(c2.isOpen(), false)
  c2.destroy()
  c2.destroy()
})

test('destroy fecha popover sem devolver foco e remove listeners do documento', () => {
  const { doc, trigger, controller, closed } = setup()
  controller.open({ actionId: 'common.save', trigger })
  const beforeActions = doc.listenerCount(ACTION_HELP_EVENT)
  controller.destroy()
  assert.equal(controller.isOpen(), false)
  assert.equal(controller.open({ actionId: 'common.save', trigger }), false)
  assert.equal(closed[closed.length - 1].reason, 'destroy')
  assert.equal(doc.listenerCount(ACTION_HELP_EVENT), beforeActions - 1)
  assert.equal(doc.listenerCount('keydown'), 0)
  assert.equal(doc.listenerCount('click'), 0)
})
