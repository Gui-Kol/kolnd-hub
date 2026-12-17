// Testes de lógica pura da acessibilidade do Chat (Task 21) — sem DOM,
// via `node --test`.

import test from 'node:test'
import assert from 'node:assert/strict'

import {
  CHAT_HEADING_TEXT,
  CHAT_MENU_ITEMS,
  CHAT_MUTE_LABELS,
  CHAT_OPTIONS_LABEL,
  CHAT_OPTIONS_MENU_LABEL,
  CHAT_TABS,
  CHAT_TOOLBAR_LABEL,
  CHAT_ZOOM_GROUP_LABEL,
  CHAT_ZOOM_MAX,
  CHAT_ZOOM_MIN,
  CHAT_ZOOM_STEP,
  buildBoundsPayload,
  chatLoadingMessage,
  chatZoomPercent,
  chatZoomResetLabel,
  normalizeChatZoom,
  resolveChatHostA11y,
  resolveMenuNavigation,
  resolveMuteControl,
  resolvePanelA11y,
  resolveTablistNavigation,
  stepChatZoom
} from './chatScreen.mjs'

test('webview tem nome explícito em pt-BR sem role="application"', () => {
  const golive = resolveChatHostA11y(CHAT_TABS[0])
  assert.deepEqual(golive, {
    role: 'region',
    ariaLabel: 'Chat do Go Live',
    title: 'Chat do Go Live'
  })
  const whatsapp = resolveChatHostA11y(CHAT_TABS[1])
  assert.equal(whatsapp.role, 'region')
  assert.equal(whatsapp.ariaLabel, 'Chat do WhatsApp Web')
  assert.equal(whatsapp.title, 'Chat do WhatsApp Web')
  assert.notEqual(golive.role, 'application')
  assert.notEqual(whatsapp.role, 'application')

  // Entrada inválida cai em nome seguro, nunca em role="application".
  assert.equal(resolveChatHostA11y(null).ariaLabel, 'Chat')
  assert.equal(resolveChatHostA11y({ webviewLabel: '   ' }).title, 'Chat')
})

test('região <h1> e rótulos fixos da toolbar ficam em pt-BR', () => {
  assert.equal(CHAT_HEADING_TEXT, 'Chat')
  assert.equal(CHAT_TOOLBAR_LABEL, 'Controles do Chat')
  assert.equal(CHAT_ZOOM_GROUP_LABEL, 'Zoom do Chat')
  assert.equal(CHAT_OPTIONS_LABEL, 'Mais opções')
  assert.equal(CHAT_OPTIONS_MENU_LABEL, 'Mais opções do Chat')
})

test('painel inativo vira inert + aria-hidden sem display:none', () => {
  assert.deepEqual(resolvePanelA11y(true), {
    active: true,
    inert: false,
    ariaHidden: null
  })
  assert.deepEqual(resolvePanelA11y(false), {
    active: false,
    inert: true,
    ariaHidden: 'true'
  })
  assert.deepEqual(resolvePanelA11y(undefined), {
    active: false,
    inert: true,
    ariaHidden: 'true'
  })
})

test('mudo tem aria-pressed e rótulo de ação coerente', () => {
  const on = resolveMuteControl(true)
  assert.equal(on.muted, false)
  assert.equal(on.ariaPressed, 'false')
  assert.equal(on.ariaLabel, CHAT_MUTE_LABELS.unmuted)
  assert.equal(on.title, CHAT_MUTE_LABELS.unmuted)
  assert.match(on.ariaLabel, /Silenciar/)

  const muted = resolveMuteControl(false)
  assert.equal(muted.muted, true)
  assert.equal(muted.ariaPressed, 'true')
  assert.equal(muted.ariaLabel, CHAT_MUTE_LABELS.muted)
  assert.match(muted.ariaLabel, /Ativar/)

  // Valor não booleano estrito cai em "não mudo".
  assert.equal(resolveMuteControl('false').muted, false)
})

test('navegação de abas por setas/Home/End faz foco roving circular', () => {
  assert.equal(resolveTablistNavigation('ArrowRight', 0, 2), 1)
  assert.equal(resolveTablistNavigation('ArrowRight', 1, 2), 0)
  assert.equal(resolveTablistNavigation('ArrowLeft', 0, 2), 1)
  assert.equal(resolveTablistNavigation('ArrowLeft', 1, 2), 0)
  assert.equal(resolveTablistNavigation('Home', 1, 2), 0)
  assert.equal(resolveTablistNavigation('End', 0, 2), 1)
  for (const key of ['Tab', 'Enter', ' ', 'Escape', 'ArrowDown']) {
    assert.equal(resolveTablistNavigation(key, 0, 2), null, `tecla: ${key}`)
  }
  assert.equal(resolveTablistNavigation('ArrowRight', 0, 0), null)
  assert.equal(resolveTablistNavigation('ArrowRight', 5, 2), null)
  assert.equal(resolveTablistNavigation('ArrowRight', -1, 2), null)
})

test('navegação do menu Mais opções cobre setas/Home/End', () => {
  assert.equal(resolveMenuNavigation('ArrowDown', -1, 3), 0)
  assert.equal(resolveMenuNavigation('ArrowDown', 0, 3), 1)
  assert.equal(resolveMenuNavigation('ArrowDown', 2, 3), 0)
  assert.equal(resolveMenuNavigation('ArrowUp', -1, 3), 2)
  assert.equal(resolveMenuNavigation('ArrowUp', 0, 3), 2)
  assert.equal(resolveMenuNavigation('ArrowUp', 1, 3), 0)
  assert.equal(resolveMenuNavigation('Home', 2, 3), 0)
  assert.equal(resolveMenuNavigation('End', 0, 3), 2)
  for (const key of ['Tab', 'Enter', ' ', 'Escape', 'a']) {
    assert.equal(resolveMenuNavigation(key, 0, 3), null, `tecla: ${key}`)
  }
  assert.equal(resolveMenuNavigation('ArrowDown', 0, 0), null)
  // Fora da faixa é tratado como "sem item atual".
  assert.equal(resolveMenuNavigation('ArrowDown', 9, 3), 0)
})

test('menu Mais opções traz ações pt-BR reais do Chat', () => {
  assert.deepEqual(
    CHAT_MENU_ITEMS.map((item) => [item.id, item.label]),
    [
      ['reload', 'Recarregar'],
      ['restart', 'Reiniciar Chat'],
      ['open-browser', 'Abrir no navegador'],
      ['clear-session', 'Limpar sessão do Chat']
    ]
  )
  assert.equal(CHAT_MENU_ITEMS[3].danger, true)
  assert.equal(
    CHAT_MENU_ITEMS.slice(0, 3).some((item) => item.danger),
    false
  )
})

test('zoom normaliza 50%–200%, arredonda e anuncia o valor atual', () => {
  assert.equal(CHAT_ZOOM_MIN, 0.5)
  assert.equal(CHAT_ZOOM_MAX, 2)
  assert.equal(CHAT_ZOOM_STEP, 0.1)
  assert.equal(normalizeChatZoom(Number.NaN), 1)
  assert.equal(normalizeChatZoom(undefined), 1)
  assert.equal(normalizeChatZoom(0.1), 0.5)
  assert.equal(normalizeChatZoom(5), 2)
  assert.equal(normalizeChatZoom(1.04), 1)
  assert.equal(normalizeChatZoom(1.06), 1.1)
  assert.equal(chatZoomPercent(1.1), 110)
  assert.equal(stepChatZoom(1, 1), 1.1)
  assert.equal(stepChatZoom(0.5, -1), 0.5)
  assert.equal(stepChatZoom(2, 1), 2)
  assert.equal(stepChatZoom(1.1, 2), 1.3)
  assert.equal(stepChatZoom(1, 0), 1)
  assert.equal(chatZoomResetLabel(1.2), 'Zoom atual: 120%. Restaurar para 100%')
})

test('zoom viaja no payload estrito de geometria e é validado', () => {
  const bounds = { x: 0, y: 0, width: 320, height: 240, visible: true }
  assert.deepEqual(buildBoundsPayload('persist:golive', bounds, true, 1.2), {
    partition: 'persist:golive',
    x: 0,
    y: 0,
    width: 320,
    height: 240,
    visible: true,
    zoom: 1.2
  })
  // Sem zoom o payload continua idêntico ao contrato anterior.
  assert.deepEqual(buildBoundsPayload('persist:golive', bounds, true), {
    partition: 'persist:golive',
    x: 0,
    y: 0,
    width: 320,
    height: 240,
    visible: true
  })
  // Arredonda para uma casa decimal.
  assert.equal(buildBoundsPayload('persist:golive', bounds, true, 1.06).zoom, 1.1)
  for (const zoom of [0.49, 2.01, Number.NaN, Infinity, '1', null]) {
    assert.equal(
      buildBoundsPayload('persist:golive', bounds, true, zoom),
      null,
      `zoom: ${String(zoom)}`
    )
  }
})

test('região viva de carregamento descreve o guest ativo em pt-BR', () => {
  const golive = CHAT_TABS[0]
  const whatsapp = CHAT_TABS[1]
  assert.equal(chatLoadingMessage(golive, 'loading'), 'Carregando Chat do Go Live…')
  assert.equal(
    chatLoadingMessage(whatsapp, 'retrying'),
    'Tentando carregar Chat do WhatsApp Web novamente…'
  )
  assert.equal(chatLoadingMessage(golive, 'loaded'), '')
  assert.equal(chatLoadingMessage(golive, 'error'), '')
  assert.equal(chatLoadingMessage(golive, 'idle'), '')
  assert.equal(chatLoadingMessage(null, 'loading'), '')
})
