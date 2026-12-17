// Testes do titlebar custom (Tauri 2) com fake DOM e fake Tauri — sem DOM real.
import test from 'node:test'
import assert from 'node:assert/strict'

import {
  TITLEBAR_CLASS,
  TITLEBAR_COMMANDS,
  TITLEBAR_LABELS,
  createTitlebar,
  resolveMaximizeLabel,
  resolveMaximizeState,
  resolveTitlebarInvoke
} from './titlebar.mjs'

const SVG_NS = 'http://www.w3.org/2000/svg'

class FakeNode {
  constructor(doc, tag, namespace = null) {
    this.ownerDocument = doc
    this.tag = tag
    this.tagName = String(tag).toUpperCase()
    this.namespace = namespace
    this.children = []
    this.parentNode = null
    this.attributes = {}
    this.dataset = {}
    this.className = ''
    this.textContent = ''
    this.title = ''
    this.type = ''
    this.listeners = new Map()
  }

  setAttribute(name, value) {
    this.attributes[name] = String(value)
  }

  getAttribute(name) {
    return Object.prototype.hasOwnProperty.call(this.attributes, name)
      ? this.attributes[name]
      : null
  }

  hasAttribute(name) {
    return Object.prototype.hasOwnProperty.call(this.attributes, name)
  }

  append(...nodes) {
    for (const node of nodes) {
      if (node.parentNode) node.parentNode.removeChild(node)
      node.parentNode = this
      this.children.push(node)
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

  dispatch(type, event = {}) {
    const list = [...(this.listeners.get(type) ?? [])]
    for (const handler of list) handler(event)
    return event
  }

  queryByClass(className) {
    for (const child of this.children) {
      const classes = typeof child.className === 'string' ? child.className.split(/\s+/) : []
      if (classes.includes(className)) return child
      const found = child.queryByClass(className)
      if (found) return found
    }
    return null
  }
}

function createFakeDocument() {
  const doc = {
    created: [],
    createElement(tag) {
      const node = new FakeNode(doc, tag)
      doc.created.push(node)
      return node
    },
    createElementNS(namespace, tag) {
      const node = new FakeNode(doc, tag, namespace)
      doc.created.push(node)
      return node
    }
  }
  return doc
}

function findButton(root, action) {
  const controls = root.queryByClass('kolnd-titlebar__controls')
  return controls.children.find((child) => child.dataset.windowAction === action) ?? null
}

function flushPromises() {
  return new Promise((resolve) => setImmediate(resolve))
}

function createFakeTauriWin({ calls, toggleResult } = {}) {
  let maximized = false
  const recorded = calls ?? []
  return {
    __TAURI__: {
      core: {
        invoke(command, args) {
          recorded.push([command, args])
          if (command === TITLEBAR_COMMANDS.toggleMaximize) {
            if (typeof toggleResult === 'function') return toggleResult(maximized)
            maximized = !maximized
            return { success: true, data: maximized }
          }
          return { success: true }
        }
      }
    }
  }
}

test('cria titlebar com marca, região drag e controles acessíveis', () => {
  const doc = createFakeDocument()
  const container = doc.createElement('div')
  const titlebar = createTitlebar({ doc, win: {}, container })
  const root = titlebar.getElement()

  assert.equal(root.tag, 'header')
  assert.equal(root.className, TITLEBAR_CLASS)
  assert.equal(root.dataset.kolndTitlebar, '')
  assert.equal(root.getAttribute('aria-label'), 'Barra de título do Kolnd Hub')
  assert.equal(container.children[0], root)
  assert.equal(root.children.length, 2)

  const dragRegion = root.queryByClass('kolnd-titlebar__drag')
  assert.ok(dragRegion)
  assert.equal(dragRegion.dataset.titlebarDragRegion, '')
  const brand = dragRegion.queryByClass('kolnd-titlebar__brand')
  assert.equal(brand.getAttribute('aria-hidden'), 'true')
  const brandIcon = brand.children[0]
  assert.equal(brandIcon.tag, 'svg')
  assert.equal(brandIcon.namespace, SVG_NS)
  assert.equal(brandIcon.getAttribute('aria-hidden'), 'true')
  assert.equal(brandIcon.getAttribute('focusable'), 'false')
  assert.equal(brandIcon.getAttribute('width'), '13')
  assert.equal(brandIcon.children[0].tag, 'path')
  assert.equal(brandIcon.children[0].getAttribute('fill'), 'currentColor')

  const title = dragRegion.queryByClass('kolnd-titlebar__title')
  assert.equal(title.textContent, 'Kolnd Hub')

  const controls = root.queryByClass('kolnd-titlebar__controls')
  assert.equal(controls.getAttribute('role'), 'group')
  assert.equal(controls.getAttribute('aria-label'), TITLEBAR_LABELS.controls)
  assert.equal(controls.children.length, 3)

  const minimize = findButton(root, 'minimize')
  const maximize = findButton(root, 'maximize')
  const close = findButton(root, 'close')
  for (const [button, label, action] of [
    [minimize, 'Minimizar', 'minimize'],
    [maximize, 'Maximizar', 'maximize'],
    [close, 'Fechar', 'close']
  ]) {
    assert.equal(button.tag, 'button')
    assert.equal(button.type, 'button')
    assert.equal(button.getAttribute('aria-label'), label)
    assert.equal(button.title, label)
    assert.equal(button.dataset.windowAction, action)
    assert.ok(button.className.includes(`kolnd-titlebar__control--${action}`))
    assert.equal(button.children[0].namespace, SVG_NS)
    assert.equal(button.children[0].getAttribute('aria-hidden'), 'true')
  }
  assert.equal(maximize.dataset.maximized, 'false')
  assert.equal(root.dataset.maximized, 'false')
  assert.equal(maximize.children[0].children[0].tag, 'rect')
  assert.equal(minimize.children[0].children[0].tag, 'path')
  assert.equal(close.children[0].children[0].tag, 'path')
  assert.deepEqual(titlebar.getState(), { maximized: false, destroyed: false })
})

test('appName customizado e estado maximizado inicial usam Restaurar', () => {
  const doc = createFakeDocument()
  const titlebar = createTitlebar({
    doc,
    win: {},
    appName: '  Kolnd Hub Dev  ',
    maximized: true
  })
  const root = titlebar.getElement()
  assert.equal(root.queryByClass('kolnd-titlebar__title').textContent, 'Kolnd Hub Dev')

  const maximize = findButton(root, 'maximize')
  assert.equal(maximize.getAttribute('aria-label'), 'Restaurar')
  assert.equal(maximize.title, 'Restaurar')
  assert.equal(maximize.dataset.maximized, 'true')
  assert.equal(root.dataset.maximized, 'true')
  // Ícone de restaurar: duas janelas sobrepostas (path + rect).
  assert.deepEqual(
    maximize.children[0].children.map((child) => child.tag),
    ['path', 'rect']
  )
  assert.deepEqual(titlebar.getState(), { maximized: true, destroyed: false })

  const fallback = createTitlebar({ doc, win: {}, appName: '   ' })
  assert.equal(fallback.getElement().queryByClass('kolnd-titlebar__title').textContent, 'Kolnd Hub')
})

test('resolveMaximizeLabel alterna Maximizar e Restaurar', () => {
  assert.equal(resolveMaximizeLabel(false), 'Maximizar')
  assert.equal(resolveMaximizeLabel(true), 'Restaurar')
  assert.equal(resolveMaximizeLabel(undefined), 'Maximizar')
})

test('resolveMaximizeState interpreta booleano e IpcResponse', () => {
  assert.equal(resolveMaximizeState(true, false), true)
  assert.equal(resolveMaximizeState(false, true), false)
  assert.equal(resolveMaximizeState({ success: true, data: true }, false), true)
  assert.equal(resolveMaximizeState({ success: true, data: false }, true), false)
  assert.equal(resolveMaximizeState({ success: false, data: true }, false), false)
  assert.equal(resolveMaximizeState({ success: false, data: true }, true), true)
  assert.equal(resolveMaximizeState({ success: true, data: 'sim' }, true), true)
  assert.equal(resolveMaximizeState({ success: true, data: 'sim' }, false), false)
  assert.equal(resolveMaximizeState(null, true), true)
  assert.equal(resolveMaximizeState(undefined, false), false)
  assert.equal(resolveMaximizeState(42, true), true)
})

test('resolveTitlebarInvoke prefere __TAURI__.core.invoke e cai em __TAURI_INTERNALS__', async () => {
  const calls = []
  const globalInvoke = resolveTitlebarInvoke({
    __TAURI__: {
      core: {
        invoke: (command, args) => {
          calls.push(['global', command, args])
          return 'ok'
        }
      }
    },
    __TAURI_INTERNALS__: {
      invoke: (command, args) => {
        calls.push(['internals', command, args])
        return 'interno'
      }
    }
  })
  assert.equal(typeof globalInvoke, 'function')
  assert.equal(await globalInvoke('cmd', { a: 1 }), 'ok')
  assert.deepEqual(calls, [['global', 'cmd', { a: 1 }]])

  const internalInvoke = resolveTitlebarInvoke({
    __TAURI__: { core: {} },
    __TAURI_INTERNALS__: {
      invoke: (command, args) => {
        calls.push(['internals', command, args])
        return 'interno'
      }
    }
  })
  assert.equal(await internalInvoke('cmd2'), 'interno')
  assert.deepEqual(calls[1], ['internals', 'cmd2', undefined])

  assert.equal(resolveTitlebarInvoke({}), null)
  assert.equal(resolveTitlebarInvoke({ __TAURI__: null }), null)
  assert.equal(resolveTitlebarInvoke(null), null)
  assert.equal(resolveTitlebarInvoke(undefined), null)
})

test('cliques chamam comandos de minimizar, maximizar/restaurar e fechar', async () => {
  const doc = createFakeDocument()
  const calls = []
  const win = createFakeTauriWin({ calls })
  const titlebar = createTitlebar({ doc, win })
  const root = titlebar.getElement()
  const minimize = findButton(root, 'minimize')
  const maximize = findButton(root, 'maximize')
  const close = findButton(root, 'close')

  minimize.dispatch('click')
  close.dispatch('click')
  maximize.dispatch('click')
  await flushPromises()
  assert.deepEqual(
    calls.map(([command]) => command),
    ['window_minimize', 'window_close', 'window_toggle_maximize']
  )
  assert.ok(calls.every(([, args]) => args === undefined))
  assert.equal(titlebar.getState().maximized, true)
  assert.equal(maximize.getAttribute('aria-label'), 'Restaurar')
  assert.equal(maximize.title, 'Restaurar')
  assert.equal(maximize.dataset.maximized, 'true')
  assert.equal(root.dataset.maximized, 'true')
  assert.deepEqual(
    maximize.children[0].children.map((child) => child.tag),
    ['path', 'rect']
  )

  maximize.dispatch('click')
  await flushPromises()
  assert.equal(titlebar.getState().maximized, false)
  assert.equal(maximize.getAttribute('aria-label'), 'Maximizar')
  assert.equal(maximize.children[0].children[0].tag, 'rect')
})

test('resposta de toggle sem sucesso mantém o estado atual', async () => {
  const doc = createFakeDocument()
  const calls = []
  const win = createFakeTauriWin({ calls, toggleResult: () => ({ success: false }) })
  const titlebar = createTitlebar({ doc, win })
  const maximize = findButton(titlebar.getElement(), 'maximize')
  maximize.dispatch('click')
  await flushPromises()
  assert.equal(calls.length, 1)
  assert.equal(calls[0][0], 'window_toggle_maximize')
  assert.equal(titlebar.getState().maximized, false)
})

test('options.invoke tem prioridade sobre a resolução do window', async () => {
  const doc = createFakeDocument()
  const calls = []
  const titlebar = createTitlebar({
    doc,
    win: createFakeTauriWin({ calls }),
    invoke: (command) => {
      calls.push(['override', command])
      return true
    }
  })
  findButton(titlebar.getElement(), 'maximize').dispatch('click')
  await flushPromises()
  assert.deepEqual(calls, [['override', 'window_toggle_maximize']])
  assert.equal(titlebar.getState().maximized, true)
})

test('mousedown na região drag: esquerdo arrasta, direito ignora e duplo clique maximiza', async () => {
  const doc = createFakeDocument()
  const calls = []
  const win = createFakeTauriWin({ calls })
  const titlebar = createTitlebar({ doc, win })
  const dragRegion = titlebar.getElement().queryByClass('kolnd-titlebar__drag')

  let prevented = 0
  dragRegion.dispatch('mousedown', {
    button: 0,
    detail: 1,
    preventDefault: () => {
      prevented += 1
    }
  })
  await flushPromises()
  assert.equal(prevented, 1)
  assert.deepEqual(
    calls.map(([command]) => command),
    ['window_start_dragging']
  )

  dragRegion.dispatch('mousedown', { button: 2, detail: 1 })
  await flushPromises()
  assert.equal(calls.length, 1)

  dragRegion.dispatch('mousedown', {
    button: 0,
    detail: 2,
    preventDefault: () => {
      prevented += 1
    }
  })
  await flushPromises()
  assert.equal(prevented, 2)
  assert.deepEqual(
    calls.map(([command]) => command),
    ['window_start_dragging', 'window_toggle_maximize']
  )
  assert.equal(titlebar.getState().maximized, true)

  // Evento mínimo sem `button`/`preventDefault`/`detail` também inicia arraste.
  dragRegion.dispatch('mousedown')
  await flushPromises()
  assert.deepEqual(
    calls.map(([command]) => command),
    ['window_start_dragging', 'window_toggle_maximize', 'window_start_dragging']
  )
})

test('sem API Tauri os controles não lançam e não alteram estado', async () => {
  const doc = createFakeDocument()
  const titlebar = createTitlebar({ doc, win: {} })
  const root = titlebar.getElement()

  findButton(root, 'minimize').dispatch('click')
  findButton(root, 'maximize').dispatch('click')
  findButton(root, 'close').dispatch('click')
  root.queryByClass('kolnd-titlebar__drag').dispatch('mousedown', {
    button: 0,
    detail: 1,
    preventDefault: () => {}
  })
  await flushPromises()

  assert.deepEqual(titlebar.getState(), { maximized: false, destroyed: false })
  assert.equal(findButton(root, 'maximize').getAttribute('aria-label'), 'Maximizar')

  // Sem options.win e sem window global (Node) também funciona.
  const semWin = createTitlebar({ doc })
  assert.equal(semWin.getState().maximized, false)
})

test('erros de invoke são capturados e onError é chamado sem derrubar a UI', async () => {
  const doc = createFakeDocument()
  const errors = []
  let mode = 'reject'
  const invoke = () => {
    if (mode === 'throw') throw new Error('síncrono')
    if (mode === 'reject') return Promise.reject(new Error('assíncrono'))
    return null
  }
  const titlebar = createTitlebar({
    doc,
    invoke,
    onError: (error) => {
      errors.push(error.message)
    }
  })
  const root = titlebar.getElement()

  findButton(root, 'minimize').dispatch('click')
  await flushPromises()
  assert.deepEqual(errors, ['assíncrono'])

  mode = 'throw'
  findButton(root, 'close').dispatch('click')
  await flushPromises()
  assert.deepEqual(errors, ['assíncrono', 'síncrono'])

  // onError que lança é ignorado.
  const comCallbackRuim = createTitlebar({
    doc,
    invoke: () => Promise.reject(new Error('falha')),
    onError: () => {
      throw new Error('callback quebrado')
    }
  })
  findButton(comCallbackRuim.getElement(), 'minimize').dispatch('click')
  await flushPromises()
  assert.equal(comCallbackRuim.getState().destroyed, false)

  // Sem onError a rejeição continua capturada (sem unhandled rejection).
  const semCallback = createTitlebar({ doc, invoke: () => Promise.reject(new Error('silenciosa')) })
  findButton(semCallback.getElement(), 'minimize').dispatch('click')
  await flushPromises()
  assert.equal(semCallback.getState().destroyed, false)
})

test('destroy remove listeners e elemento; idempotente; estado pós-destroy é inerte', async () => {
  const doc = createFakeDocument()
  const container = doc.createElement('div')
  const calls = []
  const win = createFakeTauriWin({ calls })
  const titlebar = createTitlebar({ doc, win, container })
  const root = titlebar.getElement()
  const minimize = findButton(root, 'minimize')
  const maximize = findButton(root, 'maximize')
  const dragRegion = root.queryByClass('kolnd-titlebar__drag')

  // Guarda o handler antes do destroy para exercitar a guarda defensiva.
  const minimizeClick = minimize.listeners.get('click')[0]
  const maximizeClick = maximize.listeners.get('click')[0]

  assert.equal(minimize.listenerCount('click'), 1)
  assert.equal(maximize.listenerCount('click'), 1)
  assert.equal(dragRegion.listenerCount('mousedown'), 1)

  titlebar.destroy()
  assert.deepEqual(titlebar.getState(), { maximized: false, destroyed: true })
  assert.equal(container.children.length, 0)
  assert.equal(root.parentNode, null)
  assert.equal(minimize.listenerCount('click'), 0)
  assert.equal(maximize.listenerCount('click'), 0)
  assert.equal(dragRegion.listenerCount('mousedown'), 0)

  titlebar.destroy()
  titlebar.setMaximized(true)
  assert.equal(titlebar.getState().maximized, false)

  minimize.dispatch('click')
  minimizeClick()
  maximizeClick()
  await flushPromises()
  assert.equal(calls.length, 0)

  // Destroy sem container (root sem parentNode) não lança.
  const semContainer = createTitlebar({ doc, win: {} })
  semContainer.destroy()
  assert.equal(semContainer.getState().destroyed, true)
})

test('destroy durante toggle pendente ignora a resposta atrasada', async () => {
  const doc = createFakeDocument()
  let resolveInvoke
  const titlebar = createTitlebar({
    doc,
    invoke: () =>
      new Promise((resolve) => {
        resolveInvoke = resolve
      })
  })
  const maximize = findButton(titlebar.getElement(), 'maximize')
  maximize.dispatch('click')
  titlebar.destroy()
  resolveInvoke({ success: true, data: true })
  await flushPromises()
  assert.deepEqual(titlebar.getState(), { maximized: false, destroyed: true })
})

test('setMaximized público atualiza estado, rótulo e ícone', () => {
  const doc = createFakeDocument()
  const titlebar = createTitlebar({ doc, win: {} })
  const root = titlebar.getElement()
  const maximize = findButton(root, 'maximize')

  titlebar.setMaximized(true)
  assert.equal(titlebar.getState().maximized, true)
  assert.equal(maximize.getAttribute('aria-label'), 'Restaurar')
  assert.equal(root.dataset.maximized, 'true')
  assert.equal(maximize.children[0].children.length, 2)

  titlebar.setMaximized('sim')
  assert.equal(titlebar.getState().maximized, false)
  assert.equal(maximize.getAttribute('aria-label'), 'Maximizar')
  assert.equal(maximize.children[0].children.length, 1)
})

test('createTitlebar exige document', () => {
  assert.throws(() => createTitlebar({ doc: null }), TypeError)
})
