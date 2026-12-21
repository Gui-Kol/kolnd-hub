// Testes de lógica pura do Modal (Task 11) — sem DOM, via `node --test`.
import test from 'node:test'
import assert from 'node:assert/strict'

import {
  MODAL_BACKDROP_CLASS,
  MODAL_CLASS,
  MODAL_DEFAULT_CLOSE_LABEL,
  MODAL_FOCUSABLE_SELECTOR,
  MODAL_INITIAL_FOCUS_OPTIONS,
  MODAL_PANEL_CLASS,
  getFocusableElements,
  isCancelAction,
  isPrimaryAction,
  modalClassNames,
  nextModalId,
  normalizeModalActions,
  resolveFocusPreference,
  resolveModalCloseLabel,
  resolveTabTrap,
  shouldCloseOnBackdrop,
  shouldCloseOnEscape
} from './modal.mjs'

test('constantes e seletor de focáveis do Modal', () => {
  assert.equal(MODAL_CLASS, 'kolnd-modal')
  assert.equal(MODAL_BACKDROP_CLASS, 'kolnd-modal__backdrop')
  assert.equal(MODAL_PANEL_CLASS, 'kolnd-modal__panel')
  assert.equal(MODAL_DEFAULT_CLOSE_LABEL, 'Fechar')
  assert.deepEqual([...MODAL_INITIAL_FOCUS_OPTIONS], ['primary', 'cancel', 'first'])
  assert.match(MODAL_FOCUSABLE_SELECTOR, /button:not\(\[disabled\]\)/)
  assert.match(MODAL_FOCUSABLE_SELECTOR, /\[tabindex\]:not\(\[tabindex="-1"\]\)/)
})

test('foco inicial: destrutivo usa Cancelar; comum usa ação primária; explícito vence', () => {
  assert.equal(resolveFocusPreference(), 'primary')
  assert.equal(resolveFocusPreference({ destructive: false }), 'primary')
  assert.equal(resolveFocusPreference({ destructive: true }), 'cancel')
  assert.equal(resolveFocusPreference({ destructive: true, initialFocus: 'primary' }), 'primary')
  assert.equal(resolveFocusPreference({ destructive: false, initialFocus: 'cancel' }), 'cancel')
  assert.equal(resolveFocusPreference({ initialFocus: 'first' }), 'first')
  assert.equal(resolveFocusPreference({ destructive: true, initialFocus: 'first' }), 'first')
  assert.equal(resolveFocusPreference({ initialFocus: 'invalido' }), 'primary')
  assert.equal(resolveFocusPreference({ destructive: true, initialFocus: 'invalido' }), 'cancel')
  assert.equal(resolveFocusPreference({ destructive: true, initialFocus: null }), 'cancel')
})

test('resolveTabTrap cicla no painel e entra pela ponta certa', () => {
  // Lista vazia: previne e manda focar o painel (index -1)
  assert.deepEqual(resolveTabTrap({ count: 0, currentIndex: -1, shiftKey: false }), {
    preventDefault: true,
    index: -1
  })

  // Foco fora do painel entra pelo primeiro (Tab) ou último (Shift+Tab)
  assert.deepEqual(resolveTabTrap({ count: 3, currentIndex: -1, shiftKey: false }), {
    preventDefault: true,
    index: 0
  })
  assert.deepEqual(resolveTabTrap({ count: 3, currentIndex: -1, shiftKey: true }), {
    preventDefault: true,
    index: 2
  })

  // Meio da lista: deixa o Tab nativo agir
  assert.deepEqual(resolveTabTrap({ count: 3, currentIndex: 1, shiftKey: false }), {
    preventDefault: false,
    index: null
  })
  assert.deepEqual(resolveTabTrap({ count: 3, currentIndex: 1, shiftKey: true }), {
    preventDefault: false,
    index: null
  })

  // Pontas: dá a volta
  assert.deepEqual(resolveTabTrap({ count: 3, currentIndex: 2, shiftKey: false }), {
    preventDefault: true,
    index: 0
  })
  assert.deepEqual(resolveTabTrap({ count: 3, currentIndex: 0, shiftKey: true }), {
    preventDefault: true,
    index: 2
  })

  // Um único item sempre previne
  assert.deepEqual(resolveTabTrap({ count: 1, currentIndex: 0, shiftKey: false }), {
    preventDefault: true,
    index: 0
  })
  assert.deepEqual(resolveTabTrap({ count: 1, currentIndex: 0, shiftKey: true }), {
    preventDefault: true,
    index: 0
  })

  // Entradas inválidas não quebram
  assert.deepEqual(resolveTabTrap(), { preventDefault: true, index: -1 })
  assert.deepEqual(resolveTabTrap({ count: 2, currentIndex: 9, shiftKey: false }), {
    preventDefault: true,
    index: 0
  })
  assert.deepEqual(resolveTabTrap({ count: 2, currentIndex: 9, shiftKey: true }), {
    preventDefault: true,
    index: 1
  })
})

test('Esc e backdrop respeitam disableClose/closeOnEsc', () => {
  assert.equal(shouldCloseOnEscape(), true)
  assert.equal(shouldCloseOnEscape({ disableClose: false, closeOnEsc: true }), true)
  assert.equal(shouldCloseOnEscape({ closeOnEsc: false }), false)
  assert.equal(shouldCloseOnEscape({ disableClose: true }), false)
  assert.equal(shouldCloseOnEscape({ disableClose: true, closeOnEsc: true }), false)

  assert.equal(shouldCloseOnBackdrop(), true)
  assert.equal(shouldCloseOnBackdrop({ disableClose: false }), true)
  assert.equal(shouldCloseOnBackdrop({ disableClose: true }), false)
})

test('rótulo de fechar e classes do painel', () => {
  assert.equal(resolveModalCloseLabel('Fechar diálogo'), 'Fechar diálogo')
  assert.equal(resolveModalCloseLabel('   '), 'Fechar')
  assert.equal(resolveModalCloseLabel(undefined), 'Fechar')

  assert.equal(modalClassNames(), 'kolnd-modal__panel surface-modal')
  assert.equal(
    modalClassNames({ className: '  modal-largo ' }),
    'kolnd-modal__panel surface-modal modal-largo'
  )
  assert.equal(modalClassNames({ className: 42 }), 'kolnd-modal__panel surface-modal')
})

test('normalizeModalActions filtra ações inválidas e preserva campos', () => {
  assert.deepEqual(normalizeModalActions(undefined), [])
  assert.deepEqual(normalizeModalActions('ação'), [])
  const actions = normalizeModalActions([
    null,
    'texto',
    { label: '   ' },
    { label: ' Cancelar ', variant: 'secondary', cancel: true },
    { key: 'ok', label: 'Salvar', onClick: () => {} }
  ])
  assert.equal(actions.length, 2)
  assert.equal(actions[0].label, 'Cancelar')
  assert.equal(actions[0].cancel, true)
  assert.equal(actions[1].key, 'ok')
  assert.equal(typeof actions[1].onClick, 'function')
})

test('identificação de ações Cancelar e primária', () => {
  assert.equal(isCancelAction({ key: 'cancel', label: 'Cancelar' }), true)
  assert.equal(isCancelAction({ cancel: true }), true)
  assert.equal(isCancelAction({ role: 'cancel' }), true)
  assert.equal(isCancelAction({ key: 'primary', primary: true }), false)
  assert.equal(isCancelAction(null), false)

  assert.equal(isPrimaryAction({ key: 'primary' }), true)
  assert.equal(isPrimaryAction({ primary: true }), true)
  assert.equal(isPrimaryAction({ role: 'primary' }), true)
  assert.equal(isPrimaryAction({ key: 'cancel', cancel: true }), false)
  assert.equal(isPrimaryAction('x'), false)
})

test('getFocusableElements filtra desabilitados/ocultos/tabindex negativo', () => {
  const nodeWith = (id, attrs = {}, disabled = false) => ({
    id,
    disabled,
    getAttribute: (name) => (Object.prototype.hasOwnProperty.call(attrs, name) ? attrs[name] : null)
  })
  const nodes = [
    nodeWith('a', {}, false),
    nodeWith('b', {}, true),
    nodeWith('c', { tabindex: '-1' }),
    nodeWith('d', { hidden: '' }),
    nodeWith('e', { 'aria-hidden': 'true' })
  ]
  const root = { querySelectorAll: () => nodes }
  const found = getFocusableElements(root)
  assert.equal(found.length, 1)
  assert.equal(found[0].id, 'a')
  assert.deepEqual(getFocusableElements(null), [])
  assert.deepEqual(getFocusableElements({}), [])
})

test('nextModalId gera ids únicos e prefixados', () => {
  const a = nextModalId()
  const b = nextModalId()
  assert.match(a, /^kolnd-modal-\d+$/)
  assert.notEqual(a, b)
  assert.match(nextModalId('dlg'), /^dlg-\d+$/)
  assert.notEqual(nextModalId('dlg'), nextModalId('dlg'))
})
