// Testes de lógica pura do ActionHelp (Task 10) — sem DOM, via `node --test`.
import test from 'node:test'
import assert from 'node:assert/strict'

import { ACTION_HELP_EVENT } from './button.mjs'
import {
  ACTION_HELP_CLASS,
  ACTION_HELP_FOCUSABLE_SELECTOR,
  ACTION_HELP_POPOVER_ID,
  computePopoverPosition,
  createActionHelp,
  cycleFocusIndex,
  getFocusableElements,
  isOutsideActionHelp,
  isSameHelpSource,
  normalizeActionHelpId,
  normalizeActionHelpRequest,
  resolveHelpTriggerAction
} from './actionHelp.mjs'

test('constantes do popover seguem o contrato do Button (Task 09)', () => {
  assert.equal(ACTION_HELP_EVENT, 'kolnd:action-help')
  assert.equal(ACTION_HELP_POPOVER_ID, 'kolnd-action-help-popover')
  assert.equal(ACTION_HELP_CLASS, 'kolnd-action-help')
  assert.match(ACTION_HELP_FOCUSABLE_SELECTOR, /button:not\(\[disabled\]\)/)
  assert.match(ACTION_HELP_FOCUSABLE_SELECTOR, /\[tabindex\]:not\(\[tabindex="-1"\]\)/)
})

test('normalizeActionHelpId aceita só string com conteúdo', () => {
  assert.equal(normalizeActionHelpId('  common.save '), 'common.save')
  assert.equal(normalizeActionHelpId(''), '')
  assert.equal(normalizeActionHelpId('   '), '')
  assert.equal(normalizeActionHelpId(null), '')
  assert.equal(normalizeActionHelpId(undefined), '')
  assert.equal(normalizeActionHelpId(12), '')
})

test('normalizeActionHelpRequest valida e normaliza o detail do evento', () => {
  const trigger = { id: 'gatilho' }
  const request = normalizeActionHelpRequest({
    actionId: ' common.save ',
    title: ' Salvar alterações ',
    trigger
  })
  assert.deepEqual(request, {
    actionId: 'common.save',
    title: 'Salvar alterações',
    trigger
  })

  const semTitulo = normalizeActionHelpRequest({ actionId: 'common.save' })
  assert.deepEqual(semTitulo, { actionId: 'common.save', title: '', trigger: null })

  const tituloInvalido = normalizeActionHelpRequest({ actionId: 'common.save', title: 99 })
  assert.equal(tituloInvalido.title, '')
  assert.equal(tituloInvalido.trigger, null)

  for (const invalid of [null, undefined, 'texto', 7, {}, { actionId: '' }, { actionId: '   ' }]) {
    assert.equal(normalizeActionHelpRequest(invalid), null)
  }
})

test('isSameHelpSource e resolveHelpTriggerAction implementam toggle e troca de âncora', () => {
  const triggerA = { id: 'a' }
  const triggerB = { id: 'b' }
  const current = { actionId: 'common.save', trigger: triggerA }

  assert.equal(isSameHelpSource(current, { actionId: 'common.save', trigger: triggerA }), true)
  assert.equal(
    isSameHelpSource(current, { actionId: 'common.cancel', trigger: triggerA }),
    true,
    'mesmo gatilho manda na identidade'
  )
  assert.equal(
    isSameHelpSource(current, { actionId: 'common.save', trigger: triggerB }),
    false,
    'outro botão com o mesmo helpId é outra âncora'
  )
  assert.equal(
    isSameHelpSource(
      { actionId: 'common.save', trigger: null },
      { actionId: ' common.save ', trigger: null }
    ),
    true,
    'sem gatilho compara pelo actionId'
  )
  assert.equal(isSameHelpSource(null, current), false)
  assert.equal(isSameHelpSource(current, null), false)

  assert.equal(resolveHelpTriggerAction(null, null), 'noop')
  assert.equal(resolveHelpTriggerAction(null, { actionId: ' ' }), 'noop')
  assert.equal(resolveHelpTriggerAction(null, { actionId: 'common.save' }), 'open')
  assert.equal(
    resolveHelpTriggerAction(current, { actionId: 'common.save', trigger: triggerA }),
    'close'
  )
  assert.equal(
    resolveHelpTriggerAction(current, { actionId: 'common.cancel', trigger: triggerA }),
    'close'
  )
  assert.equal(
    resolveHelpTriggerAction(current, { actionId: 'common.save', trigger: triggerB }),
    'open'
  )
  assert.equal(
    resolveHelpTriggerAction(current, { actionId: 'common.cancel', trigger: triggerB }),
    'open'
  )
})

test('computePopoverPosition abre abaixo quando cabe e centraliza no gatilho', () => {
  const position = computePopoverPosition({
    triggerRect: { top: 100, bottom: 122, left: 200, width: 22 },
    viewportWidth: 800,
    viewportHeight: 600,
    popoverWidth: 300,
    popoverHeight: 150
  })
  // left = 200 + 11 - 150 = 61; top = 122 + 8 = 130
  assert.deepEqual(position, { top: 130, left: 61, placement: 'bottom' })
})

test('computePopoverPosition abre acima quando falta espaço abaixo', () => {
  const position = computePopoverPosition({
    triggerRect: { top: 520, bottom: 542, left: 300, width: 22 },
    viewportWidth: 800,
    viewportHeight: 600,
    popoverWidth: 300,
    popoverHeight: 150
  })
  // acima: top = 520 - 8 - 150 = 362; left = 311 - 150 = 161
  assert.deepEqual(position, { top: 362, left: 161, placement: 'top' })
})

test('computePopoverPosition respeita as margens da viewport nas bordas', () => {
  const esquerda = computePopoverPosition({
    triggerRect: { top: 100, bottom: 122, left: 0, width: 22 },
    viewportWidth: 800,
    viewportHeight: 600,
    popoverWidth: 300,
    popoverHeight: 150
  })
  assert.equal(esquerda.left, 8)
  assert.equal(esquerda.placement, 'bottom')

  const direita = computePopoverPosition({
    triggerRect: { top: 100, bottom: 122, left: 790, width: 22 },
    viewportWidth: 800,
    viewportHeight: 600,
    popoverWidth: 300,
    popoverHeight: 150
  })
  assert.equal(direita.left, 800 - 300 - 8)
})

test('computePopoverPosition centraliza sem gatilho e lida com popover maior que a viewport', () => {
  const central = computePopoverPosition({
    triggerRect: null,
    viewportWidth: 800,
    viewportHeight: 600,
    popoverWidth: 300,
    popoverHeight: 150
  })
  assert.deepEqual(central, { top: 225, left: 250, placement: 'bottom' })

  const gigante = computePopoverPosition({
    triggerRect: { top: 100, bottom: 122, left: 100, width: 22 },
    viewportWidth: 320,
    viewportHeight: 240,
    popoverWidth: 400,
    popoverHeight: 300
  })
  assert.equal(gigante.top, 8)
  assert.equal(gigante.left, 8)
})

test('cycleFocusIndex circula nos dois sentidos e trata casos degenerados', () => {
  assert.equal(cycleFocusIndex(0, 3, 1), 1)
  assert.equal(cycleFocusIndex(1, 3, 1), 2)
  assert.equal(cycleFocusIndex(2, 3, 1), 0)
  assert.equal(cycleFocusIndex(0, 3, -1), 2)
  assert.equal(cycleFocusIndex(1, 3, -1), 0)
  assert.equal(cycleFocusIndex(-1, 3, 1), 0)
  assert.equal(cycleFocusIndex(-1, 3, -1), 2)
  assert.equal(cycleFocusIndex(99, 3, 1), 0)
  assert.equal(cycleFocusIndex(0, 1, 1), 0)
  assert.equal(cycleFocusIndex(0, 1, -1), 0)
  assert.equal(cycleFocusIndex(0, 0, 1), -1)
  assert.equal(cycleFocusIndex(0, -2, 1), -1)
  assert.equal(cycleFocusIndex(NaN, 2, 1), 0)
  assert.equal(cycleFocusIndex(0, 2, 0), 0)
})

test('isOutsideActionHelp diferencia popover, gatilho e fora', () => {
  const inside = { id: 'dentro' }
  const childOfTrigger = { id: 'filho-do-gatilho' }
  const popover = {
    contains(node) {
      return node === this || node === inside
    }
  }
  const trigger = {
    contains(node) {
      return node === this || node === childOfTrigger
    }
  }

  assert.equal(isOutsideActionHelp({ target: inside, popover, trigger }), false)
  assert.equal(isOutsideActionHelp({ target: popover, popover, trigger }), false)
  assert.equal(isOutsideActionHelp({ target: trigger, popover, trigger }), false)
  assert.equal(isOutsideActionHelp({ target: childOfTrigger, popover, trigger }), false)
  assert.equal(isOutsideActionHelp({ target: { id: 'fora' }, popover, trigger }), true)
  assert.equal(isOutsideActionHelp({ target: null, popover, trigger }), false)
  assert.equal(isOutsideActionHelp({ target: { id: 'fora' }, popover: null, trigger: null }), true)
  assert.equal(isOutsideActionHelp(null), false)
})

test('getFocusableElements filtra desabilitados/ocultos/tabindex negativo mantendo a ordem', () => {
  const makeElement = (id, attributes = {}, disabled = false) => ({
    id,
    disabled,
    getAttribute(name) {
      return Object.prototype.hasOwnProperty.call(attributes, name) ? attributes[name] : null
    }
  })
  const nodes = [
    makeElement('fechar-topo'),
    makeElement('desabilitado', {}, true),
    makeElement('oculto', { hidden: '' }),
    makeElement('aria-oculto', { 'aria-hidden': 'true' }),
    makeElement('tabindex-negativo', { tabindex: '-1' }),
    makeElement('fechar-rodape', { tabindex: '0' })
  ]
  const root = {
    querySelectorAll(selector) {
      assert.equal(selector, ACTION_HELP_FOCUSABLE_SELECTOR)
      return nodes
    }
  }
  assert.deepEqual(
    getFocusableElements(root).map((node) => node.id),
    ['fechar-topo', 'fechar-rodape']
  )
  assert.deepEqual(getFocusableElements(null), [])
  assert.deepEqual(getFocusableElements({}), [])
})

test('createActionHelp escuta kolnd:action-help no document e remove ao destruir', () => {
  const listeners = new Map()
  const doc = {
    defaultView: null,
    addEventListener(type, listener) {
      listeners.set(type, listener)
    },
    removeEventListener(type) {
      listeners.delete(type)
    }
  }
  const controller = createActionHelp({ doc, win: null })
  assert.equal(typeof listeners.get(ACTION_HELP_EVENT), 'function')
  assert.equal(controller.isOpen(), false)
  assert.equal(controller.getActionId(), null)
  assert.equal(controller.getTrigger(), null)
  assert.equal(controller.getElement(), null)
  assert.equal(controller.open({ actionId: '' }), false)
  assert.equal(controller.isOpen(), false)

  let prevented = false
  listeners.get(ACTION_HELP_EVENT)({
    detail: { actionId: '   ' },
    preventDefault() {
      prevented = true
    }
  })
  assert.equal(prevented, false)
  assert.equal(controller.isOpen(), false)

  controller.destroy()
  assert.equal(listeners.has(ACTION_HELP_EVENT), false)
  assert.equal(controller.open({ actionId: 'common.save' }), false)
  assert.doesNotThrow(() => controller.destroy())
  assert.doesNotThrow(() => controller.close())
})

test('createActionHelp exige document', () => {
  assert.throws(() => createActionHelp({ doc: null, win: null }), TypeError)
})
