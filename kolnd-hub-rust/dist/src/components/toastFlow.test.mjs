// Testes de fluxo do Toast/ToastRegion com fake DOM e timers fake:
// render por tom, título, pausa em hover/foco, retomada, timeout, botão,
// destroy e região.

import test from 'node:test'
import assert from 'node:assert/strict'

import { createToast, createToastRegion } from './toast.mjs'
import { createFakeDocument, createFakeWindow } from '../test/fakeDom.mjs'

function setup() {
  const doc = createFakeDocument()
  let currentNow = 1000
  const win = createFakeWindow(doc, { now: () => currentNow })
  win.Date = { now: () => currentNow }
  return {
    doc,
    win,
    advance: (ms) => {
      currentNow += ms
    },
    now: () => currentNow
  }
}

test('createToast exige document e message; createToastRegion exige document', () => {
  assert.throws(() => createToast({}), /document/)
  assert.throws(() => createToastRegion({}), /document/)
  const doc = createFakeDocument()
  createFakeWindow(doc)
  assert.throws(() => createToast({ doc, message: '   ' }), /message/)
})

test('renderiza título, mensagem, ícone, pausa em hover/foco e fecha no timeout', () => {
  const ctx = setup()
  const { doc, win } = ctx
  const closes = []
  const toast = createToast({
    doc,
    win,
    kind: 'success',
    title: 'Salvo',
    message: 'Configurações gravadas.',
    duration: 1000,
    id: 'toast-1',
    className: 'extra',
    closeLabel: 'Fechar aviso',
    onClose: (info) => closes.push(info)
  })
  const element = toast.getElement()
  assert.equal(toast.isOpen(), true)
  assert.match(element.className, /kolnd-toast/)
  assert.match(element.className, /kolnd-toast--success/)
  assert.match(element.className, /extra/)
  assert.equal(element.id, 'toast-1')
  assert.equal(element.dataset.kind, 'success')
  assert.equal(element.getAttribute('role'), 'status')
  assert.equal(element.getAttribute('aria-live'), 'polite')
  assert.equal(element.getAttribute('aria-atomic'), 'true')
  assert.equal(element.querySelector('.kolnd-toast__title').textContent, 'Salvo')
  assert.equal(element.querySelector('.kolnd-toast__message').textContent, 'Configurações gravadas.')
  assert.equal(element.querySelector('.kolnd-toast__close').getAttribute('aria-label'), 'Fechar aviso')
  assert.equal(element.parentNode, doc.body)
  assert.equal(win.timeouts.length, 1)
  assert.equal(win.timeouts[0].delay, 1000)

  // Hover pausa: 300 ms depois restam 700 ms.
  ctx.advance(300)
  element.dispatch('mouseenter')
  assert.equal(win.timeouts[0].cleared, true)
  element.dispatch('mouseleave')
  assert.equal(win.timeouts.length, 2)
  assert.equal(win.timeouts[1].delay, 700)
  assert.equal(win.timeouts[1].cleared, false)

  // Foco pausa e retoma com o restante.
  element.dispatch('focusin')
  assert.equal(win.timeouts[1].cleared, true)
  ctx.advance(200)
  element.dispatch('focusout')
  assert.equal(win.timeouts.length, 3)
  // Pausar congela o tempo restante (700 ms), então retoma com 700 ms.
  assert.equal(win.timeouts[2].delay, 700)

  // Mouse enter + foco + saída do mouse continua pausado até o foco sair.
  element.dispatch('mouseenter')
  element.dispatch('focusin')
  element.dispatch('mouseleave')
  assert.equal(win.timeouts[2].cleared, true)
  assert.equal(win.timeouts.length, 3)
  element.dispatch('focusout')
  assert.equal(win.timeouts.length, 4)
  assert.equal(win.timeouts[3].delay, 700)

  // Disparar o timeout fecha com reason 'timeout'.
  win.timeouts[3].callback()
  assert.equal(toast.isOpen(), false)
  assert.equal(element.parentNode, null)
  assert.equal(closes.length, 1)
  assert.deepEqual(closes[0], { id: 'toast-1', kind: 'success', reason: 'timeout' })
  assert.equal(toast.close(), false)
})

test('botão fechar, pause/resume direto, duration 0 e destroy', () => {
  const ctx = setup()
  const { doc, win } = ctx
  const closes = []
  const toast = createToast({
    doc,
    win,
    kind: 'error',
    message: 'Falha',
    duration: 800,
    onClose: (info) => closes.push(info)
  })
  const element = toast.getElement()
  assert.equal(element.getAttribute('role'), 'alert')
  assert.equal(element.getAttribute('aria-live'), 'assertive')
  assert.equal(element.querySelector('.kolnd-toast__title'), null)
  assert.equal(element.querySelector('.kolnd-toast__close').getAttribute('aria-label'), 'Fechar aviso')

  // pause/resume programáticos.
  toast.pause()
  assert.equal(win.timeouts[0].cleared, true)
  toast.resume()
  assert.equal(win.timeouts.length, 2)
  toast.resume()
  assert.equal(win.timeouts.length, 2)

  const clickEvent = element.querySelector('.kolnd-toast__close').dispatch('click')
  assert.equal(clickEvent.defaultPrevented, true)
  assert.equal(toast.isOpen(), false)
  assert.equal(element.parentNode, null)
  assert.equal(closes[0].reason, 'button')
  assert.equal(closes[0].kind, 'error')
  toast.close()
  assert.equal(closes.length, 1)

  // duration 0 não agenda timeout; pause/resume são no-op.
  const before = win.timeouts.length
  const persistent = createToast({ doc, win, kind: 'info', message: 'Fica aberto', duration: 0 })
  assert.equal(win.timeouts.length, before)
  persistent.pause()
  persistent.resume()
  assert.equal(win.timeouts.length, before)
  persistent.getElement().dispatch('mouseenter')
  persistent.getElement().dispatch('focusin')
  persistent.getElement().dispatch('mouseleave')
  persistent.getElement().dispatch('focusout')
  persistent.destroy()
  assert.equal(persistent.isOpen(), false)

  // Sem título e kind inválido cai em info; fechar sem parentNode usa remove().
  const detached = createToast({ doc, win, kind: 'x', message: 'Info', duration: 0 })
  assert.equal(detached.getElement().dataset.kind, 'info')
  detached.getElement().remove()
  assert.equal(detached.close(), true)
  assert.equal(detached.close(), false)
})

test('createToastRegion monta região com classe extra e respeita container', () => {
  const doc = createFakeDocument()
  createFakeWindow(doc)
  const region = createToastRegion({ doc, className: 'extra' })
  assert.match(region.className, /kolnd-toast-region/)
  assert.match(region.className, /extra/)
  assert.equal(region.dataset.kolndToastRegion, 'true')
  assert.equal(region.parentNode, doc.body)

  const host = doc.createElement('div')
  doc.body.append(host)
  const custom = createToastRegion({ doc, container: host })
  assert.equal(custom.parentNode, host)
  assert.equal(custom.className, 'kolnd-toast-region')
})
