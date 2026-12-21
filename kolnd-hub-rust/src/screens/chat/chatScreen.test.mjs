// Testes de lógica pura da tela Chat/WebView2 (Task 17) — sem DOM, via `node --test`.

import test from 'node:test'
import assert from 'node:assert/strict'

import {
  CHAT_BOUNDS_LIMIT,
  CHAT_COMMANDS,
  CHAT_PARTITION_GOLIVE,
  CHAT_PARTITION_IDS,
  CHAT_PARTITION_WHATSAPP,
  CHAT_SERVICE_DEFAULT_ENABLED,
  CHAT_SERVICE_PREF_KEYS,
  CHAT_TABS,
  buildBoundsPayload,
  buildVisiblePayload,
  computeWebviewBounds,
  createTauriInvoke,
  getChatTab,
  isChatPartition,
  loadChatServicePrefs,
  parseChatServicePreference,
  resolveEnabledTabNavigation,
  resolveServiceToggleControl,
  saveChatServicePref,
  unwrapIpcResponse
} from './chatScreen.mjs'

test('partições e abas seguem o contrato do backend', () => {
  assert.equal(CHAT_PARTITION_GOLIVE, 'persist:golive')
  assert.equal(CHAT_PARTITION_WHATSAPP, 'persist:whatsapp')
  assert.deepEqual([...CHAT_PARTITION_IDS], ['persist:golive', 'persist:whatsapp'])
  assert.deepEqual(
    CHAT_TABS.map((tab) => [tab.id, tab.partition, tab.origin]),
    [
      ['golive', 'persist:golive', 'https://golive.nemtudo.me'],
      ['whatsapp', 'persist:whatsapp', 'https://web.whatsapp.com']
    ]
  )
  assert.deepEqual(
    { ...CHAT_COMMANDS },
    {
      ensure: 'chat_webview_ensure',
      setBounds: 'chat_webview_set_bounds',
      setVisible: 'chat_webview_set_visible',
      inspectAllowed: 'chat_inspect_allowed',
      openDevtools: 'chat_open_devtools',
      prefsGet: 'chat_prefs_get',
      unreadGet: 'chat_unread_get',
      errorStateGet: 'chat_error_state_get',
      loadRetry: 'chat_load_retry',
      restart: 'chat_restart',
      openInBrowser: 'chat_open_in_browser',
      goHome: 'chat_go_home',
      clearSession: 'chat_clear_session',
      setWhatsAppPrefs: 'chat_set_whatsapp_prefs'
    }
  )
  assert.equal(CHAT_BOUNDS_LIMIT, 100000)
})

test('getChatTab aceita id, partição e recusa o resto', () => {
  assert.equal(getChatTab('golive')?.partition, CHAT_PARTITION_GOLIVE)
  assert.equal(getChatTab('whatsapp')?.partition, CHAT_PARTITION_WHATSAPP)
  assert.equal(getChatTab('persist:golive')?.id, 'golive')
  assert.equal(getChatTab('persist:whatsapp')?.id, 'whatsapp')
  for (const value of ['', 'outra', 'PERSIST:GOLIVE', ' persist:golive', null, 1, {}]) {
    assert.equal(getChatTab(value), null, `valor: ${String(value)}`)
  }
})

test('isChatPartition usa allowlist fechada', () => {
  assert.equal(isChatPartition('persist:golive'), true)
  assert.equal(isChatPartition('persist:whatsapp'), true)
  for (const value of ['golive', 'persist:outra', 'persist:golive ', '', null, 1]) {
    assert.equal(isChatPartition(value), false, `valor: ${String(value)}`)
  }
})

test('computeWebviewBounds converte o retângulo e recorta pela viewport', () => {
  const viewport = { width: 1280, height: 800 }
  assert.deepEqual(
    computeWebviewBounds({ left: 240, top: 96, width: 900, height: 600 }, viewport),
    { x: 240, y: 96, width: 900, height: 600, visible: true }
  )

  // Recorta topo/esquerda negativos (placeholder parcialmente fora da tela).
  assert.deepEqual(
    computeWebviewBounds({ left: -40, top: -20, width: 300, height: 200 }, viewport),
    { x: 0, y: 0, width: 260, height: 180, visible: true }
  )

  // Recorta borda direita/inferior.
  assert.deepEqual(
    computeWebviewBounds({ left: 1000, top: 700, width: 400, height: 300 }, viewport),
    { x: 1000, y: 700, width: 280, height: 100, visible: true }
  )

  // Fora da viewport ou sem área não é visível.
  assert.deepEqual(
    computeWebviewBounds({ left: 1300, top: 10, width: 200, height: 100 }, viewport),
    { x: 1280, y: 10, width: 0, height: 100, visible: false }
  )
  assert.deepEqual(computeWebviewBounds({ left: 10, top: 10, width: 0, height: 100 }, viewport), {
    x: 10,
    y: 10,
    width: 0,
    height: 100,
    visible: false
  })

  // Arredonda valores fracionários (left/right e top/bottom separadamente).
  assert.deepEqual(
    computeWebviewBounds({ left: 10.4, top: 20.6, width: 100.4, height: 50.2 }, viewport),
    { x: 10, y: 21, width: 101, height: 50, visible: true }
  )
})

test('computeWebviewBounds recusa entrada inválida ou viewport degenerada', () => {
  const viewport = { width: 1280, height: 800 }
  for (const rect of [
    null,
    {},
    { left: 0, top: 0, width: Number.NaN, height: 10 },
    { left: 0, top: 0, width: 10, height: Number.POSITIVE_INFINITY },
    { left: '0', top: 0, width: 10, height: 10 }
  ]) {
    assert.equal(computeWebviewBounds(rect, viewport), null, `rect: ${JSON.stringify(rect)}`)
  }
  assert.equal(
    computeWebviewBounds({ left: 0, top: 0, width: 10, height: 10 }, { width: 0, height: 800 }),
    null
  )
  assert.equal(
    computeWebviewBounds({ left: 0, top: 0, width: 10, height: 10 }, { width: 800, height: 0 }),
    null
  )
})

test('buildBoundsPayload monta objeto estrito e recusa fora dos limites', () => {
  const bounds = { x: 12, y: 40, width: 640, height: 480, visible: true }
  assert.deepEqual(buildBoundsPayload('persist:golive', bounds, true), {
    partition: 'persist:golive',
    x: 12,
    y: 40,
    width: 640,
    height: 480,
    visible: true
  })
  assert.deepEqual(buildBoundsPayload('persist:whatsapp', bounds, false), {
    partition: 'persist:whatsapp',
    x: 12,
    y: 40,
    width: 640,
    height: 480,
    visible: false
  })
  assert.equal(buildBoundsPayload('golive', bounds, true), null)
  assert.equal(buildBoundsPayload('persist:golive', bounds, 'true'), null)
  assert.equal(buildBoundsPayload('persist:golive', { ...bounds, width: -1 }, true), null)
  assert.equal(
    buildBoundsPayload('persist:golive', { ...bounds, height: CHAT_BOUNDS_LIMIT + 1 }, true),
    null
  )
  assert.equal(buildBoundsPayload('persist:golive', { ...bounds, x: Number.NaN }, true), null)
  assert.equal(buildBoundsPayload('persist:golive', null, true), null)
})

test('buildVisiblePayload monta objeto estrito', () => {
  assert.deepEqual(buildVisiblePayload('persist:whatsapp', false), {
    partition: 'persist:whatsapp',
    visible: false
  })
  assert.equal(buildVisiblePayload('outra', false), null)
  assert.equal(buildVisiblePayload('persist:golive', 0), null)
})

test('unwrapIpcResponse devolve data ou lança mensagem do backend', () => {
  assert.deepEqual(unwrapIpcResponse({ success: true, data: { origin: 'x' } }), { origin: 'x' })
  assert.equal(unwrapIpcResponse({ success: true }), undefined)
  assert.throws(
    () =>
      unwrapIpcResponse({ success: false, error: { code: 'not_allowed', message: 'Bloqueado' } }),
    /Bloqueado/
  )
  assert.throws(() => unwrapIpcResponse({ success: false }), /Não foi possível concluir a ação/)
  assert.throws(() => unwrapIpcResponse(null), /Resposta inválida/)
  assert.throws(() => unwrapIpcResponse([]), /Resposta inválida/)
})

test('toggles de serviço: padrão ligado e só false/0/off explícito desliga', () => {
  assert.equal(CHAT_SERVICE_DEFAULT_ENABLED, true)
  assert.deepEqual({ ...CHAT_SERVICE_PREF_KEYS }, {
    golive: 'kolnd.chat.golive.enabled',
    whatsapp: 'kolnd.chat.whatsapp.enabled'
  })
  for (const raw of [undefined, null, '', 'true', '1', 'on', 'lixo', true, 1, {}]) {
    assert.equal(parseChatServicePreference(raw), true, `raw: ${String(raw)}`)
  }
  for (const raw of [false, 'false', 'FALSE', ' false ', '0', 'off']) {
    assert.equal(parseChatServicePreference(raw), false, `raw: ${String(raw)}`)
  }
})

test('load/saveChatServicePref persistem no localStorage e toleram ausência/erro', () => {
  // Sem storage: ambos ligados por padrão e save devolve false.
  assert.deepEqual(loadChatServicePrefs({}), { golive: true, whatsapp: true })
  assert.equal(saveChatServicePref({}, 'golive', false), false)

  const store = new Map()
  const storage = {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => store.set(key, String(value))
  }
  const win = { localStorage: storage }
  assert.deepEqual(loadChatServicePrefs(win), { golive: true, whatsapp: true })
  assert.equal(saveChatServicePref(win, 'whatsapp', false), true)
  assert.equal(store.get(CHAT_SERVICE_PREF_KEYS.whatsapp), 'false')
  assert.deepEqual(loadChatServicePrefs(win), { golive: true, whatsapp: false })
  assert.equal(saveChatServicePref(win, 'persist:whatsapp', true), true)
  assert.equal(store.get(CHAT_SERVICE_PREF_KEYS.whatsapp), 'true')
  assert.equal(saveChatServicePref(win, 'nope', false), false)

  // localStorage lançando (SecurityError) cai no padrão ligado sem lançar.
  const throwingWin = {
    localStorage: {
      getItem: () => {
        throw new Error('bloqueado')
      },
      setItem: () => {
        throw new Error('bloqueado')
      }
    }
  }
  assert.deepEqual(loadChatServicePrefs(throwingWin), { golive: true, whatsapp: true })
  assert.equal(saveChatServicePref(throwingWin, 'golive', false), false)

  const getterThrows = {
    get localStorage() {
      throw new Error('sem acesso')
    }
  }
  assert.deepEqual(loadChatServicePrefs(getterThrows), { golive: true, whatsapp: true })
  assert.equal(saveChatServicePref(getterThrows, 'golive', false), false)
})

test('resolveServiceToggleControl gera switch acessível em pt-BR', () => {
  const goliveOn = resolveServiceToggleControl('golive', true)
  assert.equal(goliveOn.role, 'switch')
  assert.equal(goliveOn.ariaChecked, 'true')
  assert.equal(goliveOn.ariaLabel, 'Desativar o Chat do Go Live')
  assert.equal(goliveOn.state, 'on')
  assert.match(goliveOn.title, /ligado/)
  assert.equal(goliveOn.announcement, 'Chat do Go Live ligado')

  const whatsappOff = resolveServiceToggleControl('persist:whatsapp', false)
  assert.equal(whatsappOff.id, 'whatsapp')
  assert.equal(whatsappOff.role, 'switch')
  assert.equal(whatsappOff.ariaChecked, 'false')
  assert.equal(whatsappOff.ariaLabel, 'Ativar o Chat do WhatsApp Web')
  assert.equal(whatsappOff.state, 'off')
  assert.match(whatsappOff.title, /desligado/)
  assert.equal(whatsappOff.announcement, 'Chat do WhatsApp Web desligado')

  assert.equal(resolveServiceToggleControl('nope', true), null)
  assert.equal(resolveServiceToggleControl(null, true), null)
})

test('resolveEnabledTabNavigation ignora abas desligadas e trata bordas', () => {
  assert.equal(resolveEnabledTabNavigation('ArrowRight', 'golive', ['golive', 'whatsapp']), 'whatsapp')
  assert.equal(resolveEnabledTabNavigation('ArrowRight', 'whatsapp', ['golive', 'whatsapp']), 'golive')
  assert.equal(resolveEnabledTabNavigation('ArrowLeft', 'golive', ['golive', 'whatsapp']), 'whatsapp')
  assert.equal(resolveEnabledTabNavigation('Home', 'whatsapp', ['golive', 'whatsapp']), 'golive')
  assert.equal(resolveEnabledTabNavigation('End', 'golive', ['golive', 'whatsapp']), 'whatsapp')
  // Só uma aba ligada: setas continuam nela; aba atual desconhecida cai na ponta.
  assert.equal(resolveEnabledTabNavigation('ArrowRight', 'golive', ['golive']), 'golive')
  assert.equal(resolveEnabledTabNavigation('ArrowLeft', 'golive', ['golive']), 'golive')
  assert.equal(resolveEnabledTabNavigation('ArrowRight', null, ['whatsapp']), 'whatsapp')
  assert.equal(resolveEnabledTabNavigation('ArrowLeft', 'golive', ['whatsapp']), 'whatsapp')
  // Nenhuma aba ligada ou tecla inválida.
  assert.equal(resolveEnabledTabNavigation('ArrowRight', 'golive', []), null)
  assert.equal(resolveEnabledTabNavigation('ArrowRight', 'golive', null), null)
  assert.equal(resolveEnabledTabNavigation('Enter', 'golive', ['golive', 'whatsapp']), null)
})

test('createTauriInvoke prioriza __TAURI__.core.invoke e cai em __TAURI_INTERNALS__', () => {
  const calls = []
  const winGlobal = {
    __TAURI__: { core: { invoke: (command, args) => calls.push(['global', command, args]) } },
    __TAURI_INTERNALS__: {
      invoke: (command, args) => calls.push(['internals', command, args])
    }
  }
  const invokeGlobal = createTauriInvoke(winGlobal)
  invokeGlobal('cmd', { a: 1 })
  assert.deepEqual(calls, [['global', 'cmd', { a: 1 }]])

  const winInternals = {
    __TAURI_INTERNALS__: {
      invoke: (command, args) => calls.push(['internals', command, args])
    }
  }
  const invokeInternals = createTauriInvoke(winInternals)
  invokeInternals('cmd2')
  assert.deepEqual(calls[1], ['internals', 'cmd2', undefined])
  assert.equal(createTauriInvoke({}), null)
  assert.equal(createTauriInvoke(undefined), null)
})
