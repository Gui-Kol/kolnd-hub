// Testes de fluxo da tela Chat (fake DOM + invoke/eventos fake): montagem,
// preferências, erros de carga e painéis, offline/online, menu de opções,
// teclado das abas, zoom/mudo, foco, inspeção e destroy.

import test from 'node:test'
import assert from 'node:assert/strict'

import {
  CHAT_COMMANDS,
  CHAT_MUTE_LABELS,
  CHAT_SERVICE_PREF_KEYS,
  createChatScreen
} from './chatScreen.mjs'
import {
  CHAT_LOAD_ERROR_EVENT,
  CHAT_LOAD_STATE_EVENT,
  CHAT_OFFLINE_BANNER_TEXT
} from './chatErrors.mjs'
import {
  CHAT_UNREAD_EVENT,
  CHAT_WHATSAPP_UNREAD_EVENT
} from './chatNotifications.mjs'
import {
  attachFakeTauri,
  createFakeDocument,
  createFakeEventBus,
  createFakeWindow,
  findButtonByText,
  flushPromises
} from '../../test/fakeDom.mjs'

const ok = (data) => ({ success: true, data })
const fail = (message = 'Falha simulada.') => ({
  success: false,
  error: { code: 'invalid_argument', message }
})

function createFixture(options = {}) {
  const doc = createFakeDocument()
  const win = createFakeWindow(doc)
  options.winSetup?.(win, doc)
  const container = doc.createElement('div')
  doc.body.append(container)
  const bus = createFakeEventBus()
  const calls = []
  const data = {
    prefs: { lastPath: '/rooms/42' },
    unread: {
      golive: { count: 0, hasUnread: false },
      whatsapp: { count: 0, hasUnread: false }
    },
    errorSnapshots: {},
    ...(options.data ?? {})
  }
  const overrides = { ...(options.overrides ?? {}) }
  const invoke = (command, args) => {
    calls.push({ command, args })
    if (typeof overrides[command] === 'function') {
      return overrides[command](args, calls, data)
    }
    switch (command) {
      case CHAT_COMMANDS.ensure:
      case CHAT_COMMANDS.setBounds:
      case CHAT_COMMANDS.setVisible:
      case CHAT_COMMANDS.openDevtools:
      case CHAT_COMMANDS.loadRetry:
      case CHAT_COMMANDS.restart:
      case CHAT_COMMANDS.openInBrowser:
      case CHAT_COMMANDS.goHome:
      case CHAT_COMMANDS.clearSession:
      case CHAT_COMMANDS.setWhatsAppPrefs:
        return ok(null)
      case CHAT_COMMANDS.inspectAllowed:
        return ok(true)
      case CHAT_COMMANDS.prefsGet:
        return ok(data.prefs)
      case CHAT_COMMANDS.unreadGet:
        return ok(data.unread)
      case CHAT_COMMANDS.errorStateGet: {
        const partition = args?.partition
        if (partition in data.errorSnapshots) return data.errorSnapshots[partition]
        return ok({ partition, state: 'loaded', retries: 0, error: null })
      }
      default:
        return fail(`Comando desconhecido: ${command}`)
    }
  }
  if (!options.listenEvent && !options.noTauri) attachFakeTauri(win, { invoke, bus })
  const errors = []
  const unreadChanges = []
  const screen = createChatScreen({
    doc,
    win,
    container,
    invoke: options.noInvoke ? undefined : invoke,
    listenEvent: options.listenEvent,
    initialTab: options.initialTab,
    onError: options.onError ?? ((message) => errors.push(message)),
    onUnreadChange:
      options.onUnreadChange ??
      ((snapshot, meta) => unreadChanges.push({ snapshot, meta }))
  })
  return {
    doc,
    win,
    container,
    bus,
    calls,
    data,
    overrides,
    invoke,
    screen,
    errors,
    unreadChanges
  }
}

function createFakeStorage(initial = new Map()) {
  const store = initial instanceof Map ? initial : new Map(Object.entries(initial))
  return {
    store,
    getItem(key) {
      return store.has(key) ? store.get(key) : null
    },
    setItem(key, value) {
      store.set(key, String(value))
    },
    removeItem(key) {
      store.delete(key)
    }
  }
}

function emitWin(win, type, event = {}) {
  for (const handler of [...(win.listeners.get(type) ?? [])]) handler({ type, ...event })
}

function buttonOf(root, action) {
  return root.querySelector(`[data-chat-action="${action}"]`)
}

function callCount(calls, command) {
  return calls.filter((call) => call.command === command).length
}

test('createChatScreen exige doc, win e container', () => {
  assert.throws(() => createChatScreen({}), /doc, win e container/)
})

test('start monta a tela, lê preferência/snapshot e ativa a aba inicial', async () => {
  const ctx = createFixture()
  const { screen, container, calls, doc } = ctx
  const started = await screen.start()
  assert.equal(started, true)
  const root = screen.getElement()
  assert.equal(root.parentNode, container)
  assert.equal(root.querySelector('.kolnd-chat-title').textContent, 'Chat')
  assert.equal(root.querySelector('[data-chat-subtitle]').textContent, 'Chat do Go Live')
  assert.equal(root.dataset.chatPageActive, 'true')
  assert.equal(screen.getState().activeTabId, 'golive')
  assert.deepEqual(screen.getState().created, ['persist:golive'])
  assert.equal(screen.getState().lastPath, '/rooms/42')
  assert.equal(screen.getState().status, '')
  assert.equal(screen.getState().offline, false)
  assert.equal(screen.getState().zoom, 1)
  assert.equal(screen.getState().soundEnabled, true)
  assert.equal(screen.getState().muted, false)
  assert.equal(screen.getState().screenActive, true)
  assert.equal(screen.getState().menuOpen, false)
  assert.equal(screen.getState().clearingSession, false)
  assert.equal(screen.getState().clearSessionOpen, false)
  assert.equal(screen.getState().destroyed, false)
  assert.equal(callCount(calls, CHAT_COMMANDS.setVisible) >= 1, true)
  assert.equal(callCount(calls, CHAT_COMMANDS.ensure), 1)
  assert.equal(callCount(calls, CHAT_COMMANDS.setBounds), 1)
  const boundsCall = calls.find((call) => call.command === CHAT_COMMANDS.setBounds)
  assert.deepEqual(boundsCall.args, {
    args: {
      partition: 'persist:golive',
      x: 0,
      y: 0,
      width: 200,
      height: 40,
      visible: true,
      zoom: 1
    }
  })
  // Host da aba inativa está inerte/oculto e o ativo não.
  const panels = root.querySelectorAll('[data-chat-panel]')
  const golivePanel = panels.find((panel) => panel.dataset.chatPanel === 'golive')
  const whatsappPanel = panels.find((panel) => panel.dataset.chatPanel === 'whatsapp')
  assert.equal(golivePanel.dataset.chatActive, 'true')
  assert.equal(golivePanel.hasAttribute('aria-hidden'), false)
  assert.equal(golivePanel.hasAttribute('inert'), false)
  assert.equal(whatsappPanel.dataset.chatActive, 'false')
  assert.equal(whatsappPanel.getAttribute('aria-hidden'), 'true')
  assert.equal(whatsappPanel.hasAttribute('inert'), true)
  assert.equal(root.querySelector('.kolnd-chat-offline').hidden, true)
  assert.equal(screen.getActiveTab().id, 'golive')
  assert.equal(screen.getUnreadState().golive.count, 0)
  assert.equal(screen.getChatTabBadge(), null)
  assert.equal(screen.getChatTabAriaLabel(), 'Chat')
  screen.destroy()
})

test('defaultViewport cai no documentElement quando a janela não informa tamanho', async () => {
  const ctx = createFixture({
    winSetup: (win, doc) => {
      win.innerWidth = 0
      win.innerHeight = 0
      doc.documentElement.clientWidth = 800
      doc.documentElement.clientHeight = 600
    }
  })
  const started = await ctx.screen.start()
  assert.equal(started, true)
  assert.equal(callCount(ctx.calls, CHAT_COMMANDS.setBounds), 1)
  ctx.screen.destroy()
})

test('falhas de preferência/snapshot/hide/bounds e integração ausente são toleradas', async () => {
  const ctx = createFixture({
    overrides: {
      [CHAT_COMMANDS.prefsGet]: () => {
        throw new Error('prefs falharam')
      },
      [CHAT_COMMANDS.errorStateGet]: () => {
        throw new Error('snapshot falhou')
      },
      [CHAT_COMMANDS.setVisible]: () => {
        throw new Error('hide falhou')
      },
      [CHAT_COMMANDS.setBounds]: () => {
        throw new Error('bounds falhou')
      }
    }
  })
  const result = await ctx.screen.start()
  assert.equal(result, false)
  assert.equal(ctx.screen.getState().lastPath, '')
  assert.equal(ctx.screen.getState().status, 'bounds falhou')
  assert.deepEqual(ctx.errors, ['bounds falhou'])
  ctx.screen.destroy()

  // Erro não-Error usa fallback e callback onError lançando não derruba.
  const throwingCallback = createFixture({
    overrides: {
      [CHAT_COMMANDS.ensure]: () => {
        throw 'texto solto'
      }
    },
    onError: () => {
      throw new Error('callback quebrou')
    }
  })
  assert.equal(await throwingCallback.screen.start(), false)
  assert.equal(throwingCallback.screen.getState().status, 'Não foi possível carregar o Chat.')
  throwingCallback.screen.destroy()

  // Sem invoke/Tauri: resolveInvoke lança erro de integração.
  const noInvoke = createFixture({ noInvoke: true, noTauri: true })
  assert.equal(await noInvoke.screen.start(), false)
  assert.match(noInvoke.screen.getState().status, /integração com o aplicativo/i)
  noInvoke.screen.destroy()
})

test('menu de opções: teclado, clique fora, foco e ações dos itens', async () => {
  const ctx = createFixture()
  await ctx.screen.start()
  const { doc, calls } = ctx
  const root = ctx.screen.getElement()
  const optionsButton = buttonOf(root, 'menu')
  const menu = root.querySelector('[role="menu"]')
  const items = menu.querySelectorAll('[data-chat-menu-item]')
  assert.equal(items.length, 4)
  const [reload, restart, openBrowser, clearSession] = items

  // Teclado no botão: ArrowDown abre e foca o primeiro item; ArrowUp idem último.
  optionsButton.dispatch('keydown')
  const down = optionsButton.dispatch('keydown', { key: 'ArrowDown' })
  assert.equal(down.defaultPrevented, true)
  assert.equal(ctx.screen.getState().menuOpen, true)
  assert.equal(menu.hidden, false)
  assert.equal(optionsButton.getAttribute('aria-expanded'), 'true')
  assert.equal(doc.activeElement, reload)
  assert.equal(optionsButton.dispatch('keydown', { key: 'ArrowUp' }).defaultPrevented, true)
  assert.equal(doc.activeElement, reload)
  const escapeButton = optionsButton.dispatch('keydown', { key: 'Escape' })
  assert.equal(escapeButton.defaultPrevented, true)
  assert.equal(ctx.screen.getState().menuOpen, false)
  assert.equal(menu.hidden, true)
  assert.equal(doc.activeElement, optionsButton)
  // Escape fechado não faz nada.
  assert.equal(optionsButton.dispatch('keydown', { key: 'Escape' }).defaultPrevented, false)
  // ArrowUp abre focando o último item.
  optionsButton.dispatch('keydown', { key: 'ArrowUp' })
  assert.equal(doc.activeElement, clearSession)
  ctx.screen.closeOptionsMenu(true)
  assert.equal(doc.activeElement, optionsButton)

  // Clique no botão alterna abrir/fechar.
  optionsButton.click()
  assert.equal(ctx.screen.getState().menuOpen, true)
  optionsButton.click()
  assert.equal(ctx.screen.getState().menuOpen, false)

  // API programática.
  assert.equal(ctx.screen.openOptionsMenu(), true)
  assert.equal(ctx.screen.openOptionsMenu(), false)
  assert.equal(ctx.screen.closeOptionsMenu(false), true)
  assert.equal(ctx.screen.closeOptionsMenu(true), false)

  // Teclado no menu: setas/Home/End/desconhecida/Tab/Escape.
  optionsButton.click()
  assert.equal(doc.activeElement, reload)
  assert.equal(reload.dispatch('keydown').defaultPrevented, false)
  const arrowDown = reload.dispatch('keydown', { key: 'ArrowDown' })
  assert.equal(arrowDown.defaultPrevented, true)
  assert.equal(doc.activeElement, restart)
  reload.dispatch('keydown', { key: 'ArrowUp' })
  assert.equal(doc.activeElement, clearSession)
  reload.dispatch('keydown', { key: 'Home' })
  assert.equal(doc.activeElement, reload)
  reload.dispatch('keydown', { key: 'End' })
  assert.equal(doc.activeElement, clearSession)
  assert.equal(clearSession.dispatch('keydown', { key: 'x' }).defaultPrevented, false)
  menu.dispatch('keydown')
  menu.dispatch('keydown', { key: 'ArrowDown' })
  assert.equal(doc.activeElement, reload)
  const escapeMenu = reload.dispatch('keydown', { key: 'Escape' })
  assert.equal(escapeMenu.defaultPrevented, true)
  assert.equal(escapeMenu.propagationStopped, true)
  assert.equal(ctx.screen.getState().menuOpen, false)
  assert.equal(doc.activeElement, optionsButton)
  optionsButton.click()
  const tabMenu = reload.dispatch('keydown', { key: 'Tab' })
  assert.equal(tabMenu.defaultPrevented, false)
  assert.equal(ctx.screen.getState().menuOpen, false)
  assert.equal(doc.activeElement, reload)

  // Clique no documento: no gatilho ou dentro do menu não fecha.
  optionsButton.click()
  assert.equal(ctx.screen.getState().menuOpen, true)
  doc.dispatchEvent('click', { target: optionsButton })
  assert.equal(ctx.screen.getState().menuOpen, true)
  doc.dispatchEvent('click', { target: reload })
  assert.equal(ctx.screen.getState().menuOpen, true)
  const outside = doc.createElement('div')
  doc.body.append(outside)
  outside.click()
  assert.equal(ctx.screen.getState().menuOpen, false)
  // Menu fechado: clique no documento ignora.
  doc.dispatchEvent('click', { target: outside })
  assert.equal(ctx.screen.getState().menuOpen, false)

  // Ações dos itens chamam os comandos correspondentes.
  optionsButton.click()
  reload.click()
  await flushPromises()
  assert.equal(callCount(calls, CHAT_COMMANDS.loadRetry), 1)
  optionsButton.click()
  restart.click()
  await flushPromises()
  assert.equal(callCount(calls, CHAT_COMMANDS.restart), 1)
  optionsButton.click()
  openBrowser.click()
  await flushPromises()
  assert.equal(callCount(calls, CHAT_COMMANDS.openInBrowser), 1)
  optionsButton.click()
  clearSession.click()
  assert.equal(ctx.screen.getState().clearSessionOpen, true)
  assert.equal(ctx.screen.closeClearSession(), true)
  assert.equal(ctx.screen.getState().clearSessionOpen, false)
  ctx.screen.destroy()
})

test('zoom, mudo, abas (clique/teclado), foco e página ativa', async () => {
  const ctx = createFixture()
  await ctx.screen.start()
  const { doc, calls } = ctx
  const root = ctx.screen.getElement()
  const zoomIn = buttonOf(root, 'zoom-in')
  const zoomOut = buttonOf(root, 'zoom-out')
  const zoomReset = buttonOf(root, 'zoom-reset')
  const mute = buttonOf(root, 'mute')
  const live = root.querySelector('[data-chat-live]')

  // Zoom por botões e API.
  zoomIn.click()
  await flushPromises()
  assert.equal(ctx.screen.getZoom(), 1.1)
  assert.equal(zoomReset.textContent, '110%')
  assert.match(zoomReset.getAttribute('aria-label'), /110%/)
  assert.equal(zoomReset.title, zoomReset.getAttribute('aria-label'))
  assert.equal(live.textContent, 'Zoom 110%')
  const lastBounds = calls
    .filter((call) => call.command === CHAT_COMMANDS.setBounds)
    .slice(-1)[0]
  assert.equal(lastBounds.args.args.zoom, 1.1)

  zoomOut.click()
  await flushPromises()
  assert.equal(ctx.screen.getZoom(), 1)
  zoomReset.click()
  await flushPromises()
  assert.equal(ctx.screen.getZoom(), 1)

  await ctx.screen.setZoom(2)
  assert.equal(zoomIn.disabled, true)
  assert.equal(zoomOut.disabled, false)
  assert.equal(live.textContent, 'Zoom 200%')
  await ctx.screen.setZoom(0.5)
  assert.equal(zoomOut.disabled, true)
  assert.equal(zoomIn.disabled, false)
  assert.equal(live.textContent, 'Zoom 50%')
  assert.equal(await ctx.screen.zoomIn(), 0.6)
  assert.equal(await ctx.screen.zoomOut(), 0.5)
  assert.equal(await ctx.screen.resetZoom(), 1)
  assert.equal(zoomIn.disabled, false)
  assert.equal(zoomOut.disabled, false)

  // Mudo: clique alterna som local, rótulo e anúncio.
  const muteLabel = root.querySelector('[data-chat-mute-label]')
  assert.equal(mute.getAttribute('aria-pressed'), 'false')
  assert.equal(muteLabel.textContent, 'Som')
  mute.click()
  assert.equal(ctx.screen.getState().soundEnabled, false)
  assert.equal(ctx.screen.getState().muted, true)
  assert.equal(mute.getAttribute('aria-pressed'), 'true')
  assert.equal(mute.getAttribute('aria-label'), CHAT_MUTE_LABELS.muted)
  assert.equal(muteLabel.textContent, 'Mudo')
  assert.equal(live.textContent, CHAT_MUTE_LABELS.silenced)
  mute.click()
  assert.equal(ctx.screen.getState().soundEnabled, true)
  assert.equal(live.textContent, CHAT_MUTE_LABELS.activated)
  // Valor igual não reanuncia.
  ctx.screen.setSoundEnabled(true)
  assert.equal(live.textContent, CHAT_MUTE_LABELS.activated)
  ctx.screen.setSoundEnabled(false)
  assert.equal(live.textContent, CHAT_MUTE_LABELS.silenced)
  ctx.screen.setSoundEnabled(true)

  // Não lidas alimentam badge/rótulos e getters.
  ctx.bus.emit(CHAT_UNREAD_EVENT, { count: 2, hasUnread: true })
  assert.equal(ctx.screen.getUnreadState().golive.count, 2)
  assert.deepEqual(ctx.screen.getChatTabBadge(), { kind: 'count', text: '2' })
  assert.equal(ctx.screen.getChatTabAriaLabel(), 'Chat, 2 não lidas')
  assert.equal(ctx.unreadChanges.length >= 1, true)

  // Clique na aba WhatsApp ativa a partição e foca a aba (primeSound incluído).
  const goliveTab = root.querySelector('[data-chat-tab="golive"]')
  const whatsappTab = root.querySelector('[data-chat-tab="whatsapp"]')
  whatsappTab.click()
  await flushPromises()
  assert.equal(ctx.screen.getState().activeTabId, 'whatsapp')
  assert.equal(root.querySelector('[data-chat-subtitle]').textContent, 'Chat do WhatsApp Web')
  assert.equal(ctx.screen.getState().created.includes('persist:whatsapp'), true)
  assert.equal(doc.activeElement, whatsappTab)
  assert.equal(
    calls.some(
      (call) =>
        call.command === CHAT_COMMANDS.setVisible &&
        call.args.args.partition === 'persist:golive' &&
        call.args.args.visible === false
    ),
    true
  )

  // Teclado das abas: ArrowLeft volta ao Go Live, Enter não faz nada.
  const arrowLeft = whatsappTab.dispatch('keydown', { key: 'ArrowLeft' })
  assert.equal(arrowLeft.defaultPrevented, true)
  await flushPromises()
  assert.equal(ctx.screen.getState().activeTabId, 'golive')
  assert.equal(doc.activeElement, goliveTab)
  assert.equal(goliveTab.dispatch('keydown', { key: 'Enter' }).defaultPrevented, false)
  const tablist = root.querySelector('[role="tablist"]')
  tablist.dispatch('keydown')
  tablist.dispatch('keydown', { key: 'ArrowRight' })
  goliveTab.dispatch('keydown')
  const arrowRight = goliveTab.dispatch('keydown', { key: 'ArrowRight' })
  assert.equal(arrowRight.defaultPrevented, true)
  await flushPromises()
  assert.equal(ctx.screen.getState().activeTabId, 'whatsapp')
  assert.equal(doc.activeElement, whatsappTab)

  // Página inativa: raiz inerte/aria-hidden, menu fecha, foco não vai ao heading.
  optionsButtonOpen(root)
  untilMenuOpen(ctx.screen)
  ctx.screen.setPageActive(false)
  assert.equal(ctx.screen.getState().screenActive, false)
  assert.equal(ctx.screen.getState().menuOpen, false)
  assert.equal(root.getAttribute('aria-hidden'), 'true')
  assert.equal(root.dataset.chatPageActive, 'false')
  assert.equal(root.hasAttribute('inert'), true)
  assert.equal(ctx.screen.focusHeading(), false)
  assert.equal(ctx.screen.setPageActive(false), false)
  // Voltar para o Chat foca o heading e remove aria-hidden/inert.
  const heading = root.querySelector('.kolnd-chat-title')
  assert.equal(ctx.screen.setPageActive(true), true)
  assert.equal(ctx.screen.getState().screenActive, true)
  assert.equal(root.hasAttribute('aria-hidden'), false)
  assert.equal(root.hasAttribute('inert'), false)
  assert.equal(doc.activeElement, heading)
  ctx.screen.setPageActive(true)

  // focusElement tolera exceção do focus() do heading.
  heading.focus = () => {
    throw new Error('foco bloqueado')
  }
  assert.equal(ctx.screen.focusHeading(), false)

  ctx.screen.destroy()
})

function optionsButtonOpen(root) {
  root.querySelector('[data-chat-action="menu"]').click()
}

function untilMenuOpen(screen) {
  assert.equal(screen.getState().menuOpen, true)
}

test('erros de carga: painel, ações (retry/restart/navegador), eventos e falhas', async () => {
  const ctx = createFixture()
  await ctx.screen.start()
  const { doc, bus, calls } = ctx
  const root = ctx.screen.getElement()
  const layer = root.querySelector('[data-chat-error="persist:golive"]')
  const heading = root.querySelector('.kolnd-chat-title')

  // Evento chat:load-error (payload rico) monta painel e foca Retry.
  bus.emit(CHAT_LOAD_ERROR_EVENT, {
    partition: 'persist:golive',
    kind: 'load',
    reason: 'offline',
    title: '',
    message: 'Sem conexão',
    retryable: true,
    retries: 1
  })
  assert.equal(layer.hidden, false)
  assert.ok(layer.firstChild)
  assert.equal(ctx.screen.getError('golive').message, 'Sem conexão')
  assert.equal(ctx.screen.getState().loadStates['persist:golive'], 'error')
  assert.equal(ctx.screen.getError('nope'), null)
  const retryBtn = findButtonByText(layer, 'Tentar novamente')
  assert.ok(retryBtn)
  assert.equal(doc.activeElement, retryBtn)

  // Clique em Tentar novamente chama chat_load_retry e limpa o erro.
  retryBtn.click()
  await flushPromises()
  assert.equal(callCount(calls, CHAT_COMMANDS.loadRetry), 1)
  const retryCall = calls.filter((call) => call.command === CHAT_COMMANDS.loadRetry).pop()
  assert.deepEqual(retryCall.args, { partition: 'persist:golive' })
  assert.equal(ctx.screen.getError('golive'), null)
  assert.equal(ctx.screen.getState().loadStates['persist:golive'], 'loading')
  assert.equal(layer.hidden, true)
  assert.equal(doc.activeElement, heading)

  // Novo erro de carga: botão Reiniciar Chat chama chat_restart.
  ctx.screen.handleLoadError({
    partition: 'persist:golive',
    kind: 'load',
    reason: 'timeout',
    message: 'Demorou'
  })
  assert.equal(layer.hidden, false)
  const restartBtn = findButtonByText(layer, 'Reiniciar Chat')
  assert.ok(restartBtn)
  restartBtn.click()
  await flushPromises()
  assert.equal(callCount(calls, CHAT_COMMANDS.restart), 1)
  assert.equal(ctx.screen.getError('golive'), null)
  assert.equal(ctx.screen.getState().loadStates['persist:golive'], 'loading')

  // Crash: sem Retry (foco no primeiro extra) e Abrir no navegador.
  ctx.screen.handleLoadError({
    partition: 'persist:whatsapp',
    kind: 'crash',
    reason: 'crash',
    message: 'Parou'
  })
  const whatsLayer = root.querySelector('[data-chat-error="persist:whatsapp"]')
  assert.equal(whatsLayer.hidden, false)
  assert.equal(findButtonByText(whatsLayer, 'Tentar novamente'), null)
  const openBrowserBtn = findButtonByText(whatsLayer, 'Abrir no navegador')
  assert.ok(openBrowserBtn)
  assert.equal(ctx.screen.getError('whatsapp').kind, 'crash')
  openBrowserBtn.click()
  await flushPromises()
  const openCall = calls.filter((call) => call.command === CHAT_COMMANDS.openInBrowser).pop()
  assert.deepEqual(openCall.args, { partition: 'persist:whatsapp' })
  // openInBrowser não limpa o erro sozinho.
  assert.equal(ctx.screen.getError('whatsapp').kind, 'crash')

  // Evento chat:load-state: estado não-erro limpa o painel; inválido ignora.
  bus.emit(CHAT_LOAD_STATE_EVENT, { partition: 'persist:whatsapp', state: 'loaded' })
  assert.equal(ctx.screen.getError('whatsapp'), null)
  assert.equal(whatsLayer.hidden, true)
  assert.equal(ctx.screen.getState().loadStates['persist:whatsapp'], 'loaded')
  assert.equal(ctx.screen.handleLoadState(null), null)
  assert.equal(ctx.screen.handleLoadError(null), null)
  assert.equal(ctx.screen.handleLoadState('lixo'), null)

  // Erros não limpam quando o estado é error.
  ctx.screen.handleLoadError({
    partition: 'persist:golive',
    kind: 'load',
    reason: 'unknown',
    message: 'Falha'
  })
  ctx.screen.handleLoadState({ partition: 'persist:golive', state: 'error' })
  assert.equal(ctx.screen.getError('golive') !== null, true)

  // retryLoad/restartChat/openInBrowser com falha e validações de entrada.
  ctx.overrides[CHAT_COMMANDS.loadRetry] = () => {
    throw new Error('retry falhou')
  }
  assert.equal(await ctx.screen.retryLoad('golive'), false)
  assert.equal(ctx.screen.getState().status, 'retry falhou')
  ctx.overrides[CHAT_COMMANDS.restart] = () => {
    throw new Error('restart falhou')
  }
  assert.equal(await ctx.screen.restartChat('golive'), false)
  assert.equal(ctx.screen.getState().status, 'restart falhou')
  assert.equal(await ctx.screen.openInBrowser('golive'), true)
  ctx.overrides[CHAT_COMMANDS.openInBrowser] = () => {
    throw new Error('navegador falhou')
  }
  assert.equal(await ctx.screen.openInBrowser('golive'), false)
  assert.equal(ctx.screen.getState().status, 'navegador falhou')
  assert.equal(await ctx.screen.retryLoad('nope'), false)
  assert.equal(await ctx.screen.restartChat('nope'), false)
  assert.equal(await ctx.screen.openInBrowser('nope'), false)
  ctx.screen.destroy()
})

test('snapshot inicial com erro já ativo foca o painel ao ativar a aba', async () => {
  const error = {
    partition: 'persist:golive',
    kind: 'load',
    reason: 'timeout',
    title: 'Não foi possível abrir o Chat',
    message: 'Tempo esgotado',
    retryable: true,
    retries: 0
  }
  const ctx = createFixture({
    data: {
      errorSnapshots: {
        'persist:golive': ok({
          partition: 'persist:golive',
          state: 'error',
          retries: 0,
          error
        })
      }
    }
  })
  const started = await ctx.screen.start()
  assert.equal(started, true)
  assert.notEqual(ctx.screen.getError('golive'), null)
  const layer = ctx.screen.getElement().querySelector('[data-chat-error="persist:golive"]')
  assert.equal(layer.hidden, false)
  const retryBtn = findButtonByText(layer, 'Tentar novamente')
  assert.ok(retryBtn)
  assert.equal(ctx.doc.activeElement, retryBtn)
  // Reativar a aba com erro foca o painel de novo (early return).
  const focusedAgain = await ctx.screen.activateTab('golive')
  assert.equal(focusedAgain, true)
  assert.equal(ctx.doc.activeElement, retryBtn)
  ctx.screen.destroy()
})

test('offline/online: faixa de status e recuperação única de carregamento preso', async () => {
  const ctx = createFixture()
  await ctx.screen.start()
  const { win, screen, calls } = ctx
  const banner = screen.getElement().querySelector('.kolnd-chat-offline')
  assert.equal(banner.hidden, true)
  screen.handleLoadState({ partition: 'persist:golive', state: 'loading' })

  emitWin(win, 'offline')
  assert.equal(screen.getState().offline, true)
  assert.equal(banner.hidden, false)
  assert.equal(banner.firstChild.textContent, CHAT_OFFLINE_BANNER_TEXT)

  emitWin(win, 'online')
  await flushPromises()
  assert.equal(screen.getState().offline, false)
  assert.equal(banner.hidden, true)
  assert.equal(callCount(calls, CHAT_COMMANDS.loadRetry), 1)

  // Online sem ter ficado offline não dispara recuperação.
  emitWin(win, 'online')
  await flushPromises()
  assert.equal(callCount(calls, CHAT_COMMANDS.loadRetry), 1)

  // Offline com página já carregada: online não recarrega.
  screen.handleLoadState({ partition: 'persist:golive', state: 'loaded' })
  emitWin(win, 'offline')
  emitWin(win, 'online')
  await flushPromises()
  assert.equal(callCount(calls, CHAT_COMMANDS.loadRetry), 1)

  // Offline + retrying dispara nova recuperação (outra transição).
  screen.handleLoadState({ partition: 'persist:golive', state: 'retrying' })
  emitWin(win, 'offline')
  emitWin(win, 'online')
  await flushPromises()
  assert.equal(callCount(calls, CHAT_COMMANDS.loadRetry), 2)
  screen.destroy()
})

test('isInspectAllowed e openDevtools cobrem sucesso, falha, inválidos e destroy', async () => {
  const ctx = createFixture()
  await ctx.screen.start()
  const { calls, screen } = ctx
  assert.equal(await screen.isInspectAllowed(), true)
  ctx.overrides[CHAT_COMMANDS.inspectAllowed] = () => ok(false)
  assert.equal(await screen.isInspectAllowed(), false)
  ctx.overrides[CHAT_COMMANDS.inspectAllowed] = () => {
    throw new Error('inspeção bloqueada')
  }
  assert.equal(await screen.isInspectAllowed(), false)

  assert.equal(await screen.openDevtools('golive'), true)
  const devtoolsCall = calls.filter((call) => call.command === CHAT_COMMANDS.openDevtools).pop()
  assert.deepEqual(devtoolsCall.args, { partition: 'persist:golive' })
  assert.equal(await screen.openDevtools('nope'), false)
  ctx.overrides[CHAT_COMMANDS.openDevtools] = () => {
    throw new Error('devtools bloqueado')
  }
  assert.equal(await screen.openDevtools('whatsapp'), false)
  assert.equal(screen.getState().status, 'devtools bloqueado')
  screen.destroy()
})

test('destroy: cancela rAF, limpa observers/viewport, unsubscribe com erro e set_visible síncrono', async () => {
  const visualViewportListeners = new Map()
  const visualViewportRemoved = []
  let observerCallback = null
  let observerDisconnected = 0
  const observed = []
  let rafQueue = []
  let rafId = 0
  const canceled = []
  const ctx = createFixture({
    winSetup: (win) => {
      win.visualViewport = {
        addEventListener: (type, handler) => {
          visualViewportListeners.set(type, handler)
        },
        removeEventListener: (type, handler) => {
          visualViewportRemoved.push([type, handler === visualViewportListeners.get(type)])
        }
      }
      win.ResizeObserver = class {
        constructor(callback) {
          observerCallback = callback
        }
        observe(target) {
          observed.push(target)
        }
        disconnect() {
          observerDisconnected += 1
        }
      }
      win.requestAnimationFrame = (callback) => {
        rafId += 1
        rafQueue.push({ id: rafId, callback })
        return rafId
      }
      win.cancelAnimationFrame = (id) => {
        canceled.push(id)
      }
    }
  })
  await ctx.screen.start()
  assert.equal(observed.length, 1)
  assert.equal(typeof observerCallback, 'function')
  assert.equal(typeof visualViewportListeners.get('resize'), 'function')

  // resize agenda um rAF; segundo resize não duplica; callback sincroniza bounds.
  emitWin(ctx.win, 'resize')
  assert.equal(rafQueue.length, 1)
  emitWin(ctx.win, 'resize')
  assert.equal(rafQueue.length, 1)
  ctx.win.visualViewport && visualViewportListeners.get('resize')()
  assert.equal(rafQueue.length, 1)
  const first = rafQueue.shift()
  first.callback(0)
  await flushPromises()
  const boundsAfter = callCount(ctx.calls, CHAT_COMMANDS.setBounds)
  assert.equal(boundsAfter >= 2, true)

  // Observers/viewport/ResizeObserver Disconnect ao destruir.
  observerCallback()
  assert.equal(rafQueue.length, 1)

  // Destroy com rAF pendente: cancelAnimationFrame é chamado.
  ctx.screen.destroy()
  assert.deepEqual(canceled, [rafQueue[0]?.id ?? 1])
  assert.equal(observerDisconnected, 1)
  assert.equal(visualViewportRemoved.length, 1)
  assert.equal(visualViewportRemoved[0][0], 'resize')
  assert.equal(visualViewportRemoved[0][1], true)
  assert.equal((ctx.win.listeners.get('resize') ?? []).length, 0)
  assert.equal((ctx.win.listeners.get('offline') ?? []).length, 0)
  assert.equal((ctx.win.listeners.get('online') ?? []).length, 0)

  // Pós-destroy: métodos retornam valores seguros e eventos são ignorados.
  const destroyed = ctx.screen.getState()
  assert.equal(destroyed.destroyed, true)
  assert.equal(await ctx.screen.start(), false)
  assert.equal(ctx.screen.handleLoadError({ partition: 'persist:golive', kind: 'load' }), null)
  assert.equal(ctx.screen.handleLoadState({ partition: 'persist:golive', state: 'loaded' }), null)
  assert.equal(await ctx.screen.activateTab('whatsapp'), false)
  assert.equal(await ctx.screen.retryLoad('golive'), false)
  assert.equal(await ctx.screen.restartChat('golive'), false)
  assert.equal(await ctx.screen.openInBrowser('golive'), false)
  assert.equal(await ctx.screen.openDevtools('golive'), false)
  assert.doesNotThrow(() => ctx.screen.destroy())

  // Destroy com unsubscribe lançando e invoke síncrono lançando em set_visible.
  let throwOnSetVisible = false
  const throwingListen = (name, handler) => {
    void name
    void handler
    return () => {
      throw new Error('unsubscribe falhou')
    }
  }
  const custom = createFixture({
    listenEvent: throwingListen,
    overrides: {
      [CHAT_COMMANDS.setVisible]: (args) => {
        if (throwOnSetVisible) throw new Error('set_visible sync')
        return ok(null)
      }
    }
  })
  await custom.screen.start()
  throwOnSetVisible = true
  assert.doesNotThrow(() => custom.screen.destroy())
})

test('setInert tolera propriedade DOM que lança ao ler/gravar', async (t) => {
  const { FakeNode } = await import('../../test/fakeDom.mjs')
  let throwsInert = true
  const descriptor = Object.getOwnPropertyDescriptor(FakeNode.prototype, 'inert')
  Object.defineProperty(FakeNode.prototype, 'inert', {
    configurable: true,
    get() {
      return false
    },
    set() {
      if (throwsInert) throw new Error('inert bloqueado')
    }
  })
  t.after(() => {
    if (descriptor) Object.defineProperty(FakeNode.prototype, 'inert', descriptor)
    else delete FakeNode.prototype.inert
  })
  const ctx = createFixture()
  const started = await ctx.screen.start()
  assert.equal(started, true)
  ctx.screen.setPageActive(false)
  throwsInert = false
  ctx.screen.setPageActive(true)
  ctx.screen.destroy()
})

test('listenEvent com erro na assinatura e opções da tela sem callback', async () => {
  const ctx = createFixture({
    listenEvent: () => {
      throw new Error('evento indisponível')
    }
  })
  const started = await ctx.screen.start()
  assert.equal(started, true)
  // Sem onUnreadChange/onError definidos nos defaults do teste, mas a tela inicia.
  ctx.screen.destroy()

  const doc = createFakeDocument()
  const win = createFakeWindow(doc)
  const container = doc.createElement('div')
  doc.body.append(container)
  const bus = createFakeEventBus()
  attachFakeTauri(win, {
    invoke: () => ok(null),
    bus
  })
  const screen = createChatScreen({
    doc,
    win,
    container,
    invoke: () => ok(null),
    initialTab: 'whatsapp'
  })
  await screen.start()
  assert.equal(screen.getState().activeTabId, 'whatsapp')
  // Erro sem onError não lança.
  screen.destroy()
})

test('toggles de serviço: ambos ligados por padrão com role=switch acessível', async () => {
  const ctx = createFixture()
  assert.equal(await ctx.screen.start(), true)
  const root = ctx.screen.getElement()
  const goliveToggle = root.querySelector('[data-chat-toggle="golive"]')
  const whatsappToggle = root.querySelector('[data-chat-toggle="whatsapp"]')
  assert.ok(goliveToggle)
  assert.ok(whatsappToggle)
  assert.equal(goliveToggle.getAttribute('role'), 'switch')
  assert.equal(goliveToggle.getAttribute('aria-checked'), 'true')
  assert.equal(goliveToggle.getAttribute('aria-label'), 'Desativar o Chat do Go Live')
  assert.equal(goliveToggle.dataset.chatToggleState, 'on')
  assert.match(goliveToggle.title, /ligado/)
  assert.equal(whatsappToggle.getAttribute('role'), 'switch')
  assert.equal(whatsappToggle.getAttribute('aria-checked'), 'true')
  assert.equal(whatsappToggle.getAttribute('aria-label'), 'Desativar o Chat do WhatsApp Web')
  assert.equal(whatsappToggle.dataset.chatToggleState, 'on')
  assert.deepEqual(ctx.screen.getState().services, { golive: true, whatsapp: true })
  assert.deepEqual(ctx.screen.getServices(), { golive: true, whatsapp: true })
  assert.equal(ctx.screen.isServiceEnabled('golive'), true)
  assert.equal(ctx.screen.isServiceEnabled('persist:whatsapp'), true)
  assert.equal(ctx.screen.isServiceEnabled('nope'), false)
  const goliveTab = root.querySelector('[data-chat-tab="golive"]')
  const whatsappTab = root.querySelector('[data-chat-tab="whatsapp"]')
  assert.equal(goliveTab.disabled, false)
  assert.equal(whatsappTab.disabled, false)
  assert.equal(whatsappTab.getAttribute('aria-disabled'), 'false')
  // Comportamento padrão: só a aba inicial cria WebView (sob demanda).
  const ensures = ctx.calls.filter((call) => call.command === CHAT_COMMANDS.ensure)
  assert.equal(ensures.length, 1)
  assert.deepEqual(ensures[0].args, { partition: 'persist:golive' })
  ctx.screen.destroy()
})

test('toggle do WhatsApp desligado não cria WebView, desabilita aba e persiste', async () => {
  const store = new Map()
  const ctx = createFixture({
    winSetup: (win) => {
      win.localStorage = createFakeStorage(store)
    }
  })
  await ctx.screen.start()
  const root = ctx.screen.getElement()
  const toggle = root.querySelector('[data-chat-toggle="whatsapp"]')
  const tab = root.querySelector('[data-chat-tab="whatsapp"]')
  const panel = root.querySelector('[data-chat-panel="whatsapp"]')
  const live = root.querySelector('[data-chat-live]')

  toggle.click()
  await flushPromises()
  assert.equal(ctx.screen.getState().services.whatsapp, false)
  assert.equal(toggle.getAttribute('aria-checked'), 'false')
  assert.equal(toggle.getAttribute('aria-label'), 'Ativar o Chat do WhatsApp Web')
  assert.equal(toggle.dataset.chatToggleState, 'off')
  assert.equal(live.textContent, 'Chat do WhatsApp Web desligado')
  assert.equal(store.get(CHAT_SERVICE_PREF_KEYS.whatsapp), 'false')
  assert.equal(tab.disabled, true)
  assert.equal(tab.getAttribute('aria-disabled'), 'true')
  assert.equal(tab.getAttribute('aria-selected'), 'false')
  assert.equal(tab.getAttribute('aria-label'), 'WhatsApp, desativado nas opções do Chat')
  assert.equal(tab.querySelector('.kolnd-chat-tab-badge').hidden, true)
  assert.equal(panel.dataset.chatServiceEnabled, 'false')
  assert.equal(panel.dataset.chatActive, 'false')
  assert.equal(panel.getAttribute('aria-hidden'), 'true')
  assert.equal(panel.hasAttribute('inert'), true)
  const prefCalls = ctx.calls.filter((call) => call.command === CHAT_COMMANDS.setWhatsAppPrefs)
  assert.equal(prefCalls.length, 1)
  assert.deepEqual(prefCalls[0].args, { args: { enabled: false } })
  // Ativar aba desligada (programático ou clique forçado) não cria WebView.
  assert.equal(await ctx.screen.activateTab('whatsapp'), false)
  tab.click()
  await flushPromises()
  assert.equal(callCount(ctx.calls, CHAT_COMMANDS.ensure), 1)

  // Ligar de novo: volta ao normal e o WebView é criado só ao ativar a aba.
  toggle.click()
  await flushPromises()
  assert.equal(ctx.screen.getState().services.whatsapp, true)
  assert.equal(toggle.getAttribute('aria-checked'), 'true')
  assert.equal(toggle.getAttribute('aria-label'), 'Desativar o Chat do WhatsApp Web')
  assert.equal(toggle.dataset.chatToggleState, 'on')
  assert.equal(live.textContent, 'Chat do WhatsApp Web ligado')
  assert.equal(store.get(CHAT_SERVICE_PREF_KEYS.whatsapp), 'true')
  assert.equal(tab.disabled, false)
  assert.equal(tab.getAttribute('aria-disabled'), 'false')
  assert.equal(panel.dataset.chatServiceEnabled, 'true')
  const prefCallsAfter = ctx.calls.filter((call) => call.command === CHAT_COMMANDS.setWhatsAppPrefs)
  assert.equal(prefCallsAfter.length, 2)
  assert.deepEqual(prefCallsAfter[1].args, { args: { enabled: true } })
  assert.equal(callCount(ctx.calls, CHAT_COMMANDS.ensure), 1)
  tab.click()
  await flushPromises()
  assert.equal(ctx.screen.getState().activeTabId, 'whatsapp')
  const ensures = ctx.calls.filter((call) => call.command === CHAT_COMMANDS.ensure)
  assert.equal(ensures.length, 2)
  assert.deepEqual(ensures[1].args, { partition: 'persist:whatsapp' })
  ctx.screen.destroy()
})

test('desligar o serviço ativo troca para o outro ligado e, sem nenhum, fica sem aba ativa', async () => {
  const store = new Map()
  const ctx = createFixture({
    initialTab: 'golive',
    winSetup: (win) => {
      win.localStorage = createFakeStorage(store)
    }
  })
  await ctx.screen.start()
  const root = ctx.screen.getElement()
  const goliveToggle = root.querySelector('[data-chat-toggle="golive"]')
  const whatsappToggle = root.querySelector('[data-chat-toggle="whatsapp"]')
  const goliveTab = root.querySelector('[data-chat-tab="golive"]')
  const whatsappTab = root.querySelector('[data-chat-tab="whatsapp"]')
  const golivePanel = root.querySelector('[data-chat-panel="golive"]')

  // Erro ativo na aba que será desligada é limpo junto com o estado da partição.
  ctx.screen.handleLoadError({
    partition: 'persist:golive',
    kind: 'load',
    reason: 'timeout',
    message: 'Tempo esgotado'
  })
  assert.notEqual(ctx.screen.getError('golive'), null)

  goliveToggle.click()
  await flushPromises()
  assert.equal(ctx.screen.getState().services.golive, false)
  assert.equal(store.get(CHAT_SERVICE_PREF_KEYS.golive), 'false')
  assert.equal(goliveToggle.getAttribute('aria-checked'), 'false')
  assert.equal(ctx.screen.getState().activeTabId, 'whatsapp')
  assert.equal(whatsappTab.disabled, false)
  assert.equal(goliveTab.disabled, true)
  assert.equal(golivePanel.dataset.chatActive, 'false')
  assert.equal(golivePanel.hasAttribute('inert'), true)
  assert.equal(ctx.screen.getError('golive'), null)
  const ensures = ctx.calls.filter((call) => call.command === CHAT_COMMANDS.ensure)
  assert.deepEqual(
    ensures.map((call) => call.args.partition),
    ['persist:golive', 'persist:whatsapp']
  )
  assert.equal(
    ctx.calls.some(
      (call) =>
        call.command === CHAT_COMMANDS.setVisible &&
        call.args.args.partition === 'persist:golive' &&
        call.args.args.visible === false
    ),
    true
  )

  // Desliga o WhatsApp também: nenhum serviço ativo, nenhuma nova criação.
  whatsappToggle.click()
  await flushPromises()
  assert.equal(ctx.screen.getState().services.whatsapp, false)
  assert.equal(ctx.screen.getState().activeTabId, null)
  assert.equal(ctx.screen.getActiveTab(), null)
  assert.equal(root.querySelector('[data-chat-subtitle]').textContent, 'Nenhum serviço ativo')
  assert.equal(whatsappTab.disabled, true)
  assert.equal(goliveTab.disabled, true)
  assert.equal(root.querySelector('[data-chat-panel="whatsapp"]').dataset.chatActive, 'false')
  assert.equal(callCount(ctx.calls, CHAT_COMMANDS.ensure), 2)
  assert.equal(await ctx.screen.activateTab('golive'), false)
  assert.equal(await ctx.screen.activateTab('whatsapp'), false)
  assert.equal(callCount(ctx.calls, CHAT_COMMANDS.ensure), 2)

  // Religar sem aba ativa ativa automaticamente e cria o WebView sob demanda.
  goliveToggle.click()
  await flushPromises()
  assert.equal(ctx.screen.getState().services.golive, true)
  assert.equal(ctx.screen.getState().activeTabId, 'golive')
  const ensureCalls = ctx.calls.filter((call) => call.command === CHAT_COMMANDS.ensure)
  assert.equal(ensureCalls.length, 3)
  assert.deepEqual(ensureCalls[2].args, { partition: 'persist:golive' })
  ctx.screen.destroy()
})

test('preferências persistidas decidem a aba inicial e impedem criar serviço desligado', async () => {
  const store = new Map([[CHAT_SERVICE_PREF_KEYS.golive, 'false']])
  const ctx = createFixture({
    initialTab: 'golive',
    winSetup: (win) => {
      win.localStorage = createFakeStorage(store)
    }
  })
  assert.equal(await ctx.screen.start(), true)
  assert.equal(ctx.screen.getState().activeTabId, 'whatsapp')
  assert.deepEqual(ctx.screen.getState().services, { golive: false, whatsapp: true })
  assert.deepEqual(
    ctx.calls
      .filter((call) => call.command === CHAT_COMMANDS.ensure)
      .map((call) => call.args.partition),
    ['persist:whatsapp']
  )
  assert.equal(
    ctx.calls.some(
      (call) =>
        call.command === CHAT_COMMANDS.errorStateGet &&
        call.args?.partition === 'persist:golive'
    ),
    false
  )
  const root = ctx.screen.getElement()
  assert.equal(root.querySelector('[data-chat-toggle="golive"]').getAttribute('aria-checked'), 'false')
  assert.equal(root.querySelector('[data-chat-tab="golive"]').disabled, true)
  ctx.screen.destroy()

  const bothOff = new Map([
    [CHAT_SERVICE_PREF_KEYS.golive, 'false'],
    [CHAT_SERVICE_PREF_KEYS.whatsapp, 'false']
  ])
  const offCtx = createFixture({
    winSetup: (win) => {
      win.localStorage = createFakeStorage(bothOff)
    }
  })
  assert.equal(await offCtx.screen.start(), true)
  assert.equal(offCtx.screen.getState().activeTabId, null)
  assert.deepEqual(offCtx.screen.getState().services, { golive: false, whatsapp: false })
  assert.equal(callCount(offCtx.calls, CHAT_COMMANDS.ensure), 0)
  assert.equal(callCount(offCtx.calls, CHAT_COMMANDS.setBounds), 0)
  const offRoot = offCtx.screen.getElement()
  assert.equal(offRoot.querySelector('[data-chat-subtitle]').textContent, 'Nenhum serviço ativo')
  assert.equal(offRoot.querySelector('[data-chat-tab="golive"]').disabled, true)
  assert.equal(offRoot.querySelector('[data-chat-tab="whatsapp"]').disabled, true)
  assert.equal(
    offRoot.querySelector('[data-chat-panel="golive"]').getAttribute('aria-hidden'),
    'true'
  )
  offCtx.screen.destroy()
})

test('serviço desligado ignora não lidas/eventos e falha do espelho no backend é tolerada', async () => {
  const store = new Map()
  const ctx = createFixture({
    winSetup: (win) => {
      win.localStorage = createFakeStorage(store)
    },
    overrides: {
      [CHAT_COMMANDS.setWhatsAppPrefs]: () => {
        throw new Error('preferência indisponível')
      }
    }
  })
  await ctx.screen.start()
  const root = ctx.screen.getElement()
  const whatsappToggle = root.querySelector('[data-chat-toggle="whatsapp"]')
  whatsappToggle.click()
  await flushPromises()
  assert.equal(ctx.screen.getState().services.whatsapp, false)
  assert.equal(store.get(CHAT_SERVICE_PREF_KEYS.whatsapp), 'false')

  // Eventos de não lidas do serviço desligado são ignorados (badge/som zerados).
  ctx.bus.emit(CHAT_WHATSAPP_UNREAD_EVENT, { count: 4, hasUnread: true })
  assert.deepEqual(ctx.screen.getUnreadState().whatsapp, { count: 0, hasUnread: false })
  const whatsappBadge = root
    .querySelector('[data-chat-tab="whatsapp"]')
    .querySelector('.kolnd-chat-tab-badge')
  assert.equal(whatsappBadge.hidden, true)

  // Ligar de novo com backend falhando mantém o toggle local (best-effort).
  whatsappToggle.click()
  await flushPromises()
  assert.equal(ctx.screen.getState().services.whatsapp, true)
  assert.equal(store.get(CHAT_SERVICE_PREF_KEYS.whatsapp), 'true')

  // Go Live desligado zera as não lidas e o badge externo.
  ctx.bus.emit(CHAT_UNREAD_EVENT, { count: 2, hasUnread: true })
  assert.equal(ctx.screen.getUnreadState().golive.count, 2)
  const goliveToggle = root.querySelector('[data-chat-toggle="golive"]')
  goliveToggle.click()
  await flushPromises()
  assert.equal(ctx.screen.getState().services.golive, false)
  assert.deepEqual(ctx.screen.getUnreadState().golive, { count: 0, hasUnread: false })
  ctx.screen.setPageActive(false)
  assert.equal(ctx.screen.getChatTabBadge(), null)
  assert.equal(ctx.screen.getChatTabAriaLabel(), 'Chat')
  ctx.screen.setPageActive(true)
  ctx.screen.destroy()
})

test('navegação por teclado das abas ignora serviço desligado', async () => {
  const ctx = createFixture({
    winSetup: (win) => {
      win.localStorage = createFakeStorage()
    }
  })
  await ctx.screen.start()
  const root = ctx.screen.getElement()
  root.querySelector('[data-chat-toggle="whatsapp"]').click()
  await flushPromises()
  const goliveTab = root.querySelector('[data-chat-tab="golive"]')
  const whatsappTab = root.querySelector('[data-chat-tab="whatsapp"]')
  assert.equal(whatsappTab.disabled, true)
  const arrow = goliveTab.dispatch('keydown', { key: 'ArrowRight' })
  assert.equal(arrow.defaultPrevented, true)
  await flushPromises()
  assert.equal(ctx.screen.getState().activeTabId, 'golive')
  assert.equal(ctx.doc.activeElement, goliveTab)
  // Teclado numa aba desligada não navega nem ativa.
  assert.equal(whatsappTab.dispatch('keydown', { key: 'ArrowLeft' }).defaultPrevented, false)
  assert.equal(await ctx.screen.activateTab('whatsapp'), false)
  assert.equal(ctx.screen.getState().activeTabId, 'golive')
  // Setas/Home/End com só uma aba ligada continuam nela.
  assert.equal(goliveTab.dispatch('keydown', { key: 'End' }).defaultPrevented, true)
  await flushPromises()
  assert.equal(ctx.screen.getState().activeTabId, 'golive')
  ctx.screen.destroy()
})

test('login do Go Live: sem sessão o guest abre na aba ativa e o fluxo normal continua', async () => {
  // Sem `lastPath` o backend cria o guest já na tela de login (`/login`).
  const loginCtx = createFixture({ data: { prefs: { lastPath: '' } } })
  assert.equal(await loginCtx.screen.start(), true)
  const root = loginCtx.screen.getElement()
  const panel = root.querySelector('[data-chat-panel="golive"]')
  const host = root.querySelector('[data-chat-host="persist:golive"]')
  assert.equal(loginCtx.screen.getState().activeTabId, 'golive')
  assert.equal(loginCtx.screen.getState().lastPath, '')
  assert.equal(loginCtx.screen.getError('golive'), null)
  assert.equal(panel.dataset.chatActive, 'true')
  assert.equal(panel.hasAttribute('inert'), false)
  assert.equal(host.dataset.chatOrigin, 'https://golive.nemtudo.me')
  // O guest de login é criado e posicionado/visível (não fica bloqueado).
  const ensures = loginCtx.calls.filter((call) => call.command === CHAT_COMMANDS.ensure)
  assert.deepEqual(ensures.map((call) => call.args), [{ partition: 'persist:golive' }])
  const bounds = loginCtx.calls.filter((call) => call.command === CHAT_COMMANDS.setBounds)
  assert.equal(bounds.length, 1)
  assert.equal(bounds[0].args.args.partition, 'persist:golive')
  assert.equal(bounds[0].args.args.visible, true)
  // Eventos de carga da tela de login (backend) não geram erro nem overlay.
  loginCtx.screen.handleLoadState({ partition: 'persist:golive', state: 'loading' })
  assert.equal(loginCtx.screen.getState().loadingMessage, 'Carregando Chat do Go Live…')
  assert.equal(root.querySelector('[data-chat-error="persist:golive"]').hidden, true)
  loginCtx.screen.handleLoadState({ partition: 'persist:golive', state: 'loaded' })
  assert.equal(loginCtx.screen.getState().loadingMessage, '')
  assert.equal(loginCtx.screen.getState().loadStates['persist:golive'], 'loaded')
  loginCtx.screen.destroy()

  // Depois do login, a próxima montagem restaura o último caminho válido.
  const loggedCtx = createFixture({ data: { prefs: { lastPath: '/groups' } } })
  assert.equal(await loggedCtx.screen.start(), true)
  assert.equal(loggedCtx.screen.getState().activeTabId, 'golive')
  assert.equal(loggedCtx.screen.getState().lastPath, '/groups')
  assert.equal(callCount(loggedCtx.calls, CHAT_COMMANDS.ensure), 1)
  assert.equal(loggedCtx.screen.getError('golive'), null)
  loggedCtx.screen.destroy()

  // Com `lastPath` válido (sala), a tela continua normal e o backend usa o
  // gate de login para retomar a sala via `?next=`.
  const roomCtx = createFixture({ data: { prefs: { lastPath: '/rooms/42' } } })
  assert.equal(await roomCtx.screen.start(), true)
  assert.equal(roomCtx.screen.getState().lastPath, '/rooms/42')
  assert.equal(roomCtx.screen.getState().activeTabId, 'golive')
  assert.equal(await roomCtx.screen.retryLoad('golive'), true)
  assert.deepEqual(
    roomCtx.calls.filter((call) => call.command === CHAT_COMMANDS.loadRetry).map((call) => call.args),
    [{ partition: 'persist:golive' }]
  )
  roomCtx.screen.destroy()
})
