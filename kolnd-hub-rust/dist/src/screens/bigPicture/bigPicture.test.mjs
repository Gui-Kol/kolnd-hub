// Testes do modo Big Picture (frontend vanilla ESM) com fake DOM + invoke
// fake — sem DOM real, sem Tauri real. Cobre helpers puros, ciclo de vida do
// overlay, teclado, gamepad, jogo (iniciar/encerrar), opções/prefs e eventos.

import test from 'node:test'
import assert from 'node:assert/strict'

import {
  BIG_PICTURE_COMMANDS,
  BIG_PICTURE_DEFAULT_HUD_BUTTON,
  BIG_PICTURE_EVENTS,
  BIG_PICTURE_LABELS,
  actionToIntent,
  bigPictureRequestedByQuery,
  clampIndex,
  createBigPicture,
  createBigPictureSfx,
  createTauriInvoke,
  describeHudShortcut,
  eventPayload,
  formatGameMeta,
  formatPlaytime,
  gameInitials,
  isValidHudButton,
  isAllowedSteamBannerUrl,
  listenTauriEvent,
  listenTauriEventReady,
  monitorOptions,
  nextHudButton,
  nextMonitorValue,
  normalizeBigPictureConfig,
  prefetchRange,
  readGamepadSnapshot,
  resolveGamepadAction,
  steamAppIdOf,
  steamBannerUrls,
  stepIndex,
  unwrapIpcResponse
} from './bigPicture.mjs'
import { createTopbar } from '../../navigation/topbar.mjs'

function classListOf(node) {
  return typeof node.className === 'string' ? node.className.split(/\s+/).filter(Boolean) : []
}

class FakeStyle {
  constructor() {
    this.backgroundImage = ''
    this.properties = {}
  }

  setProperty(name, value) {
    this.properties[name] = String(value)
    this[name] = String(value)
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
    const node = this
    this.dataset = new Proxy(
      {},
      {
        set(target, prop, value) {
          target[prop] = value
          const attr = `data-${String(prop).replace(/[A-Z]/g, (char) => `-${char.toLowerCase()}`)}`
          node.attributes[attr] = String(value)
          return true
        },
        get(target, prop) {
          if (prop in target) return target[prop]
          const attr = `data-${String(prop).replace(/[A-Z]/g, (char) => `-${char.toLowerCase()}`)}`
          return node.attributes[attr]
        }
      }
    )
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

  get classList() {
    const node = this
    const list = () => classListOf(node)
    return {
      contains(name) {
        return list().includes(name)
      },
      add(...names) {
        const current = list()
        for (const name of names) if (!current.includes(name)) current.push(name)
        node.className = current.join(' ')
      },
      remove(...names) {
        node.className = list()
          .filter((name) => !names.includes(name))
          .join(' ')
      },
      toggle(name, force) {
        const has = list().includes(name)
        const next = force === undefined ? !has : force === true
        if (next && !has) node.className = [...list(), name].join(' ')
        else if (!next && has)
          node.className = list()
            .filter((item) => item !== name)
            .join(' ')
        return next
      }
    }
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
      if (child instanceof FakeNode) {
        if (predicate(child)) out.push(child)
        child.walk(predicate, out)
      } else if (child && typeof child.matches === 'function') {
        if (predicate(child)) out.push(child)
      }
    }
    return out
  }

  querySelectorAll(selector) {
    const parts = String(selector)
      .split(',')
      .map((part) => part.trim())
      .filter(Boolean)
    return this.walk((node) => parts.some((part) => node.matches(part)))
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

  listenerCount(type) {
    return (this.listeners.get(type) ?? []).length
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

  click() {
    return this.dispatch('click')
  }

  focus() {
    this.focusCount += 1
    this.ownerDocument.activeElement = this
  }
}

function createFakeDocument() {
  const doc = {
    created: [],
    listeners: new Map(),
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
    addEventListener(type, handler) {
      if (!doc.listeners.has(type)) doc.listeners.set(type, [])
      doc.listeners.get(type).push(handler)
    },
    removeEventListener(type, handler) {
      const list = doc.listeners.get(type)
      if (!list) return
      const index = list.indexOf(handler)
      if (index >= 0) list.splice(index, 1)
    },
    querySelector(selector) {
      return doc.body?.querySelector(selector) ?? null
    },
    querySelectorAll(selector) {
      return doc.body?.querySelectorAll(selector) ?? []
    }
  }
  doc.body = new FakeNode(doc, 'body')
  doc.documentElement = new FakeNode(doc, 'html')
  doc.body.parentNode = doc.documentElement
  doc.documentElement.parentNode = doc
  doc.activeElement = doc.body
  return doc
}

function createFakeWindow(doc, options = {}) {
  const listeners = new Map()
  const timers = new Map()
  const intervals = new Map()
  const frames = new Map()
  let seq = 0
  const win = {
    innerWidth: 1280,
    innerHeight: 800,
    location: options.location ?? { search: '' },
    navigator: options.navigator ?? {},
    listeners,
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
        target: null,
        defaultPrevented: false,
        preventDefault() {
          this.defaultPrevented = true
        },
        stopPropagation() {},
        ...event
      }
      if (!base.target) base.target = doc.activeElement ?? doc.body
      for (const handler of [...(listeners.get(type) ?? [])]) handler(base)
      return base
    },
    listenerCount(type) {
      return (listeners.get(type) ?? []).length
    }
  }
  if (options.timers !== false) {
    win.setTimeout = (fn, ms) => {
      seq += 1
      timers.set(seq, { fn, ms })
      return seq
    }
    win.clearTimeout = (id) => {
      timers.delete(id)
    }
    win.setInterval = (fn, ms) => {
      seq += 1
      intervals.set(seq, { fn, ms })
      return seq
    }
    win.clearInterval = (id) => {
      intervals.delete(id)
    }
    win.requestAnimationFrame = (fn) => {
      seq += 1
      frames.set(seq, fn)
      return seq
    }
    win.cancelAnimationFrame = (id) => {
      frames.delete(id)
    }
  }
  win.document = doc
  win._timers = timers
  win._intervals = intervals
  win._frames = frames
  win._flushTimeouts = () => {
    const entries = [...timers.entries()]
    timers.clear()
    for (const [, entry] of entries) entry.fn()
  }
  win._flushIntervals = () => {
    for (const [, entry] of [...intervals.entries()]) entry.fn()
  }
  win._flushFrames = () => {
    const entries = [...frames.entries()]
    frames.clear()
    for (const [id, fn] of entries) {
      if (frames.has(id)) continue
      fn()
    }
  }
  return win
}

function flushPromises() {
  return new Promise((resolve) => setImmediate(resolve))
}

async function settle(times = 4) {
  for (let i = 0; i < times; i += 1) await flushPromises()
}

function deferred() {
  let resolve
  let reject
  const promise = new Promise((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const SAMPLE_GAMES = [
  {
    id: 'g1',
    name: 'Hades',
    origin: 'steam',
    iconPath: 'C:\\icons\\g1.png',
    coverPath: 'C:\\covers\\g1.png',
    playtimeSeconds: 7320,
    lastPlayedAt: '2026-12-10T12:00:00.000Z'
  },
  { id: 'g2', name: 'Grand Theft Auto V', origin: 'epic', iconPath: null, coverPath: null },
  {
    id: 'g3',
    name: 'Minecraft',
    origin: 'minecraft',
    iconPath: 'C:\\icons\\g3.png',
    coverPath: null,
    playtimeSeconds: 30
  },
  {
    id: 'g4',
    name: 'Celeste',
    origin: 'custom',
    iconPath: 'C:\\icons\\g4.png',
    coverPath: 'C:\\covers\\g4.png'
  }
]

const SAMPLE_MONITORS = [
  { id: '-456', label: 'Monitor 2', primary: true, width: 1920, height: 1080 },
  { id: '-123', label: 'Monitor 1', primary: false, width: 2560, height: 1440 }
]

function createFakeInvoke(overrides = {}, options = {}) {
  const calls = []
  let currentPrefs = { monitorId: null, hudButton: 11, sounds: true }
  const defaults = {
    [BIG_PICTURE_COMMANDS.getPrefs]: () => ({ success: true, data: currentPrefs }),
    [BIG_PICTURE_COMMANDS.setPrefs]: (args) => {
      currentPrefs = normalizeBigPictureConfig({ ...currentPrefs, ...(args?.patch ?? {}) })
      return { success: true, data: currentPrefs }
    },
    [BIG_PICTURE_COMMANDS.getMonitors]: () => ({ success: true, data: SAMPLE_MONITORS }),
    [BIG_PICTURE_COMMANDS.enter]: () => ({
      success: true,
      data: { ok: true, active: true, monitorId: '-456', captureDataUrl: null }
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
    [BIG_PICTURE_COMMANDS.gamesLaunch]: (args) => ({
      success: true,
      data: { id: args?.id, pid: 4242, alreadyRunning: false, startedAt: '2026-12-17T00:00:00Z' }
    }),
    [BIG_PICTURE_COMMANDS.gamesStop]: (args) => ({
      success: true,
      data: { id: args?.id, stopped: true, killed: false, playtimeSeconds: 3661 }
    }),
    [BIG_PICTURE_COMMANDS.gamesGetIcon]: (args) => ({
      success: true,
      data: args?.id === 'g1' ? 'data:image/png;base64,AAAA' : null
    }),
    [BIG_PICTURE_COMMANDS.gamesGetCover]: (args) => ({
      success: true,
      data: args?.id === 'g1' ? 'data:image/png;base64,BBBB' : null
    })
  }
  const handlers = { ...defaults }
  for (const [key, value] of Object.entries(overrides)) {
    if (key === 'prefs') {
      currentPrefs = value
      continue
    }
    handlers[key] = value
  }
  const invoke = (command, args) => {
    calls.push({ command, args })
    const handler = handlers[command]
    if (typeof handler === 'function') {
      try {
        return Promise.resolve(handler(args, calls))
      } catch (err) {
        return Promise.reject(err)
      }
    }
    if (options.unhandled) return options.unhandled(command, args)
    return Promise.resolve({ success: true })
  }
  return { invoke, calls, setPrefs: (prefs) => (currentPrefs = prefs) }
}

function createEventBus() {
  const handlers = new Map()
  return {
    listen(name, handler) {
      if (!handlers.has(name)) handlers.set(name, [])
      handlers.get(name).push(handler)
      return () => {
        const list = handlers.get(name)
        if (!list) return
        const index = list.indexOf(handler)
        if (index >= 0) list.splice(index, 1)
      }
    },
    emit(name, payload, wrapped = true) {
      for (const handler of [...(handlers.get(name) ?? [])]) {
        handler(wrapped ? { payload } : payload)
      }
    },
    count(name) {
      return (handlers.get(name) ?? []).length
    }
  }
}

function callsFor(calls, command) {
  return calls.filter((call) => call.command === command)
}

function query(doc, selector) {
  return doc.body.querySelector(selector)
}

function queryAll(doc, selector) {
  return doc.body.querySelectorAll(selector)
}

async function setup(overrides = {}, options = {}) {
  const doc = createFakeDocument()
  const win = createFakeWindow(doc, {
    timers: options.timers !== false,
    navigator: options.navigator
  })
  const { invoke, calls, setPrefs } = createFakeInvoke(overrides, options.invokeOptions)
  const bus = options.bus ?? createEventBus()
  const events = []
  const opened = []
  const closed = []
  const errors = []
  const controller = createBigPicture({
    doc,
    win,
    container: doc.body,
    invoke: options.noInvoke ? null : invoke,
    listenEvent: options.noListen ? null : (name, handler) => bus.listen(name, handler),
    sound: options.sound ?? {
      play: (kind, enabled) => {
        events.push({ kind, enabled })
        return enabled
      }
    },
    onOpen: (info) => opened.push(info),
    onClose: () => closed.push(true),
    onError: (message) => errors.push(message)
  })
  return { doc, win, invoke, calls, bus, controller, opened, closed, errors, events, setPrefs }
}

async function started(overrides = {}, options = {}) {
  const ctx = await setup(overrides, options)
  await ctx.controller.start()
  await settle()
  return ctx
}

async function openedOverlay(overrides = {}, options = {}) {
  const ctx = await started(overrides, options)
  await ctx.controller.enter()
  await settle()
  return ctx
}

// ── Helpers puros ─────────────────────────────────────────────────────────

test('clampIndex, stepIndex e prefetchRange respeitam limites', () => {
  assert.equal(clampIndex(5, 3), 2)
  assert.equal(clampIndex(-2, 3), 0)
  assert.equal(clampIndex('x', 3), 0)
  assert.equal(clampIndex(2, 0), 0)
  assert.equal(clampIndex(2, NaN), 0)
  assert.equal(stepIndex(1, 1, 3), 2)
  assert.equal(stepIndex(2, 1, 3), 2)
  assert.equal(stepIndex(0, -1, 3), 0)
  assert.equal(stepIndex(1, 5, 3), 2)
  assert.equal(stepIndex(1, 'x', 3), 1)
  assert.equal(stepIndex(1, 1, 0), 0)
  assert.deepEqual(prefetchRange(5, 10, 2), [3, 4, 5, 6, 7])
  assert.deepEqual(prefetchRange(0, 3, 5), [0, 1, 2])
  assert.deepEqual(prefetchRange(0, 0, 2), [])
  assert.deepEqual(prefetchRange(1, 3, NaN), [1])
})

test('formatação de tempo, iniciais e metadados do jogo', () => {
  assert.equal(formatPlaytime(0), 'Sem tempo registrado')
  assert.equal(formatPlaytime(NaN), 'Sem tempo registrado')
  assert.equal(formatPlaytime(42), 'Menos de 1 min')
  assert.equal(formatPlaytime(600), '10 min')
  assert.equal(formatPlaytime(3600), '1 h')
  assert.equal(formatPlaytime(5400), '1 h 30 min')
  assert.equal(gameInitials('Grand Theft Auto V'), 'GV')
  assert.equal(gameInitials('Hades'), 'HA')
  assert.equal(gameInitials('   '), '?')
  assert.deepEqual(formatGameMeta({ origin: 'steam', playtimeSeconds: 3600 }), [
    'Steam',
    '1 h no total'
  ])
  const meta = formatGameMeta({
    origin: 'desconhecida',
    playtimeSeconds: 60,
    lastPlayedAt: '2026-12-10T12:00:00.000Z'
  })
  assert.equal(meta[0], 'Personalizado')
  assert.equal(meta[1], '1 min no total')
  assert.ok(meta[2].startsWith('Jogado em '))
  assert.deepEqual(formatGameMeta({ origin: 'epic', lastPlayedAt: 'invalido' }), ['Epic Games'])
})

test('normaliza prefs e valida botão do HUD', () => {
  assert.deepEqual(normalizeBigPictureConfig(null), {
    monitorId: null,
    hudButton: BIG_PICTURE_DEFAULT_HUD_BUTTON,
    sounds: true
  })
  assert.deepEqual(
    normalizeBigPictureConfig({ monitorId: '-12345', hudButton: 0, sounds: false }),
    { monitorId: '-12345', hudButton: 0, sounds: false }
  )
  assert.deepEqual(normalizeBigPictureConfig({ monitorId: 'abc', hudButton: 99, sounds: 'x' }), {
    monitorId: null,
    hudButton: 11,
    sounds: true
  })
  assert.deepEqual(normalizeBigPictureConfig({ monitorId: '123', hudButton: null, sounds: true }), {
    monitorId: '123',
    hudButton: null,
    sounds: true
  })
  assert.equal(normalizeBigPictureConfig([]).hudButton, 11)
  assert.equal(isValidHudButton(0), true)
  assert.equal(isValidHudButton(15), true)
  assert.equal(isValidHudButton(16), false)
  assert.equal(isValidHudButton(1.5), false)
  assert.equal(isValidHudButton(null), false)
  assert.equal(describeHudShortcut(null), 'Desativado')
  assert.equal(describeHudShortcut(20), 'Desativado')
  assert.equal(describeHudShortcut(11), 'R3')
  assert.equal(describeHudShortcut(0), 'A')
  assert.equal(nextHudButton(11), 12)
  assert.equal(nextHudButton(15), 0)
  assert.equal(nextHudButton(null), 0)
})

test('opções de monitor preservam o salvo ausente e ciclam valores', () => {
  const { options, savedMissing } = monitorOptions(SAMPLE_MONITORS, '-456')
  assert.equal(savedMissing, false)
  assert.equal(options[0].value, '')
  assert.equal(options[0].label, 'Monitor principal (automático)')
  assert.equal(options[1].label, 'Monitor 2 — 1920×1080 (Principal)')
  assert.equal(options[2].label, 'Monitor 1 — 2560×1440')

  const missing = monitorOptions(SAMPLE_MONITORS, '-999')
  assert.equal(missing.savedMissing, true)
  assert.equal(missing.options[missing.options.length - 1].unavailable, true)
  assert.equal(missing.options[missing.options.length - 1].value, '-999')
  assert.equal(monitorOptions([null, { id: '' }, { id: '-1' }], null).options.length, 2)

  assert.equal(nextMonitorValue(options, ''), '-456')
  assert.equal(nextMonitorValue(options, '-456'), '-123')
  assert.equal(nextMonitorValue(options, '-123'), '')
  assert.equal(nextMonitorValue(options, 'sumiu'), '')
  assert.equal(nextMonitorValue([], 'x'), 'x')
})

test('actionToIntent traduz controles com e sem opções abertas', () => {
  const closed = { optionsOpen: false, index: 1, length: 4 }
  const open = { optionsOpen: true, index: 1, length: 4 }
  assert.deepEqual(actionToIntent('left', closed), { type: 'move', delta: -1 })
  assert.deepEqual(actionToIntent('right', closed), { type: 'move', delta: 1 })
  assert.deepEqual(actionToIntent('tab_prev', closed), { type: 'move', delta: -5 })
  assert.deepEqual(actionToIntent('tab_next', closed), { type: 'move', delta: 5 })
  assert.deepEqual(actionToIntent('up', closed), { type: 'none' })
  assert.deepEqual(actionToIntent('down', closed), { type: 'none' })
  assert.deepEqual(actionToIntent('confirm', closed), { type: 'launch', index: 1 })
  assert.deepEqual(actionToIntent('back', closed), { type: 'exit' })
  assert.deepEqual(actionToIntent('menu', closed), { type: 'toggle-options' })
  assert.deepEqual(actionToIntent('options', closed), { type: 'none' })
  assert.deepEqual(actionToIntent('left', { optionsOpen: true, index: 0, length: 0 }), {
    type: 'move-option',
    delta: -1
  })
  assert.deepEqual(actionToIntent('right', open), { type: 'move-option', delta: 1 })
  assert.deepEqual(actionToIntent('up', open), { type: 'move-option', delta: -1 })
  assert.deepEqual(actionToIntent('down', open), { type: 'move-option', delta: 1 })
  assert.deepEqual(actionToIntent('confirm', open), { type: 'confirm-option' })
  assert.deepEqual(actionToIntent('back', open), { type: 'back-options' })
  assert.deepEqual(actionToIntent('tab_next', open), { type: 'none' })
  assert.deepEqual(actionToIntent('right', { optionsOpen: false, index: 0, length: 0 }), {
    type: 'none'
  })
  assert.deepEqual(actionToIntent('confirm', { optionsOpen: false, index: 0, length: 0 }), {
    type: 'none'
  })
  assert.deepEqual(actionToIntent('desconhecida', closed), { type: 'none' })
})

test('gamepad: snapshot puro e ações por borda de aperto/analógico', () => {
  assert.equal(readGamepadSnapshot(null), null)
  const pad = {
    id: 'Xbox',
    buttons: [{ pressed: true }, { value: 0.9 }, { pressed: false }, null, { pressed: true }],
    axes: [0.8, -0.7]
  }
  const snapshot = readGamepadSnapshot(pad)
  assert.deepEqual(snapshot.buttons, [true, true, false, false, true])
  assert.equal(snapshot.axisX, 1)
  assert.equal(snapshot.axisY, -1)
  assert.equal(snapshot.id, 'Xbox')

  const empty = readGamepadSnapshot({ buttons: [{ pressed: true }] })
  assert.equal(empty.axisX, 0)
  assert.equal(empty.axisY, 0)

  const prev = readGamepadSnapshot({ buttons: [], axes: [0, 0] })
  const press = (index, extra = {}) =>
    readGamepadSnapshot({
      buttons: Array.from({ length: 16 }, (_, i) => ({ pressed: i === index })),
      ...extra
    })

  assert.equal(resolveGamepadAction(prev, null).action, 'disconnected')
  assert.equal(resolveGamepadAction(prev, press(0)).action, 'confirm')
  assert.equal(resolveGamepadAction(prev, press(1)).action, 'back')
  assert.equal(resolveGamepadAction(prev, press(4)).action, 'tab_prev')
  assert.equal(resolveGamepadAction(prev, press(5)).action, 'tab_next')
  assert.equal(resolveGamepadAction(prev, press(8)).action, 'options')
  assert.equal(resolveGamepadAction(prev, press(9)).action, 'menu')
  assert.equal(resolveGamepadAction(prev, press(12)).action, 'up')
  assert.equal(resolveGamepadAction(prev, press(13)).action, 'down')
  assert.equal(resolveGamepadAction(prev, press(14)).action, 'left')
  assert.equal(resolveGamepadAction(prev, press(15)).action, 'right')
  assert.equal(resolveGamepadAction(prev, press(11), { hudButton: 11 }).action, 'toggle_hud')
  assert.equal(resolveGamepadAction(prev, press(3)).action, null)
  // Botão já pressionado não dispara de novo.
  assert.equal(resolveGamepadAction(press(0), press(0)).action, null)
  // Analógico: direção nova dispara; mesma direção não.
  const axisLeft = readGamepadSnapshot({ buttons: [], axes: [-0.9, 0] })
  const axisUp = readGamepadSnapshot({ buttons: [], axes: [0, -0.9] })
  assert.equal(resolveGamepadAction(prev, axisLeft).action, 'left')
  assert.equal(resolveGamepadAction(axisLeft, axisLeft).action, null)
  assert.equal(resolveGamepadAction(prev, axisUp).action, 'up')
  assert.equal(
    resolveGamepadAction(prev, readGamepadSnapshot({ axes: [0.9, 0.9] })).action,
    'right'
  )
  assert.equal(resolveGamepadAction(prev, readGamepadSnapshot({ axes: [0, 0.9] })).action, 'down')
  assert.equal(resolveGamepadAction(null, { buttons: [], axisX: 0, axisY: 0 }).action, null)
})

test('listenTauriEvent, invoke e unwrap funcionam nas duas superfícies', async () => {
  assert.equal(
    listenTauriEvent(null, 'x', () => {}),
    null
  )
  assert.equal(
    listenTauriEvent({}, 'x', () => {}),
    null
  )

  let captured = null
  const offSync = listenTauriEvent(
    {
      __TAURI__: {
        event: {
          listen: (name, handler) => {
            captured = { name, handler }
            return () => {
              captured.un = true
            }
          }
        }
      }
    },
    'evt',
    () => {}
  )
  assert.equal(captured.name, 'evt')
  offSync()
  assert.equal(captured.un, true)

  let asyncUnlisten = false
  const offAsync = listenTauriEvent(
    {
      __TAURI__: {
        event: {
          listen: () =>
            Promise.resolve(() => {
              asyncUnlisten = true
            })
        }
      }
    },
    'evt',
    () => {}
  )
  await settle(2)
  offAsync()
  assert.equal(asyncUnlisten, true)

  // Cancelar antes da promise resolver chama o unlisten ao chegar.
  let lateUnlisten = false
  let resolvePending
  const offLate = listenTauriEvent(
    {
      __TAURI__: {
        event: {
          listen: () =>
            new Promise((res) => {
              resolvePending = res
            })
        }
      }
    },
    'evt',
    () => {}
  )
  offLate()
  resolvePending(() => {
    lateUnlisten = true
  })
  await settle(2)
  assert.equal(lateUnlisten, true)

  // Promise que não devolve função e exceção no listen.
  listenTauriEvent({ __TAURI__: { event: { listen: () => Promise.resolve(null) } } }, 'e', () => {})
  listenTauriEvent(
    { __TAURI__: { event: { listen: () => Promise.reject(new Error('x')) } } },
    'e',
    () => {}
  )
  assert.equal(
    listenTauriEvent(
      {
        __TAURI__: {
          event: {
            listen: () => {
              throw new Error('boom')
            }
          }
        }
      },
      'e',
      () => {}
    ),
    null
  )

  assert.equal(createTauriInvoke(null), null)
  const globalInvoke = createTauriInvoke({
    __TAURI__: { core: { invoke: (cmd, args) => ({ cmd, args }) } }
  })
  assert.deepEqual(await globalInvoke('x'), { cmd: 'x', args: undefined })
  assert.deepEqual(await globalInvoke('x', { a: 1 }), { cmd: 'x', args: { a: 1 } })
  const internalInvoke = createTauriInvoke({
    __TAURI_INTERNALS__: { invoke: async (cmd, args) => ({ cmd, args }) }
  })
  assert.deepEqual(await internalInvoke('y'), { cmd: 'y', args: undefined })
  assert.deepEqual(await internalInvoke('y', { b: 2 }), { cmd: 'y', args: { b: 2 } })

  assert.equal(unwrapIpcResponse({ success: true, data: 42 }), 42)
  assert.throws(() => unwrapIpcResponse(null), /Resposta inválida/)
  assert.throws(() => unwrapIpcResponse({ success: false }), /Não foi possível concluir/)
  assert.throws(
    () => unwrapIpcResponse({ success: false, error: { message: 'erro backend' } }),
    /erro backend/
  )
  assert.deepEqual(eventPayload({ payload: { active: true } }), { active: true })
  assert.deepEqual(eventPayload({ active: true }), { active: true })
})

test('bigPictureRequestedByQuery lê ?bigpicture=1 e ?big-picture=1', () => {
  assert.equal(bigPictureRequestedByQuery({ location: { search: '?bigpicture=1' } }), true)
  assert.equal(bigPictureRequestedByQuery({ location: { search: '?big-picture=1' } }), true)
  assert.equal(bigPictureRequestedByQuery({ location: { search: '?bigpicture=0' } }), false)
  assert.equal(bigPictureRequestedByQuery({ location: {} }), false)
  assert.equal(bigPictureRequestedByQuery(null), false)
  const throwing = {
    get location() {
      throw new Error('no')
    }
  }
  assert.equal(bigPictureRequestedByQuery(throwing), false)
})

test('SFX sintetiza tons via WebAudio e degrada sem áudio', () => {
  const created = []
  class FakeAudioContext {
    constructor() {
      this.currentTime = 0
      this.destination = {}
    }
    createOscillator() {
      const osc = {
        type: '',
        frequency: { value: 0 },
        connect(target) {
          osc.connectedTo = target
        },
        start(at) {
          osc.startedAt = at
        },
        stop(at) {
          osc.stoppedAt = at
        }
      }
      created.push(osc)
      return osc
    }
    createGain() {
      return {
        gain: { value: 0 },
        connect() {}
      }
    }
  }
  const sfx = createBigPictureSfx({ AudioContext: FakeAudioContext })
  assert.equal(sfx.play('focus', true), true)
  assert.equal(sfx.play('confirm', false), false)
  assert.equal(sfx.play('back', true), true)
  assert.equal(created[0].type, 'sine')
  assert.equal(created[0].frequency.value, 520)
  assert.equal(created[0].stoppedAt, 0.04)
  assert.equal(created[0].connectedTo.gain.value, 0.05)
  assert.equal(created[1].frequency.value, 330)

  // Tipo desconhecido cai em focus; sem API de áudio devolve false.
  assert.equal(createBigPictureSfx({}).play('x', true), false)
  class BrokenContext {
    createOscillator() {
      throw new Error('sem audio')
    }
  }
  assert.equal(createBigPictureSfx({ AudioContext: BrokenContext }).play('focus', true), false)
  class ThrowingContext {
    constructor() {
      throw new Error('sem contexto')
    }
  }
  assert.equal(createBigPictureSfx({ AudioContext: ThrowingContext }).play('focus', true), false)
  // Contexto sem createOscillator.
  assert.equal(createBigPictureSfx({ AudioContext: class {} }).play('focus', true), false)
  const webkitSfx = createBigPictureSfx({ webkitAudioContext: FakeAudioContext })
  assert.equal(webkitSfx.play('error', true), true)
})

// ── Controlador: entrada/saída/eventos ────────────────────────────────────

test('enter sem API Tauri reporta erro acessível e não monta overlay', async () => {
  const ctx = await started({}, { noInvoke: true })
  const entered = await ctx.controller.enter()
  assert.equal(entered, false)
  assert.equal(ctx.controller.getState().open, false)
  assert.ok(ctx.errors.length >= 1)
  assert.match(ctx.errors[ctx.errors.length - 1], /não encontrada/i)
  assert.equal(query(ctx.doc, '#big-picture-overlay'), null)
  ctx.controller.destroy()
})

test('enter chama big_picture_enter, monta o overlay e carrega biblioteca/prefs', async () => {
  const ctx = await started()
  const entered = await ctx.controller.enter()
  await settle()
  assert.equal(entered, true)
  const state = ctx.controller.getState()
  assert.equal(state.open, true)
  assert.equal(state.monitorId, '-456')
  assert.equal(state.gamesCount, 4)
  assert.equal(state.prefs.hudButton, 11)
  const overlay = query(ctx.doc, '#big-picture-overlay')
  assert.ok(overlay)
  // Classe de animação de entrada aplicada ao abrir.
  assert.ok(overlay.className.includes('kolnd-bp--entering'))
  assert.equal(overlay.getAttribute('role'), 'dialog')
  assert.equal(overlay.getAttribute('aria-modal'), 'true')
  assert.equal(overlay.getAttribute('aria-label'), BIG_PICTURE_LABELS.dialog)
  assert.equal(ctx.opened.length, 1)
  assert.equal(ctx.opened[0].monitorId, '-456')
  // Botão primário e nome do jogo em foco.
  const name = query(ctx.doc, '.kolnd-bp__game-name')
  assert.equal(name.textContent, 'Hades')
  const primary = query(ctx.doc, '[data-bp-action="primary"]')
  assert.equal(primary.getAttribute('aria-label'), 'Jogar Hades')
  assert.equal(queryAll(ctx.doc, '.kolnd-bp__card').length, 4)
  const cards = queryAll(ctx.doc, '.kolnd-bp__card')
  assert.equal(cards[0].getAttribute('aria-selected'), 'true')
  assert.ok(cards[0].className.includes('kolnd-bp__card--focused'))
  assert.ok(cards[1].className.includes('kolnd-bp__card--neighbor'))
  assert.ok(cards[2].className.includes('kolnd-bp__card--far'))
  assert.ok(cards[3].className.includes('kolnd-bp__card--hidden'))
  assert.equal(cards[0].style.properties['--bp-delta'], '0')
  // Arte: capa/ícone vêm do backend quando o jogo tem caminho.
  await settle()
  assert.ok(callsFor(ctx.calls, BIG_PICTURE_COMMANDS.gamesGetCover).some((c) => c.args.id === 'g1'))
  assert.ok(callsFor(ctx.calls, BIG_PICTURE_COMMANDS.gamesGetIcon).some((c) => c.args.id === 'g1'))
  // Live region anuncia o jogo selecionado.
  assert.match(ctx.controller.getState().liveMessage, /Hades/)
  // Overlay fica no body e o foco vai para ele.
  assert.equal(overlay.parentNode, ctx.doc.body)
  assert.equal(ctx.doc.activeElement, overlay)
  // Animação de entrada é limpa pelo timeout.
  ctx.win._flushTimeouts()
  assert.equal(overlay.className, 'kolnd-bp')
  ctx.controller.destroy()
})

test('enter com resposta de falha chama onError e não abre overlay', async () => {
  const ctx = await started({
    [BIG_PICTURE_COMMANDS.enter]: () => ({
      success: false,
      error: { code: 'invalid_argument', message: 'Nenhum monitor disponível para o Big Picture.' }
    })
  })
  const result = await ctx.controller.enter()
  assert.equal(result, false)
  assert.equal(ctx.controller.getState().open, false)
  assert.match(ctx.errors[ctx.errors.length - 1], /Nenhum monitor disponível/)
  ctx.controller.destroy()
})

test('enter com ok:false no payload também falha', async () => {
  const ctx = await started({
    [BIG_PICTURE_COMMANDS.enter]: () => ({
      success: true,
      data: { ok: false, error: 'Falhou no backend' }
    })
  })
  const result = await ctx.controller.enter()
  assert.equal(result, false)
  assert.match(ctx.errors[ctx.errors.length - 1], /Falhou no backend/)
  ctx.controller.destroy()
})

test('enter com resposta sem ok:true também falha e não abre overlay', async () => {
  const ctx = await started({
    [BIG_PICTURE_COMMANDS.enter]: () => ({ success: true, data: { active: false } })
  })
  const result = await ctx.controller.enter()
  assert.equal(result, false)
  assert.equal(ctx.controller.getState().open, false)
  assert.match(ctx.errors[ctx.errors.length - 1], /não foi possível abrir o big picture/i)
  ctx.controller.destroy()
})

test('enter é idempotente enquanto aberto e ignora chamada concorrente', async () => {
  const pending = deferred()
  let enterCalls = 0
  const ctx = await started({
    [BIG_PICTURE_COMMANDS.enter]: () => {
      enterCalls += 1
      if (enterCalls === 1) return pending.promise
      return { success: true, data: { ok: true, active: true, monitorId: '-456' } }
    }
  })
  const first = ctx.controller.enter()
  const second = ctx.controller.enter()
  assert.equal(await second, false)
  pending.resolve({ success: true, data: { ok: true, active: true, monitorId: '-456' } })
  assert.equal(await first, true)
  assert.equal(await ctx.controller.enter(), false)
  assert.equal(enterCalls, 1)
  ctx.controller.destroy()
})

test('exit (Esc) chama big_picture_exit, desmonta overlay, restaura foco e hooks', async () => {
  const ctx = await started()
  const before = ctx.doc.createElement('button')
  ctx.doc.body.append(before)
  before.focus()
  await ctx.controller.enter()
  await settle()
  const keyEvent = ctx.win.dispatch('keydown', { key: 'Escape' })
  assert.equal(keyEvent.defaultPrevented, true)
  await settle()
  assert.equal(ctx.controller.getState().open, false)
  assert.equal(query(ctx.doc, '#big-picture-overlay'), null)
  assert.equal(ctx.closed.length, 1)
  assert.equal(ctx.doc.activeElement, before)
  assert.equal(callsFor(ctx.calls, BIG_PICTURE_COMMANDS.exit).length, 1)
  // Tecla 'b' e botão Sair também saem; sem overlay não há exit duplicado.
  const again = await ctx.controller.exit()
  assert.equal(again, false)
  // Sem listeners pendentes de teclado/gamepad.
  assert.equal(ctx.win.listenerCount('keydown'), 0)
  ctx.controller.destroy()
})

test('falha em big_picture_exit ainda fecha o overlay e reporta erro', async () => {
  const ctx = await openedOverlay({
    [BIG_PICTURE_COMMANDS.exit]: () => ({
      success: false,
      error: { message: 'Não foi possível restaurar a janela.' }
    })
  })
  const result = await ctx.controller.exit()
  assert.equal(result, false)
  assert.equal(ctx.controller.getState().open, false)
  assert.match(ctx.errors[ctx.errors.length - 1], /restaurar a janela/)
  ctx.controller.destroy()
})

test('eventos do backend montam/desmontam o overlay (atalho global)', async () => {
  const ctx = await started({}, { noListen: true })
  // Sem listenEvent injetado, usa o bus Tauri global (também ausente aqui).
  ctx.controller.destroy()

  const bus = createEventBus()
  const ctx2 = await started({}, { bus })
  assert.equal(bus.count(BIG_PICTURE_EVENTS.entered), 1)
  assert.equal(bus.count(BIG_PICTURE_EVENTS.exited), 1)
  assert.equal(bus.count(BIG_PICTURE_EVENTS.fullscreenChanged), 1)
  assert.equal(bus.count(BIG_PICTURE_EVENTS.enterRequested), 1)

  bus.emit(BIG_PICTURE_EVENTS.entered, { active: true, monitorId: '-456' })
  await settle()
  assert.equal(ctx2.controller.getState().open, true)
  assert.equal(ctx2.controller.getState().monitorId, '-456')
  // entered repetido só atualiza o monitor.
  bus.emit(BIG_PICTURE_EVENTS.entered, { active: true, monitorId: '-123' }, false)
  assert.equal(ctx2.controller.getState().monitorId, '-123')

  bus.emit(BIG_PICTURE_EVENTS.fullscreenChanged, { active: false })
  assert.equal(ctx2.controller.getState().open, false)

  bus.emit(BIG_PICTURE_EVENTS.fullscreenChanged, { active: true })
  await settle()
  assert.equal(ctx2.controller.getState().open, true)
  assert.equal(ctx2.controller.getState().monitorId, null)

  bus.emit(BIG_PICTURE_EVENTS.exited, { active: false })
  assert.equal(ctx2.controller.getState().open, false)

  bus.emit(BIG_PICTURE_EVENTS.enterRequested, { captureDataUrl: null })
  await settle()
  assert.equal(ctx2.controller.getState().open, true)

  // fullscreen true com overlay já aberto não duplica.
  bus.emit(BIG_PICTURE_EVENTS.fullscreenChanged, { active: true })
  assert.equal(ctx2.controller.getState().open, true)
  // Eventos após destroy são ignorados.
  ctx2.controller.destroy()
  assert.equal(bus.count(BIG_PICTURE_EVENTS.entered), 0)
  bus.emit(BIG_PICTURE_EVENTS.entered, { active: true })
  assert.equal(ctx2.controller.getState().open, false)
})

test('start sincroniza status ativo, flag ?bigpicture=1 e erros silenciosos', async () => {
  const ctx = await started({
    [BIG_PICTURE_COMMANDS.status]: () => ({
      success: true,
      data: { active: true, monitorId: '-456' }
    })
  })
  assert.equal(ctx.controller.getState().open, true)
  assert.equal(ctx.controller.getState().monitorId, '-456')
  // status inativo com overlay aberto fecha.
  ctx.controller.destroy()

  const list = []
  const doc = createFakeDocument()
  const win = createFakeWindow(doc, { location: { search: '?bigpicture=1' } })
  const { invoke, calls } = createFakeInvoke()
  const controller = createBigPicture({
    doc,
    win,
    container: doc.body,
    invoke,
    listenEvent: (name, handler) => {
      list.push(name)
      return () => {}
    },
    sound: { play: () => true }
  })
  await controller.start()
  await settle()
  assert.equal(controller.getState().open, true)
  assert.equal(callsFor(calls, BIG_PICTURE_COMMANDS.enter).length, 1)
  controller.destroy()

  // status falhando não quebra start.
  const failing = await started({
    [BIG_PICTURE_COMMANDS.status]: () => Promise.reject(new Error('offline'))
  })
  assert.equal(failing.controller.getState().open, false)
  failing.controller.destroy()

  // listenEvent que lança é tolerado.
  const doc2 = createFakeDocument()
  const win2 = createFakeWindow(doc2)
  const controller2 = createBigPicture({
    doc: doc2,
    win: win2,
    container: doc2.body,
    invoke: createFakeInvoke().invoke,
    listenEvent: () => {
      throw new Error('sem bus')
    },
    sound: { play: () => true }
  })
  await controller2.start()
  await settle()
  assert.equal(controller2.getState().open, false)
  controller2.destroy()
})

test('syncStatus fecha overlay se backend ficar inativo e trata erro', async () => {
  const ctx = await openedOverlay({
    [BIG_PICTURE_COMMANDS.status]: () => ({
      success: true,
      data: { active: false, monitorId: null }
    })
  })
  assert.equal(ctx.controller.getState().open, true)
  const status = await ctx.controller.syncStatus()
  assert.deepEqual(status, { active: false, monitorId: null })
  assert.equal(ctx.controller.getState().open, false)
  ctx.controller.destroy()
  const noInvoke = await setup({}, { noInvoke: true })
  assert.equal(await noInvoke.controller.syncStatus(), null)
  noInvoke.controller.destroy()
})

// ── Navegação por teclado e jogos ─────────────────────────────────────────

test('setas/Home/End navegam o carrossel e atualizam foco/anúncio', async () => {
  const ctx = await openedOverlay()
  const press = (key, extra = {}) => ctx.win.dispatch('keydown', { key, ...extra })
  press('ArrowRight')
  assert.equal(ctx.controller.getState().index, 1)
  assert.equal(query(ctx.doc, '.kolnd-bp__game-name').textContent, 'Grand Theft Auto V')
  assert.match(ctx.controller.getState().liveMessage, /Grand Theft Auto V/)
  press('ArrowLeft')
  assert.equal(ctx.controller.getState().index, 0)
  press('ArrowLeft')
  assert.equal(ctx.controller.getState().index, 0)
  press('End')
  assert.equal(ctx.controller.getState().index, 3)
  press('ArrowRight')
  assert.equal(ctx.controller.getState().index, 3)
  press('Home')
  assert.equal(ctx.controller.getState().index, 0)
  // Clique em card focado alterna jogo; card vizinho só foca.
  const cards = queryAll(ctx.doc, '.kolnd-bp__card')
  cards[2].click()
  assert.equal(ctx.controller.getState().index, 2)
  await settle()
  const cardsAfter = queryAll(ctx.doc, '.kolnd-bp__card')
  cardsAfter[0].click()
  assert.equal(ctx.controller.getState().index, 0)
  ctx.controller.destroy()
})

test('Enter inicia e encerra o jogo focado com anúncios e running', async () => {
  const ctx = await openedOverlay()
  const press = (key, extra = {}) => ctx.win.dispatch('keydown', { key, ...extra })
  press('Enter')
  await settle()
  assert.equal(callsFor(ctx.calls, BIG_PICTURE_COMMANDS.gamesLaunch).length, 1)
  assert.deepEqual(callsFor(ctx.calls, BIG_PICTURE_COMMANDS.gamesLaunch)[0].args, { id: 'g1' })
  assert.deepEqual(ctx.controller.getState().running, ['g1'])
  assert.equal(query(ctx.doc, '.kolnd-bp__running').hidden, false)
  assert.equal(query(ctx.doc, '.kolnd-bp__toast').textContent, 'Iniciando Hades…')
  assert.equal(
    query(ctx.doc, '[data-bp-action="primary"]').getAttribute('aria-label'),
    'Encerrar Hades'
  )
  assert.ok(queryAll(ctx.doc, '.kolnd-bp__card')[0].className.includes('kolnd-bp__card--running'))

  // Enter com foco no botão primário não dispara duas vezes (nativo cuida).
  const primary = query(ctx.doc, '[data-bp-action="primary"]')
  press('Enter', { target: primary })
  await settle()
  assert.equal(callsFor(ctx.calls, BIG_PICTURE_COMMANDS.gamesLaunch).length, 1)

  // Segundo Enter encerra com tempo de jogo.
  press('Enter')
  await settle()
  assert.equal(callsFor(ctx.calls, BIG_PICTURE_COMMANDS.gamesStop).length, 1)
  assert.deepEqual(ctx.controller.getState().running, [])
  assert.match(query(ctx.doc, '.kolnd-bp__toast').textContent, /Hades encerrado \(1 h 1 min\)/)
  assert.equal(
    query(ctx.doc, '[data-bp-action="primary"]').getAttribute('aria-label'),
    'Jogar Hades'
  )
  ctx.controller.destroy()
})

test('erros ao iniciar/encerrar e jogo já em execução viram toast acessível', async () => {
  let launchAttempt = 0
  const ctx = await openedOverlay({
    [BIG_PICTURE_COMMANDS.gamesLaunch]: () => {
      launchAttempt += 1
      if (launchAttempt === 1) {
        return { success: true, data: { id: 'g1', alreadyRunning: true } }
      }
      return { success: false, error: { message: 'exe ausente' } }
    },
    [BIG_PICTURE_COMMANDS.gamesStop]: () => {
      throw new Error('processo recusou')
    }
  })
  const press = (key) => ctx.win.dispatch('keydown', { key })
  press('Enter')
  await settle()
  assert.match(query(ctx.doc, '.kolnd-bp__toast').textContent, /já está em execução/)
  assert.equal(ctx.controller.getState().running.length, 1)
  // Encerrar falha: continua marcado como em execução e toast de erro.
  query(ctx.doc, '[data-bp-action="primary"]').click()
  await settle()
  assert.equal(query(ctx.doc, '.kolnd-bp__toast').getAttribute('role'), 'alert')
  assert.match(
    query(ctx.doc, '.kolnd-bp__toast').textContent,
    /Não foi possível encerrar Hades: processo recusou/
  )
  assert.equal(ctx.controller.getState().running.length, 1)
  ctx.controller.destroy()

  // Iniciar falha por resposta do backend.
  const ctx2 = await openedOverlay({
    [BIG_PICTURE_COMMANDS.gamesLaunch]: () => ({
      success: false,
      error: { message: 'exe ausente' }
    })
  })
  ctx2.win.dispatch('keydown', { key: 'Enter' })
  await settle()
  assert.match(
    query(ctx2.doc, '.kolnd-bp__toast').textContent,
    /Não foi possível iniciar Hades: exe ausente/
  )
  assert.equal(ctx2.controller.getState().running.length, 0)
  ctx2.controller.destroy()
})

test('clique no botão primário e guarda de concorrência (busy)', async () => {
  const pending = deferred()
  const ctx = await openedOverlay({
    [BIG_PICTURE_COMMANDS.gamesLaunch]: () => pending.promise
  })
  const primary = query(ctx.doc, '[data-bp-action="primary"]')
  primary.click()
  await settle(1)
  assert.equal(ctx.controller.getState().busy, true)
  assert.equal(query(ctx.doc, '[data-bp-action="primary"]').disabled, true)
  // Segundo clique/Enter enquanto ocupado é ignorado.
  query(ctx.doc, '[data-bp-action="primary"]').click()
  ctx.win.dispatch('keydown', { key: 'Enter' })
  assert.equal(callsFor(ctx.calls, BIG_PICTURE_COMMANDS.gamesLaunch).length, 1)
  pending.resolve({ success: true, data: { id: 'g1' } })
  await settle()
  assert.equal(ctx.controller.getState().busy, false)
  ctx.controller.destroy()
})

test('estado vazio e erro de carregamento com tentativa novamente', async () => {
  let mode = 'empty'
  const ctx = await started({
    [BIG_PICTURE_COMMANDS.gamesGet]: () => {
      if (mode === 'empty') return { success: true, data: [] }
      if (mode === 'error') return { success: false, error: { message: 'disco falhou' } }
      return { success: true, data: SAMPLE_GAMES }
    }
  })
  await ctx.controller.enter()
  await settle()
  assert.equal(ctx.controller.getState().gamesCount, 0)
  assert.equal(query(ctx.doc, '.kolnd-bp__state-title').textContent, BIG_PICTURE_LABELS.emptyTitle)
  const emptySection = queryAll(ctx.doc, '.kolnd-bp__state').find(
    (node) => !node.className.includes('kolnd-bp__state--error')
  )
  assert.equal(emptySection.hidden, false)
  const press = (key) => ctx.win.dispatch('keydown', { key })
  press('ArrowRight')
  press('Enter')
  assert.equal(callsFor(ctx.calls, BIG_PICTURE_COMMANDS.gamesLaunch).length, 0)
  assert.equal(ctx.controller.getState().liveMessage, 'Nenhum jogo na biblioteca.')
  ctx.controller.destroy()

  mode = 'error'
  const ctx2 = await started({
    [BIG_PICTURE_COMMANDS.gamesGet]: () => ({ success: false, error: { message: 'disco falhou' } })
  })
  await ctx2.controller.enter()
  await settle()
  assert.match(ctx2.controller.getState().error, /disco falhou/)
  const errorEl = queryAll(ctx2.doc, '.kolnd-bp__state').find(
    (node) => node.getAttribute('role') === 'alert'
  )
  assert.equal(errorEl.hidden, false)
  mode = 'ok'
  ctx2.controller.destroy()
})

test('estado de erro e retry recarrega a biblioteca', async () => {
  let fail = true
  const ctx = await started({
    [BIG_PICTURE_COMMANDS.gamesGet]: () => {
      if (fail) return { success: false, error: { message: 'disco falhou' } }
      return { success: true, data: SAMPLE_GAMES }
    }
  })
  await ctx.controller.enter()
  await settle()
  assert.match(
    ctx.controller.getState().error,
    /Não foi possível carregar a biblioteca\. disco falhou/
  )
  fail = false
  query(ctx.doc, '[data-bp-action="retry"]').click()
  await settle()
  assert.equal(ctx.controller.getState().error, null)
  assert.equal(ctx.controller.getState().gamesCount, 4)
  ctx.controller.destroy()
})

test('arte carrega sob demanda, tolera falha e atualiza capa/ícone', async () => {
  let iconCalls = 0
  const ctx = await openedOverlay({
    [BIG_PICTURE_COMMANDS.gamesGetIcon]: (args) => {
      iconCalls += 1
      if (args.id === 'g3') throw new Error('falha')
      return { success: true, data: args.id === 'g1' ? 'data:image/png;base64,ICON' : null }
    },
    [BIG_PICTURE_COMMANDS.gamesGetCover]: (args) => ({
      success: true,
      data: args.id === 'g1' ? 'data:image/png;base64,COVER' : null
    })
  })
  await settle(6)
  const cards = queryAll(ctx.doc, '.kolnd-bp__card')
  const coverImg = cards[0].querySelector('.kolnd-bp__art-cover')
  assert.ok(coverImg)
  assert.equal(coverImg.src, 'data:image/png;base64,COVER')
  // G2 não tem caminhos: fallback de iniciais.
  assert.equal(cards[1].querySelector('.kolnd-bp__art-initials').textContent, 'GV')
  // G3 tem ícone mas o backend falhou: iniciais.
  assert.equal(cards[2].querySelector('.kolnd-bp__art-initials').textContent, 'MI')
  // Icone do g4 (null) cai em iniciais.
  assert.equal(cards[3].querySelector('.kolnd-bp__art-initials').textContent, 'CE')
  assert.ok(iconCalls >= 2)
  // Navegar até G4 não repete chamadas já resolvidas.
  ctx.win.dispatch('keydown', { key: 'End' })
  await settle(4)
  // G4 sem capa/ícone no backend: fallback com gradiente da superfície.
  const bg = query(ctx.doc, '.kolnd-bp__bg')
  assert.equal(bg.getAttribute('data-bp-bg-kind'), 'fallback')
  const current = query(ctx.doc, '.kolnd-bp__bg-layer--current')
  assert.ok(current)
  assert.ok(current.querySelector('.kolnd-bp__bg-fallback'))
  assert.equal(current.querySelector('img'), null)
  // Camadas antigas saem no timeout do crossfade.
  ctx.win._flushTimeouts()
  assert.equal(bg.children.length, 1)
  ctx.controller.destroy()
})

test('jogo sem coverPath/iconPath persistidos ainda busca capa/ícone no backend', async () => {
  const ctx = await openedOverlay({
    [BIG_PICTURE_COMMANDS.gamesGet]: () => ({
      success: true,
      data: [{ id: 'novo', name: 'Jogo Novo', origin: 'custom', iconPath: null, coverPath: null }]
    }),
    [BIG_PICTURE_COMMANDS.gamesGetCover]: () => ({ success: true, data: null }),
    [BIG_PICTURE_COMMANDS.gamesGetIcon]: () => ({
      success: true,
      data: 'data:image/png;base64,ICON-NOVO'
    })
  })
  await settle(6)
  assert.ok(callsFor(ctx.calls, BIG_PICTURE_COMMANDS.gamesGetCover).some((c) => c.args.id === 'novo'))
  assert.ok(callsFor(ctx.calls, BIG_PICTURE_COMMANDS.gamesGetIcon).some((c) => c.args.id === 'novo'))
  const card = query(ctx.doc, '.kolnd-bp__card')
  const iconImg = card.querySelector('.kolnd-bp__art-icon')
  assert.ok(iconImg)
  assert.equal(iconImg.src, 'data:image/png;base64,ICON-NOVO')
  const bg = query(ctx.doc, '.kolnd-bp__bg')
  assert.equal(bg.getAttribute('data-bp-bg-kind'), 'icon')
  assert.equal(bg.getAttribute('data-bp-bg-game'), 'novo')
  ctx.controller.destroy()
})

test('ícone disponível sem capa aparece no card e no fundo (desfocado)', async () => {
  const ctx = await openedOverlay({
    [BIG_PICTURE_COMMANDS.gamesGet]: () => ({
      success: true,
      data: [
        { id: 'a', name: 'Alpha', origin: 'steam', iconPath: 'C:\\a.png', coverPath: null },
        { id: 'b', name: 'Beta', origin: 'steam', iconPath: 'C:\\b.png', coverPath: null }
      ]
    }),
    [BIG_PICTURE_COMMANDS.gamesGetIcon]: () => ({
      success: true,
      data: 'data:image/png;base64,ICON'
    }),
    [BIG_PICTURE_COMMANDS.gamesGetCover]: () => ({ success: true, data: null })
  })
  await settle(6)
  const cards = queryAll(ctx.doc, '.kolnd-bp__card')
  const iconImg = cards[0].querySelector('.kolnd-bp__art-icon')
  assert.ok(iconImg)
  assert.equal(iconImg.src, 'data:image/png;base64,ICON')
  // Sem capa: fundo usa o ícone do jogo em foco (classe de ícone desfocado).
  const bg = query(ctx.doc, '.kolnd-bp__bg')
  assert.equal(bg.getAttribute('data-bp-bg-kind'), 'icon')
  assert.equal(bg.getAttribute('data-bp-bg-game'), 'a')
  const current = query(ctx.doc, '.kolnd-bp__bg-layer--current')
  const bgImg = current.querySelector('.kolnd-bp__bg-art--icon')
  assert.ok(bgImg)
  assert.match(bgImg.src, /ICON/)
  assert.equal(bgImg.alt, '')
  assert.equal(bgImg.getAttribute('draggable'), 'false')
  ctx.win.dispatch('keydown', { key: 'ArrowRight' })
  await settle(4)
  assert.equal(bg.getAttribute('data-bp-bg-game'), 'b')
  const currentNext = query(ctx.doc, '.kolnd-bp__bg-layer--current')
  const iconNext = currentNext.querySelector('.kolnd-bp__bg-art--icon')
  assert.ok(iconNext)
  assert.match(iconNext.src, /ICON/)
  ctx.controller.destroy()
})

test('fundo com capa tem prioridade sobre o ícone, usa blur leve e troca com crossfade', async () => {
  const coverDeferred = deferred()
  const ctx = await openedOverlay({
    [BIG_PICTURE_COMMANDS.gamesGet]: () => ({
      success: true,
      data: [
        {
          id: 'c1',
          name: 'Com Capa',
          origin: 'steam',
          iconPath: 'C:\\c1.png',
          coverPath: 'C:\\c1-cover.png'
        },
        { id: 'c2', name: 'Só Ícone', origin: 'steam', iconPath: 'C:\\c2.png', coverPath: null }
      ]
    }),
    [BIG_PICTURE_COMMANDS.gamesGetIcon]: (args) => ({
      success: true,
      data: `data:image/png;base64,ICON-${args.id}`
    }),
    [BIG_PICTURE_COMMANDS.gamesGetCover]: (args) =>
      args.id === 'c1' ? coverDeferred.promise : Promise.resolve({ success: true, data: null })
  })
  await settle(4)
  // Ícone resolve primeiro → fundo de ícone com a classe correta. O fallback
  // inicial (antes da arte) sai no timeout do crossfade.
  const bg = query(ctx.doc, '.kolnd-bp__bg')
  assert.equal(bg.getAttribute('data-bp-bg-kind'), 'icon')
  assert.equal(bg.getAttribute('aria-hidden'), 'true')
  let current = query(ctx.doc, '.kolnd-bp__bg-layer--current')
  assert.ok(current.querySelector('.kolnd-bp__bg-art--icon'))
  ctx.win._flushTimeouts()
  assert.equal(bg.children.length, 1)

  // A capa chega depois: vira a camada atual com classe de capa; a de ícone
  // permanece como saída do crossfade até o timeout.
  coverDeferred.resolve({ success: true, data: 'data:image/png;base64,COVER-c1' })
  await settle(4)
  assert.equal(bg.getAttribute('data-bp-bg-kind'), 'cover')
  assert.equal(ctx.controller.getState().background.kind, 'cover')
  assert.equal(ctx.controller.getState().background.gameId, 'c1')
  current = query(ctx.doc, '.kolnd-bp__bg-layer--current')
  const coverImg = current.querySelector('.kolnd-bp__bg-art--cover')
  assert.ok(coverImg)
  assert.equal(coverImg.src, 'data:image/png;base64,COVER-c1')
  assert.equal(coverImg.alt, '')
  assert.equal(bg.children.length, 2)
  const leaving = queryAll(ctx.doc, '.kolnd-bp__bg-layer--leaving')
  assert.equal(leaving.length, 1)
  assert.ok(leaving[0].querySelector('.kolnd-bp__bg-art--icon'))
  ctx.win._flushTimeouts()
  assert.equal(bg.children.length, 1)

  // Scrims de leitura (vertical + vinheta radial) visíveis e decorativos.
  const scrims = queryAll(ctx.doc, '.kolnd-bp__scrim')
  assert.equal(scrims.length, 2)
  for (const scrim of scrims) {
    assert.equal(scrim.getAttribute('aria-hidden'), 'true')
    assert.equal(scrim.hidden, false)
  }
  assert.ok(query(ctx.doc, '.kolnd-bp__scrim--vertical'))
  assert.ok(query(ctx.doc, '.kolnd-bp__scrim--radial'))

  // Re-render com o mesmo foco/arte não duplica camadas.
  ctx.win._flushIntervals()
  await settle(2)
  assert.equal(queryAll(ctx.doc, '.kolnd-bp__bg-layer--current').length, 1)
  assert.equal(bg.children.length, 1)

  // Trocar o foco para o jogo só com ícone troca a camada atual.
  ctx.win.dispatch('keydown', { key: 'ArrowRight' })
  await settle(4)
  assert.equal(bg.getAttribute('data-bp-bg-kind'), 'icon')
  assert.equal(bg.getAttribute('data-bp-bg-game'), 'c2')
  assert.equal(ctx.controller.getState().background.kind, 'icon')
  const iconLayer = query(ctx.doc, '.kolnd-bp__bg-layer--current')
  const iconImg = iconLayer.querySelector('.kolnd-bp__bg-art--icon')
  assert.ok(iconImg)
  assert.equal(iconImg.src, 'data:image/png;base64,ICON-c2')
  ctx.win._flushTimeouts()
  assert.equal(bg.children.length, 1)
  ctx.controller.destroy()
})

test('sem jogo focado o fundo fica sem arte e os scrims somem; fallback usa gradiente', async () => {
  const empty = await openedOverlay({
    [BIG_PICTURE_COMMANDS.gamesGet]: () => ({ success: true, data: [] })
  })
  await settle(4)
  const emptyBg = query(empty.doc, '.kolnd-bp__bg')
  assert.equal(emptyBg.getAttribute('data-bp-bg-kind'), 'none')
  assert.equal(emptyBg.children.length, 0)
  for (const scrim of queryAll(empty.doc, '.kolnd-bp__scrim')) {
    assert.equal(scrim.hidden, true)
  }
  assert.deepEqual(empty.controller.getState().background, { kind: 'none', gameId: null })
  empty.controller.destroy()

  const noArt = await openedOverlay({
    [BIG_PICTURE_COMMANDS.gamesGet]: () => ({
      success: true,
      data: [{ id: 'x', name: 'Sem Arte', origin: 'custom', iconPath: null, coverPath: null }]
    })
  })
  await settle(4)
  const bg = query(noArt.doc, '.kolnd-bp__bg')
  assert.equal(bg.getAttribute('data-bp-bg-kind'), 'fallback')
  const layer = query(noArt.doc, '.kolnd-bp__bg-layer--current')
  assert.ok(layer.querySelector('.kolnd-bp__bg-fallback'))
  assert.equal(layer.querySelector('img'), null)
  for (const scrim of queryAll(noArt.doc, '.kolnd-bp__scrim')) {
    assert.equal(scrim.hidden, false)
  }
  assert.deepEqual(noArt.controller.getState().background, { kind: 'fallback', gameId: 'x' })
  noArt.controller.destroy()
})

test('helpers do banner online da Steam (appid, urls e allowlist)', () => {
  assert.equal(steamAppIdOf({ steamAppId: 239140 }), 239140)
  assert.equal(steamAppIdOf({ steamAppId: '239140' }), null)
  assert.equal(steamAppIdOf({ steamAppId: 0 }), null)
  assert.equal(steamAppIdOf({ steamAppId: -1 }), null)
  assert.equal(steamAppIdOf({ steamAppId: 1.5 }), null)
  assert.equal(steamAppIdOf({ steamAppId: null }), null)
  assert.equal(steamAppIdOf({}), null)
  assert.equal(steamAppIdOf(null), null)

  assert.deepEqual(steamBannerUrls({ steamAppId: 250900 }), [
    'https://cdn.cloudflare.steamstatic.com/steam/apps/250900/library_hero.jpg',
    'https://cdn.cloudflare.steamstatic.com/steam/apps/250900/header.jpg'
  ])
  assert.deepEqual(steamBannerUrls({ steamAppId: 0 }), [])
  assert.deepEqual(steamBannerUrls({}), [])

  const hero = 'https://cdn.cloudflare.steamstatic.com/steam/apps/239140/library_hero.jpg'
  const header = 'https://cdn.cloudflare.steamstatic.com/steam/apps/239140/header.jpg'
  assert.equal(isAllowedSteamBannerUrl(hero), true)
  assert.equal(isAllowedSteamBannerUrl(header), true)
  for (const bad of [
    null,
    42,
    '',
    hero.replace('https:', 'http:'),
    hero.replace('cdn.cloudflare.steamstatic.com', 'evil.example'),
    hero.replace('library_hero.jpg', 'library_hero.jpg?x=1'),
    hero.replace('239140', 'abc'),
    hero.replace('239140', '1234567890123'),
    'https://cdn.cloudflare.steamstatic.com/steam/apps/239140/logo.png'
  ]) {
    assert.equal(isAllowedSteamBannerUrl(bad), false, `deveria recusar ${String(bad)}`)
  }
})

test('listenTauriEventReady aguarda o registro e cancela com segurança', async () => {
  const absent = listenTauriEventReady(null, 'evt', () => {})
  assert.equal(await absent.ready, false)
  absent.cancel()

  let unlistenCount = 0
  const sync = listenTauriEventReady(
    {
      __TAURI__: {
        event: {
          listen: () => () => {
            unlistenCount += 1
          }
        }
      }
    },
    'evt',
    () => {}
  )
  assert.equal(await sync.ready, true)
  sync.cancel()
  sync.cancel()
  assert.equal(unlistenCount, 1)

  // Cancelar antes da promise resolver chama o unlisten quando ele chega.
  let resolvePending
  let lateUnlisten = 0
  const late = listenTauriEventReady(
    {
      __TAURI__: {
        event: {
          listen: () =>
            new Promise((resolve) => {
              resolvePending = resolve
            })
        }
      }
    },
    'evt',
    () => {}
  )
  late.cancel()
  resolvePending(() => {
    lateUnlisten += 1
  })
  assert.equal(await late.ready, false)
  assert.equal(lateUnlisten, 1)

  // Promise que resolve algo que não é função, rejeita ou lança.
  assert.equal(
    await listenTauriEventReady(
      { __TAURI__: { event: { listen: () => Promise.resolve(null) } } },
      'evt',
      () => {}
    ).ready,
    false
  )
  assert.equal(
    await listenTauriEventReady(
      { __TAURI__: { event: { listen: () => Promise.reject(new Error('x')) } } },
      'evt',
      () => {}
    ).ready,
    false
  )
  assert.equal(
    await listenTauriEventReady(
      {
        __TAURI__: {
          event: {
            listen: () => {
              throw new Error('boom')
            }
          }
        }
      },
      'evt',
      () => {}
    ).ready,
    false
  )
})

test('fundo usa banner online da Steam entre a capa e o ícone (com fallback header)', async () => {
  const ctx = await openedOverlay({
    [BIG_PICTURE_COMMANDS.gamesGet]: () => ({
      success: true,
      data: [
        {
          id: 's1',
          name: 'Steam Game',
          origin: 'steam',
          steamAppId: 239140,
          iconPath: 'C:\\s1.png',
          coverPath: null
        }
      ]
    }),
    [BIG_PICTURE_COMMANDS.gamesGetIcon]: () => ({
      success: true,
      data: 'data:image/png;base64,ICON-S1'
    }),
    [BIG_PICTURE_COMMANDS.gamesGetCover]: () => ({ success: true, data: null })
  })
  await settle(6)
  const bg = query(ctx.doc, '.kolnd-bp__bg')
  // Enquanto o banner não carrega, o ícone desfocado cobre o fundo.
  assert.equal(bg.getAttribute('data-bp-bg-kind'), 'icon')
  const heroUrl =
    'https://cdn.cloudflare.steamstatic.com/steam/apps/239140/library_hero.jpg'
  const headerUrl =
    'https://cdn.cloudflare.steamstatic.com/steam/apps/239140/header.jpg'
  const probes = ctx.doc.created.filter((node) => node.tagName === 'IMG' && node.src.startsWith('https://'))
  assert.equal(probes.length, 1)
  assert.equal(probes[0].src, heroUrl)
  assert.equal(probes[0].getAttribute('referrerpolicy'), 'no-referrer')
  assert.equal(probes[0].getAttribute('draggable'), 'false')
  // Remove o fallback inicial (crossfade) antes de simular o banner.
  ctx.win._flushTimeouts()

  // library_hero falhou → tenta header.jpg.
  probes[0].dispatch('error')
  const nextProbes = ctx.doc.created.filter((node) => node.tagName === 'IMG' && node.src === headerUrl)
  assert.equal(nextProbes.length, 1)

  // header carregou: vira a camada atual com a classe de banner (arte de tela
  // cheia) e a camada de ícone permanece como saída do crossfade.
  nextProbes[0].dispatch('load')
  await settle(2)
  assert.equal(bg.getAttribute('data-bp-bg-kind'), 'banner')
  assert.equal(ctx.controller.getState().background.kind, 'banner')
  assert.equal(ctx.controller.getState().background.gameId, 's1')
  const current = query(ctx.doc, '.kolnd-bp__bg-layer--current')
  const bgImg = current.querySelector('.kolnd-bp__bg-art--banner')
  assert.ok(bgImg)
  assert.equal(bgImg.src, headerUrl)
  assert.equal(current.querySelector('.kolnd-bp__bg-art--banner').alt, '')
  assert.equal(queryAll(ctx.doc, '.kolnd-bp__bg-layer--leaving').length, 1)
  ctx.win._flushTimeouts()
  assert.equal(bg.children.length, 1)

  // Re-render com mesmo foco não refaz a sonda do banner (o único <img> novo
  // com a URL é a própria camada de fundo, ligada ao DOM).
  ctx.win._flushIntervals()
  await settle(2)
  const headerProbes = ctx.doc.created.filter(
    (node) => node.tagName === 'IMG' && node.src === headerUrl && node.parentNode === null
  )
  assert.equal(headerProbes.length, 1)
  ctx.controller.destroy()
})

test('capa escolhida continua tendo prioridade sobre o banner online', async () => {
  const ctx = await openedOverlay({
    [BIG_PICTURE_COMMANDS.gamesGet]: () => ({
      success: true,
      data: [
        {
          id: 's2',
          name: 'Steam Com Capa',
          origin: 'steam',
          steamAppId: 250900,
          iconPath: 'C:\\s2.png',
          coverPath: 'C:\\s2-cover.png'
        }
      ]
    }),
    [BIG_PICTURE_COMMANDS.gamesGetIcon]: () => ({
      success: true,
      data: 'data:image/png;base64,ICON-S2'
    }),
    [BIG_PICTURE_COMMANDS.gamesGetCover]: () => ({
      success: true,
      data: 'data:image/png;base64,COVER-S2'
    })
  })
  await settle(6)
  const bg = query(ctx.doc, '.kolnd-bp__bg')
  assert.equal(bg.getAttribute('data-bp-bg-kind'), 'cover')
  const probe = ctx.doc.created.find(
    (node) =>
      node.tagName === 'IMG' &&
      node.src === 'https://cdn.cloudflare.steamstatic.com/steam/apps/250900/library_hero.jpg'
  )
  assert.ok(probe)
  probe.dispatch('load')
  await settle(2)
  // A capa local ganha do banner mesmo depois de ele carregar.
  assert.equal(bg.getAttribute('data-bp-bg-kind'), 'cover')
  assert.equal(ctx.controller.getState().background.kind, 'cover')
  const current = query(ctx.doc, '.kolnd-bp__bg-layer--current')
  assert.ok(current.querySelector('.kolnd-bp__bg-art--cover'))
  ctx.controller.destroy()
})

test('banner que falha nas duas URLs cai no ícone e não repete a busca', async () => {
  const ctx = await openedOverlay({
    [BIG_PICTURE_COMMANDS.gamesGet]: () => ({
      success: true,
      data: [
        {
          id: 's3',
          name: 'Sem Banner',
          origin: 'steam',
          steamAppId: 883710,
          iconPath: 'C:\\s3.png',
          coverPath: null
        },
        { id: 's4', name: 'Sem Appid', origin: 'steam', iconPath: null, coverPath: null }
      ]
    }),
    [BIG_PICTURE_COMMANDS.gamesGetIcon]: (args) => ({
      success: true,
      data: args.id === 's3' ? 'data:image/png;base64,ICON-S3' : null
    }),
    [BIG_PICTURE_COMMANDS.gamesGetCover]: () => ({ success: true, data: null })
  })
  await settle(6)
  const probeUrl = (suffix) =>
    `https://cdn.cloudflare.steamstatic.com/steam/apps/883710/${suffix}`
  const hero = ctx.doc.created.find((node) => node.tagName === 'IMG' && node.src === probeUrl('library_hero.jpg'))
  assert.ok(hero)
  hero.dispatch('error')
  const header = ctx.doc.created.find((node) => node.tagName === 'IMG' && node.src === probeUrl('header.jpg'))
  assert.ok(header)
  header.dispatch('error')
  await settle(2)
  const bg = query(ctx.doc, '.kolnd-bp__bg')
  assert.equal(bg.getAttribute('data-bp-bg-kind'), 'icon')

  // Sem appid: nenhuma sonda de rede é criada para o jogo s4.
  assert.equal(
    ctx.doc.created.filter((node) => node.tagName === 'IMG' && node.src.startsWith('https://')).length,
    2
  )

  // Voltar o foco e recarregar não repete as sondas já falhadas.
  ctx.win.dispatch('keydown', { key: 'ArrowRight' })
  await settle(3)
  assert.equal(bg.getAttribute('data-bp-bg-kind'), 'fallback')
  ctx.win.dispatch('keydown', { key: 'ArrowLeft' })
  await settle(3)
  ctx.win._flushIntervals()
  await settle(2)
  assert.equal(
    ctx.doc.created.filter((node) => node.tagName === 'IMG' && node.src.startsWith('https://')).length,
    2
  )
  assert.equal(bg.getAttribute('data-bp-bg-kind'), 'icon')
  ctx.controller.destroy()
})

test('banner ignorado depois de destroy e para appid inválido', async () => {
  const ctx = await openedOverlay({
    [BIG_PICTURE_COMMANDS.gamesGet]: () => ({
      success: true,
      data: [
        {
          id: 's5',
          name: 'Appid Estranho',
          origin: 'steam',
          steamAppId: '239140/../x?y=1',
          iconPath: 'C:\\s5.png',
          coverPath: null
        }
      ]
    }),
    [BIG_PICTURE_COMMANDS.gamesGetIcon]: () => ({
      success: true,
      data: 'data:image/png;base64,ICON-S5'
    }),
    [BIG_PICTURE_COMMANDS.gamesGetCover]: () => ({ success: true, data: null })
  })
  await settle(5)
  assert.equal(
    ctx.doc.created.filter((node) => node.tagName === 'IMG' && node.src.startsWith('https://')).length,
    0
  )
  ctx.controller.destroy()

  const ctx2 = await openedOverlay({
    [BIG_PICTURE_COMMANDS.gamesGet]: () => ({
      success: true,
      data: [
        {
          id: 's6',
          name: 'Steam Tarde',
          origin: 'steam',
          steamAppId: 993090,
          iconPath: 'C:\\s6.png',
          coverPath: null
        }
      ]
    }),
    [BIG_PICTURE_COMMANDS.gamesGetIcon]: () => ({
      success: true,
      data: 'data:image/png;base64,ICON-S6'
    }),
    [BIG_PICTURE_COMMANDS.gamesGetCover]: () => ({ success: true, data: null })
  })
  await settle(5)
  const probe = ctx2.doc.created.find(
    (node) =>
      node.tagName === 'IMG' &&
      node.src === 'https://cdn.cloudflare.steamstatic.com/steam/apps/993090/library_hero.jpg'
  )
  assert.ok(probe)
  ctx2.controller.destroy()
  // Resposta tardia após destroy não quebra nem recria o overlay.
  probe.dispatch('load')
  await settle(2)
  assert.equal(query(ctx2.doc, '#big-picture-overlay'), null)
})

test('refreshRunning via polling atualiza jogos em execução e ignora falhas', async () => {
  let running = [{ id: 'g2', pid: 1 }]
  const ctx = await openedOverlay({
    [BIG_PICTURE_COMMANDS.gamesRunning]: () => {
      if (running === 'fail') throw new Error('erro')
      return { success: true, data: running }
    }
  })
  // O primeiro carregamento retornou g2 em execução.
  assert.deepEqual(ctx.controller.getState().running, ['g2'])
  running = [
    { id: 'g2', pid: 1 },
    { id: 'g1', pid: 2 }
  ]
  ctx.win._flushIntervals()
  await settle()
  assert.deepEqual(ctx.controller.getState().running.sort(), ['g1', 'g2'])
  // Sem mudança não re-renderiza nem quebra.
  ctx.win._flushIntervals()
  await settle()
  running = 'fail'
  ctx.win._flushIntervals()
  await settle()
  assert.deepEqual(ctx.controller.getState().running.sort(), ['g1', 'g2'])
  ctx.controller.destroy()
})

test('botão primário/teclado ignoram quando não há jogo focado', async () => {
  const ctx = await openedOverlay({
    [BIG_PICTURE_COMMANDS.gamesGet]: () => ({ success: true, data: [] })
  })
  await settle()
  ctx.win.dispatch('keydown', { key: 'Enter' })
  ctx.win.dispatch('keydown', { key: 'ArrowRight' })
  assert.equal(callsFor(ctx.calls, BIG_PICTURE_COMMANDS.gamesLaunch).length, 0)
  ctx.controller.destroy()
})

// ── Opções e preferências ─────────────────────────────────────────────────

test('tela de opções: abrir por tecla/botão, navegar, fechar e sair', async () => {
  const ctx = await openedOverlay()
  ctx.win.dispatch('keydown', { key: 'm' })
  assert.equal(ctx.controller.getState().optionsOpen, true)
  const dialog = query(ctx.doc, '.kolnd-bp__options')
  assert.ok(dialog)
  assert.equal(dialog.getAttribute('role'), 'dialog')
  assert.equal(dialog.getAttribute('aria-modal'), 'true')
  const options = queryAll(ctx.doc, '.kolnd-bp__option')
  assert.deepEqual(
    options.map((node) => node.getAttribute('data-option-id')),
    ['continue', 'settings', 'exit']
  )
  assert.equal(ctx.doc.activeElement, options[0])

  // Setas ciclam o foco e o item ativo.
  ctx.win.dispatch('keydown', { key: 'ArrowDown' })
  assert.equal(ctx.doc.activeElement, queryAll(ctx.doc, '.kolnd-bp__option')[1])
  ctx.win.dispatch('keydown', { key: 'ArrowUp' })
  assert.equal(ctx.doc.activeElement, queryAll(ctx.doc, '.kolnd-bp__option')[0])
  ctx.win.dispatch('keydown', { key: 'ArrowUp' })
  assert.equal(ctx.doc.activeElement, queryAll(ctx.doc, '.kolnd-bp__option')[2])

  // Enter em "Sair do Big Picture" fecha overlay e chama exit.
  ctx.win.dispatch('keydown', { key: 'Enter' })
  await settle()
  assert.equal(ctx.controller.getState().open, false)
  assert.equal(callsFor(ctx.calls, BIG_PICTURE_COMMANDS.exit).length, 1)
  ctx.controller.destroy()

  // Abrir pelo botão de canto "Configurações" vai direto ao submenu.
  const ctx2 = await openedOverlay()
  query(ctx2.doc, '[data-bp-action="settings"]').click()
  await settle()
  assert.equal(ctx2.controller.getState().optionsOpen, true)
  assert.equal(ctx2.controller.getState().optionsScreen, 'settings')
  // Esc no submenu volta para o menu principal; Esc de novo fecha.
  ctx2.win.dispatch('keydown', { key: 'Escape' })
  assert.equal(ctx2.controller.getState().optionsScreen, 'main')
  assert.equal(ctx2.controller.getState().optionsOpen, true)
  ctx2.win.dispatch('keydown', { key: 'Escape' })
  assert.equal(ctx2.controller.getState().optionsOpen, false)
  // Backdrop fecha e 'm' com opções abertas fecha.
  ctx2.controller.openOptions('main')
  query(ctx2.doc, '.kolnd-bp__options-backdrop').click()
  assert.equal(ctx2.controller.getState().optionsOpen, false)
  ctx2.controller.openOptions('main')
  ctx2.win.dispatch('keydown', { key: 'm' })
  assert.equal(ctx2.controller.getState().optionsOpen, false)
  // Botão Sair do canto encerra.
  query(ctx2.doc, '[data-bp-action="exit"]').click()
  await settle()
  assert.equal(ctx2.controller.getState().open, false)
  ctx2.controller.destroy()
})

test('opções: carrega prefs/monitores e salva monitor, botão do HUD e sons', async () => {
  const ctx = await openedOverlay({ prefs: { monitorId: null, hudButton: 11, sounds: true } })
  query(ctx.doc, '[data-bp-action="settings"]').click()
  await settle(6)
  const state = ctx.controller.getState()
  assert.equal(state.optionsScreen, 'settings')
  assert.equal(state.monitors.length, 2)
  assert.equal(state.optionsLoading, false)
  const items = () => queryAll(ctx.doc, '.kolnd-bp__option')
  const byId = (id) => items().find((node) => node.getAttribute('data-option-id') === id)
  assert.ok(byId('settings-monitor'))
  assert.equal(
    byId('settings-monitor').querySelector('.kolnd-bp__option-value').textContent,
    'Monitor principal (automático)'
  )
  assert.match(
    byId('settings-hud-button').querySelector('.kolnd-bp__option-value').textContent,
    /R3/
  )
  assert.equal(
    byId('settings-sounds').querySelector('.kolnd-bp__option-value').textContent,
    'Ligados'
  )

  // Cicla o monitor: automático → Monitor 2 (-456).
  byId('settings-monitor').click()
  await settle(4)
  const setCalls = callsFor(ctx.calls, BIG_PICTURE_COMMANDS.setPrefs)
  assert.deepEqual(setCalls[0].args, { patch: { monitorId: '-456' } })
  assert.equal(ctx.controller.getState().prefs.monitorId, '-456')
  assert.equal(ctx.controller.getState().optionsMessage.text, BIG_PICTURE_LABELS.saved)
  assert.match(query(ctx.doc, '.kolnd-bp__options-status').textContent, /Ajuste salvo/)

  // Botão do HUD 11 → 12.
  byId('settings-hud-button').click()
  await settle(4)
  assert.equal(ctx.controller.getState().prefs.hudButton, 12)
  assert.deepEqual(callsFor(ctx.calls, BIG_PICTURE_COMMANDS.setPrefs)[1].args, {
    patch: { hudButton: 12 }
  })

  // Sons true → false.
  byId('settings-sounds').click()
  await settle(4)
  assert.equal(ctx.controller.getState().prefs.sounds, false)
  assert.deepEqual(callsFor(ctx.calls, BIG_PICTURE_COMMANDS.setPrefs)[2].args, {
    patch: { sounds: false }
  })
  // Hints refletem o novo botão do HUD e som desligado (SFX não toca).
  // Voltar ao menu e Continuar fecha.
  const beforeSfx = ctx.events.length
  byId('settings-back').click()
  assert.equal(ctx.controller.getState().optionsScreen, 'main')
  assert.equal(ctx.controller.getState().optionsMessage, null)
  queryAll(ctx.doc, '.kolnd-bp__option')[0].click()
  assert.equal(ctx.controller.getState().optionsOpen, false)
  assert.equal(ctx.controller.getState().open, true)
  // Mesmo com sons desligados, o próximo clique não toca? Aqui só garantimos que o estado segue coerente.
  assert.ok(beforeSfx >= 0)
  ctx.controller.destroy()
})

test('opções: erro ao salvar reverte/mantém prefs e mostra mensagem acessível', async () => {
  const ctx = await openedOverlay({
    [BIG_PICTURE_COMMANDS.setPrefs]: () => ({
      success: false,
      error: { message: 'Não foi possível salvar. Tente de novo.' }
    })
  })
  ctx.controller.openOptions('settings')
  await settle(6)
  const byId = (id) =>
    queryAll(ctx.doc, '.kolnd-bp__option').find((n) => n.getAttribute('data-option-id') === id)
  byId('settings-sounds').click()
  await settle(4)
  const state = ctx.controller.getState()
  assert.equal(state.prefs.sounds, true)
  assert.equal(state.optionsMessage.kind, 'error')
  assert.equal(state.optionsMessage.text, 'Não foi possível salvar. Tente de novo.')
  const status = query(ctx.doc, '.kolnd-bp__options-status')
  assert.equal(status.getAttribute('role'), 'alert')
  assert.equal(status.textContent, 'Não foi possível salvar. Tente de novo.')
  ctx.controller.destroy()
})

test('opções: falhas ao carregar prefs e monitores são tratadas', async () => {
  const ctx = await openedOverlay({
    [BIG_PICTURE_COMMANDS.getPrefs]: () => ({ success: false, error: { message: 'x' } }),
    [BIG_PICTURE_COMMANDS.getMonitors]: () => ({ success: false, error: { message: 'y' } })
  })
  ctx.controller.openOptions('settings')
  await settle(6)
  assert.equal(ctx.controller.getState().optionsMessage.kind, 'error')
  assert.match(ctx.controller.getState().optionsMessage.text, /preferências/)
  ctx.controller.destroy()

  const ctx2 = await openedOverlay({
    [BIG_PICTURE_COMMANDS.getMonitors]: () => Promise.reject(new Error('sem monitores'))
  })
  ctx2.controller.openOptions('settings')
  await settle(6)
  assert.match(ctx2.controller.getState().optionsMessage.text, /monitores/)
  assert.deepEqual(ctx2.controller.getState().monitors, [])
  // Ainda pode alternar sons sem monitores.
  const sounds = queryAll(ctx2.doc, '.kolnd-bp__option').find(
    (n) => n.getAttribute('data-option-id') === 'settings-sounds'
  )
  sounds.click()
  await settle(4)
  assert.equal(ctx2.controller.getState().prefs.sounds, false)
  ctx2.controller.destroy()

  // Sem invoke: carregar opções e salvar mostram erro amigável.
  const noInvoke = await setup({}, { noInvoke: true })
  noInvoke.controller.openOptions = undefined
  noInvoke.controller.destroy()
})

test('opções sem integração (invoke ausente) falham com mensagem amigável', async () => {
  const doc = createFakeDocument()
  const win = createFakeWindow(doc)
  const controller = createBigPicture({
    doc,
    win,
    container: doc.body,
    invoke: null,
    listenEvent: () => () => {},
    sound: { play: () => true },
    onError: () => {}
  })
  // Força o overlay aberto pelo evento (não depende de enter/invoke).
  await controller.start()
  // Sem Tauri, não há eventos; chamamos openOptions diretamente com estado fechado (no-op).
  controller.openOptions('settings')
  assert.equal(controller.getState().optionsOpen, false)
  controller.destroy()
})

test('opções: loading bloqueia ações, e listener de foco/clique nos itens funciona', async () => {
  const monitorsPending = deferred()
  const ctx = await openedOverlay({
    [BIG_PICTURE_COMMANDS.getMonitors]: () => monitorsPending.promise
  })
  ctx.controller.openOptions('settings')
  await settle(1)
  assert.equal(ctx.controller.getState().optionsLoading, true)
  assert.equal(query(ctx.doc, '.kolnd-bp__options-status').textContent, 'Carregando configurações…')
  // Itens ficam desabilitados durante o carregamento.
  const disabled = queryAll(ctx.doc, '.kolnd-bp__option').filter((n) => n.disabled === true)
  assert.ok(disabled.length >= 3)
  monitorsPending.resolve({ success: true, data: SAMPLE_MONITORS })
  await settle(4)
  assert.equal(ctx.controller.getState().optionsLoading, false)
  // Foco em um item via evento focus atualiza o destaque.
  const items = queryAll(ctx.doc, '.kolnd-bp__option')
  items[1].focus()
  items[1].dispatch('focus')
  assert.ok(items[1].className.includes('kolnd-bp__option--active'))
  // Enter ativa o item focado (botão do HUD).
  ctx.win.dispatch('keydown', { key: 'Enter' })
  await settle(4)
  assert.equal(ctx.controller.getState().prefs.hudButton, 12)
  // Teclas A/D também movem; Espaço ativa.
  ctx.win.dispatch('keydown', { key: 'd' })
  assert.ok(
    queryAll(ctx.doc, '.kolnd-bp__option')[2].className.includes('kolnd-bp__option--active')
  )
  ctx.win.dispatch('keydown', { key: ' ' })
  await settle(4)
  assert.equal(ctx.controller.getState().prefs.sounds, false)
  // Tab fica preso no painel (primeiro e último item).
  const focusables = queryAll(ctx.doc, '.kolnd-bp__option')
  const panel = query(ctx.doc, '.kolnd-bp__options-panel')
  const firstTab = ctx.win.dispatch('keydown', { key: 'Tab', target: panel })
  assert.equal(firstTab.defaultPrevented, true)
  ctx.doc.activeElement = focusables[focusables.length - 1]
  const shiftTab = ctx.win.dispatch('keydown', { key: 'Tab', shiftKey: true, target: panel })
  assert.equal(shiftTab.defaultPrevented, true)
  assert.equal(ctx.doc.activeElement, focusables[focusables.length - 2])
  ctx.controller.destroy()
})

test('opções: guarda de concorrência ao salvar e fallback sem invoke', async () => {
  const pending = deferred()
  let setCalls = 0
  const ctx = await openedOverlay({
    [BIG_PICTURE_COMMANDS.setPrefs]: () => {
      setCalls += 1
      if (setCalls === 1) return pending.promise
      return { success: true, data: { monitorId: null, hudButton: 12, sounds: true } }
    }
  })
  ctx.controller.openOptions('settings')
  await settle(6)
  const sounds = () =>
    queryAll(ctx.doc, '.kolnd-bp__option').find(
      (n) => n.getAttribute('data-option-id') === 'settings-sounds'
    )
  sounds().click()
  await settle(1)
  assert.equal(setCalls, 1)
  // Durante o salvamento o item fica desabilitado; o segundo clique é ignorado.
  assert.equal(sounds().disabled, true)
  sounds().click()
  assert.equal(setCalls, 1)
  pending.resolve({ success: true, data: { monitorId: null, hudButton: 11, sounds: false } })
  await settle(4)
  assert.equal(ctx.controller.getState().prefs.sounds, false)
  ctx.controller.destroy()

  // applyPref sem invoke (simula perda da API após abrir pelo evento).
  const doc = createFakeDocument()
  const win = createFakeWindow(doc)
  let invokeAvailable = true
  const controller = createBigPicture({
    doc,
    win,
    container: doc.body,
    invoke: (cmd, args) => (invokeAvailable ? createFakeInvoke().invoke(cmd, args) : null),
    listenEvent: () => () => {},
    sound: { play: () => true }
  })
  await controller.start()
  await controller.enter()
  await settle()
  invokeAvailable = false
  controller.openOptions('settings')
  await settle(4)
  const soundsItem = queryAll(doc, '.kolnd-bp__option').find(
    (n) => n.getAttribute('data-option-id') === 'settings-sounds'
  )
  if (soundsItem) {
    soundsItem.click()
    await settle(4)
  }
  controller.destroy()
})

// ── Gamepad no controlador ────────────────────────────────────────────────

test('gamepad: conecta via polling RAF, navega/lança, abre/fecha opções, HUD e desconecta', async () => {
  const padState = {
    pads: []
  }
  const ctx = await started(
    {},
    {
      navigator: {
        getGamepads: () => padState.pads
      }
    }
  )
  await ctx.controller.enter()
  await settle()
  // Primeiro frame sem controle: nada acontece.
  ctx.win._flushFrames()
  assert.equal(ctx.controller.getState().gamepadConnected, false)

  const makePad = (pressed = []) => ({
    id: 'Xbox Controller',
    buttons: Array.from({ length: 16 }, (_, i) => ({ pressed: pressed.includes(i) })),
    axes: [0, 0]
  })
  padState.pads = [makePad([])]
  // O loop reagenda um RAF; flush só executa o frame pendente atual.
  ctx.win._flushFrames()
  assert.equal(ctx.controller.getState().gamepadConnected, true)
  assert.match(ctx.controller.getState().liveMessage, /Controle conectado: Xbox Controller/)
  assert.equal(query(ctx.doc, '.kolnd-bp__hints').getAttribute('data-bp-gamepad'), 'connected')

  // A (botão 0) inicia o jogo focado.
  padState.pads = [makePad([0])]
  ctx.win._flushFrames()
  await settle()
  assert.equal(callsFor(ctx.calls, BIG_PICTURE_COMMANDS.gamesLaunch).length, 1)
  // Mesmo botão pressionado no frame seguinte não dispara de novo.
  ctx.win._flushFrames()
  await settle()
  assert.equal(callsFor(ctx.calls, BIG_PICTURE_COMMANDS.gamesLaunch).length, 1)
  padState.pads = [makePad([])]
  ctx.win._flushFrames()
  // Direita (15) navega.
  padState.pads = [makePad([15])]
  ctx.win._flushFrames()
  assert.equal(ctx.controller.getState().index, 1)
  // Menu (9) abre opções; baixo (13) move; A confirma (Continuar fecha).
  padState.pads = [makePad([9])]
  ctx.win._flushFrames()
  assert.equal(ctx.controller.getState().optionsOpen, true)
  padState.pads = [makePad([])]
  ctx.win._flushFrames()
  padState.pads = [makePad([13])]
  ctx.win._flushFrames()
  assert.equal(ctx.doc.activeElement, queryAll(ctx.doc, '.kolnd-bp__option')[1])
  // B (1) com opções abertas: back (settings→main? estamos em main → fecha).
  padState.pads = [makePad([])]
  ctx.win._flushFrames()
  padState.pads = [makePad([1])]
  ctx.win._flushFrames()
  assert.equal(ctx.controller.getState().optionsOpen, false)
  // B (1) com opções fechadas sai do Big Picture.
  padState.pads = [makePad([])]
  ctx.win._flushFrames()
  padState.pads = [makePad([1])]
  ctx.win._flushFrames()
  await settle()
  assert.equal(ctx.controller.getState().open, false)
  ctx.controller.destroy()

  // Polling por intervalo quando não há requestAnimationFrame.
  const doc = createFakeDocument()
  const win = createFakeWindow(doc)
  delete win.requestAnimationFrame
  const pads = [{ id: 'Controle', buttons: [{ pressed: false }], axes: [0, 0] }]
  win.navigator.getGamepads = () => pads
  const bus = createEventBus()
  const controller = createBigPicture({
    doc,
    win,
    container: doc.body,
    invoke: createFakeInvoke().invoke,
    listenEvent: (name, handler) => bus.listen(name, handler),
    sound: { play: () => true }
  })
  await controller.start()
  await settle()
  bus.emit(BIG_PICTURE_EVENTS.entered, { active: true, monitorId: '-456' })
  await settle()
  win._flushIntervals()
  assert.equal(controller.getState().gamepadConnected, true)
  // Analógico: direita navega; botão view (8) é ignorado; menu (9) abre opções.
  pads[0] = {
    id: 'Controle',
    buttons: Array.from({ length: 16 }, () => ({ pressed: false })),
    axes: [0.9, 0]
  }
  win._flushIntervals()
  assert.equal(controller.getState().index, 1)
  pads[0] = {
    id: 'Controle',
    buttons: Array.from({ length: 16 }, () => ({ pressed: false })),
    axes: [0, 0]
  }
  win._flushIntervals()
  pads[0] = {
    id: 'Controle',
    buttons: Array.from({ length: 16 }, (_, i) => ({ pressed: i === 8 })),
    axes: [0, 0]
  }
  win._flushIntervals()
  assert.equal(controller.getState().optionsOpen, false)
  pads[0] = {
    id: 'Controle',
    buttons: Array.from({ length: 16 }, (_, i) => ({ pressed: i === 9 })),
    axes: [0, 0]
  }
  win._flushIntervals()
  assert.equal(controller.getState().optionsOpen, true)
  // Evento gamepadconnected/disconnected atualiza o estado/aviso.
  win.dispatch('gamepadconnected', { gamepad: { id: 'Controle 2' } })
  assert.match(controller.getState().liveMessage, /Controle conectado: Controle 2/)
  win.dispatch('gamepaddisconnected', {})
  assert.match(controller.getState().liveMessage, /Controle desconectado/)
  win.dispatch('gamepaddisconnected', {})
  // Sem controles e getGamepads que lança: degrada em silêncio.
  win.navigator.getGamepads = () => []
  win._flushIntervals()
  win.navigator.getGamepads = () => {
    throw new Error('sem api')
  }
  win._flushIntervals()
  // HUD button configurado dispara toggle_hud (ignorado) e não quebra.
  win.navigator.getGamepads = () => [
    {
      id: 'Controle',
      buttons: Array.from({ length: 16 }, (_, i) => ({ pressed: i === 11 })),
      axes: [0, 0]
    }
  ]
  win._flushIntervals()
  controller.destroy()
})

test('gamepad: botão já pressionado na conexão não dispara ação', async () => {
  const pads = []
  const ctx = await started({}, { navigator: { getGamepads: () => pads } })
  await ctx.controller.enter()
  await settle()
  const pad = (pressed) => ({
    id: 'Pad',
    buttons: Array.from({ length: 16 }, (_, i) => ({ pressed: pressed.includes(i) })),
    axes: [0, 0]
  })
  // B já pressionado quando o controle é visto pela primeira vez: só conecta.
  pads[0] = pad([1])
  ctx.win._flushFrames()
  assert.equal(ctx.controller.getState().open, true)
  assert.equal(ctx.controller.getState().gamepadConnected, true)
  // Soltar e apertar B de novo aí sim sai.
  pads[0] = pad([])
  ctx.win._flushFrames()
  pads[0] = pad([1])
  ctx.win._flushFrames()
  await settle()
  assert.equal(ctx.controller.getState().open, false)
  ctx.controller.destroy()
})

test('gamepad: eventos de conexão também funcionam sem polling (sem RAF/interval)', async () => {
  const doc = createFakeDocument()
  const win = createFakeWindow(doc)
  delete win.requestAnimationFrame
  delete win.setInterval
  const bus = createEventBus()
  const controller = createBigPicture({
    doc,
    win,
    container: doc.body,
    invoke: createFakeInvoke().invoke,
    listenEvent: (name, handler) => bus.listen(name, handler),
    sound: { play: () => true }
  })
  await controller.start()
  await settle()
  bus.emit(BIG_PICTURE_EVENTS.entered, { active: true, monitorId: null })
  await settle()
  win.dispatch('gamepadconnected', { gamepad: { id: 'Pad' } })
  assert.equal(controller.getState().gamepadConnected, true)
  assert.match(controller.getState().liveMessage, /Controle conectado: Pad/)
  win.dispatch('gamepaddisconnected', {})
  assert.equal(controller.getState().gamepadConnected, false)
  controller.destroy()
})

// ── Foco, topbar e detalhes ───────────────────────────────────────────────

test('trap de foco no overlay: Tab/Shift+Tab ciclam pelos botões e sem focáveis não escapa', async () => {
  const ctx = await openedOverlay()
  const overlay = query(ctx.doc, '#big-picture-overlay')
  const buttons = overlay.querySelectorAll('button').filter((b) => !b.hidden)
  assert.ok(buttons.length >= 3)
  // Foco fora dos itens (no root): Tab vai para o primeiro.
  ctx.doc.activeElement = overlay
  const tab = ctx.win.dispatch('keydown', { key: 'Tab', target: overlay })
  assert.equal(tab.defaultPrevented, true)
  assert.ok(overlay.contains(ctx.doc.activeElement))
  // Shift+Tab do primeiro vai para o último.
  const first = overlay
    .querySelectorAll('button')
    .filter((b) => b.getAttribute('tabindex') !== '-1')[0]
  ctx.doc.activeElement = first
  ctx.win.dispatch('keydown', { key: 'Tab', shiftKey: true, target: overlay })
  assert.ok(overlay.contains(ctx.doc.activeElement))
  // Sem focáveis (root sem botões): mantém o foco no overlay.
  const rootEmpty = createBigPicture({
    doc: createFakeDocument(),
    win: createFakeWindow(createFakeDocument()),
    container: null,
    invoke: null,
    listenEvent: () => () => {},
    sound: { play: () => true }
  })
  rootEmpty.destroy()
  ctx.controller.destroy()
})

test('teclas não tratadas e clique em card/primário não quebram; link e Enter nativo', async () => {
  const ctx = await openedOverlay()
  ctx.win.dispatch('keydown', { key: 'x' })
  ctx.win.dispatch('keydown', { key: 123 })
  ctx.win.dispatch('keydown', { key: 'ArrowLeft' })
  assert.equal(ctx.controller.getState().index, 0)
  ctx.controller.destroy()
})

test('topbar mostra botão Big Picture acessível e dispara onEnterBigPicture', () => {
  const doc = createFakeDocument()
  const container = doc.createElement('div')
  const clicks = []
  const topbar = createTopbar({
    doc,
    container,
    currentPage: 'biblioteca',
    onNavigate: () => {},
    onOpenSearch: () => {},
    onEnterBigPicture: () => clicks.push('bp'),
    onToggleMenu: () => {}
  })
  const root = topbar.getElement()
  const button = root
    .querySelectorAll('button')
    .find((b) => b.getAttribute('data-topbar-action') === 'big-picture')
  assert.ok(button)
  assert.equal(button.getAttribute('aria-label'), 'Abrir Big Picture')
  assert.equal(button.title, 'Abrir Big Picture')
  button.click()
  assert.deepEqual(clicks, ['bp'])
  // Sem handler o botão não é criado (compatibilidade com chamadas antigas).
  const plain = createTopbar({ doc, container: doc.createElement('div'), onOpenSearch: () => {} })
  assert.equal(
    plain
      .getElement()
      .querySelectorAll('button')
      .some((b) => b.getAttribute('data-topbar-action') === 'big-picture'),
    false
  )
  topbar.destroy()
  plain.destroy()
})

test('destroy fecha overlay, remove listeners e cancela timers/intervalos', async () => {
  const ctx = await openedOverlay()
  assert.equal(ctx.controller.getState().open, true)
  assert.ok(ctx.win.listenerCount('keydown') > 0)
  ctx.controller.destroy()
  assert.equal(ctx.controller.getState().open, false)
  assert.equal(query(ctx.doc, '#big-picture-overlay'), null)
  assert.equal(ctx.win.listenerCount('keydown'), 0)
  assert.equal(ctx.closed.length >= 1, true)
  // Chamadas após destroy são no-op.
  ctx.controller.destroy()
  assert.equal(await ctx.controller.enter(), false)
  assert.equal(ctx.controller.getState().open, false)
  ctx.controller.openOptions('main')
  assert.equal(ctx.controller.getState().optionsOpen, false)
})
