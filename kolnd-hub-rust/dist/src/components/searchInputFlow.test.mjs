// Testes de fluxo do SearchInput com fake DOM: label/input/botão limpar,
// digitação, Esc, setValue, estados e destroy.

import test from 'node:test'
import assert from 'node:assert/strict'

import { createSearchInput } from './searchInput.mjs'
import { createFakeDocument, createFakeWindow } from '../test/fakeDom.mjs'

test('createSearchInput exige document', () => {
  assert.throws(() => createSearchInput({}), /document/)
})

test('opções montam label, input e botão limpar com callbacks e estados', () => {
  const doc = createFakeDocument()
  createFakeWindow(doc)
  const changes = []
  const clears = []
  const keys = []
  const search = createSearchInput({
    doc,
    id: 'busca-lista',
    name: 'q',
    label: '',
    placeholder: 'Pesquisar jogos',
    hideLabel: true,
    value: 'abc',
    disabled: false,
    invalid: true,
    maxLength: 12.9,
    clearLabel: 'Limpar busca',
    className: 'extra',
    ariaDescribedBy: ' dica-busca ',
    onChange: (value, event) => changes.push([value, event]),
    onClear: (value) => clears.push(value),
    onKeyDown: (event, value) => keys.push([event.key, value])
  })

  const wrapper = search.getElement()
  const input = search.getInput()
  const label = search.getLabel()
  const clearButton = search.getClearButton()
  doc.body.append(wrapper)

  assert.match(wrapper.className, /kolnd-search/)
  assert.match(wrapper.className, /extra/)
  assert.equal(label.htmlFor, 'busca-lista')
  assert.match(label.className, /sr-only/)
  assert.equal(label.textContent, 'Pesquisar jogos')
  assert.equal(input.id, 'busca-lista')
  assert.equal(input.name, 'q')
  assert.equal(input.placeholder, 'Pesquisar jogos')
  assert.equal(input.getAttribute('aria-describedby'), 'dica-busca')
  assert.equal(input.maxLength, 12)
  assert.equal(input.type, 'search')
  assert.equal(input.autocomplete, 'off')
  assert.equal(search.getValue(), 'abc')
  assert.equal(input.getAttribute('aria-invalid'), 'true')
  assert.equal(wrapper.dataset.invalid, 'true')
  assert.equal(wrapper.dataset.hasValue, 'true')
  assert.equal(clearButton.hidden, false)
  assert.equal(clearButton.getAttribute('aria-label'), 'Limpar busca')

  // Digitar atualiza o botão limpar e chama o alias onChange.
  input.value = 'novo'
  input.dispatch('input')
  assert.equal(changes.length, 1)
  assert.equal(changes[0][0], 'novo')
  assert.ok(changes[0][1])
  assert.equal(wrapper.dataset.hasValue, 'true')
  assert.equal(clearButton.hidden, false)

  // setValue com e sem notify.
  search.setValue('', { notify: true })
  assert.equal(search.getValue(), '')
  assert.equal(clearButton.hidden, true)
  assert.equal(wrapper.dataset.hasValue, 'false')
  assert.equal(changes.length, 2)
  assert.equal(changes[1][0], '')
  search.setValue('x')
  assert.equal(search.getValue(), 'x')
  assert.equal(changes.length, 2)

  // Esc com texto limpa, consome o evento e chama onKeyDown com o valor novo.
  input.value = 'filtro'
  const escEvent = input.dispatch('keydown', { key: 'Escape' })
  assert.equal(escEvent.defaultPrevented, true)
  assert.equal(escEvent.propagationStopped, true)
  assert.equal(search.getValue(), '')
  assert.equal(clears.length, 1)
  assert.equal(clears[0], '')
  assert.equal(doc.activeElement, input)
  assert.deepEqual(keys[keys.length - 1].map((item) => (item?.key ?? item)), ['Escape', ''])

  // Esc vazio não é consumido; tecla comum só chama onKeyDown.
  const emptyEsc = input.dispatch('keydown', { key: 'Escape' })
  assert.equal(emptyEsc.defaultPrevented, false)
  input.dispatch('keydown', { key: 'a' })
  assert.equal(keys.length, 3)

  // setDisabled / setInvalid refletem no DOM.
  search.setDisabled(true)
  assert.equal(input.disabled, true)
  assert.equal(clearButton.disabled, true)
  assert.equal(wrapper.dataset.disabled, 'true')
  search.setInvalid(false)
  assert.equal(input.hasAttribute('aria-invalid'), false)
  assert.equal(wrapper.dataset.invalid, undefined)
  search.setInvalid(true)
  assert.equal(input.getAttribute('aria-invalid'), 'true')
  assert.equal(wrapper.dataset.invalid, 'true')

  // setValue + clique no botão limpar desabilitado não limpa.
  input.value = 'travado'
  input.dispatch('input')
  clearButton.click()
  assert.equal(search.getValue(), 'travado')

  // Reabilitar: clique limpa, devolve foco e chama onClear.
  search.setDisabled(false)
  assert.equal(input.disabled, false)
  assert.equal(wrapper.dataset.disabled, undefined)
  clearButton.click()
  assert.equal(search.getValue(), '')
  assert.equal(clears.length, 2)
  assert.equal(doc.activeElement, input)

  // clear programático com opções.
  search.setValue('tmp')
  search.clear({ focus: false, notify: false })
  assert.equal(search.getValue(), '')
  assert.equal(clears.length, 2)

  // focus/focusAction e destroy removem listeners e o nó.
  search.focus()
  assert.equal(doc.activeElement, input)
  search.destroy()
  assert.equal(wrapper.parentNode, null)
  assert.equal(input.listenerCount('input'), 0)
  assert.equal(input.listenerCount('keydown'), 0)
  assert.equal(clearButton.listenerCount('click'), 0)
  search.destroy()
})

test('sem callbacks: clear cai no callback de digitação e label padrão', () => {
  const doc = createFakeDocument()
  createFakeWindow(doc)
  const values = []
  const search = createSearchInput({
    doc,
    onInput: (value, event) => values.push([value, event])
  })
  const input = search.getInput()
  const wrapper = search.getElement()
  doc.body.append(wrapper)
  assert.equal(search.getLabel().textContent, 'Buscar')
  assert.equal(scanLabelHidden(search.getLabel()), false)
  assert.equal(search.getClearButton().getAttribute('aria-label'), 'Limpar busca')
  search.setValue('abc')
  assert.equal(values.length, 0)
  search.getClearButton().click()
  assert.equal(search.getValue(), '')
  assert.equal(values.length, 1)
  assert.equal(values[0][0], '')
  assert.equal(values[0][1], null)
  assert.equal(doc.activeElement, input)
  search.setDisabled(false)
  search.destroy()
})

function scanLabelHidden(label) {
  return String(label.className ?? '')
    .split(/\s+/)
    .includes('sr-only')
}
