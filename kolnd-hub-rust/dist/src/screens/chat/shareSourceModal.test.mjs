// Testes de lógica pura do modal seletor de fontes do Chat (Task 18) — sem
// DOM, via `node --test`.

import test from 'node:test'
import assert from 'node:assert/strict'

import {
  SHARE_MAX_ICON_CHARS,
  SHARE_MAX_THUMBNAIL_CHARS,
  buildShareChoice,
  isSafeImageDataUrl,
  pickDefaultSource,
  resolveRovingIndex,
  shouldShowAudioOption,
  splitDisplaySources
} from './shareSourceModal.mjs'

const SCREEN_1 = { id: 'screen:0', name: 'Tela 1', isScreen: true }
const SCREEN_2 = { id: 'screen:1', name: 'Tela 2', isScreen: true }
const WINDOW_1 = { id: 'window:10', name: 'Janela A', isScreen: false }

test('isSafeImageDataUrl aceita apenas data:image dentro do limite', () => {
  assert.equal(isSafeImageDataUrl('data:image/png;base64,AAAA', SHARE_MAX_THUMBNAIL_CHARS), true)
  assert.equal(isSafeImageDataUrl('data:image/png;base64,AAAA', SHARE_MAX_ICON_CHARS), true)
  for (const value of [
    null,
    undefined,
    1,
    {},
    '',
    'https://example.com/x.png',
    'javascript:alert(1)',
    'data:text/html;base64,AAAA',
    'data:image/png;base64,AA AA',
    'data:image/png;base64,AA\nAA'
  ]) {
    assert.equal(isSafeImageDataUrl(value, SHARE_MAX_THUMBNAIL_CHARS), false, String(value))
  }
  const huge = `data:image/png;base64,${'A'.repeat(SHARE_MAX_ICON_CHARS)}`
  assert.equal(isSafeImageDataUrl(huge, SHARE_MAX_ICON_CHARS), false)
})

test('splitDisplaySources separa Telas e Janelas preservando a ordem', () => {
  const { screens, windows } = splitDisplaySources([SCREEN_1, WINDOW_1, SCREEN_2])
  assert.deepEqual(
    screens.map((source) => source.id),
    ['screen:0', 'screen:1']
  )
  assert.deepEqual(
    windows.map((source) => source.id),
    ['window:10']
  )
  assert.deepEqual(splitDisplaySources(null), { screens: [], windows: [] })
  // Itens sem id válido são ignorados.
  const filtered = splitDisplaySources([null, { id: '' }, { id: 'x', isScreen: true }])
  assert.deepEqual(
    filtered.screens.map((source) => source.id),
    ['x']
  )
})

test('pickDefaultSource prefere a primeira tela e cai para a primeira janela', () => {
  assert.equal(pickDefaultSource([WINDOW_1, SCREEN_1, SCREEN_2])?.id, 'screen:0')
  assert.equal(pickDefaultSource([WINDOW_1, { id: 'window:2', isScreen: false }])?.id, 'window:10')
  assert.equal(pickDefaultSource([]), null)
  assert.equal(pickDefaultSource(null), null)
})

test('resolveRovingIndex navega com setas, Home e End sem sair do grupo', () => {
  assert.equal(resolveRovingIndex({ index: 0, count: 3, key: 'ArrowRight' }), 1)
  assert.equal(resolveRovingIndex({ index: 0, count: 3, key: 'ArrowDown' }), 1)
  assert.equal(resolveRovingIndex({ index: 2, count: 3, key: 'ArrowLeft' }), 1)
  assert.equal(resolveRovingIndex({ index: 2, count: 3, key: 'ArrowUp' }), 1)
  assert.equal(resolveRovingIndex({ index: 1, count: 3, key: 'ArrowRight' }), 2)
  assert.equal(resolveRovingIndex({ index: 2, count: 3, key: 'ArrowRight' }), 0)
  assert.equal(resolveRovingIndex({ index: 0, count: 3, key: 'ArrowLeft' }), 2)
  assert.equal(resolveRovingIndex({ index: 1, count: 3, key: 'Home' }), 0)
  assert.equal(resolveRovingIndex({ index: 1, count: 3, key: 'End' }), 2)
  assert.equal(resolveRovingIndex({ index: 1, count: 3, key: 'Enter' }), null)
  assert.equal(resolveRovingIndex({ index: 1, count: 3, key: 'Tab' }), null)
  assert.equal(resolveRovingIndex({ index: 0, count: 0, key: 'ArrowRight' }), null)
  assert.equal(resolveRovingIndex({ index: 5, count: 3, key: 'ArrowRight' }), null)
  assert.equal(resolveRovingIndex({ index: '0', count: 3, key: 'ArrowRight' }), null)
  assert.equal(resolveRovingIndex({ index: 0, count: 1, key: 'ArrowRight' }), 0)
})

test('buildShareChoice devolve null ao cancelar e limita áudio ao loopback', () => {
  assert.deepEqual(buildShareChoice({ sourceId: null, audio: true, audioAvailable: true }), {
    sourceId: null,
    audio: false
  })
  assert.deepEqual(buildShareChoice({ sourceId: '', audio: true, audioAvailable: true }), {
    sourceId: null,
    audio: false
  })
  assert.deepEqual(buildShareChoice({ sourceId: 'screen:0', audio: true, audioAvailable: true }), {
    sourceId: 'screen:0',
    audio: true
  })
  // Sem loopback (não-Windows), áudio nunca é marcado, mesmo se pedido.
  assert.deepEqual(buildShareChoice({ sourceId: 'screen:0', audio: true, audioAvailable: false }), {
    sourceId: 'screen:0',
    audio: false
  })
  assert.deepEqual(buildShareChoice({ sourceId: 'window:1', audio: false, audioAvailable: true }), {
    sourceId: 'window:1',
    audio: false
  })
  assert.deepEqual(buildShareChoice(), { sourceId: null, audio: false })
})

test('shouldShowAudioOption só aceita loopback declarado como booleano true', () => {
  assert.equal(shouldShowAudioOption({ audioAvailable: true }), true)
  assert.equal(shouldShowAudioOption({ audioAvailable: false }), false)
  assert.equal(shouldShowAudioOption({ audioAvailable: 'true' }), false)
  assert.equal(shouldShowAudioOption(null), false)
  assert.equal(shouldShowAudioOption({}), false)
})
