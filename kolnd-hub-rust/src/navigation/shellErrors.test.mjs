// Testes do tratamento genérico de erros de inicialização do shell
// (ErrorState por página com retry + start sem rejeição não tratada).

import test from 'node:test'
import assert from 'node:assert/strict'

import {
  SHELL_PAGE_ERROR_FALLBACK,
  SHELL_PAGE_LABELS,
  createShellPageErrors,
  describeShellPageError,
  runShellScreenStart,
  shellPageErrorTitle
} from './shellErrors.mjs'
import { createFakeDocument, createFakeWindow, flushPromises } from '../test/fakeDom.mjs'

test('mensagens e títulos de erro do shell em pt-BR', () => {
  assert.equal(describeShellPageError(new Error('  IPC indisponível  ')), 'IPC indisponível')
  assert.equal(describeShellPageError(null), SHELL_PAGE_ERROR_FALLBACK)
  assert.equal(describeShellPageError({ message: '   ' }), SHELL_PAGE_ERROR_FALLBACK)
  assert.equal(describeShellPageError('texto solto'), SHELL_PAGE_ERROR_FALLBACK)
  assert.equal(shellPageErrorTitle('inicializacao'), 'Não foi possível carregar Meu PC')
  assert.equal(shellPageErrorTitle('settings'), 'Não foi possível carregar Configurações')
  assert.equal(shellPageErrorTitle('desconhecida'), 'Não foi possível carregar esta tela')
  assert.equal(SHELL_PAGE_LABELS.chat, 'Chat')
})

test('createShellPageErrors exige document', () => {
  assert.throws(() => createShellPageErrors({ doc: null }), TypeError)
})

test('show substitui o host por ErrorState acessível e retry limpa antes de repetir', () => {
  const doc = createFakeDocument()
  const win = createFakeWindow(doc)
  const host = doc.createElement('div')
  doc.body.append(host)
  const pageHosts = new Map([['settings', host]])
  const controller = createShellPageErrors({ doc, win, pageHosts })

  let retried = 0
  const state = controller.show('settings', new Error('falhou ao iniciar'), {
    onRetry: () => {
      retried += 1
      assert.equal(controller.has('settings'), false)
      assert.equal(host.children.length, 0)
    }
  })
  assert.ok(state)
  assert.equal(controller.has('settings'), true)
  assert.ok(controller.getElement('settings'))
  assert.equal(host.children.length, 1)
  const alert = host.children[0]
  assert.equal(alert.getAttribute('role'), 'alert')
  assert.match(alert.textContent, /Não foi possível carregar Configurações/)
  assert.match(alert.textContent, /falhou ao iniciar/)

  const retryButton = alert.querySelector('button')
  assert.ok(retryButton)
  retryButton.click()
  assert.equal(retried, 1)
  assert.equal(controller.has('settings'), false)
  assert.equal(host.children.length, 0)
})

test('show sem onRetry não cria botão; show repetido limpa erro anterior', () => {
  const doc = createFakeDocument()
  const win = createFakeWindow(doc)
  const host = doc.createElement('div')
  doc.body.append(host)
  const controller = createShellPageErrors({ doc, win, pageHosts: { biblioteca: host } })

  const first = controller.show('biblioteca', { message: 'erro 1' }, { autoFocus: false })
  assert.ok(first)
  assert.equal(host.children[0].querySelector('button'), null)
  assert.equal(first.getElement().getAttribute('role'), 'alert')

  controller.show('biblioteca', new Error('erro 2'))
  assert.equal(host.children.length, 1)
  assert.match(host.children[0].textContent, /erro 2/)
  assert.equal(controller.clear('biblioteca'), true)
  assert.equal(controller.clear('biblioteca'), false)
  controller.show('biblioteca', new Error('erro 3'))
  controller.destroy()
  assert.equal(controller.has('biblioteca'), false)
  assert.equal(host.children.length, 0)
})

test('show sem host ou com host inválido usa toast de erro como fallback', () => {
  const doc = createFakeDocument()
  const win = createFakeWindow(doc)
  const toasts = []
  const controller = createShellPageErrors({
    doc,
    win,
    pageHosts: new Map([['chat', { append() {} }]]),
    showToast: (kind, message) => toasts.push([kind, message])
  })
  assert.equal(controller.show('settings', new Error('sem host')), null)
  assert.equal(controller.show('chat', new Error('host sem replaceChildren')), null)
  assert.equal(toasts.length, 2)
  assert.equal(toasts[0][0], 'error')
  assert.match(toasts[0][1], /Configurações: sem host/)
  assert.match(toasts[1][1], /Chat: host sem replaceChildren/)

  // showToast que lança não derruba o shell.
  const quebrado = createShellPageErrors({
    doc,
    win,
    pageHosts: new Map(),
    showToast: () => {
      throw new Error('toast quebrado')
    }
  })
  assert.equal(quebrado.show('ia', new Error('x')), null)
})

test('runShellScreenStart cobre start síncrono/assíncrono, onStarted e falhas', async () => {
  const failures = []
  const started = []
  await runShellScreenStart({
    screen: {
      start() {
        started.push('sync')
        return true
      }
    },
    onStarted: (result) => {
      started.push(['started', result])
    },
    onFailure: (error) => failures.push(error)
  })
  assert.deepEqual(started, ['sync', ['started', true]])
  assert.equal(failures.length, 0)

  await runShellScreenStart({
    screen: { start: async () => 'ok' },
    onStarted: (result) => started.push(result)
  })
  assert.equal(started.at(-1), 'ok')

  // Sem start: ainda executa onStarted (e captura erro dele).
  await runShellScreenStart({ screen: null, onStarted: () => started.push('sem-start') })
  assert.equal(started.at(-1), 'sem-start')
  await runShellScreenStart({
    screen: null,
    onStarted: () => {
      throw new Error('onStarted falhou')
    },
    onFailure: (error) => failures.push(error.message)
  })
  assert.equal(failures.at(-1), 'onStarted falhou')

  // start que rejeita chama onFailure sem unhandled rejection.
  await runShellScreenStart({
    screen: { start: async () => Promise.reject(new Error('rejeitou')) },
    onFailure: (error) => failures.push(error.message)
  })
  assert.equal(failures.at(-1), 'rejeitou')

  // start que lança sincronamente também.
  await runShellScreenStart({
    screen: {
      start() {
        throw new Error('lançou')
      }
    },
    onFailure: (error) => failures.push(error.message)
  })
  assert.equal(failures.at(-1), 'lançou')

  // Sem onFailure a falha é capturada e não vira unhandled rejection.
  await runShellScreenStart({
    screen: {
      start() {
        throw new Error('silenciosa')
      }
    }
  })
  // onFailure que lança é ignorado.
  await runShellScreenStart({
    screen: {
      start: () => Promise.reject(new Error('x'))
    },
    onFailure: () => {
      throw new Error('callback quebrado')
    }
  })
  await flushPromises(2)
})
