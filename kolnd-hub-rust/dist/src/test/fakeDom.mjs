// Fake DOM mínimo e reutilizável para os testes de fluxo das telas.
//
// Sem jsdom e sem dependências: cobre apenas as APIs de DOM usadas pelos
// componentes base e pelas telas (createElement/append/querySelector,
// classList/dataset, eventos com bubbling simples, foco, timers fake e um
// barramento fake para `window.__TAURI__.event.listen`).
//
// Uso nos testes:
//   const doc = createFakeDocument()
//   const win = createFakeWindow(doc)
//   const bus = createFakeEventBus()
//   attachFakeTauri(win, { invoke, bus })

export function classNamesOf(node) {
  return String(node?.className ?? '')
    .split(/\s+/)
    .filter(Boolean)
}

export class FakeText {
  constructor(doc, text) {
    this.ownerDocument = doc
    this.nodeType = 3
    this.tag = '#text'
    this.tagName = '#TEXT'
    this.textContent = String(text ?? '')
    this.parentNode = null
    this.children = []
  }

  remove() {
    if (this.parentNode) this.parentNode.removeChild(this)
  }
}

export class FakeNode {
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
    this._value = ''
    this._selectValue = null
    this._tabIndex = 0
    this.style = {}
    this.title = ''
    this.type = ''
    this.id = ''
    this.name = ''
    this.placeholder = ''
    this.autocomplete = ''
    this.htmlFor = ''
    this.checked = false
    this.selected = false
    this.disabled = false
    this.hidden = false
    this.scope = ''
    this.src = ''
    this.alt = ''
    this.maxLength = 0
    this.min = ''
    this.max = ''
    this.step = ''
    this.focusCount = 0
    this.listeners = new Map()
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
          return target[prop]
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

  get classList() {
    const node = this
    const write = (list) => {
      node.className = list.join(' ')
    }
    return {
      contains(name) {
        return classNamesOf(node).includes(name)
      },
      add(...names) {
        const list = classNamesOf(node)
        for (const name of names) if (!list.includes(name)) list.push(name)
        write(list)
      },
      remove(...names) {
        write(classNamesOf(node).filter((item) => !names.includes(item)))
      },
      toggle(name, force) {
        const has = classNamesOf(node).includes(name)
        const next = force === undefined ? !has : Boolean(force)
        if (next && !has) write([...classNamesOf(node), name])
        else if (!next && has) write(classNamesOf(node).filter((item) => item !== name))
        return next
      }
    }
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

  get childNodes() {
    return this.children
  }

  get childElementCount() {
    return this.children.filter((child) => child.nodeType === 1).length
  }

  get firstChild() {
    return this.children[0] ?? null
  }

  get isConnected() {
    let current = this
    while (current) {
      if (current === this.ownerDocument?.documentElement) return true
      current = current.parentNode
    }
    return false
  }

  get value() {
    if (this.tagName === 'SELECT') {
      if (this._selectValue !== null) return this._selectValue
      const options = this.children.filter((child) => child.tagName === 'OPTION')
      const selected = options.find((option) => option.selected) ?? options[0]
      return selected ? selected.value : ''
    }
    return this._value
  }

  set value(value) {
    const text = value === null || value === undefined ? '' : String(value)
    if (this.tagName === 'SELECT') {
      this._selectValue = text
      for (const child of this.children) {
        if (child.tagName === 'OPTION') child.selected = child.value === text
      }
      return
    }
    this._value = text
  }

  get tabIndex() {
    return this._tabIndex
  }

  set tabIndex(value) {
    const number = Number(value)
    this._tabIndex = Number.isFinite(number) ? number : 0
    this.attributes.tabindex = String(this._tabIndex)
  }

  setAttribute(name, value) {
    this.attributes[name] = String(value)
    if (name === 'id') this.id = String(value)
    if (name === 'class') this._className = String(value)
    if (name === 'hidden') this.hidden = true
    if (name === 'disabled') this.disabled = true
    if (name === 'tabindex') {
      const number = Number(value)
      this._tabIndex = Number.isFinite(number) ? number : 0
    }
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
    if (name === 'hidden') this.hidden = false
    if (name === 'disabled') this.disabled = false
  }

  appendChild(node) {
    if (!node) return node
    if (node.parentNode) node.parentNode.removeChild(node)
    node.parentNode = this
    this.children.push(node)
    if (this.tagName === 'SELECT' && node.tagName === 'OPTION' && node.selected) {
      this._selectValue = node.value
    }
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
    if (!event.propagationStopped && this.ownerDocument?.dispatchEvent) {
      event.currentTarget = this.ownerDocument
      const docList = [...(this.ownerDocument.listeners.get(type) ?? [])]
      for (const handler of docList) handler(event)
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
    if (this.ownerDocument) this.ownerDocument.activeElement = this
  }

  blur() {
    if (this.ownerDocument && this.ownerDocument.activeElement === this) {
      this.ownerDocument.activeElement = this.ownerDocument.body
    }
  }

  scrollIntoView() {}

  getBoundingClientRect() {
    return { left: 0, top: 0, width: 200, height: 40, right: 200, bottom: 40 }
  }
}

export function createFakeDocument() {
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
      return new FakeText(doc, text)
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
    listenerCount(type) {
      return (doc.listeners.get(type) ?? []).length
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
  doc.body.parentNode = doc.documentElement
  doc.activeElement = doc.body
  return doc
}

export function createFakeWindow(doc, options = {}) {
  const timeouts = []
  let nextTimer = 0
  const win = {
    innerWidth: 1000,
    innerHeight: 800,
    performance: {
      now: typeof options.now === 'function' ? options.now : () => Date.now()
    },
    listeners: new Map(),
    timeouts,
    addEventListener(type, handler) {
      if (!win.listeners.has(type)) win.listeners.set(type, [])
      win.listeners.get(type).push(handler)
    },
    removeEventListener(type, handler) {
      const list = win.listeners.get(type)
      if (!list) return
      const index = list.indexOf(handler)
      if (index >= 0) list.splice(index, 1)
    },
    setTimeout(callback, delay) {
      if (options.realTimers) return globalThis.setTimeout(callback, delay)
      nextTimer += 1
      timeouts.push({ id: nextTimer, callback, delay, cleared: false })
      return nextTimer
    },
    clearTimeout(id) {
      if (options.realTimers) return globalThis.clearTimeout(id)
      const entry = timeouts.find((item) => item.id === id)
      if (entry) entry.cleared = true
    }
  }
  if (typeof options.requestAnimationFrame === 'function') {
    win.requestAnimationFrame = options.requestAnimationFrame
  }
  win.document = doc
  doc.defaultView = win
  return win
}

export function createFakeEventBus() {
  const listeners = new Map()
  const listenCalls = []
  return {
    listeners,
    listenCalls,
    listen(name, handler) {
      listenCalls.push(name)
      if (!listeners.has(name)) listeners.set(name, new Set())
      listeners.get(name).add(handler)
      return Promise.resolve(() => {
        listeners.get(name)?.delete(handler)
      })
    },
    emit(name, payload) {
      for (const handler of [...(listeners.get(name) ?? [])]) {
        handler({ event: name, id: 1, payload })
      }
    },
    count(name) {
      return listeners.get(name)?.size ?? 0
    }
  }
}

export function attachFakeTauri(win, { invoke, bus, mode = 'global' } = {}) {
  const eventApi = bus
    ? {
        listen: (name, handler) => bus.listen(name, handler)
      }
    : undefined
  if (mode === 'internals') {
    win.__TAURI_INTERNALS__ = {
      invoke: (command, args) => invoke(command, args)
    }
    return win
  }
  win.__TAURI__ = {
    core: {
      invoke: (command, args) => invoke(command, args)
    },
    ...(eventApi ? { event: eventApi } : {})
  }
  return win
}

export function flushPromises(times = 8) {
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

export function deferred() {
  let resolve
  let reject
  const promise = new Promise((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

export function textOf(node) {
  return typeof node?.textContent === 'string' ? node.textContent : ''
}

export function findAll(root, predicate) {
  return root.walk((node) => predicate(node))
}

export function findButtonByText(root, text) {
  return (
    root.walk((node) => node.tagName === 'BUTTON').find((node) => textOf(node).trim() === text) ??
    null
  )
}
