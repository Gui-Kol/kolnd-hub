// Testes de lógica pura do Toast (Task 11) — sem DOM, via `node --test`.
import test from 'node:test'
import assert from 'node:assert/strict'

import {
  DEFAULT_TOAST_CLOSE_LABEL,
  DEFAULT_TOAST_DURATION,
  DEFAULT_TOAST_KIND,
  TOAST_CLASS,
  TOAST_KINDS,
  TOAST_REGION_CLASS,
  computeRemainingMs,
  isValidToastKind,
  normalizeToastMessage,
  resolveToastCloseLabel,
  resolveToastDuration,
  resolveToastKind,
  shouldAutoDismiss,
  toastClassNames,
  toastSemantics
} from './toast.mjs'

test('tons e padrões do Toast', () => {
  assert.deepEqual([...TOAST_KINDS], ['info', 'success', 'error'])
  assert.equal(DEFAULT_TOAST_KIND, 'info')
  assert.equal(DEFAULT_TOAST_DURATION, 2000)
  assert.equal(DEFAULT_TOAST_CLOSE_LABEL, 'Fechar aviso')
  assert.equal(TOAST_CLASS, 'kolnd-toast')
  assert.equal(TOAST_REGION_CLASS, 'kolnd-toast-region')
})

test('kind inválido cai no padrão info', () => {
  for (const kind of TOAST_KINDS) {
    assert.equal(isValidToastKind(kind), true)
    assert.equal(resolveToastKind(kind), kind)
  }
  for (const invalid of ['warning', 'Info', 'success ', null, undefined, 1]) {
    assert.equal(isValidToastKind(invalid), false)
    assert.equal(resolveToastKind(invalid), 'info')
  }
})

test('semântica ARIA: erro é alert/assertive; demais são status/polite', () => {
  assert.deepEqual(toastSemantics('error'), { role: 'alert', ariaLive: 'assertive' })
  assert.deepEqual(toastSemantics('success'), { role: 'status', ariaLive: 'polite' })
  assert.deepEqual(toastSemantics('info'), { role: 'status', ariaLive: 'polite' })
  assert.deepEqual(toastSemantics('desconhecido'), { role: 'status', ariaLive: 'polite' })
})

test('duração padrão é 2 s; 0/inválida desliga; valores positivos são arredondados', () => {
  assert.equal(resolveToastDuration(undefined), 2000)
  assert.equal(resolveToastDuration(null), 2000)
  assert.equal(resolveToastDuration('abc'), 2000)
  assert.equal(resolveToastDuration(Infinity), 2000)
  assert.equal(resolveToastDuration(0), 0)
  assert.equal(resolveToastDuration(-500), 0)
  assert.equal(resolveToastDuration(1500), 1500)
  assert.equal(resolveToastDuration('2500'), 2500)
  assert.equal(resolveToastDuration(1999.9), 1999)

  assert.equal(shouldAutoDismiss(undefined), true)
  assert.equal(shouldAutoDismiss(1500), true)
  assert.equal(shouldAutoDismiss(0), false)
  assert.equal(shouldAutoDismiss(-1), false)
})

test('mensagem normaliza para texto e rótulo de fechar tem padrão pt-BR', () => {
  assert.equal(normalizeToastMessage('  Salvo!  '), 'Salvo!')
  assert.equal(normalizeToastMessage(42), '42')
  assert.equal(normalizeToastMessage(null), '')
  assert.equal(normalizeToastMessage(undefined), '')

  assert.equal(resolveToastCloseLabel('Dispensar'), 'Dispensar')
  assert.equal(resolveToastCloseLabel('   '), 'Fechar aviso')
  assert.equal(resolveToastCloseLabel(null), 'Fechar aviso')
})

test('classes combinam base + tom + superfície + extra', () => {
  assert.equal(toastClassNames(), 'kolnd-toast kolnd-toast--info surface-toast')
  assert.equal(
    toastClassNames({ kind: 'error', className: '  meu-toast ' }),
    'kolnd-toast kolnd-toast--error surface-toast meu-toast'
  )
  assert.equal(
    toastClassNames({ kind: 'invalido', className: 12 }),
    'kolnd-toast kolnd-toast--info surface-toast'
  )
})

test('computeRemainingMs calcula o restante sem valores negativos', () => {
  assert.equal(computeRemainingMs(2000, 1200), 800)
  assert.equal(computeRemainingMs(2000, 2000), 0)
  assert.equal(computeRemainingMs(2000, 5000), 0)
  assert.equal(computeRemainingMs(1999.4, 1000), 999)
  assert.equal(computeRemainingMs(Number.NaN, 1000), 0)
  assert.equal(computeRemainingMs(2000, Infinity), 0)
})
