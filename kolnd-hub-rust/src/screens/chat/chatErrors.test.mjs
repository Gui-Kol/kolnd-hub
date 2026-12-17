// Testes de lógica pura da tela de erro/recarga/offline do Chat (Task 20).

import test from 'node:test'
import assert from 'node:assert/strict'

import {
  CHAT_AUTO_RETRY_DELAY_MS,
  CHAT_ERROR_ACTION_LABELS,
  CHAT_ERROR_FALLBACK_MESSAGES,
  CHAT_ERROR_TITLES,
  CHAT_LOAD_ERROR_EVENT,
  CHAT_LOAD_STATE_EVENT,
  CHAT_LOAD_TIMEOUT_MS,
  CHAT_MAX_AUTO_RETRIES,
  CHAT_OFFLINE_BANNER_TEXT,
  normalizeChatErrorPartition,
  normalizeChatErrorPayload,
  normalizeChatErrorSnapshot,
  normalizeChatLoadStateEvent,
  resolveChatErrorActions,
  shouldRecoverOnOnline,
  shouldShowOfflineBanner
} from './chatErrors.mjs'

test('constantes espelham o backend e o Electron', () => {
  assert.equal(CHAT_LOAD_TIMEOUT_MS, 45000)
  assert.equal(CHAT_AUTO_RETRY_DELAY_MS, 1500)
  assert.equal(CHAT_MAX_AUTO_RETRIES, 2)
  assert.equal(CHAT_LOAD_ERROR_EVENT, 'chat:load-error')
  assert.equal(CHAT_LOAD_STATE_EVENT, 'chat:load-state')
  assert.match(CHAT_OFFLINE_BANNER_TEXT, /sem conexão/)
  assert.equal(CHAT_ERROR_TITLES.load, 'Não foi possível abrir o Chat')
  assert.equal(CHAT_ERROR_TITLES.crash, 'O Chat parou de responder')
  assert.equal(CHAT_ERROR_ACTION_LABELS.retry, 'Tentar novamente')
  assert.equal(CHAT_ERROR_ACTION_LABELS.restart, 'Reiniciar Chat')
  assert.equal(CHAT_ERROR_ACTION_LABELS.openBrowser, 'Abrir no navegador')
})

test('normalizeChatErrorPartition aceita id e persist:* e recusa o resto', () => {
  assert.equal(normalizeChatErrorPartition('golive'), 'persist:golive')
  assert.equal(normalizeChatErrorPartition('persist:golive'), 'persist:golive')
  assert.equal(normalizeChatErrorPartition('whatsapp'), 'persist:whatsapp')
  assert.equal(normalizeChatErrorPartition('persist:whatsapp'), 'persist:whatsapp')
  for (const value of ['', 'outra', 'PERSIST:GOLIVE', ' persist:golive', null, 1, {}]) {
    assert.equal(normalizeChatErrorPartition(value), null)
  }
})

test('normalizeChatErrorPayload valida o payload e aplica defaults seguros', () => {
  const payload = {
    partition: 'persist:golive',
    kind: 'load',
    reason: 'offline',
    title: 'Não foi possível abrir o Chat',
    message: 'Você está sem conexão. Verifique sua rede e tente novamente.',
    retryable: true,
    retries: 2
  }
  assert.deepEqual(normalizeChatErrorPayload(payload), payload)
  assert.deepEqual(normalizeChatErrorPayload({ ...payload, partition: 'golive' }), payload)

  // Retries fora/fracionados são limitados a 0..2.
  assert.equal(normalizeChatErrorPayload({ ...payload, retries: 9 }).retries, 2)
  assert.equal(normalizeChatErrorPayload({ ...payload, retries: 1.9 }).retries, 1)
  assert.equal(normalizeChatErrorPayload({ ...payload, retries: -3 }).retries, 0)
  assert.equal(normalizeChatErrorPayload({ ...payload, retries: '2' }).retries, 0)

  // Campos opcionais inválidos caem nos defaults pt-BR do tipo/motivo.
  const fallback = normalizeChatErrorPayload({
    partition: 'persist:whatsapp',
    kind: 'load',
    reason: 'dns',
    title: '   ',
    retryable: 'sim'
  })
  assert.equal(fallback.title, CHAT_ERROR_TITLES.load)
  assert.equal(fallback.message, CHAT_ERROR_FALLBACK_MESSAGES.dns)
  assert.equal(fallback.retryable, true)

  const unknownReason = normalizeChatErrorPayload({
    partition: 'persist:golive',
    kind: 'load',
    reason: 'inexistente'
  })
  assert.equal(unknownReason.reason, 'unknown')
  assert.equal(unknownReason.message, CHAT_ERROR_FALLBACK_MESSAGES.unknown)

  // Crash nunca é repetível e força reason/mensagem de crash.
  const crash = normalizeChatErrorPayload({
    partition: 'persist:golive',
    kind: 'crash',
    retryable: true,
    retries: 5
  })
  assert.equal(crash.kind, 'crash')
  assert.equal(crash.reason, 'crash')
  assert.equal(crash.retryable, false)
  assert.equal(crash.retries, 2)
  assert.equal(crash.message, CHAT_ERROR_FALLBACK_MESSAGES.crash)

  // Payloads inválidos são recusados sem lançar.
  for (const value of [
    null,
    undefined,
    'erro',
    1,
    [],
    { partition: 'persist:outra', kind: 'load', reason: 'dns' },
    { partition: 'persist:golive', kind: 'outro', reason: 'dns' },
    { partition: 'persist:golive', kind: 'load', reason: 'crash' }
  ]) {
    const result = normalizeChatErrorPayload(value)
    if (value && value.kind === 'load' && value.reason === 'crash') {
      // `reason: crash` com kind load continua sendo carga (reason tem valor
      // da lista), mas nunca vira crash silenciosamente.
      assert.equal(result.kind, 'load')
      assert.equal(result.reason, 'crash')
    } else {
      assert.equal(result, null, `valor: ${JSON.stringify(value)}`)
    }
  }
})

test('normalizeChatLoadStateEvent aceita somente fases conhecidas', () => {
  for (const state of ['idle', 'loading', 'retrying', 'loaded', 'error']) {
    assert.deepEqual(normalizeChatLoadStateEvent({ partition: 'persist:golive', state }), {
      partition: 'persist:golive',
      state
    })
  }
  for (const value of [
    null,
    {},
    { partition: 'persist:outra', state: 'loading' },
    { partition: 'persist:golive', state: 'carregando' },
    { partition: 'persist:golive', state: 1 }
  ]) {
    assert.equal(normalizeChatLoadStateEvent(value), null)
  }
})

test('normalizeChatErrorSnapshot valida estado, contador e erro aninhado', () => {
  const error = {
    partition: 'persist:golive',
    kind: 'load',
    reason: 'timeout',
    title: 'Não foi possível abrir o Chat',
    message: 'O Go Live demorou para responder. Verifique sua conexão e tente novamente.',
    retryable: true,
    retries: 2
  }
  const snapshot = normalizeChatErrorSnapshot({
    partition: 'persist:golive',
    state: 'error',
    retries: 2,
    error
  })
  assert.deepEqual(snapshot, {
    partition: 'persist:golive',
    state: 'error',
    retries: 2,
    error
  })

  // Sem erro: snapshot válido, estado `idle` quando desconhecido/lixo.
  assert.deepEqual(normalizeChatErrorSnapshot({ partition: 'persist:whatsapp' }), {
    partition: 'persist:whatsapp',
    state: 'idle',
    retries: 0,
    error: null
  })

  // Erro de outra partição não vaza para o snapshot.
  const mismatch = normalizeChatErrorSnapshot({
    partition: 'persist:whatsapp',
    state: 'error',
    retries: 0,
    error
  })
  assert.equal(mismatch.error, null)

  for (const value of [null, 'x', { partition: 'outra' }, { state: 'error' }]) {
    assert.equal(normalizeChatErrorSnapshot(value), null)
  }
})

test('resolveChatErrorActions separa carga e crash e mantém rótulos pt-BR', () => {
  assert.deepEqual(resolveChatErrorActions({ kind: 'load' }), [
    { id: 'retry', label: 'Tentar novamente', variant: 'secondary' },
    { id: 'restart', label: 'Reiniciar Chat', variant: 'ghost' },
    { id: 'open-browser', label: 'Abrir no navegador', variant: 'ghost' }
  ])
  assert.deepEqual(resolveChatErrorActions({ kind: 'crash' }), [
    { id: 'restart', label: 'Reiniciar Chat', variant: 'secondary' },
    { id: 'open-browser', label: 'Abrir no navegador', variant: 'ghost' }
  ])
  // Carga não repetível ainda oferece "Tentar novamente" (ação manual).
  assert.equal(resolveChatErrorActions({ kind: 'load', retryable: false })[0].id, 'retry')
  assert.deepEqual(resolveChatErrorActions(null), [])
  assert.deepEqual(resolveChatErrorActions({}), [])
})

test('faixa offline aparece só quando offline e nunca em tela cheia', () => {
  assert.equal(shouldShowOfflineBanner({ offline: true }), true)
  assert.equal(shouldShowOfflineBanner({ offline: true, active: true }), true)
  assert.equal(shouldShowOfflineBanner({ offline: true, active: false }), false)
  assert.equal(shouldShowOfflineBanner({ offline: false }), false)
  assert.equal(shouldShowOfflineBanner(), false)
})

test('recuperação online só para carregamento preso e uma vez por transição', () => {
  assert.equal(
    shouldRecoverOnOnline({ wasOffline: true, loading: true, alreadyRecovered: false }),
    true
  )
  // Página já carregada nunca é recarregada por evento tardio.
  assert.equal(
    shouldRecoverOnOnline({ wasOffline: true, loading: false, alreadyRecovered: false }),
    false
  )
  // Evento online sem transição offline anterior não recarrega.
  assert.equal(
    shouldRecoverOnOnline({ wasOffline: false, loading: true, alreadyRecovered: false }),
    false
  )
  // Só uma recuperação por transição.
  assert.equal(
    shouldRecoverOnOnline({ wasOffline: true, loading: true, alreadyRecovered: true }),
    false
  )
})
