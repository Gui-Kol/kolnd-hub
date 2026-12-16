// Testes de lógica pura da mídia do Chat (Task 18) — sem DOM, via `node --test`.

import test from 'node:test'
import assert from 'node:assert/strict'

import {
  CHAT_DISPLAY_MAX_ICON_CHARS,
  CHAT_DISPLAY_MAX_SOURCES,
  CHAT_DISPLAY_MAX_THUMBNAIL_CHARS,
  CHAT_DISPLAY_THUMBNAIL_HEIGHT,
  CHAT_DISPLAY_THUMBNAIL_WIDTH,
  CHAT_MEDIA_COMMANDS,
  MEDIA_PERMISSION_KINDS,
  MEDIA_PERMISSION_STATES,
  buildDisplayResponseArgs,
  buildPermissionSetArgs,
  nextTogglePermissionState,
  normalizeChatDisplaySources,
  permissionStateLabel,
  permissionToggleLabel,
  sanitizeSourceName,
  validateDisplayRequestPayload,
  validateDisplayResolution,
  validateMediaStatus,
  validatePermissionSnapshot
} from './chatMedia.mjs'

const THUMB = 'data:image/png;base64,AAAA'

test('contrato de comandos e limites espelha o backend Rust', () => {
  assert.deepEqual(
    { ...CHAT_MEDIA_COMMANDS },
    {
      status: 'chat_media_status',
      permissionGet: 'chat_media_permission_get',
      permissionSet: 'chat_media_permission_set',
      listSources: 'chat_media_list_sources',
      respondDisplay: 'chat_media_respond_display'
    }
  )
  assert.equal(CHAT_DISPLAY_MAX_SOURCES, 50)
  assert.equal(CHAT_DISPLAY_THUMBNAIL_WIDTH, 320)
  assert.equal(CHAT_DISPLAY_THUMBNAIL_HEIGHT, 180)
  assert.equal(CHAT_DISPLAY_MAX_THUMBNAIL_CHARS, 512 * 1024)
  assert.equal(CHAT_DISPLAY_MAX_ICON_CHARS, 128 * 1024)
  assert.deepEqual([...MEDIA_PERMISSION_KINDS], ['microphone', 'camera'])
  assert.deepEqual([...MEDIA_PERMISSION_STATES], ['allowed', 'blocked', 'prompt'])
})

test('sanitizeSourceName colapsa controle/espaços e trunca em 120 com reticências', () => {
  assert.equal(sanitizeSourceName('  Tela   #1  ', true), 'Tela #1')
  assert.equal(sanitizeSourceName('A\tB\nC', false), 'A B C')
  assert.equal(sanitizeSourceName('', true), 'Tela')
  assert.equal(sanitizeSourceName('   ', false), 'Janela')
  assert.equal(sanitizeSourceName(null, false), 'Janela')
  const long = sanitizeSourceName('x'.repeat(200), false)
  assert.equal([...long].length, 120)
  assert.ok(long.endsWith('…'))
})

test('normalizeChatDisplaySources descarta lixo, duplica e limita a 50', () => {
  const input = [
    {
      id: ' screen:0 ',
      name: ' Tela  principal ',
      isScreen: true,
      thumbnailDataUrl: THUMB,
      displayId: ' 0 ',
      iconDataUrl: THUMB
    },
    { id: 'screen:0', name: 'Duplicada', isScreen: true },
    { id: '', name: 'Sem id', isScreen: false },
    {
      id: 'window:1',
      name: 'Janela\x07com controle',
      isScreen: false,
      thumbnailDataUrl: 'https://evil.example/x.png',
      iconDataUrl: 'javascript:alert(1)'
    },
    { id: 'window 2', name: 'Espaço no id', isScreen: false },
    {
      id: 'screen:1',
      name: '   ',
      isScreen: true,
      displayId: 'x',
      thumbnailDataUrl: `data:image/png;base64,${'A'.repeat(CHAT_DISPLAY_MAX_THUMBNAIL_CHARS - 'data:image/png;base64,'.length)}`,
      iconDataUrl: `data:image/png;base64,${'B'.repeat(CHAT_DISPLAY_MAX_ICON_CHARS - 'data:image/png;base64,'.length)}`
    }
  ]
  for (let index = 0; index < 80; index += 1) {
    input.push({ id: `window:${100 + index}`, name: `Janela ${index}`, isScreen: false })
  }
  const normalized = normalizeChatDisplaySources(input)
  assert.equal(normalized.length, CHAT_DISPLAY_MAX_SOURCES)
  assert.equal(normalized[0].id, 'screen:0')
  assert.equal(normalized[0].name, 'Tela principal')
  assert.equal(normalized[0].isScreen, true)
  assert.equal(normalized[0].thumbnailDataUrl, THUMB)
  assert.equal(normalized[0].iconDataUrl, THUMB)
  assert.equal(normalized[0].displayId, '0')
  assert.equal(normalized[0].thumbnailWidth, 320)
  assert.equal(normalized[0].thumbnailHeight, 180)

  assert.equal(normalized[1].id, 'window:1')
  assert.equal(normalized[1].name, 'Janela com controle')
  assert.equal(normalized[1].thumbnailDataUrl, null)
  assert.equal(normalized[1].iconDataUrl, null)
  assert.equal('displayId' in normalized[1], false)

  // displayId só aparece para telas e não vaza em janelas.
  const screen = normalized[2]
  assert.equal(screen.id, 'screen:1')
  assert.equal(screen.name, 'Tela')
  assert.equal(screen.displayId, 'x')
  // Data URLs no limite exato são mantidas (limite por tamanho total).
  assert.equal(screen.thumbnailDataUrl.length, CHAT_DISPLAY_MAX_THUMBNAIL_CHARS)
  assert.equal(screen.iconDataUrl.length, CHAT_DISPLAY_MAX_ICON_CHARS)

  // isScreen ausente deriva do prefixo.
  const derived = normalizeChatDisplaySources([{ id: 'screen:9', name: 'X' }])
  assert.equal(derived[0].isScreen, true)
  const invalid = normalizeChatDisplaySources('nada')
  assert.deepEqual(invalid, [])
})

test('validateDisplayRequestPayload aceita pedido válido e rejeita lixo', () => {
  const payload = validateDisplayRequestPayload({
    requestId: 'display-1',
    sources: [{ id: 'screen:0', name: 'Tela 1', isScreen: true, thumbnailDataUrl: THUMB }],
    audioAvailable: true
  })
  assert.equal(payload.requestId, 'display-1')
  assert.equal(payload.audioAvailable, true)
  assert.equal(payload.error, null)
  assert.equal(payload.sources.length, 1)

  const withError = validateDisplayRequestPayload({
    requestId: 'display-2',
    sources: [],
    audioAvailable: false,
    error: ' Nada disponível. '
  })
  assert.equal(withError.error, 'Nada disponível.')
  assert.equal(withError.audioAvailable, false)

  for (const bad of [
    null,
    'x',
    {},
    { requestId: '', sources: [], audioAvailable: false },
    { requestId: 'display 1', sources: [], audioAvailable: false },
    { requestId: 'display-1', sources: [], audioAvailable: 'true' },
    { requestId: 'display-1', sources: 'nao-array', audioAvailable: false }
  ]) {
    assert.throws(() => validateDisplayRequestPayload(bad), /seletor de tela/i)
  }
})

test('buildDisplayResponseArgs devolve null ao cancelar e só liga áudio com loopback', () => {
  assert.deepEqual(buildDisplayResponseArgs('display-1', null, true, true), {
    requestId: 'display-1',
    sourceId: null,
    audio: false
  })
  assert.deepEqual(buildDisplayResponseArgs('display-1', undefined, false, true), {
    requestId: 'display-1',
    sourceId: null,
    audio: false
  })
  assert.deepEqual(buildDisplayResponseArgs('display-1', 'screen:0', true, true), {
    requestId: 'display-1',
    sourceId: 'screen:0',
    audio: true
  })
  assert.deepEqual(buildDisplayResponseArgs('display-1', 'screen:0', true, false), {
    requestId: 'display-1',
    sourceId: 'screen:0',
    audio: false
  })
  assert.deepEqual(buildDisplayResponseArgs('display-1', 'window:2', false, true), {
    requestId: 'display-1',
    sourceId: 'window:2',
    audio: false
  })
  for (const requestId of ['', 'a b', 'x'.repeat(201), null]) {
    assert.throws(() => buildDisplayResponseArgs(requestId, 'screen:0', false, false))
  }
  for (const sourceId of ['', ' a', 'x'.repeat(257), 42]) {
    assert.throws(() => buildDisplayResponseArgs('display-1', sourceId, false, false))
  }
})

test('validateDisplayResolution confere cancelamento e escolha', () => {
  assert.deepEqual(
    validateDisplayResolution({
      requestId: 'display-1',
      sourceId: null,
      audio: false,
      cancelled: true
    }),
    { requestId: 'display-1', sourceId: null, audio: false, cancelled: true }
  )
  assert.deepEqual(
    validateDisplayResolution({
      requestId: 'display-1',
      sourceId: 'screen:0',
      audio: true,
      cancelled: false
    }),
    { requestId: 'display-1', sourceId: 'screen:0', audio: true, cancelled: false }
  )
  for (const bad of [
    null,
    {},
    { requestId: '', sourceId: null, audio: false, cancelled: true },
    { requestId: 'd', sourceId: 1, audio: false, cancelled: false },
    { requestId: 'd', sourceId: null, audio: false, cancelled: false },
    { requestId: 'd', sourceId: 'screen:0', audio: false, cancelled: true },
    { requestId: 'd', sourceId: null, audio: 'false', cancelled: true }
  ]) {
    assert.throws(() => validateDisplayResolution(bad), /compartilhamento/i)
  }
})

test('validatePermissionSnapshot e validateMediaStatus aceitam só contrato fechado', () => {
  assert.deepEqual(
    validatePermissionSnapshot({
      microphone: 'allowed',
      camera: 'blocked',
      loopbackAvailable: true
    }),
    { microphone: 'allowed', camera: 'blocked', loopbackAvailable: true }
  )
  for (const bad of [
    null,
    { microphone: 'denied', camera: 'prompt', loopbackAvailable: true },
    { microphone: 'prompt', camera: 'prompt', loopbackAvailable: 'true' },
    { microphone: 'prompt', camera: 'prompt' }
  ]) {
    assert.throws(() => validatePermissionSnapshot(bad), /permissões/i)
  }

  const status = validateMediaStatus({
    microphone: 'prompt',
    camera: 'prompt',
    loopbackAvailable: false,
    maxSources: 50,
    thumbnailWidth: 320,
    thumbnailHeight: 180,
    requestTimeoutMs: 30000
  })
  assert.equal(status.maxSources, 50)
  assert.equal(status.loopbackAvailable, false)
  for (const bad of [
    { microphone: 'prompt', camera: 'prompt', loopbackAvailable: false },
    {
      microphone: 'prompt',
      camera: 'prompt',
      loopbackAvailable: false,
      maxSources: '50',
      thumbnailWidth: 320,
      thumbnailHeight: 180,
      requestTimeoutMs: 30000
    },
    {
      microphone: 'prompt',
      camera: 'prompt',
      loopbackAvailable: false,
      maxSources: -1,
      thumbnailWidth: 320,
      thumbnailHeight: 180,
      requestTimeoutMs: 30000
    }
  ]) {
    assert.throws(() => validateMediaStatus(bad), /mídia/i)
  }
})

test('permissões: payload estrito, rótulos pt-BR e alternância permitido/bloqueado', () => {
  assert.deepEqual(buildPermissionSetArgs('microphone', 'allowed'), {
    kind: 'microphone',
    state: 'allowed'
  })
  assert.deepEqual(buildPermissionSetArgs('camera', 'prompt'), {
    kind: 'camera',
    state: 'prompt'
  })
  assert.throws(() => buildPermissionSetArgs('display', 'allowed'))
  assert.throws(() => buildPermissionSetArgs('camera', 'denied'))

  assert.equal(nextTogglePermissionState('prompt'), 'allowed')
  assert.equal(nextTogglePermissionState('blocked'), 'allowed')
  assert.equal(nextTogglePermissionState('allowed'), 'blocked')

  assert.equal(permissionToggleLabel('microphone', 'prompt'), 'Permitir microfone')
  assert.equal(permissionToggleLabel('microphone', 'blocked'), 'Permitir microfone')
  assert.equal(permissionToggleLabel('microphone', 'allowed'), 'Bloquear microfone')
  assert.equal(permissionToggleLabel('camera', 'allowed'), 'Bloquear câmera')
  assert.equal(permissionToggleLabel('camera', 'prompt'), 'Permitir câmera')

  assert.equal(permissionStateLabel('allowed'), 'Permitido')
  assert.equal(permissionStateLabel('blocked'), 'Bloqueado')
  assert.equal(permissionStateLabel('prompt'), 'Perguntar ao site')
  assert.equal(permissionStateLabel('estranho'), 'Perguntar ao site')
})
