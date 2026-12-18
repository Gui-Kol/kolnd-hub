// Testes de fluxo do Big Picture (fake DOM + Tauri mock, sem DOM real):
// abertura/fechamento do overlay pelo IPC e por eventos do backend, corrida de
// inicialização (listener x status) e fundo com banner online/capa.

import test from 'node:test'
import assert from 'node:assert/strict'

import {
  BIG_PICTURE_COMMANDS,
  BIG_PICTURE_EVENTS,
  createBigPicture
} from './bigPicture.mjs'

function classListOf(node) {
  return typeof node.className === 'string' ? node.className.split(/\s+/).filter(Boolean) : []
}

class FakeStyle {
  constructor() {
    this.properties = {}
  }

  setProperty(name, value) {
    this.properties[name] = String(value)
  }
}

class FakeNode {
  constructor(doc, tag, namespace = null) {
    this.ownerDocument = doc
    this.nodeType = 1
    this.tag = tag
    this.tagName = String(tag).toUpperCase()
    this.namespace = namespace
    this.children = []
    this.parentNode = null
    this.attributes = {}
    this.className = ''
    this._textContent = ''
    this.title = ''
    this.type = ''
    this.id = ''
    this.src = ''
    this.alt = ''
    this.hidden = false
    this.disabled = false
    this.style = new FakeStyle()
    this.listeners = new Map()
    this.focusCount = 0
  }

  get textContent() {
    return this._textContent
  }

  set textContent(value) {
    this._textContent = String(value ?? '')
    for (const child of this.children) child.parentNode = null
    this.children = []
  }

  get isConnected() {
    let current = this
    while (current) {
      if (current === this.ownerDocument.body) return true
      current = current.parentNode
    }
    return false
  }

  setAttribute(name, value) {
    this.attributes[name] = String(value)
    if (name === 'id') this.id = String(value)
  }

  getAttribute(name) {
    return Object.prototype.hasOwnProperty.call(this.attributes, name)
      ? this.attributes[name]
      : null
  }

  hasAttribute(name) {
    return Object.prototype.hasOwnProperty.call(this.attributes, name)
  }

  removeAttribute(name) {
    delete this.attributes[name]
  }

  appendChild(node) {
    if (node.parentNode) node.parentNode.removeChild(node)
    node.parentNode = this
    this.children.push(node)
    return node
  }

  append(...nodes) {
    for (const node of nodes) {
      if (node === null || node === undefined) continue
      this.appendChild(node)
    }
  }

  replaceChildren(...nodes) {
    for (const child of this.children) child.parentNode = null
    this.children = []
    this.append(...nodes)
  }

  removeChild(node) {
    const index = this.children.indexOf(node)
    if (index >= 0) this.children.splice(index, 1)
    node.parentNode = null
    return node
  }

  remove() {
    if (this.parentNode) this.parentNode.removeChild(this)
  }

  contains(node) {
    let current = node
    while (current) {
      if (current === this) return true
      current = current.parentNode
    }
    return false
  }

  matches(selector) {
    const trimmed = String(selector).trim()
    if (!trimmed) return false
    if (trimmed.includes('.')) {
      const classes = trimmed.split('.')
      const tagPart = classes.shift()
      if (tagPart && tagPart !== '*' && this.tagName.toLowerCase() !== tagPart.toLowerCase())
        return false
      const own = classListOf(this)
      return classes.every((cls) => own.includes(cls))
    }
    if (trimmed.startsWith('#')) return this.id === trimmed.slice(1)
    const attr = trimmed.match(/^\[([a-zA-Z0-9_-]+)(?:="([^"]*)")?\]$/)
    if (attr) {
      const [, name, value] = attr
      if (!Object.prototype.hasOwnProperty.call(this.attributes, name)) return false
      return value === undefined ? true : this.attributes[name] === value
    }
    return this.tagName.toLowerCase() === trimmed.toLowerCase()
  }

  walk(predicate, out = []) {
    for (const child of this.children) {
      if (predicate(child)) out.push(child)
      if (child.walk) child.walk(predicate, out)
    }
    return out
  }

  querySelectorAll(selector) {
    return this.walk((node) => node.matches(selector))
  }

  querySelector(selector) {
    return this.querySelectorAll(selector)[0] ?? null
  }

  addEventListener(type, handler) {
    if (!this.listeners.has(type)) this.listeners.set(type, [])
    this.listeners.get(type).push(handler)
  }

  removeEventListener(type, handler) {
    const list = this.listeners.get(type)
    if (!list) return
    const index = list.indexOf(handler)
    if (index >= 0) list.splice(index, 1)
  }

  dispatch(type, extra = {}) {
    const event = {
      type,
      target: this,
      currentTarget: this,
      defaultPrevented: false,
      propagationStopped: false,
      preventDefault() {
        this.defaultPrevented = true
      },
      stopPropagation() {
        this.propagationStopped = true
      },
      ...extra
    }
    let node = this
    while (node) {
      const list = [...(node.listeners?.get(type) ?? [])]
      event.currentTarget = node
      for (const handler of list) handler(event)
      if (event.propagationStopped) break
      node = node.parentNode
    }
    return event
  }

  focus() {
    this.focusCount += 1
    this.ownerDocument.activeElement = this
  }
}

function createFakeDocument() {
  const doc = {
    created: [],
    activeElement: null,
    createElement(tag) {
      const node = new FakeNode(doc, tag)
      doc.created.push(node)
      return node
    },
    createElementNS(namespace, tag) {
      const node = new FakeNode(doc, tag, namespace)
      doc.created.push(node)
      return node
    },
    querySelector(selector) {
      return doc.body.querySelector(selector)
    },
    querySelectorAll(selector) {
      return doc.body.querySelectorAll(selector)
    }
  }
  doc.body = new FakeNode(doc, 'body')
  doc.documentElement = new FakeNode(doc, 'html')
  doc.body.parentNode = doc.documentElement
  doc.activeElement = doc.body
  return doc
}

function createFakeWindow(doc, options = {}) {
  const listeners = new Map()
  const timers = new Map()
  const intervals = new Map()
  let seq = 0
  const win = {
    innerWidth: 1280,
    innerHeight: 800,
    location: options.location ?? { search: '' },
    navigator: options.navigator ?? {},
    __TAURI__: options.tauri ?? undefined,
    addEventListener(type, handler) {
      if (!listeners.has(type)) listeners.set(type, [])
      listeners.get(type).push(handler)
    },
    removeEventListener(type, handler) {
      const list = listeners.get(type)
      if (!list) return
      const index = list.indexOf(handler)
      if (index >= 0) list.splice(index, 1)
    },
    dispatch(type, event = {}) {
      const base = {
        type,
        target: doc.activeElement ?? doc.body,
        defaultPrevented: false,
        preventDefault() {
          this.defaultPrevented = true
        },
        stopPropagation() {},
        ...event
      }
      for (const handler of [...(listeners.get(type) ?? [])]) handler(base)
      return base
    },
    listenerCount(type) {
      return (listeners.get(type) ?? []).length
    },
    setTimeout(fn) {
      seq += 1
      timers.set(seq, fn)
      return seq
    },
    clearTimeout(id) {
      timers.delete(id)
    },
    setInterval(fn) {
      seq += 1
      intervals.set(seq, fn)
      return seq
    },
    clearInterval(id) {
      intervals.delete(id)
    },
    requestAnimationFrame(fn) {
      seq += 1
      timers.set(seq, fn)
      return seq
    },
    cancelAnimationFrame(id) {
      timers.delete(id)
    }
  }
  win.document = doc
  win._flushIntervals = () => {
    for (const fn of [...intervals.values()]) fn()
  }
  return win
}

const flushPromises = () => new Promise((resolve) => setImmediate(resolve))
async function settle(times = 5) {
  for (let i = 0; i < times; i += 1) await flushPromises()
}

const SAMPLE_GAMES = [
  {
    id: 'steam-1',
    name: 'Steam Game',
    origin: 'steam',
    steamAppId: 239140,
    iconPath: 'C:\\s1.png',
    coverPath: null
  },
  {
    id: 'steam-2',
    name: 'Steam Com Capa',
    origin: 'steam',
    steamAppId: 250900,
    iconPath: 'C:\\s2.png',
    coverPath: 'C:\\s2-cover.png'
  }
]

function createInvoke(handlers = {}) {
  const calls = []
  const defaults = {
    [BIG_PICTURE_COMMANDS.getPrefs]: () => ({
      success: true,
      data: { monitorId: null, hudButton: 11, sounds: true }
    }),
    [BIG_PICTURE_COMMANDS.getMonitors]: () => ({ success: true, data: [] }),
    [BIG_PICTURE_COMMANDS.enter]: () => ({
      success: true,
      data: { ok: true, active: true, monitorId: '-456' }
    }),
    [BIG_PICTURE_COMMANDS.exit]: () => ({
      success: true,
      data: { active: false, monitorId: null }
    }),
    [BIG_PICTURE_COMMANDS.status]: () => ({
      success: true,
      data: { active: false, monitorId: null }
    }),
    [BIG_PICTURE_COMMANDS.gamesGet]: () => ({ success: true, data: SAMPLE_GAMES }),
    [BIG_PICTURE_COMMANDS.gamesRunning]: () => ({ success: true, data: [] }),
    [BIG_PICTURE_COMMANDS.gamesGetIcon]: (args) => ({
      success: true,
      data: `data:image/png;base64,ICON-${args?.id}`
    }),
    [BIG_PICTURE_COMMANDS.gamesGetCover]: (args) => ({
      success: true,
      data: args?.id === 'steam-2' ? 'data:image/png;base64,COVER-S2' : null
    })
  }
  const table = { ...defaults, ...handlers }
  const invoke = (command, args) => {
    calls.push({ command, args })
    const handler = table[command]
    if (typeof handler !== 'function') return Promise.resolve({ success: true })
    try {
      return Promise.resolve(handler(args, calls))
    } catch (err) {
      return Promise.reject(err)
    }
  }
  return { invoke, calls }
}

function createTauriEventMock() {
  const handlers = new Map()
  const pending = []
  let deferred = false
  const unlistened = []
  return {
    api: {
      event: {
        listen(name, handler) {
          if (!deferred) {
            if (!handlers.has(name)) handlers.set(name, [])
            handlers.get(name).push(handler)
            const off = () => {
              const list = handlers.get(name) ?? []
              const index = list.indexOf(handler)
              if (index >= 0) list.splice(index, 1)
              unlistened.push(name)
            }
            return Promise.resolve(off)
          }
          return new Promise((resolve) => {
            pending.push({ name, handler, resolve, off: () => unlistened.push(name) })
          })
        }
      }
    },
    defer() {
      deferred = true
    },
    resolveAll() {
      for (const item of pending.splice(0)) {
        if (!handlers.has(item.name)) handlers.set(item.name, [])
        handlers.get(item.name).push(item.handler)
        item.resolve(() => {
          const list = handlers.get(item.name) ?? []
          const index = list.indexOf(item.handler)
          if (index >= 0) list.splice(index, 1)
          item.off()
        })
      }
    },
    emit(name, payload) {
      for (const handler of [...(handlers.get(name) ?? [])]) {
        handler({ payload })
      }
    },
    count(name) {
      return (handlers.get(name) ?? []).length
    },
    unlistened
  }
}

function createFlow(overrides = {}, options = {}) {
  const doc = createFakeDocument()
  const eventBus = createTauriEventMock()
  if (options.deferEvents === true) eventBus.defer()
  const { invoke, calls } = createInvoke(overrides)
  const completed = []
  const win = createFakeWindow(doc, {
    tauri: {
      core: { invoke },
      event: eventBus.api.event
    },
    location: options.location
  })
  const controller = createBigPicture({
    doc,
    win,
    container: doc.body,
    sound: {
      play: (kind, enabled) => {
        completed.push({ kind, enabled })
        return enabled
      }
    }
  })
  return { doc, win, invoke, calls, controller, eventBus }
}

test('start espera os listeners antes de sincronizar o status (sem perder o enter do boot)', async () => {
  const flow = createFlow({}, { deferEvents: true })
  let backendActive = false
  const original = flow.win.__TAURI__.core.invoke
  let statusCalls = 0
  flow.win.__TAURI__.core.invoke = (command, args) => {
    if (command === BIG_PICTURE_COMMANDS.status) {
      statusCalls += 1
      return Promise.resolve({
        success: true,
        data: { active: backendActive, monitorId: backendActive ? '-456' : null }
      })
    }
    return original(command, args)
  }
  // O listener ainda está pendente: o status não pode ser consultado antes.
  const startPromise = flow.controller.start()
  await settle()
  assert.equal(statusCalls, 0)
  assert.equal(flow.eventBus.count(BIG_PICTURE_EVENTS.entered), 0)

  // O backend entra no modo durante o registro (ex.: --bigpicture): o evento
  // se perde, mas o status consultado depois dos listeners reflete o estado.
  backendActive = true
  flow.eventBus.resolveAll()
  await startPromise
  await settle()
  assert.equal(statusCalls, 1)
  assert.equal(flow.controller.getState().open, true)
  assert.equal(flow.controller.getState().monitorId, '-456')
  assert.ok(flow.doc.body.querySelector('#big-picture-overlay'))
  flow.controller.destroy()
})

test('eventos do backend abrem/fecham o overlay e o listener é cancelado no destroy', async () => {
  const flow = createFlow()
  await flow.controller.start()
  await settle()
  assert.equal(flow.eventBus.count(BIG_PICTURE_EVENTS.entered), 1)
  assert.equal(flow.eventBus.count(BIG_PICTURE_EVENTS.exited), 1)
  assert.equal(flow.eventBus.count(BIG_PICTURE_EVENTS.fullscreenChanged), 1)
  assert.equal(flow.eventBus.count(BIG_PICTURE_EVENTS.enterRequested), 1)

  flow.eventBus.emit(BIG_PICTURE_EVENTS.entered, { active: true, monitorId: '-456' })
  await settle()
  assert.equal(flow.controller.getState().open, true)
  assert.equal(flow.controller.getState().monitorId, '-456')
  assert.ok(flow.doc.body.querySelector('#big-picture-overlay'))

  flow.eventBus.emit(BIG_PICTURE_EVENTS.exited, { active: false })
  await settle()
  assert.equal(flow.controller.getState().open, false)
  assert.equal(flow.doc.body.querySelector('#big-picture-overlay'), null)

  flow.eventBus.emit(BIG_PICTURE_EVENTS.enterRequested, { captureDataUrl: null })
  await settle()
  assert.equal(flow.controller.getState().open, true)

  flow.controller.destroy()
  assert.equal(flow.eventBus.count(BIG_PICTURE_EVENTS.entered), 0)
  assert.equal(flow.eventBus.unlistened.length, 4)
})

test('enter/exit pelo IPC monta e desmonta o overlay e restaura o foco', async () => {
  const flow = createFlow()
  const doc = flow.doc
  const win = flow.win
  const previous = doc.createElement('button')
  previous.textContent = 'Abrir Big Picture'
  doc.body.append(previous)
  previous.focus()
  await flow.controller.start()
  await settle()

  assert.equal(await flow.controller.enter(), true)
  await settle(6)
  const overlay = doc.body.querySelector('#big-picture-overlay')
  assert.ok(overlay)
  assert.equal(overlay.getAttribute('role'), 'dialog')
  assert.equal(overlay.getAttribute('aria-modal'), 'true')
  assert.equal(overlay.getAttribute('aria-label'), 'Big Picture')
  assert.equal(overlay.getAttribute('aria-hidden'), null)
  assert.equal(doc.activeElement, overlay)
  assert.equal(
    flow.calls.filter((call) => call.command === BIG_PICTURE_COMMANDS.enter).length,
    1
  )
  // A biblioteca carregou e o overlay tem os cards dos jogos.
  assert.equal(overlay.querySelectorAll('.kolnd-bp__card').length, 2)

  // Esc fecha o Big Picture chamando o IPC de saída e devolve o foco.
  win.dispatch('keydown', { key: 'Escape' })
  await settle(6)
  assert.equal(doc.body.querySelector('#big-picture-overlay'), null)
  assert.equal(
    flow.calls.filter((call) => call.command === BIG_PICTURE_COMMANDS.exit).length,
    1
  )
  assert.equal(doc.activeElement, previous)

  // Pode abrir novamente depois de fechar.
  assert.equal(await flow.controller.enter(), true)
  await settle(4)
  assert.ok(doc.body.querySelector('#big-picture-overlay'))
  flow.controller.destroy()
  assert.equal(doc.body.querySelector('#big-picture-overlay'), null)
})

test('foco na janela reconcilia o overlay com o status do backend', async () => {
  const flow = createFlow()
  let active = false
  const baseInvoke = flow.win.__TAURI__.core.invoke
  flow.win.__TAURI__.core.invoke = (command, args) => {
    if (command === BIG_PICTURE_COMMANDS.status) {
      return Promise.resolve({
        success: true,
        data: { active, monitorId: active ? '-456' : null }
      })
    }
    return baseInvoke(command, args)
  }
  await flow.controller.start()
  await settle()
  assert.equal(flow.controller.getState().open, false)
  assert.equal(flow.win.listenerCount('focus'), 1)

  // Backend entrou sem evento chegar: foco na janela abre o overlay.
  active = true
  flow.win.dispatch('focus')
  await settle(5)
  assert.equal(flow.controller.getState().open, true)
  assert.ok(flow.doc.body.querySelector('#big-picture-overlay'))

  // Backend saiu: foco na janela fecha o overlay órfão.
  active = false
  flow.win.dispatch('focus')
  await settle(4)
  assert.equal(flow.controller.getState().open, false)
  assert.equal(flow.doc.body.querySelector('#big-picture-overlay'), null)

  flow.controller.destroy()
  assert.equal(flow.win.listenerCount('focus'), 0)
})

test('listenEvent assíncrono é aguardado antes do status e cancelado no destroy', async () => {
  const doc = createFakeDocument()
  const { invoke: baseInvoke } = createInvoke()
  const called = []
  const invoke = (command, args) => {
    called.push(command)
    return baseInvoke(command, args)
  }
  const win = createFakeWindow(doc)
  const pendingEntered = []
  const unsubscribed = []
  const controller = createBigPicture({
    doc,
    win,
    container: doc.body,
    invoke,
    listenEvent: (name) => {
      if (name === BIG_PICTURE_EVENTS.entered) {
        return new Promise((resolve) => pendingEntered.push(resolve))
      }
      if (name === BIG_PICTURE_EVENTS.exited) return Promise.resolve(null)
      return Promise.resolve(() => unsubscribed.push(name))
    },
    sound: { play: () => true }
  })
  const starting = controller.start()
  await settle(2)
  assert.equal(called.includes(BIG_PICTURE_COMMANDS.status), false)
  pendingEntered[0](() => unsubscribed.push(BIG_PICTURE_EVENTS.entered))
  await starting
  await settle(2)
  assert.equal(called.includes(BIG_PICTURE_COMMANDS.status), true)
  controller.destroy()
  assert.ok(unsubscribed.includes(BIG_PICTURE_EVENTS.entered))
  assert.ok(unsubscribed.includes(BIG_PICTURE_EVENTS.fullscreenChanged))
  assert.ok(unsubscribed.includes(BIG_PICTURE_EVENTS.enterRequested))

  // Listener que resolve depois do destroy chama o unsubscribe na chegada.
  const doc2 = createFakeDocument()
  const win2 = createFakeWindow(doc2)
  const late = []
  const controller2 = createBigPicture({
    doc: doc2,
    win: win2,
    container: doc2.body,
    invoke: baseInvoke,
    listenEvent: (name) =>
      new Promise((resolve) => {
        late.push({ name, resolve })
      }),
    sound: { play: () => true }
  })
  const starting2 = controller2.start()
  controller2.destroy()
  let lateUnsubscribed = false
  for (const item of late) {
    item.resolve(() => {
      lateUnsubscribed = true
    })
  }
  await starting2
  await settle(2)
  assert.equal(lateUnsubscribed, true)

  // erros ao cancelar listeners/foco no destroy nunca vazam do destroy.
  const doc3 = createFakeDocument()
  const win3 = createFakeWindow(doc3)
  const controller3 = createBigPicture({
    doc: doc3,
    win: win3,
    container: doc3.body,
    invoke: baseInvoke,
    listenEvent: () => () => {
      throw new Error('unlisten boom')
    },
    sound: { play: () => true }
  })
  await controller3.start()
  const originalRemove = win3.removeEventListener
  win3.removeEventListener = (type, handler) => {
    if (type === 'focus') throw new Error('focus boom')
    return originalRemove(type, handler)
  }
  assert.doesNotThrow(() => controller3.destroy())

  const doc4 = createFakeDocument()
  const win4 = createFakeWindow(doc4)
  const lateThrowing = []
  const controller4 = createBigPicture({
    doc: doc4,
    win: win4,
    container: doc4.body,
    invoke: baseInvoke,
    listenEvent: (name) =>
      new Promise((resolve) => {
        lateThrowing.push(resolve)
      }),
    sound: { play: () => true }
  })
  const starting4 = controller4.start()
  controller4.destroy()
  for (const resolve of lateThrowing) {
    resolve(() => {
      throw new Error('late boom')
    })
  }
  await starting4
  await settle(2)
})

test('fluxo de fundo: banner online carrega, capa tem prioridade e cache evita nova sonda', async () => {
  const flow = createFlow()
  await flow.controller.start()
  await settle()
  assert.equal(await flow.controller.enter(), true)
  await settle(6)

  const doc = flow.doc
  const bg = doc.body.querySelector('.kolnd-bp__bg')
  assert.equal(bg.getAttribute('data-bp-bg-kind'), 'icon')
  const probes = () =>
    doc.created.filter(
      (node) =>
        node.tagName === 'IMG' &&
        node.parentNode === null &&
        node.src.startsWith('https://cdn.cloudflare.steamstatic.com/')
    )
  const hero = probes().find((node) => node.src.endsWith('/239140/library_hero.jpg'))
  assert.ok(hero)
  hero.dispatch('load')
  await settle(3)
  assert.equal(bg.getAttribute('data-bp-bg-kind'), 'banner')
  assert.equal(bg.getAttribute('data-bp-bg-game'), 'steam-1')
  assert.ok(
    doc.body.querySelector('.kolnd-bp__bg-layer--current').querySelector('.kolnd-bp__bg-art--banner')
  )

  // Foco no jogo com capa escolhida: capa vence o banner.
  flow.win.dispatch('keydown', { key: 'ArrowRight' })
  await settle(6)
  assert.equal(bg.getAttribute('data-bp-bg-kind'), 'cover')
  assert.equal(bg.getAttribute('data-bp-bg-game'), 'steam-2')
  assert.ok(
    doc.body.querySelector('.kolnd-bp__bg-layer--current').querySelector('.kolnd-bp__bg-art--cover')
  )

  // Volta ao primeiro jogo: banner já em cache, sem nova sonda.
  const countBefore = probes().length
  flow.win.dispatch('keydown', { key: 'ArrowLeft' })
  await settle(4)
  flow.win._flushIntervals()
  await settle(3)
  assert.equal(bg.getAttribute('data-bp-bg-kind'), 'banner')
  assert.equal(probes().length, countBefore)
  flow.controller.destroy()
})
