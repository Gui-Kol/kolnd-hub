// Testes de lógica pura da tela Chat/WebView2 (Task 17) — sem DOM, via `node --test`.

import test from 'node:test'
import assert from 'node:assert/strict'

import {
  CHAT_BOUNDS_LIMIT,
  CHAT_COMMANDS,
  CHAT_PARTITION_GOLIVE,
  CHAT_PARTITION_IDS,
  CHAT_PARTITION_WHATSAPP,
  CHAT_TABS,
  buildBoundsPayload,
  buildVisiblePayload,
  computeWebviewBounds,
  createTauriInvoke,
  getChatTab,
  isChatPartition,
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
      clearSession: 'chat_clear_session'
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
