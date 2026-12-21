// Testes de fluxo do ErrorState com fake DOM (sem jsdom): render, técnica
// colapsável, retry, foco, autoFocus e destroy.

import test from 'node:test'
import assert from 'node:assert/strict'

import { createErrorState } from './errorState.mjs'
import { createFakeDocument, createFakeWindow } from '../test/fakeDom.mjs'

test('createErrorState exige document e message', () => {
  assert.throws(() => createErrorState({}), /document/)
  const doc = createFakeDocument()
  createFakeWindow(doc)
  assert.throws(() => createErrorState({ doc, message: '   ' }), /message/)
})

test('renderiza título, mensagem, técnica colapsável e ação de retry', async () => {
  const doc = createFakeDocument()
  createFakeWindow(doc)
  const retries = []
  const state = createErrorState({
    doc,
    title: 'Falha ao carregar',
    message: 'Sem conexão com o serviço.',
    technical: 'stack trace\nlinha 2',
    technicalLabel: 'Detalhes do erro',
    retryLabel: 'Reiniciar',
    retryVariant: 'danger',
    className: 'minha-classe',
    onRetry: (event) => retries.push(event)
  })
  const root = state.getElement()
  doc.body.append(root)

  assert.equal(state.getTitle().textContent, 'Falha ao carregar')
  assert.equal(state.getMessage().textContent, 'Sem conexão com o serviço.')
  assert.match(root.className, /kolnd-error-state/)
  assert.match(root.className, /surface-card/)
  assert.match(root.className, /minha-classe/)
  assert.equal(root.getAttribute('role'), 'alert')
  assert.ok(root.getAttribute('aria-labelledby'))
  assert.ok(root.getAttribute('aria-describedby'))

  const toggle = root.querySelector('.kolnd-error-state__technical-toggle')
  const panel = root.querySelector('.kolnd-error-state__technical-pre')
  assert.ok(toggle)
  assert.ok(panel)
  assert.equal(toggle.getAttribute('aria-expanded'), 'false')
  assert.equal(toggle.dataset.expanded, 'false')
  assert.equal(panel.hidden, true)
  assert.equal(panel.textContent, 'stack trace\nlinha 2')
  assert.match(toggle.textContent, /Detalhes do erro/)

  toggle.click()
  assert.equal(state.isTechnicalExpanded(), true)
  assert.equal(toggle.getAttribute('aria-expanded'), 'true')
  assert.equal(toggle.dataset.expanded, 'true')
  assert.equal(panel.hidden, false)

  assert.equal(state.toggleTechnical(), false)
  assert.equal(panel.hidden, true)
  toggle.click()
  assert.equal(state.isTechnicalExpanded(), true)

  const retryButton = state.getRetryButton()
  assert.ok(retryButton)
  assert.equal(retryButton.disabled, false)
  assert.match(retryButton.className, /kolnd-btn--danger/)
  retryButton.click()
  assert.equal(retries.length, 1)
  assert.ok(retries[0] && typeof retries[0].type === 'string')

  // Foco inicial no retry (síncrono + microtarefa).
  assert.ok(retryButton.focusCount >= 1)
  await Promise.resolve()
  assert.equal(doc.activeElement, retryButton)
  assert.equal(state.focusAction(), true)

  state.destroy()
  assert.equal(root.parentNode, null)
  assert.equal(toggle.listenerCount('click'), 0)
  state.destroy()
})

test('sem técnica e sem retry: getters e ações são seguros', () => {
  const doc = createFakeDocument()
  createFakeWindow(doc)
  const state = createErrorState({
    doc,
    message: 'Algo falhou.',
    technical: '   ',
    autoFocus: false
  })
  const root = state.getElement()
  assert.equal(state.getTitle().textContent, 'Algo deu errado')
  assert.equal(root.querySelector('.kolnd-error-state__technical-toggle'), null)
  assert.equal(state.toggleTechnical(), false)
  assert.equal(state.isTechnicalExpanded(), false)
  assert.equal(state.getRetryButton(), null)
  assert.equal(state.focusAction(), false)
  state.destroy()
  state.destroy()
})

test('autoFocus false não foca e retry desabilitado impede focusAction', async () => {
  const doc = createFakeDocument()
  createFakeWindow(doc)
  let calls = 0
  const state = createErrorState({
    doc,
    message: 'Falha',
    onRetry: () => {
      calls += 1
    },
    autoFocus: false,
    retryVariant: '   '
  })
  const button = state.getRetryButton()
  assert.match(button.className, /kolnd-btn--secondary/)
  assert.equal(button.focusCount, 0)
  await Promise.resolve()
  assert.equal(button.focusCount, 0)
  button.disabled = true
  assert.equal(state.focusAction(), false)
  button.disabled = false
  button.click()
  assert.equal(calls, 1)
  state.destroy()
})
