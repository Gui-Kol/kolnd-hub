// Testes de fluxo da tela Biblioteca (fake DOM + invoke fake, sem DOM real):
// card/ícone/fallback, acessibilidade, modal "I CAN RUN?" (sucesso/erro/sem
// dados), hardware detectado, fechamento e foco, além dos helpers de
// compatibilidade/estatísticas portados do Electron.

import test from 'node:test'
import assert from 'node:assert/strict'

import {
  AVISO_REQUISITOS,
  CAN_RUN_SOURCE_LABELS,
  COMPAT_BOTTLENECK_LABELS,
  COMPAT_CONFIDENCE_INFO,
  COMPAT_LEVEL_INFO,
  bottleneckInfo,
  compatLevelDisplay,
  componentStatus,
  createLibraryScreen,
  formatLastPlayed,
  gameStatsLines,
  weekPlaytimeSeconds
} from './libraryScreen.mjs'

function classNamesOf(node) {
  return String(node.className || '')
    .split(/\s+/)
    .filter(Boolean)
}

class FakeText {
  constructor(text) {
    this.nodeType = 3
    this.textContent = String(text ?? '')
    this.parentNode = null
  }
  remove() {
    if (this.parentNode) this.parentNode.removeChild(this)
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
    this._className = ''
    this._textContent = ''
    this.style = {}
    this.title = ''
    this.type = ''
    this.id = ''
    this.value = ''
    this.placeholder = ''
    this.autocomplete = ''
    this.htmlFor = ''
    this.checked = false
    this.scope = ''
    this.src = ''
    this.alt = ''
    this.tabIndex = 0
    this.hidden = false
    this.disabled = false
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
        deleteProperty(target, prop) {
          delete target[prop]
          const attr = `data-${String(prop).replace(/[A-Z]/g, (char) => `-${char.toLowerCase()}`)}`
          delete node.attributes[attr]
          return true
        }
      }
    )
  }

  get className() {
    return this._className
  }

  set className(value) {
    this._className = String(value ?? '')
    this.attributes.class = this._className
  }

  get textContent() {
    if (this.children.length > 0) {
      return this.children.map((child) => child.textContent).join('')
    }
    return this._textContent
  }

  set textContent(value) {
    this._textContent = String(value ?? '')
    for (const child of this.children) child.parentNode = null
    this.children = []
  }

  setAttribute(name, value) {
    this.attributes[name] = String(value)
    if (name === 'id') this.id = String(value)
    if (name === 'hidden') this.hidden = true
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
    if (!node) return node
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

  matchesSimple(raw) {
    let selector = String(raw).trim()
    if (!selector) return true
    const negated = []
    let notMatch
    while ((notMatch = selector.match(/:not\(([^)]*)\)/))) {
      negated.push(notMatch[1])
      selector = selector.replace(notMatch[0], '')
    }
    if (negated.some((part) => this.matchesSimple(part))) return false

    const attrs = []
    selector = selector.replace(/\[([a-zA-Z0-9_-]+)(?:="([^"]*)")?\]/g, (_, name, value) => {
      attrs.push([name, value])
      return ''
    })

    for (const [name, expected] of attrs) {
      if (name === 'disabled') {
        const disabled = this.hasAttribute('disabled') || this.disabled === true
        if (expected === undefined ? !disabled : String(disabled) !== expected) return false
        continue
      }
      if (name === 'hidden') {
        const hidden = this.hasAttribute('hidden') || this.hidden === true
        if (expected === undefined ? !hidden : String(hidden) !== expected) return false
        continue
      }
      if (!this.hasAttribute(name)) return false
      if (expected !== undefined && this.attributes[name] !== expected) return false
    }

    selector = selector.trim()
    if (!selector) return true
    if (selector.startsWith('.')) {
      return classNamesOf(this).includes(selector.slice(1))
    }
    if (selector.startsWith('#')) {
      return this.id === selector.slice(1)
    }
    return this.tagName.toLowerCase() === selector.toLowerCase()
  }

  matchesComplex(rawPart) {
    const tokens = []
    let current = ''
    let brackets = 0
    let parens = 0
    for (const ch of String(rawPart).trim()) {
      if (ch === '[') brackets += 1
      if (ch === ']') brackets -= 1
      if (ch === '(') parens += 1
      if (ch === ')') parens -= 1
      if (/\s/.test(ch) && brackets === 0 && parens === 0) {
        if (current) tokens.push(current)
        current = ''
      } else {
        current += ch
      }
    }
    if (current) tokens.push(current)
    if (tokens.length === 0) return false
    if (!this.matchesSimple(tokens[tokens.length - 1])) return false
    let node = this.parentNode
    for (let index = tokens.length - 2; index >= 0; index -= 1) {
      let found = false
      while (node && node.nodeType === 1) {
        if (node.matchesSimple(tokens[index])) {
          found = true
          node = node.parentNode
          break
        }
        node = node.parentNode
      }
      if (!found) return false
    }
    return true
  }

  matches(selector) {
    return String(selector)
      .split(',')
      .map((part) => part.trim())
      .filter(Boolean)
      .some((part) => this.matchesComplex(part))
  }

  walk(predicate, out = []) {
    for (const child of this.children) {
      if (child.nodeType === 1 && predicate(child)) out.push(child)
      if (typeof child.walk === 'function') child.walk(predicate, out)
    }
    return out
  }

  querySelectorAll(selector) {
    return this.walk((node) => node.matches(selector))
  }

  querySelector(selector) {
    return this.querySelectorAll(selector)[0] ?? null
  }

  closest(selector) {
    let current = this
    while (current && current.nodeType === 1) {
      if (current.matches(selector)) return current
      current = current.parentNode
    }
    return null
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

  dispatchEvent(event) {
    return this.dispatch(event?.type ?? 'event', event ?? {})
  }

  click() {
    return this.dispatch('click')
  }

  focus() {
    this.focusCount += 1
    this.ownerDocument.activeElement = this
  }

  getBoundingClientRect() {
    return { left: 0, top: 0, width: 200, height: 40, right: 200, bottom: 40 }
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
    createTextNode(text) {
      return new FakeText(text)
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
    dispatchEvent(type, extra = {}) {
      const event = {
        type,
        target: extra.target ?? doc.body,
        currentTarget: doc,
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
      for (const handler of [...(doc.listeners.get(type) ?? [])]) handler(event)
      return event
    },
    querySelectorAll(selector) {
      return doc.body.querySelectorAll(selector)
    },
    querySelector(selector) {
      return doc.body.querySelector(selector)
    }
  }
  doc.body = new FakeNode(doc, 'body')
  doc.documentElement = new FakeNode(doc, 'html')
  doc.documentElement.clientWidth = 1000
  doc.documentElement.clientHeight = 800
  doc.activeElement = doc.body
  return doc
}

function createFakeWindow(doc) {
  const win = {
    innerWidth: 1000,
    innerHeight: 800,
    listeners: new Map(),
    setTimeout() {
      return 0
    },
    clearTimeout() {},
    addEventListener(type, handler) {
      if (!win.listeners.has(type)) win.listeners.set(type, [])
      win.listeners.get(type).push(handler)
    },
    removeEventListener() {}
  }
  win.document = doc
  return win
}

function flushPromises(times = 8) {
  return new Promise((resolve) => {
    let remaining = times
    const step = () => {
      remaining -= 1
      if (remaining <= 0) resolve()
      else setImmediate(step)
    }
    setImmediate(step)
  })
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

const ICON_URL = 'data:image/png;base64,AAAA'
const COVER_URL = 'data:image/png;base64,BBBB'

function fixtureGames() {
  return [
    {
      id: 'dying',
      name: 'Dying Light',
      exePath: 'C:\\Games\\Dying Light\\DyingLightGame.exe',
      iconPath: 'C:\\icons\\dying.png',
      origin: 'steam',
      favorite: false,
      collections: ['Ação', 'Zumbi'],
      playtimeSeconds: 5400,
      playtimeDays: {},
      lastPlayedAt: null
    },
    {
      id: 'cs2',
      name: 'Counter-Strike 2',
      exePath: 'C:\\Games\\CS2\\cs2.exe',
      iconPath: 'C:\\icons\\cs2.png',
      origin: 'steam',
      favorite: true,
      collections: ['Multiplayer'],
      playtimeSeconds: 0
    },
    {
      id: 'cover',
      name: 'Com Capa',
      exePath: 'C:\\Games\\Cover\\cover.exe',
      iconPath: 'C:\\icons\\cover.png',
      coverPath: 'C:\\covers\\cover.png',
      origin: 'epic',
      favorite: false,
      collections: []
    },
    {
      id: 'noicon',
      name: 'Sem Ícone',
      exePath: 'C:\\Games\\SemIcone\\game.exe',
      origin: 'custom',
      favorite: false,
      collections: []
    }
  ]
}

function compatMinimum() {
  return {
    level: 'minimo',
    preset: '720p baixo',
    bottleneck: 'gpu',
    indeterminate: false,
    confidence: 'media',
    components: [
      {
        id: 'cpu',
        label: 'CPU',
        min: 'Tier 5 · 4 núcleos',
        recommended: 'Tier 7 · 8 núcleos',
        actual: 'AMD Ryzen 7 5700X 8-Core Processor · tier 9 · 16 núcleos',
        meetsMin: true,
        meetsRecommended: true,
        unknown: false
      },
      {
        id: 'gpu',
        label: 'GPU',
        min: 'Tier 5',
        recommended: 'Tier 8',
        actual: 'NVIDIA GeForce RTX 5060 Ti · tier 7',
        meetsMin: true,
        meetsRecommended: false,
        unknown: false
      },
      {
        id: 'vram',
        label: 'VRAM',
        min: '6 GB',
        recommended: '8 GB',
        actual: '8.0 GB',
        meetsMin: true,
        meetsRecommended: true,
        unknown: false
      },
      {
        id: 'ram',
        label: 'RAM',
        min: '8 GB',
        recommended: '16 GB',
        actual: '24 GB',
        meetsMin: true,
        meetsRecommended: true,
        unknown: false
      },
      {
        id: 'storage',
        label: 'Armazenamento',
        min: '70 GB',
        recommended: '70 GB',
        actual: 'Não verificado',
        meetsMin: null,
        meetsRecommended: null,
        unknown: true
      }
    ]
  }
}

function catalogResult(overrides = {}) {
  return {
    verdict: 'minimum',
    source: 'catalog',
    summary: 'Seu PC atende aos requisitos mínimos, mas não confirma os recomendados.',
    compatibility: compatMinimum(),
    requirements: {
      minimum: { cpuCores: 4, ramMb: 8192, gpuVramMb: 6144 },
      recommended: { cpuCores: 8, ramMb: 16384, gpuVramMb: 8192 },
      notes: 'Requisitos aproximados da base local do Hub.'
    },
    hardware: {
      cpuName: 'AMD Ryzen 7 5700X 8-Core Processor',
      cpuCores: 16,
      cpuGhz: 3.4,
      gpuName: 'NVIDIA GeForce RTX 5060 Ti',
      gpuVramMb: 8151,
      ramMb: 24498
    },
    minimumChecks: [
      {
        field: 'cpuCores',
        label: 'Processador (núcleos)',
        required: '4 núcleos',
        detected: '16 núcleos',
        status: 'pass'
      }
    ],
    recommendedChecks: [],
    ...overrides
  }
}

function createFakeInvoke(options = {}) {
  const calls = []
  const store = new Map((options.games ?? fixtureGames()).map((game) => [game.id, { ...game }]))
  const icons = new Map([
    ['dying', ICON_URL],
    ['cs2', ICON_URL],
    ['cover', ICON_URL]
  ])
  const covers = new Map([['cover', COVER_URL]])
  const running = new Set(options.running ?? ['cs2'])
  const invoke = async (command, args = {}) => {
    calls.push({ command, args })
    if (typeof options.overrides?.[command] === 'function') {
      return options.overrides[command](args, calls)
    }
    switch (command) {
      case 'games_get':
        return { success: true, data: [...store.values()].map((game) => ({ ...game })) }
      case 'games_running':
        return { success: true, data: [...running].map((id) => ({ id })) }
      case 'games_get_icon':
        return { success: true, data: icons.get(args.id) ?? null }
      case 'games_get_cover':
        return { success: true, data: covers.get(args.id) ?? null }
      case 'games_update': {
        const current = store.get(args.id)
        if (!current) {
          return { success: false, error: { message: 'Jogo não encontrado.' } }
        }
        const saved = { ...current, ...(args.patch ?? {}) }
        store.set(saved.id, saved)
        return { success: true, data: saved }
      }
      case 'games_remove': {
        const current = store.get(args.id)
        if (!current) return { success: false, error: { message: 'Jogo não encontrado.' } }
        store.delete(args.id)
        return { success: true, data: current }
      }
      case 'games_add': {
        const input = args.input ?? {}
        const saved = {
          id: 'new-1',
          name: input.name,
          exePath: input.exePath,
          origin: 'custom',
          favorite: Boolean(input.favorite),
          collections: Array.isArray(input.collections) ? input.collections : [],
          playtimeSeconds: null
        }
        store.set(saved.id, saved)
        return { success: true, data: saved }
      }
      case 'games_set_icon': {
        const current = store.get(args.id)
        if (!current) return { success: false, error: { message: 'Jogo não encontrado.' } }
        return { success: true, data: current }
      }
      case 'games_set_cover': {
        const current = store.get(args.id)
        if (!current) return { success: false, error: { message: 'Jogo não encontrado.' } }
        return { success: true, data: current }
      }
      case 'games_launch':
        return {
          success: true,
          data: { id: args.id, pid: 123, alreadyRunning: false, startedAt: '2026-12-17T00:00:00Z' }
        }
      case 'games_stop':
        return {
          success: true,
          data: { id: args.id, stopped: true, killed: true, playtimeSeconds: 120 }
        }
      case 'games_import_source':
        return {
          success: true,
          data: {
            ok: true,
            cancelled: false,
            imported: 1,
            sources: [{ alreadyInLibrary: 2, errors: [] }]
          }
        }
      case 'games_can_run_catalog':
        return { success: true, data: ['Counter-Strike 2', 'Minecraft', 'Cyberpunk 2077'] }
      case 'games_can_run': {
        if (args?.name) {
          const normalized = String(args.name).trim().toLowerCase()
          if (normalized.includes('cyberpunk')) {
            return {
              success: true,
              data: catalogResult({
                verdict: 'recommended',
                source: 'catalog',
                compatibility: {
                  ...compatMinimum(),
                  level: 'ultra',
                  preset: '1440p/4K alto',
                  bottleneck: 'cpu',
                  confidence: 'alta',
                  components: compatMinimum().components.map((item) => ({
                    ...item,
                    meetsRecommended: true,
                    unknown: false,
                    meetsMin: true
                  }))
                }
              })
            }
          }
          return {
            success: true,
            data: {
              verdict: 'unknown',
              source: 'none',
              summary: 'Sem dados para este jogo na base local do Hub.',
              requirements: { minimum: {} },
              hardware: {
                cpuName: 'AMD Ryzen 7 5700X 8-Core Processor',
                cpuCores: 16,
                gpuName: 'NVIDIA GeForce RTX 5060 Ti',
                gpuVramMb: 8151,
                ramMb: 24498
              },
              minimumChecks: [],
              recommendedChecks: []
            }
          }
        }
        return { success: true, data: catalogResult() }
      }
      default:
        return { success: false, error: { message: `Comando desconhecido: ${command}` } }
    }
  }
  return { invoke, calls, store }
}

async function createScreen(options = {}) {
  const doc = createFakeDocument()
  const win = createFakeWindow(doc)
  const container = doc.createElement('div')
  const { invoke, calls, store } = createFakeInvoke(options)
  const screen = createLibraryScreen({ doc, win, container, invoke })
  await flushPromises()
  return { screen, doc, win, container, calls, store, invoke }
}

function findCard(container, gameId) {
  return (
    container
      .querySelectorAll('.kolnd-library__card')
      .find((card) => card.dataset.gameId === gameId) ?? null
  )
}

function findButtonByText(root, text) {
  return (
    root.querySelectorAll('button').find((button) => {
      const label = button.querySelector('.kolnd-btn-label')
      return (label ? label.textContent : button.textContent).trim() === text
    }) ?? null
  )
}

test('helpers portados do Electron (estatísticas, níveis, componentes, gargalo)', () => {
  const now = new Date(2026, 11, 17, 12, 0, 0)
  assert.equal(weekPlaytimeSeconds(null, now), 0)
  assert.equal(
    weekPlaytimeSeconds(
      { '2026-12-14': 600, '2026-12-16': 300, '2026-12-13': 999, '2026-12-18': 50, ruim: 5 },
      now
    ),
    900
  )
  const ago = (seconds) => new Date(now.getTime() - seconds * 1000).toISOString()
  assert.equal(formatLastPlayed(null, now), '')
  assert.equal(formatLastPlayed('nao-e-data', now), '')
  assert.equal(formatLastPlayed(ago(30), now), 'agora')
  assert.equal(formatLastPlayed(ago(2 * 3600), now), 'há 2 h')
  assert.equal(formatLastPlayed(ago(2 * 86400), now), 'há 2 dias')
  assert.equal(formatLastPlayed(ago(14 * 86400), now), 'há 2 semanas')
  assert.equal(formatLastPlayed(ago(60 * 86400), now), 'há 2 meses')
  assert.equal(formatLastPlayed(ago(730 * 86400), now), 'há 2 anos')

  assert.deepEqual(
    gameStatsLines(
      { playtimeSeconds: 3600, playtimeDays: { '2026-12-17': 600 }, lastPlayedAt: ago(30 * 60) },
      now
    ),
    ['1 h no total', '10 min nesta semana', 'há 30 min']
  )
  assert.deepEqual(gameStatsLines({ playtimeSeconds: 0 }, now), [])

  assert.equal(compatLevelDisplay(null), null)
  assert.equal(
    compatLevelDisplay({ level: 'recomendado' }).label,
    COMPAT_LEVEL_INFO.recomendado.label
  )
  const partial = compatLevelDisplay({ level: 'minimo', indeterminate: true, preset: '720p baixo' })
  assert.equal(partial.label, 'Mínimo (parcial)')
  assert.equal(partial.tone, 'warning')
  assert.match(partial.description, /Desconhecido/)
  assert.equal(
    compatLevelDisplay({ level: 'nao-roda', indeterminate: true }).label,
    'Não confirmado'
  )
  const estimate = compatLevelDisplay({ level: 'ultra' }, 'generic')
  assert.equal(estimate.label, 'Ultra (estimativa)')
  assert.equal(estimate.tone, 'warning')
  assert.equal(compatLevelDisplay({}).tone, 'neutral')
  assert.equal(COMPAT_CONFIDENCE_INFO.alta.label, 'Confiança alta')

  assert.equal(componentStatus({ meetsMin: false }).tone, 'danger')
  assert.equal(componentStatus({ meetsMin: true, meetsRecommended: false }).tone, 'warning')
  assert.equal(
    componentStatus({ meetsMin: null, meetsRecommended: null, unknown: true }).tone,
    'neutral'
  )
  assert.equal(
    componentStatus({ meetsMin: true, meetsRecommended: true, unknown: false }).tone,
    'success'
  )

  assert.equal(COMPAT_BOTTLENECK_LABELS.vram, 'VRAM')
  assert.equal(
    bottleneckInfo({ indeterminate: true }).title,
    'Não foi possível identificar o gargalo'
  )
  assert.equal(bottleneckInfo({ bottleneck: null }).title, 'Nenhum gargalo identificado')
  assert.equal(
    bottleneckInfo({ level: 'nao-roda', bottleneck: 'cpu' }).title,
    'Gargalo provável: CPU'
  )
  assert.match(
    bottleneckInfo({ level: 'nao-roda', bottleneck: 'cpu' }).description,
    /abaixo do mínimo/
  )
  assert.match(
    bottleneckInfo({ level: 'minimo', bottleneck: 'gpu' }).description,
    /preset recomendado/
  )
  assert.match(
    bottleneckInfo({ level: 'recomendado', bottleneck: 'ram' }).description,
    /menor folga/
  )
  assert.equal(CAN_RUN_SOURCE_LABELS.none, 'Jogo não encontrado na base local do Hub.')
  assert.match(AVISO_REQUISITOS, /Não substituem/)
})

test('cards renderizam ícone/capa/fallback com medidas e acessibilidade corretas', async () => {
  const { screen, container, doc } = await createScreen()
  const cards = container.querySelectorAll('.kolnd-library__card')
  assert.equal(cards.length, 4)

  const header = container.querySelector('.kolnd-library__header')
  const headerCanRun = header.querySelector('[data-library-action="can-run-header"]')
  assert.ok(headerCanRun)
  assert.equal(
    headerCanRun.getAttribute('aria-label'),
    'I CAN RUN? — testar compatibilidade de um jogo'
  )
  assert.equal(headerCanRun.querySelector('.kolnd-btn-label').textContent, 'I CAN RUN?')
  assert.equal(headerCanRun.querySelector('svg').getAttribute('aria-hidden'), 'true')

  const dying = findCard(container, 'dying')
  assert.ok(dying)
  assert.ok(dying.querySelector('.kolnd-library__media--icon'))
  const iconImg = dying.querySelector('.kolnd-library__icon')
  assert.equal(iconImg.src, ICON_URL)
  assert.equal(iconImg.alt, 'Ícone de Dying Light')
  assert.equal(dying.querySelector('.kolnd-library__game-title').textContent, 'Dying Light')
  assert.match(dying.querySelector('.kolnd-library__stats').textContent, /1 h 30 min no total/)
  assert.equal(dying.querySelector('.kolnd-library__badge--steam').textContent, 'Steam')
  assert.equal(dying.querySelectorAll('.kolnd-library__tag').length, 2)

  const favorite = dying.querySelector('[data-library-action="favorite"]')
  assert.equal(favorite.getAttribute('aria-pressed'), 'false')
  assert.equal(favorite.getAttribute('aria-label'), 'Adicionar Dying Light aos favoritos')
  assert.equal(
    dying.querySelector('[data-library-action="edit"]').getAttribute('aria-label'),
    'Editar Dying Light'
  )
  assert.equal(
    dying.querySelector('[data-library-action="remove"]').getAttribute('aria-label'),
    'Remover Dying Light da biblioteca'
  )
  const launch = dying.querySelector('[data-library-action="launch"]')
  assert.equal(launch.querySelector('.kolnd-btn-label').textContent, 'Iniciar')
  const canRun = dying.querySelector('[data-library-action="can-run"]')
  assert.equal(canRun.querySelector('.kolnd-btn-label').textContent, 'I CAN RUN?')
  assert.equal(canRun.getAttribute('aria-label'), 'I CAN RUN? para Dying Light')

  const cs2 = findCard(container, 'cs2')
  assert.equal(cs2.querySelector('.kolnd-library__badge--running').textContent, 'Em execução')
  assert.equal(
    cs2.querySelector('[data-library-action="favorite"]').getAttribute('aria-pressed'),
    'true'
  )
  assert.equal(
    cs2.querySelector('[data-library-action="launch"]').querySelector('.kolnd-btn-label')
      .textContent,
    'Encerrar'
  )

  const cover = findCard(container, 'cover')
  assert.ok(cover.querySelector('.kolnd-library__media--cover'))
  assert.equal(cover.querySelector('.kolnd-library__cover').src, COVER_URL)
  assert.equal(cover.querySelector('.kolnd-library__cover').alt, 'Capa de Com Capa')

  const noicon = findCard(container, 'noicon')
  assert.ok(noicon.querySelector('.kolnd-library__media--fallback'))
  assert.equal(noicon.querySelector('.kolnd-library__initials').textContent, 'SÍ')
  assert.equal(noicon.querySelector('.kolnd-library__initials').getAttribute('aria-hidden'), 'true')

  // Falha ao carregar a imagem cai para as iniciais (nunca imagem quebrada).
  iconImg.dispatch('error')
  assert.ok(dying.querySelector('.kolnd-library__media--fallback'))
  assert.equal(dying.querySelector('.kolnd-library__initials').textContent, 'DL')
  // Falha da capa usa o ícone do jogo.
  cover.querySelector('.kolnd-library__cover').dispatch('error')
  assert.ok(cover.querySelector('.kolnd-library__media--icon'))

  screen.destroy()
  assert.equal(container.querySelector('.kolnd-library'), null)
})

test('favoritar atualiza o card e mostra toast de erro quando o IPC falha', async () => {
  let failUpdate = false
  const { screen, container, calls, doc } = await createScreen({
    overrides: {
      games_update: (args) => {
        if (failUpdate) {
          return { success: false, error: { message: 'Falha ao salvar favorito.' } }
        }
        return {
          success: true,
          data: { ...fixtureGames().find((game) => game.id === args.id), ...args.patch }
        }
      }
    }
  })
  const dying = findCard(container, 'dying')
  dying.querySelector('[data-library-action="favorite"]').click()
  await flushPromises()
  const updateCall = calls.find((call) => call.command === 'games_update')
  assert.deepEqual(updateCall.args, { id: 'dying', patch: { favorite: true } })
  const updated = findCard(container, 'dying')
  assert.equal(
    updated.querySelector('[data-library-action="favorite"]').getAttribute('aria-pressed'),
    'true'
  )

  failUpdate = true
  const firstCard = findCard(container, 'dying')
  firstCard.querySelector('[data-library-action="favorite"]').click()
  await flushPromises()
  assert.ok(doc.querySelector('.kolnd-toast--error'))
  assert.match(doc.querySelector('.kolnd-toast__message').textContent, /Falha ao salvar favorito/)
  screen.destroy()
})

test('I CAN RUN? pelo card abre modal, mostra veredito/hardware e fecha com Esc devolvendo o foco', async () => {
  const { screen, container, doc, calls } = await createScreen()
  const card = findCard(container, 'dying')
  const trigger = card.querySelector('[data-library-action="can-run"]')
  trigger.focus()
  trigger.click()
  await flushPromises()

  const modal = doc.querySelector('.kolnd-modal')
  assert.ok(modal)
  const dialog = modal.querySelector('[role="dialog"]')
  assert.equal(dialog.getAttribute('aria-modal'), 'true')
  assert.match(dialog.querySelector('.kolnd-modal__title').textContent, /I CAN RUN\? — Dying Light/)
  assert.equal(calls.filter((call) => call.command === 'games_can_run').length, 1)
  assert.deepEqual(calls.find((call) => call.command === 'games_can_run').args, {
    id: 'dying',
    requirements: null
  })

  const input = modal.querySelector('.kolnd-library__input')
  assert.equal(input.value, 'Dying Light')
  assert.equal(
    input.getAttribute('aria-describedby'),
    modal.querySelector('.kolnd-library__hint').id
  )
  assert.equal(doc.activeElement, input, 'foco inicial no campo de jogo (data-autofocus)')
  assert.equal(
    modal.querySelectorAll('.kolnd-library__canrun-result-mount')[0].getAttribute('aria-busy'),
    'false'
  )

  const body = modal.querySelector('.kolnd-modal__body')
  const verdict = body.querySelector('.kolnd-library__verdict')
  assert.equal(verdict.textContent, 'Mínimo')
  assert.match(verdict.className, /kolnd-library__verdict--warning/)
  const pills = body.querySelectorAll('.kolnd-library__pill')
  assert.ok(pills.some((pill) => pill.textContent === 'Preset: 720p baixo'))
  assert.ok(pills.some((pill) => pill.textContent === 'Confiança média'))
  assert.ok(body.querySelector('.kolnd-library__summary').textContent.includes('mínimo'))
  assert.ok(
    body
      .querySelectorAll('.kolnd-library__hint')
      .some((hint) => /catálogo local/.test(hint.textContent))
  )
  const hwItems = body.querySelectorAll('.kolnd-library__hw-list li')
  assert.equal(hwItems.length, 3)
  assert.match(hwItems[0].textContent, /Ryzen 7 5700X/)
  assert.equal(body.querySelectorAll('.kolnd-library__checks tbody tr').length, 5)
  const gpuRow = body.querySelectorAll('.kolnd-library__checks tbody tr')[1]
  assert.equal(gpuRow.querySelector('.kolnd-library__component-name').textContent, 'GPU')
  assert.equal(
    gpuRow.querySelector('.kolnd-library__pill--warning').textContent,
    'Abaixo do recomendado'
  )
  assert.match(
    body.querySelector('.kolnd-library__bottleneck-title').textContent,
    /Gargalo provável: GPU/
  )
  assert.ok(body.textContent.includes(AVISO_REQUISITOS))
  assert.ok(body.textContent.includes('Requisitos aproximados da base local do Hub.'))

  // Sugestões da biblioteca e datalist preenchido com catálogo local.
  const suggestions = modal.querySelectorAll('[data-library-action="can-run-suggestion"]')
  assert.ok(suggestions.length >= 1)
  const datalistOptions = modal.querySelectorAll('datalist option')
  assert.ok(datalistOptions.some((option) => option.value === 'Cyberpunk 2077'))

  doc.dispatchEvent('keydown', { key: 'Escape' })
  assert.equal(doc.querySelector('.kolnd-modal'), null)
  assert.equal(doc.activeElement, trigger, 'foco devolvido ao botão que abriu o modal')
  screen.destroy()
})

test('I CAN RUN? pelo cabeçalho busca na base local (nome, sugestão, único, vazio e sem dados)', async () => {
  const { screen, container, doc, calls } = await createScreen()
  const headerButton = container.querySelector('[data-library-action="can-run-header"]')
  headerButton.focus()
  headerButton.click()
  await flushPromises()

  let modal = doc.querySelector('.kolnd-modal')
  assert.ok(modal)
  assert.equal(modal.querySelector('.kolnd-modal__title').textContent, 'I CAN RUN?')
  const input = modal.querySelector('.kolnd-library__input')
  assert.equal(doc.activeElement, input)
  assert.equal(input.value, '')
  assert.equal(modal.querySelectorAll('[data-library-action="can-run-suggestion"]').length, 4)
  assert.equal(calls.filter((call) => call.command === 'games_can_run').length, 0)

  // Campo vazio: erro inline acessível e foco no campo.
  const focusBefore = input.focusCount
  modal.querySelector('[data-library-action="can-run-analyze"]').click()
  await flushPromises()
  const emptyError = modal.querySelector('.kolnd-library__canrun-error')
  assert.equal(emptyError.getAttribute('role'), 'alert')
  assert.match(emptyError.textContent, /Digite o nome/)
  assert.ok(input.focusCount > focusBefore)

  // Enter analisa o nome digitado (busca no catálogo local).
  input.value = 'Cyberpunk 2077'
  input.dispatch('input')
  const enter = input.dispatch('keydown', { key: 'Enter' })
  assert.equal(enter.defaultPrevented, true)
  await flushPromises()
  const nameCall = calls.filter((call) => call.command === 'games_can_run').at(-1)
  assert.deepEqual(nameCall.args, { name: 'Cyberpunk 2077', requirements: null })
  assert.equal(modal.querySelector('.kolnd-library__verdict').textContent, 'Ultra')
  assert.match(modal.querySelector('.kolnd-library__verdict').className, /--accent/)
  assert.ok(
    modal
      .querySelectorAll('.kolnd-library__pill')
      .some((pill) => pill.textContent === 'Preset: 1440p/4K alto')
  )
  assert.ok(modal.querySelector('.kolnd-library__bottleneck-title').textContent.includes('CPU'))

  // Nome sem dados na base local: veredito neutro, sem inventar tabela.
  input.value = 'Jogo Que Nao Existe'
  input.dispatch('input')
  modal.querySelector('[data-library-action="can-run-analyze"]').click()
  await flushPromises()
  assert.equal(
    modal.querySelector('.kolnd-library__verdict').textContent,
    'Dados insuficientes para avaliar'
  )
  assert.ok(
    modal
      .querySelectorAll('.kolnd-library__hint')
      .some((hint) => /não encontrado/.test(hint.textContent))
  )
  assert.equal(modal.querySelectorAll('.kolnd-library__checks').length, 0)

  // Nome parcial que casa com um único jogo da biblioteca usa o id.
  input.value = 'Dying'
  input.dispatch('input')
  modal.querySelector('[data-library-action="can-run-analyze"]').click()
  await flushPromises()
  const idCall = calls.filter((call) => call.command === 'games_can_run').at(-1)
  assert.deepEqual(idCall.args, { id: 'dying', requirements: null })

  // Clicar numa sugestão preenche o campo e analisa pelo id.
  input.value = ''
  input.dispatch('input')
  const suggestion = modal
    .querySelectorAll('[data-library-action="can-run-suggestion"]')
    .find((button) => button.dataset.gameId === 'cs2')
  assert.ok(suggestion)
  suggestion.click()
  await flushPromises()
  assert.equal(input.value, 'Counter-Strike 2')
  assert.deepEqual(calls.filter((call) => call.command === 'games_can_run').at(-1).args, {
    id: 'cs2',
    requirements: null
  })

  // Nome exato da biblioteca também usa id.
  input.value = 'Sem Ícone'
  input.dispatch('input')
  modal.querySelector('[data-library-action="can-run-analyze"]').click()
  await flushPromises()
  assert.deepEqual(calls.filter((call) => call.command === 'games_can_run').at(-1).args, {
    id: 'noicon',
    requirements: null
  })

  modal = doc.querySelector('.kolnd-modal')
  modal.querySelector('.kolnd-modal__footer button').click()
  assert.equal(doc.querySelector('.kolnd-modal'), null)
  screen.destroy()
})

test('I CAN RUN? mostra erro inline e Tentar novamente recupera', async () => {
  let attempts = 0
  const { screen, container, doc } = await createScreen({
    overrides: {
      games_can_run: () => {
        attempts += 1
        if (attempts === 1) {
          return { success: false, error: { message: 'Falha ao ler o hardware.' } }
        }
        return { success: true, data: catalogResult() }
      }
    }
  })
  const trigger = findCard(container, 'dying').querySelector('[data-library-action="can-run"]')
  trigger.click()
  await flushPromises()
  const modal = doc.querySelector('.kolnd-modal')
  const error = modal.querySelector('.kolnd-library__canrun-error')
  assert.ok(error)
  assert.equal(error.getAttribute('role'), 'alert')
  assert.match(error.textContent, /Falha ao ler o hardware/)
  const retry = modal.querySelector('[data-library-action="can-run-retry"]')
  assert.ok(retry)
  retry.click()
  await flushPromises()
  assert.equal(modal.querySelector('.kolnd-library__canrun-error'), null)
  assert.equal(modal.querySelector('.kolnd-library__verdict').textContent, 'Mínimo')
  assert.equal(attempts, 2)
  screen.destroy()
})

test('I CAN RUN? com requisitos personalizados (sem compatibility) usa tabelas legadas', async () => {
  const legacy = catalogResult({
    verdict: 'unsupported',
    source: 'custom',
    summary: 'Seu PC não atende aos requisitos mínimos deste jogo.',
    compatibility: undefined,
    requirements: { minimum: { ramMb: 65536 }, notes: 'Requisitos do usuário' },
    minimumChecks: [
      {
        field: 'ramMb',
        label: 'Memória RAM',
        required: '65536 MB',
        detected: '24498 MB',
        status: 'fail'
      }
    ],
    recommendedChecks: []
  })
  const { screen, container, doc } = await createScreen({
    overrides: {
      games_can_run: () => ({ success: true, data: legacy })
    }
  })
  findCard(container, 'dying').querySelector('[data-library-action="can-run"]').click()
  await flushPromises()
  const modal = doc.querySelector('.kolnd-modal')
  assert.equal(
    modal.querySelector('.kolnd-library__verdict').textContent,
    'Não atende aos requisitos mínimos'
  )
  assert.match(modal.querySelector('.kolnd-library__verdict').className, /--danger/)
  assert.ok(
    modal
      .querySelectorAll('.kolnd-library__hint')
      .some((hint) => /manualmente/.test(hint.textContent))
  )
  const rows = modal.querySelectorAll('.kolnd-library__checks tbody tr')
  assert.equal(rows.length, 1)
  assert.equal(rows[0].dataset.status, 'fail')
  assert.equal(rows[0].textContent.includes('Não atende'), true)
  assert.ok(modal.textContent.includes('Requisitos do usuário'))
  // Sem compatibility não há caixa de gargalo.
  assert.equal(modal.querySelector('.kolnd-library__bottleneck'), null)
  screen.destroy()
})

test('atalho de catálogo indisponível não impede o modal e descarta resposta antiga ao fechar', async () => {
  const pending = deferred()
  let first = true
  const { screen, container, doc } = await createScreen({
    overrides: {
      games_can_run_catalog: () => ({ success: false, error: { message: 'sem catálogo' } }),
      games_can_run: () => {
        if (first) {
          first = false
          return pending.promise
        }
        return { success: true, data: catalogResult() }
      }
    }
  })
  const trigger = findCard(container, 'dying').querySelector('[data-library-action="can-run"]')
  trigger.click()
  await flushPromises()
  let modal = doc.querySelector('.kolnd-modal')
  assert.ok(modal.querySelector('.kolnd-library__canrun-loading'))
  assert.equal(
    modal.querySelector('.kolnd-library__canrun-result-mount').getAttribute('aria-busy'),
    'true'
  )
  doc.dispatchEvent('keydown', { key: 'Escape' })
  assert.equal(doc.querySelector('.kolnd-modal'), null)
  pending.resolve({ success: true, data: catalogResult() })
  await flushPromises()
  assert.equal(doc.querySelector('.kolnd-library__canrun-result'), null)

  // Reabrir depois do catálogo falhar ainda funciona (datalist com biblioteca).
  findCard(container, 'dying').querySelector('[data-library-action="can-run"]').click()
  await flushPromises()
  modal = doc.querySelector('.kolnd-modal')
  assert.ok(modal.querySelector('.kolnd-library__verdict'))
  assert.ok(
    modal.querySelectorAll('datalist option').some((option) => option.value === 'Dying Light')
  )
  screen.destroy()
})

test('iniciar/encerrar, remover e importar acionam o IPC e atualizam a grade', async () => {
  const { screen, container, calls } = await createScreen()
  // Iniciar jogo
  const dying = findCard(container, 'dying')
  dying.querySelector('[data-library-action="launch"]').click()
  await flushPromises()
  assert.ok(calls.some((call) => call.command === 'games_launch' && call.args.id === 'dying'))
  const runningCard = findCard(container, 'dying')
  assert.equal(
    runningCard.querySelector('[data-library-action="launch"]').querySelector('.kolnd-btn-label')
      .textContent,
    'Encerrar'
  )
  // Encerrar jogo
  runningCard.querySelector('[data-library-action="launch"]').click()
  await flushPromises()
  assert.ok(calls.some((call) => call.command === 'games_stop' && call.args.id === 'dying'))
  assert.equal(
    findCard(container, 'dying')
      .querySelector('[data-library-action="launch"]')
      .querySelector('.kolnd-btn-label').textContent,
    'Iniciar'
  )

  // Remover com confirmação destrutiva
  findCard(container, 'dying').querySelector('[data-library-action="remove"]').click()
  await flushPromises()
  let modal = container.ownerDocument.querySelector('.kolnd-modal')
  assert.ok(modal)
  const removeAction = modal.querySelectorAll('.kolnd-modal__footer button').find((button) => {
    const label = button.querySelector('.kolnd-btn-label')
    return label?.textContent === 'Remover'
  })
  removeAction.click()
  await flushPromises()
  assert.ok(calls.some((call) => call.command === 'games_remove' && call.args.id === 'dying'))
  assert.equal(findCard(container, 'dying'), null)

  // Importar jogos instalados
  const importButton = findButtonByText(container, 'Buscar jogos instalados')
  importButton.click()
  await flushPromises()
  assert.ok(
    calls.some((call) => call.command === 'games_import_source' && call.args.source === 'all')
  )
  assert.ok(container.ownerDocument.querySelector('.kolnd-toast--success'))
  screen.destroy()
})

test('editar jogo pelo ícone abre modal e salva alterações de formulário', async () => {
  const { screen, container, calls, doc } = await createScreen()
  findCard(container, 'dying').querySelector('[data-library-action="edit"]').click()
  await flushPromises()
  const modal = doc.querySelector('.kolnd-modal')
  assert.ok(modal)
  assert.equal(modal.querySelector('.kolnd-modal__title').textContent, 'Editar jogo')
  const nameInput = modal
    .querySelectorAll('.kolnd-library__input')
    .find((input) => input.id.includes('name'))
  const exeInput = modal
    .querySelectorAll('.kolnd-library__input')
    .find((input) => input.id.includes('exe'))
  const collectionInput = modal
    .querySelectorAll('.kolnd-library__input')
    .find((input) => input.id.includes('collections'))
  assert.equal(nameInput.value, 'Dying Light')
  nameInput.value = 'Dying Light Enhanced'
  exeInput.value = 'C:\\Games\\DL\\dl.exe'
  collectionInput.value = 'Ação, Terror'
  const save = modal.querySelectorAll('.kolnd-modal__footer button').find((button) => {
    const label = button.querySelector('.kolnd-btn-label')
    return label?.textContent === 'Salvar'
  })
  save.click()
  await flushPromises()
  const update = calls.find((call) => call.command === 'games_update')
  assert.equal(update.args.id, 'dying')
  assert.equal(update.args.patch.name, 'Dying Light Enhanced')
  assert.deepEqual(update.args.patch.collections, ['Ação', 'Terror'])
  assert.equal(doc.querySelector('.kolnd-modal'), null)
  screen.destroy()
})

test('adicionar jogo sem ícone e editar jogo com capa atualizam a mídia', async () => {
  const { screen, container, calls, doc } = await createScreen()
  const addButton = findButtonByText(container, 'Adicionar jogo')
  addButton.click()
  await flushPromises()
  let modal = doc.querySelector('.kolnd-modal')
  const nameInput = modal
    .querySelectorAll('.kolnd-library__input')
    .find((input) => input.id.includes('name'))
  const exeInput = modal
    .querySelectorAll('.kolnd-library__input')
    .find((input) => input.id.includes('exe'))
  nameInput.value = 'Novo Jogo'
  exeInput.value = 'C:\\Games\\Novo\\novo.exe'
  const save = modal.querySelectorAll('.kolnd-modal__footer button').find((button) => {
    const label = button.querySelector('.kolnd-btn-label')
    return label?.textContent === 'Salvar'
  })
  save.click()
  await flushPromises()
  assert.ok(calls.some((call) => call.command === 'games_add'))
  const added = findCard(container, 'new-1')
  assert.ok(added)
  assert.ok(added.querySelector('.kolnd-library__media--fallback'))

  // Editar o jogo que já tem capa reconsulta capa/ícone (linhas do updateMedia).
  findCard(container, 'cover').querySelector('[data-library-action="edit"]').click()
  await flushPromises()
  modal = doc.querySelector('.kolnd-modal')
  const saveCover = modal.querySelectorAll('.kolnd-modal__footer button').find((button) => {
    const label = button.querySelector('.kolnd-btn-label')
    return label?.textContent === 'Salvar'
  })
  saveCover.click()
  await flushPromises()
  assert.ok(calls.some((call) => call.command === 'games_get_cover' && call.args.id === 'cover'))
  assert.ok(calls.some((call) => call.command === 'games_get_icon' && call.args.id === 'cover'))
  assert.ok(findCard(container, 'cover').querySelector('.kolnd-library__media--cover'))
  screen.destroy()
})
