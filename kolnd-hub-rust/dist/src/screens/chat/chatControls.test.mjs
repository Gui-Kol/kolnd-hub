// Testes da barra de navegação do Chat (Recarregar/Início) e da limpeza de
// sessão com modal de confirmação (fake DOM + invoke fake, sem DOM real).

import test from 'node:test'
import assert from 'node:assert/strict'

import {
  CHAT_COMMANDS,
  CHAT_HOME_LABEL,
  CHAT_NAV_GROUP_LABEL,
  CHAT_NAV_LABELS,
  CHAT_RELOAD_LABEL,
  CHAT_TABS,
  createChatScreen,
  resolveChatHomeAction,
  resolveChatReloadAction,
  resolveClearSessionCopy
} from './chatScreen.mjs'
import { CHAT_MENU_ITEMS } from './chatScreen.mjs'

function classListOf(node) {
  return typeof node.className === 'string' ? node.className.split(/\s+/).filter(Boolean) : []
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
    this.tabIndex = 0
    this.hidden = false
    this.disabled = false
    this.inert = false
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
    if (trimmed.startsWith('.')) {
      return classListOf(this).includes(trimmed.slice(1))
    }
    if (trimmed.startsWith('#')) {
      return this.id === trimmed.slice(1)
    }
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
      child.walk(predicate, out)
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

  closest(selector) {
    let current = this
    while (current) {
      if (typeof current.matches === 'function' && current.matches(selector)) return current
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

  click() {
    return this.dispatch('click')
  }

  focus() {
    this.focusCount += 1
    this.ownerDocument.activeElement = this
  }

  getBoundingClientRect() {
    if (this.dataset && this.dataset.chatHost) {
      return { left: 0, top: 150, width: 1000, height: 650, right: 1000, bottom: 800 }
    }
    return { left: 0, top: 0, width: 1000, height: 40, right: 1000, bottom: 40 }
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
    navigator: { onLine: true },
    listeners: new Map(),
    addEventListener(type, handler) {
      if (!win.listeners.has(type)) win.listeners.set(type, [])
      win.listeners.get(type).push(handler)
    },
    removeEventListener(type, handler) {
      const list = win.listeners.get(type)
      if (!list) return
      const index = list.indexOf(handler)
      if (index >= 0) list.splice(index, 1)
    }
  }
  win.document = doc
  return win
}

function flushPromises() {
  return new Promise((resolve) => setImmediate(resolve))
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

function createFakeInvoke(overrides = {}) {
  const calls = []
  const invoke = (command, args) => {
    calls.push({ command, args })
    if (typeof overrides[command] === 'function') return overrides[command](args, calls)
    switch (command) {
      case 'chat_unread_get':
        return Promise.resolve({
          success: true,
          data: {
            golive: { count: 0, hasUnread: false },
            whatsapp: { count: 0, hasUnread: false }
          }
        })
      case 'chat_prefs_get':
        return Promise.resolve({ success: true, data: { lastPath: '' } })
      case 'chat_error_state_get':
        return Promise.resolve({
          success: true,
          data: { partition: args?.partition ?? '', state: 'idle', retries: 0, error: null }
        })
      case 'chat_webview_ensure':
        return Promise.resolve({
          success: true,
          data: { partition: args?.partition ?? '', origin: 'https://example.invalid' }
        })
      default:
        return Promise.resolve({ success: true })
    }
  }
  return { invoke, calls }
}

function findButtonByLabel(root, label) {
  return (
    root.querySelectorAll('button').find((button) => {
      const labelNode = button.querySelector('.kolnd-btn-label')
      const text = labelNode ? labelNode.textContent : button.textContent
      return text === label || button.getAttribute('aria-label') === label
    }) ?? null
  )
}

function callsFor(calls, command) {
  return calls.filter((call) => call.command === command)
}

async function createStartedScreen(overrides = {}, options = {}) {
  const doc = createFakeDocument()
  const win = createFakeWindow(doc)
  const container = doc.createElement('div')
  const events = []
  const { invoke, calls } = createFakeInvoke(overrides)
  const chat = createChatScreen({
    doc,
    win,
    container,
    invoke,
    listenEvent: (name, handler) => {
      events.push({ name, handler })
      return () => {}
    },
    initialTab: options.initialTab ?? 'golive'
  })
  await chat.start()
  await flushPromises()
  return { chat, doc, win, container, calls, events }
}

test('helper puros dos novos controles (labels e ação por estado de erro)', () => {
  assert.equal(CHAT_NAV_GROUP_LABEL, 'Navegação do Chat')
  assert.equal(CHAT_RELOAD_LABEL, 'Recarregar')
  assert.equal(CHAT_HOME_LABEL, 'Início')
  assert.deepEqual({ ...CHAT_NAV_LABELS }, { reload: 'Recarregar', home: 'Início' })
  assert.equal(CHAT_COMMANDS.goHome, 'chat_go_home')
  assert.equal(CHAT_COMMANDS.clearSession, 'chat_clear_session')

  assert.equal(resolveChatReloadAction(null), 'reload')
  assert.equal(resolveChatReloadAction({ kind: 'load' }), 'reload')
  assert.equal(resolveChatReloadAction({ kind: 'crash' }), 'restart')
  assert.equal(resolveChatHomeAction(null), 'home')
  assert.equal(resolveChatHomeAction({ kind: 'load' }), 'home')
  assert.equal(resolveChatHomeAction({ kind: 'crash' }), 'restart')

  const golive = resolveClearSessionCopy(CHAT_TABS[0])
  assert.equal(golive.title, 'Limpar sessão do Chat?')
  assert.match(golive.lead, /Go Live/)
  assert.match(golive.lead, /Discord/)
  assert.match(golive.detail, /Go Live/)
  assert.doesNotMatch(golive.detail, /WhatsApp/)
  assert.equal(golive.confirm, 'Limpar sessão')
  assert.equal(golive.busy, 'Limpando…')
  assert.match(golive.errorFallback, /não foi possível/i)

  const whatsapp = resolveClearSessionCopy(CHAT_TABS[1])
  assert.match(whatsapp.lead, /WhatsApp Web/)
  assert.match(whatsapp.detail, /WhatsApp Web/)
  assert.doesNotMatch(whatsapp.lead, /Go Live/)
  assert.equal(resolveClearSessionCopy(null).title, 'Limpar sessão do Chat?')
  assert.equal(CHAT_MENU_ITEMS.at(-1).id, 'clear-session')
})

test('toolbar tem grupo de navegação acessível com Recarregar e Início', async () => {
  const { chat, container } = await createStartedScreen()
  const root = container.querySelector('.kolnd-chat-screen')
  const toolbar = root.querySelector('.kolnd-chat-toolbar')
  const nav = toolbar.querySelector('.kolnd-chat-nav')
  assert.ok(toolbar)
  assert.ok(nav)
  assert.equal(toolbar.getAttribute('role'), 'toolbar')
  assert.equal(nav.getAttribute('role'), 'group')
  assert.equal(nav.getAttribute('aria-label'), CHAT_NAV_GROUP_LABEL)
  assert.equal(nav.children.length, 2)

  const [reload, home] = nav.children
  for (const [button, action, label] of [
    [reload, 'reload', 'Recarregar'],
    [home, 'home', 'Início']
  ]) {
    assert.equal(button.tag, 'button')
    assert.equal(button.type, 'button')
    assert.equal(button.dataset.chatAction, action)
    assert.equal(button.getAttribute('aria-label'), label)
    assert.equal(button.title, label)
    assert.equal(button.children[0].getAttribute('aria-hidden'), 'true')
    assert.equal(button.children[0].textContent, label)
  }
  chat.destroy()
})

test('Recarregar chama chat_load_retry da partição ativa e marca Loading', async () => {
  const { chat, container, calls } = await createStartedScreen()
  const reload = container.querySelector('[data-chat-action="reload"]')
  reload.click()
  await flushPromises()
  const retries = callsFor(calls, 'chat_load_retry')
  assert.equal(retries.length, 1)
  assert.deepEqual(retries[0].args, { partition: 'persist:golive' })
  assert.equal(chat.getState().loadStates['persist:golive'], 'loading')
  assert.equal(chat.getState().loadingMessage, 'Carregando Chat do Go Live…')

  // Na aba WhatsApp o mesmo controle age sobre a outra partição.
  await chat.activateTab('whatsapp')
  await flushPromises()
  container.querySelector('[data-chat-action="reload"]').click()
  await flushPromises()
  const allRetries = callsFor(calls, 'chat_load_retry')
  assert.equal(allRetries.at(-1).args.partition, 'persist:whatsapp')
  chat.destroy()
})

test('Início chama chat_go_home e reposiciona o guest ativo', async () => {
  const { chat, container, calls } = await createStartedScreen()
  const boundsBefore = callsFor(calls, 'chat_webview_set_bounds').length
  container.querySelector('[data-chat-action="home"]').click()
  await flushPromises()
  const homeCalls = callsFor(calls, 'chat_go_home')
  assert.equal(homeCalls.length, 1)
  assert.deepEqual(homeCalls[0].args, { partition: 'persist:golive' })
  assert.equal(chat.getState().loadStates['persist:golive'], 'loading')
  assert.ok(callsFor(calls, 'chat_webview_set_bounds').length > boundsBefore)
  assert.equal(chat.getState().loadStates['persist:golive'], 'loading')
  chat.destroy()
})

test('Recarregar e Início reiniciam o guest quando o erro é crash', async () => {
  const { chat, container, calls } = await createStartedScreen()
  chat.handleLoadError({
    partition: 'persist:golive',
    kind: 'crash',
    reason: 'crash',
    title: 'Chat travou',
    message: 'Reinicie o Chat.',
    retryable: false,
    retries: 0
  })
  await flushPromises()
  assert.equal(chat.getError('persist:golive')?.kind, 'crash')

  container.querySelector('[data-chat-action="reload"]').click()
  await flushPromises()
  assert.equal(callsFor(calls, 'chat_load_retry').length, 0)
  assert.equal(callsFor(calls, 'chat_restart').length, 1)
  assert.deepEqual(callsFor(calls, 'chat_restart')[0].args, { partition: 'persist:golive' })
  assert.equal(chat.getError('persist:golive'), null)

  // Simula novo crash e usa o botão Início: também reinicia em vez de navegar.
  chat.handleLoadError({
    partition: 'persist:golive',
    kind: 'crash',
    reason: 'crash',
    title: 'Chat travou',
    message: 'Reinicie o Chat.',
    retryable: false,
    retries: 0
  })
  await flushPromises()
  container.querySelector('[data-chat-action="home"]').click()
  await flushPromises()
  assert.equal(callsFor(calls, 'chat_go_home').length, 0)
  assert.equal(callsFor(calls, 'chat_restart').length, 2)
  chat.destroy()
})

test('menu Mais opções abre o modal de limpar sessão e pede confirmação', async () => {
  const { chat, doc, container, calls } = await createStartedScreen()
  // Abre o menu pelo botão e clica no item destrutivo.
  const optionsButton = container.querySelector('[data-chat-action="menu"]')
  optionsButton.click()
  await flushPromises()
  const menu = container.querySelector('.kolnd-chat-menu')
  assert.equal(menu.hidden, false)
  const items = menu.querySelectorAll('[role="menuitem"]')
  const clearItem = items.find((item) => item.dataset.chatMenuItem === 'clear-session')
  assert.ok(clearItem)
  assert.ok(classListOf(clearItem).includes('kolnd-chat-menu__item--danger'))
  clearItem.click()
  await flushPromises()

  assert.equal(callsFor(calls, 'chat_clear_session').length, 0)
  assert.equal(chat.getState().clearSessionOpen, true)
  const dialog = doc.body.querySelector('[role="dialog"]')
  assert.ok(dialog)
  const title = dialog.querySelector('.kolnd-modal__title')
  assert.equal(title.textContent, 'Limpar sessão do Chat?')
  const clearBox = dialog.querySelector('[data-chat-clear-modal]')
  assert.ok(clearBox)
  assert.match(clearBox.querySelector('.kolnd-chat-clear__lead').textContent, /Go Live/)
  const cancel = findButtonByLabel(dialog, 'Cancelar')
  const confirm = findButtonByLabel(dialog, 'Limpar sessão')
  assert.ok(cancel)
  assert.ok(confirm)
  // Foco inicial seguro: Cancelar (modal destrutivo).
  assert.equal(doc.activeElement, cancel)
  // Cancelar fecha sem chamar o backend e devolve o foco ao gatilho.
  cancel.click()
  await flushPromises()
  assert.equal(chat.getState().clearSessionOpen, false)
  assert.equal(callsFor(calls, 'chat_clear_session').length, 0)
  assert.equal(doc.body.querySelector('[role="dialog"]'), null)
  assert.equal(doc.activeElement, optionsButton)
  chat.destroy()
})

test('confirmar limpeza chama chat_clear_session, trava o modal e recarrega', async () => {
  const pending = deferred()
  const { chat, doc, container, calls } = await createStartedScreen({
    chat_clear_session: () => pending.promise
  })
  chat.openClearSession()
  await flushPromises()
  const dialog = doc.body.querySelector('[role="dialog"]')
  const confirm = findButtonByLabel(dialog, 'Limpar sessão')
  const cancel = findButtonByLabel(dialog, 'Cancelar')
  confirm.click()
  await flushPromises()

  const clearCalls = callsFor(calls, 'chat_clear_session')
  assert.equal(clearCalls.length, 1)
  assert.deepEqual(clearCalls[0].args, { partition: 'persist:golive' })
  assert.equal(chat.getState().clearingSession, true)
  assert.equal(chat.getState().clearSessionOpen, true)
  assert.equal(confirm.disabled, true)
  assert.equal(confirm.textContent, 'Limpando…')
  assert.equal(cancel.disabled, true)
  // Cancelar via teclado/força durante a limpeza não fecha o modal.
  cancel.dispatch('click')
  await flushPromises()
  assert.equal(chat.getState().clearSessionOpen, true)
  // Clique duplicado durante a limpeza é ignorado.
  confirm.click()
  await flushPromises()
  assert.equal(callsFor(calls, 'chat_clear_session').length, 1)

  pending.resolve({ success: true })
  await flushPromises()
  await flushPromises()
  assert.equal(chat.getState().clearingSession, false)
  assert.equal(chat.getState().clearSessionOpen, false)
  assert.equal(doc.body.querySelector('[role="dialog"]'), null)
  assert.equal(chat.getState().loadStates['persist:golive'], 'loading')
  assert.ok(callsFor(calls, 'chat_webview_set_bounds').length >= 2)
  chat.destroy()
})

test('falha ao limpar sessão mantém o modal, reabilita e mostra erro', async () => {
  const { chat, doc, calls } = await createStartedScreen({
    chat_clear_session: () =>
      Promise.resolve({
        success: false,
        error: { code: 'invalid_argument', message: 'Falha ao limpar a sessão.' }
      })
  })
  chat.openClearSession()
  await flushPromises()
  const dialog = doc.body.querySelector('[role="dialog"]')
  const confirm = findButtonByLabel(dialog, 'Limpar sessão')
  confirm.click()
  await flushPromises()
  await flushPromises()

  assert.equal(callsFor(calls, 'chat_clear_session').length, 1)
  assert.equal(chat.getState().clearingSession, false)
  assert.equal(chat.getState().clearSessionOpen, true)
  assert.equal(doc.body.querySelector('[role="dialog"]'), dialog)
  assert.equal(confirm.disabled, false)
  assert.equal(confirm.textContent, 'Limpar sessão')
  const errorEl = dialog.querySelector('[data-chat-clear-error]')
  assert.equal(errorEl.hidden, false)
  assert.equal(errorEl.textContent, 'Falha ao limpar a sessão.')
  chat.destroy()
})

test('limpar sessão na aba WhatsApp usa a partição do WhatsApp no modal e no IPC', async () => {
  const { chat, doc, calls } = await createStartedScreen({}, { initialTab: 'whatsapp' })
  chat.openClearSession()
  await flushPromises()
  const dialog = doc.body.querySelector('[role="dialog"]')
  assert.match(dialog.querySelector('.kolnd-chat-clear__lead').textContent, /WhatsApp Web/)
  const confirm = findButtonByLabel(dialog, 'Limpar sessão')
  confirm.click()
  await flushPromises()
  await flushPromises()
  assert.deepEqual(callsFor(calls, 'chat_clear_session')[0].args, {
    partition: 'persist:whatsapp'
  })
  chat.destroy()
})

test('ao ativar uma aba esconde todas as outras partições (mesmo sem estado local)', async () => {
  const doc = createFakeDocument()
  const win = createFakeWindow(doc)
  const container = doc.createElement('div')
  const { invoke, calls } = createFakeInvoke()
  const chat = createChatScreen({
    doc,
    win,
    container,
    invoke,
    listenEvent: () => () => {}
  })
  await chat.start()
  await flushPromises()
  // No start (Go Live), o WhatsApp precisa ser escondido mesmo sem ter sido
  // criado por esta tela (pode ter ficado visível de uma montagem anterior).
  const hidesWhatsapp = calls.filter(
    (call) =>
      call.command === 'chat_webview_set_visible' &&
      call.args?.args?.partition === 'persist:whatsapp' &&
      call.args?.args?.visible === false
  )
  assert.equal(hidesWhatsapp.length, 1)

  calls.length = 0
  await chat.activateTab('whatsapp')
  await flushPromises()
  const hidesGolive = calls.filter(
    (call) =>
      call.command === 'chat_webview_set_visible' &&
      call.args?.args?.partition === 'persist:golive' &&
      call.args?.args?.visible === false
  )
  assert.equal(hidesGolive.length, 1)
  const bounds = calls.filter((call) => call.command === 'chat_webview_set_bounds')
  assert.equal(bounds.at(-1).args.args.partition, 'persist:whatsapp')
  assert.equal(bounds.at(-1).args.args.visible, true)
  chat.destroy()
})

test('Recarregar/Início em aba ainda não criada garantem o guest antes do comando', async () => {
  const { chat, calls } = await createStartedScreen()
  // O start só criou o Go Live; agir sobre o WhatsApp cria o guest primeiro.
  assert.equal(chat.getState().created.includes('persist:whatsapp'), false)
  const ok = await chat.goHome('whatsapp')
  await flushPromises()
  assert.equal(ok, true)
  assert.equal(callsFor(calls, 'chat_webview_ensure').at(-1).args.partition, 'persist:whatsapp')
  assert.equal(callsFor(calls, 'chat_go_home').at(-1).args.partition, 'persist:whatsapp')
  assert.equal(chat.getState().created.includes('persist:whatsapp'), true)

  calls.length = 0
  const okReload = await chat.reload('golive')
  await flushPromises()
  assert.equal(okReload, true)
  assert.equal(callsFor(calls, 'chat_load_retry').at(-1).args.partition, 'persist:golive')
  chat.destroy()
})

test('falha ao garantir o guest ou ao voltar ao início reporta erro e não marca Loading', async () => {
  const failingEnsure = await createStartedScreen({
    chat_webview_ensure: () => ({
      success: false,
      error: { code: 'invalid_argument', message: 'Falha ao criar o guest.' }
    })
  })
  const ensured = await failingEnsure.chat.reload('whatsapp')
  await flushPromises()
  assert.equal(ensured, false)
  assert.equal(failingEnsure.chat.getState().status, 'Falha ao criar o guest.')
  assert.notEqual(failingEnsure.chat.getState().loadStates['persist:whatsapp'], 'loading')
  failingEnsure.chat.destroy()

  const failingHome = await createStartedScreen({
    chat_go_home: () => ({
      success: false,
      error: { code: 'invalid_argument', message: 'Início indisponível.' }
    })
  })
  const home = await failingHome.chat.goHome('golive')
  await flushPromises()
  assert.equal(home, false)
  assert.equal(failingHome.chat.getState().status, 'Início indisponível.')
  assert.notEqual(failingHome.chat.getState().loadStates['persist:golive'], 'loading')
  failingHome.chat.destroy()
})

test('item Recarregar do menu usa o mesmo fluxo do botão', async () => {
  const { chat, container, calls } = await createStartedScreen()
  container.querySelector('[data-chat-action="menu"]').click()
  await flushPromises()
  const item = container
    .querySelectorAll('[data-chat-menu-item]')
    .find((entry) => entry.dataset.chatMenuItem === 'reload')
  assert.ok(item)
  item.click()
  await flushPromises()
  assert.equal(chat.getState().menuOpen, false)
  assert.deepEqual(callsFor(calls, 'chat_load_retry').at(-1).args, { partition: 'persist:golive' })
  chat.destroy()
})

test('modal de limpar sessão ignora reabertura enquanto aberto e depois de destroy', async () => {
  const { chat, doc } = await createStartedScreen()
  assert.equal(chat.openClearSession(), true)
  assert.equal(chat.openClearSession(), false)
  await flushPromises()
  const dialogs = doc.body.querySelectorAll('[role="dialog"]')
  assert.equal(dialogs.length, 1)
  chat.closeClearSession()
  assert.equal(chat.getState().clearSessionOpen, false)
  chat.destroy()
  assert.equal(chat.openClearSession(), false)
})

test('destroy fecha o modal aberto e remove listeners', async () => {
  const { chat, doc } = await createStartedScreen()
  chat.openClearSession()
  await flushPromises()
  assert.ok(doc.body.querySelector('[role="dialog"]'))
  chat.destroy()
  assert.equal(doc.body.querySelector('[role="dialog"]'), null)
  assert.equal(chat.getState().destroyed, true)
})

test('resize não reexibe o WebView enquanto a página está inativa (outra aba ou tela cheia)', async () => {
  const { chat, win, calls } = await createStartedScreen()
  const fireResize = () => {
    for (const handler of win.listeners.get('resize') ?? []) handler({})
  }
  const boundsBefore = callsFor(calls, 'chat_webview_set_bounds').length
  chat.setPageActive(false)
  fireResize()
  await flushPromises()
  assert.equal(callsFor(calls, 'chat_webview_set_bounds').length, boundsBefore)
  chat.setPageActive(true)
  fireResize()
  await flushPromises()
  assert.ok(callsFor(calls, 'chat_webview_set_bounds').length > boundsBefore)
  chat.destroy()
})
