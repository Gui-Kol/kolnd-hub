// Testes de lógica pura do Button (Task 09) — sem DOM, via `node --test`.
import test from 'node:test'
import assert from 'node:assert/strict'

import {
  ACTION_HELP_EVENT,
  BUTTON_GROUP_CLASS,
  BUTTON_SIZES,
  BUTTON_VARIANTS,
  DEFAULT_BUTTON_SIZE,
  DEFAULT_BUTTON_VARIANT,
  HELP_TRIGGER_CLASS,
  buttonClassNames,
  createHelpRequestDetail,
  helpTriggerAriaLabel,
  isValidButtonSize,
  isValidButtonVariant,
  normalizeHelpId,
  resolveButtonSize,
  resolveButtonState,
  resolveButtonVariant,
  resolveHelpTitle,
  setButtonDisabled,
  setHelpExpanded,
  shouldShowHelp
} from './button.mjs'

test('variantes são exatamente as cinco definidas na task', () => {
  assert.deepEqual(
    [...BUTTON_VARIANTS],
    ['primary', 'secondary', 'ghost', 'danger', 'subtle-danger']
  )
  assert.ok(Object.isFrozen(BUTTON_VARIANTS))
  assert.deepEqual([...BUTTON_SIZES], ['sm', 'md'])
})

test('validação de variante aceita apenas os nomes exatos', () => {
  for (const variant of BUTTON_VARIANTS) assert.equal(isValidButtonVariant(variant), true)
  assert.equal(isValidButtonVariant('Primary'), false)
  assert.equal(isValidButtonVariant('primary '), false)
  assert.equal(isValidButtonVariant('outline'), false)
  assert.equal(isValidButtonVariant(null), false)
  assert.equal(isValidButtonVariant(undefined), false)
  assert.equal(isValidButtonVariant(1), false)
})

test('variante inválida cai no padrão seguro secondary', () => {
  assert.equal(DEFAULT_BUTTON_VARIANT, 'secondary')
  for (const variant of BUTTON_VARIANTS) assert.equal(resolveButtonVariant(variant), variant)
  assert.equal(resolveButtonVariant('inexistente'), 'secondary')
  assert.equal(resolveButtonVariant(undefined), 'secondary')
  assert.equal(resolveButtonVariant(null), 'secondary')
})

test('tamanho inválido cai no padrão md', () => {
  assert.equal(DEFAULT_BUTTON_SIZE, 'md')
  assert.equal(isValidButtonSize('sm'), true)
  assert.equal(isValidButtonSize('md'), true)
  assert.equal(isValidButtonSize('lg'), false)
  assert.equal(resolveButtonSize('sm'), 'sm')
  assert.equal(resolveButtonSize('md'), 'md')
  assert.equal(resolveButtonSize('lg'), 'md')
  assert.equal(resolveButtonSize(undefined), 'md')
})

test('classes do botão combinam base + variante + tamanho + extras', () => {
  assert.equal(buttonClassNames(), 'kolnd-btn kolnd-btn--secondary kolnd-btn--md')
  assert.equal(
    buttonClassNames({ variant: 'primary', size: 'sm' }),
    'kolnd-btn kolnd-btn--primary kolnd-btn--sm'
  )
  assert.equal(
    buttonClassNames({ variant: 'subtle-danger', size: 'md', className: '  ps-2 ' }),
    'kolnd-btn kolnd-btn--subtle-danger kolnd-btn--md ps-2'
  )
  assert.equal(
    buttonClassNames({ variant: 'ghost', size: 'md', className: '   ' }),
    'kolnd-btn kolnd-btn--ghost kolnd-btn--md'
  )
  assert.equal(
    buttonClassNames({ variant: 'nao-existe', size: 'nao-existe', className: 42 }),
    'kolnd-btn kolnd-btn--secondary kolnd-btn--md'
  )
})

test('estado normalizado cobre variante, tamanho, disabled e ajuda', () => {
  const padrao = resolveButtonState()
  assert.equal(padrao.variant, 'secondary')
  assert.equal(padrao.size, 'md')
  assert.equal(padrao.disabled, false)
  assert.equal(padrao.hasHelp, false)
  assert.ok(Object.isFrozen(padrao))

  const completo = resolveButtonState({
    variant: 'danger',
    size: 'sm',
    disabled: true,
    helpId: '  common.delete  '
  })
  assert.equal(completo.variant, 'danger')
  assert.equal(completo.size, 'sm')
  assert.equal(completo.disabled, true)
  assert.equal(completo.hasHelp, true)
})

test('gatilho "?" só aparece quando há helpId não vazio', () => {
  assert.equal(normalizeHelpId('  common.save '), 'common.save')
  assert.equal(normalizeHelpId(''), '')
  assert.equal(normalizeHelpId('   '), '')
  assert.equal(normalizeHelpId(null), '')
  assert.equal(normalizeHelpId(undefined), '')
  assert.equal(normalizeHelpId(123), '')
  assert.equal(shouldShowHelp('common.save'), true)
  assert.equal(shouldShowHelp('  '), false)
  assert.equal(shouldShowHelp(undefined), false)
})

test('título e nome acessível do "?" seguem pt-BR e preferem helpTitle', () => {
  assert.equal(
    resolveHelpTitle({ helpTitle: ' Salvar alterações ', label: 'Salvar' }),
    'Salvar alterações'
  )
  assert.equal(resolveHelpTitle({ label: 'Salvar', ariaLabel: 'Salvar item' }), 'Salvar item')
  assert.equal(resolveHelpTitle({ label: ' Salvar ' }), 'Salvar')
  assert.equal(resolveHelpTitle({}), '')

  assert.equal(
    helpTriggerAriaLabel({ helpTitle: 'Salvar alterações', label: 'Salvar' }),
    'Ajuda: Salvar alterações'
  )
  assert.equal(helpTriggerAriaLabel({ label: 'Cancelar' }), 'Ajuda: Cancelar')
  assert.equal(helpTriggerAriaLabel({}), 'Ajuda')
})

test('detalhe do pedido de ajuda carrega actionId, título e gatilho', () => {
  const trigger = { id: 'gatilho' }
  const detail = createHelpRequestDetail({
    helpId: ' common.save ',
    helpTitle: 'Salvar alterações',
    label: 'Salvar',
    trigger
  })
  assert.deepEqual(detail, {
    actionId: 'common.save',
    title: 'Salvar alterações',
    trigger
  })

  const semTitulo = createHelpRequestDetail({ helpId: 'common.x' })
  assert.equal(semTitulo.actionId, 'common.x')
  assert.equal(semTitulo.title, '')
  assert.equal(semTitulo.trigger, null)
})

test('nomes de evento e classes são estáveis para a Task 10', () => {
  assert.equal(ACTION_HELP_EVENT, 'kolnd:action-help')
  assert.equal(BUTTON_GROUP_CLASS, 'kolnd-button-group')
  assert.equal(HELP_TRIGGER_CLASS, 'kolnd-btn-help')
})

test('setHelpExpanded atualiza aria-expanded e ignora alvo inválido', () => {
  const attributes = {}
  const trigger = {
    setAttribute(name, value) {
      attributes[name] = value
    }
  }
  setHelpExpanded(trigger, true)
  assert.equal(attributes['aria-expanded'], 'true')
  setHelpExpanded(trigger, false)
  assert.equal(attributes['aria-expanded'], 'false')
  assert.doesNotThrow(() => setHelpExpanded(null, true))
  assert.doesNotThrow(() => setHelpExpanded({}, true))
})

test('setButtonDisabled aceita grupo ou botão e mantém data-disabled sincronizado', () => {
  const button = { disabled: false }
  const group = { button, dataset: {} }

  setButtonDisabled(group, true)
  assert.equal(button.disabled, true)
  assert.equal(group.dataset.disabled, 'true')

  setButtonDisabled(group, false)
  assert.equal(button.disabled, false)
  assert.equal('disabled' in group.dataset, false)

  setButtonDisabled(button, true)
  assert.equal(button.disabled, true)

  assert.doesNotThrow(() => setButtonDisabled(null, true))
})
