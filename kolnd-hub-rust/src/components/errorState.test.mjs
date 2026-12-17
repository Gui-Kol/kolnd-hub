// Testes de lógica pura do ErrorState (Task 11) — sem DOM, via `node --test`.
import test from 'node:test'
import assert from 'node:assert/strict'

import {
  ERROR_STATE_CLASS,
  ERROR_STATE_DEFAULT_RETRY_LABEL,
  ERROR_STATE_DEFAULT_RETRY_VARIANT,
  ERROR_STATE_DEFAULT_TITLE,
  ERROR_STATE_TECHNICAL_LABEL,
  errorStateClassNames,
  nextErrorStateId,
  nextTechnicalExpanded,
  resolveErrorRetryAction,
  resolveErrorRetryLabel,
  resolveErrorStateTitle,
  resolveErrorTechnical
} from './errorState.mjs'

test('padrões pt-BR do ErrorState', () => {
  assert.equal(ERROR_STATE_CLASS, 'kolnd-error-state')
  assert.equal(ERROR_STATE_DEFAULT_TITLE, 'Algo deu errado')
  assert.equal(ERROR_STATE_DEFAULT_RETRY_LABEL, 'Tentar novamente')
  assert.equal(ERROR_STATE_DEFAULT_RETRY_VARIANT, 'secondary')
  assert.equal(ERROR_STATE_TECHNICAL_LABEL, 'Detalhes técnicos')
})

test('título cai no padrão quando vazio ou inválido', () => {
  assert.equal(resolveErrorStateTitle('Falha ao carregar'), 'Falha ao carregar')
  assert.equal(resolveErrorStateTitle('  Falha ao carregar  '), 'Falha ao carregar')
  assert.equal(resolveErrorStateTitle('   '), 'Algo deu errado')
  assert.equal(resolveErrorStateTitle(undefined), 'Algo deu errado')
  assert.equal(resolveErrorStateTitle(null), 'Algo deu errado')
  assert.equal(resolveErrorStateTitle(42), 'Algo deu errado')
})

test('rótulo da ação de recuperação aceita customização (ex.: Reiniciar)', () => {
  assert.equal(resolveErrorRetryLabel('Reiniciar'), 'Reiniciar')
  assert.equal(resolveErrorRetryLabel('  Reiniciar  '), 'Reiniciar')
  assert.equal(resolveErrorRetryLabel(''), 'Tentar novamente')
  assert.equal(resolveErrorRetryLabel('   '), 'Tentar novamente')
  assert.equal(resolveErrorRetryLabel(undefined), 'Tentar novamente')
  assert.equal(resolveErrorRetryLabel(7), 'Tentar novamente')
})

test('detalhe técnico só aparece com texto; conteúdo bruto é preservado', () => {
  assert.equal(resolveErrorTechnical('  stack trace\nlinha 2  '), '  stack trace\nlinha 2  ')
  assert.equal(resolveErrorTechnical(''), '')
  assert.equal(resolveErrorTechnical('   \n '), '')
  assert.equal(resolveErrorTechnical(null), '')
  assert.equal(resolveErrorTechnical(123), '')
})

test('ação de recuperação existe apenas com handler', () => {
  assert.equal(resolveErrorRetryAction(), null)
  assert.equal(resolveErrorRetryAction({ retryLabel: 'Reiniciar' }), null)
  assert.equal(resolveErrorRetryAction({ onRetry: 'nao-funcao' }), null)

  const retry = () => {}
  assert.deepEqual(resolveErrorRetryAction({ onRetry: retry }), {
    label: 'Tentar novamente'
  })
  assert.deepEqual(resolveErrorRetryAction({ onRetry: retry, retryLabel: 'Reiniciar' }), {
    label: 'Reiniciar'
  })
  assert.deepEqual(resolveErrorRetryAction({ onRetry: retry, retryLabel: '  ' }), {
    label: 'Tentar novamente'
  })
})

test('toggle de detalhes técnicos alterna o estado', () => {
  assert.equal(nextTechnicalExpanded(false), true)
  assert.equal(nextTechnicalExpanded(true), false)
  assert.equal(nextTechnicalExpanded(0), true)
  assert.equal(nextTechnicalExpanded('sim'), false)
})

test('classes combinam base + surface-card + extra', () => {
  assert.equal(errorStateClassNames(), 'kolnd-error-state surface-card')
  assert.equal(
    errorStateClassNames({ className: '  biblioteca-erro ' }),
    'kolnd-error-state surface-card biblioteca-erro'
  )
  assert.equal(errorStateClassNames({ className: '   ' }), 'kolnd-error-state surface-card')
  assert.equal(errorStateClassNames({ className: null }), 'kolnd-error-state surface-card')
})

test('nextErrorStateId gera ids únicos e prefixados', () => {
  const a = nextErrorStateId()
  const b = nextErrorStateId()
  assert.match(a, /^kolnd-error-state-\d+$/)
  assert.notEqual(a, b)
  assert.match(nextErrorStateId('erro'), /^erro-\d+$/)
  assert.notEqual(nextErrorStateId('erro'), nextErrorStateId('erro'))
})
