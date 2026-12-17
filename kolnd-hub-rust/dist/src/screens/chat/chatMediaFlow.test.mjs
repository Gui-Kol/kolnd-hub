// Testes de fluxo do controlador de mídia do Chat (fake DOM + invoke fake):
// estados/permissões, loopback, seletor de fontes (compartilhar/cancelar/vazio/
// erro) e destroy.

import test from 'node:test'
import assert from 'node:assert/strict'

import {
  CHAT_MEDIA_COMMANDS,
  createChatMediaController
} from './chatMedia.mjs'
import {
  createFakeDocument,
  createFakeWindow,
  deferred,
  findButtonByText,
  flushPromises
} from '../../test/fakeDom.mjs'

const ok = (data) => ({ success: true, data })
const fail = (message = 'Falha simulada.') => ({
  success: false,
  error: { code: 'invalid_argument', message }
})

const SOURCES = [
  { id: 'screen:0', name: 'Tela principal', isScreen: true },
  { id: 'window:1', name: 'Janela A', isScreen: false }
]

function createFixture(options = {}) {
  const doc = createFakeDocument()
  const win = createFakeWindow(doc)
  const container = doc.createElement('div')
  doc.body.append(container)
  const calls = []
  const data = {
    microphone: 'prompt',
    camera: 'blocked',
    loopbackAvailable: true,
    maxSources: 50,
    thumbnailWidth: 320,
    thumbnailHeight: 180,
    requestTimeoutMs: 30000,
    ...(options.data ?? {})
  }
  const overrides = { ...(options.overrides ?? {}) }
  const invoke = async (command, args) => {
    calls.push({ command, args })
    if (typeof overrides[command] === 'function') {
      return overrides[command](args, calls, data)
    }
    switch (command) {
      case CHAT_MEDIA_COMMANDS.status:
        return ok({
          microphone: data.microphone,
          camera: data.camera,
          loopbackAvailable: data.loopbackAvailable,
          maxSources: data.maxSources,
          thumbnailWidth: data.thumbnailWidth,
          thumbnailHeight: data.thumbnailHeight,
          requestTimeoutMs: data.requestTimeoutMs
        })
      case CHAT_MEDIA_COMMANDS.permissionGet:
        return ok({
          microphone: data.microphone,
          camera: data.camera,
          loopbackAvailable: data.loopbackAvailable
        })
      case CHAT_MEDIA_COMMANDS.permissionSet: {
        const { kind, state } = args.args
        data[kind] = state
        return ok({
          microphone: data.microphone,
          camera: data.camera,
          loopbackAvailable: data.loopbackAvailable
        })
      }
      case CHAT_MEDIA_COMMANDS.listSources:
        return ok({
          requestId: 'display-1',
          sources: SOURCES,
          audioAvailable: true,
          error: null
        })
      case CHAT_MEDIA_COMMANDS.respondDisplay: {
        const { requestId, sourceId, audio } = args.args
        return ok({
          requestId,
          sourceId,
          audio,
          cancelled: sourceId === null
        })
      }
      default:
        return fail(`Comando desconhecido: ${command}`)
    }
  }
  const shares = []
  const errors = []
  const controller = createChatMediaController({
    doc,
    win,
    container,
    invoke: options.useExplicitInvoke === false ? undefined : invoke,
    onShare: (options.onShare ?? ((resolution) => shares.push(resolution))),
    onError: (options.onError ?? ((message) => errors.push(message))),
    ...(options.controllerOptions ?? {})
  })
  return { doc, win, container, calls, data, overrides, controller, shares, errors, invoke }
}

function stateEl(controller, kind) {
  return controller.getElement().querySelector(`[data-media-state="${kind}"]`)
}

test('createChatMediaController exige doc e container', () => {
  assert.throws(() => createChatMediaController({}), /doc e container/)
})

test('monta controles acessíveis, carrega status e aplica permissões', async () => {
  const ctx = createFixture()
  const { controller, container, calls, data } = ctx
  const root = controller.getElement()
  assert.equal(root.parentNode, container)
  assert.match(root.className, /kolnd-chat-media/)
  assert.equal(root.getAttribute('role'), 'group')
  assert.equal(root.getAttribute('aria-label'), 'Mídia do Chat')
  assert.match(root.dataset.mediaController, /^\d+$/)

  const micValue = stateEl(controller, 'microphone')
  const camValue = stateEl(controller, 'camera')
  assert.ok(micValue)
  assert.equal(micValue.textContent, 'Verificando…')
  assert.equal(micValue.getAttribute('role'), 'status')
  assert.equal(micValue.getAttribute('aria-live'), 'polite')
  const micButton = root.querySelector('[data-media-permission="microphone"]')
  const camButton = root.querySelector('[data-media-permission="camera"]')
  assert.equal(micButton.textContent, 'Permitir microfone')
  assert.equal(micButton.title, 'Permitir microfone')
  assert.equal(micButton.getAttribute('aria-describedby'), micValue.id)
  assert.equal(micButton.disabled, false)
  assert.equal(camButton.textContent, 'Permitir câmera')
  const loopback = root.querySelector('[data-media-loopback]')
  assert.equal(loopback.textContent, 'Áudio do sistema: verificando…')
  assert.equal(loopback.dataset.available, 'false')
  const status = root.querySelector('[data-media-status]')
  assert.equal(status.hidden, true)
  const shareButton = root.querySelector('[data-media-action="share"]')
  assert.equal(shareButton.textContent, 'Compartilhar tela')
  assert.equal(shareButton.disabled, false)

  // Estado inicial (antes de carregar) usa defaults do contrato.
  const initial = controller.getState()
  assert.equal(initial.loaded, false)
  assert.equal(initial.maxSources, 50)
  assert.equal(initial.thumbnailWidth, 320)
  assert.equal(initial.thumbnailHeight, 180)
  assert.equal(initial.requestTimeoutMs, 30000)
  assert.equal(initial.busy, false)
  assert.equal(initial.pickerOpen, false)
  assert.equal(initial.destroyed, false)
  assert.equal(initial.lastResolution, null)

  // start carrega chat_media_status e reflete permissões/loopback.
  data.camera = 'blocked'
  const loaded = await controller.start()
  assert.equal(loaded.loaded, true)
  assert.equal(controller.getState().microphone, 'prompt')
  assert.equal(controller.getState().camera, 'blocked')
  assert.equal(controller.getState().loopbackAvailable, true)
  assert.equal(micValue.textContent, 'Perguntar ao site')
  assert.equal(micValue.dataset.state, 'prompt')
  assert.equal(camValue.textContent, 'Bloqueado')
  assert.equal(camValue.dataset.state, 'blocked')
  assert.equal(loopback.textContent, 'Áudio do sistema disponível')
  assert.equal(loopback.dataset.available, 'true')
  assert.equal(calls[0].command, CHAT_MEDIA_COMMANDS.status)

  // refreshPermissions aplica snapshot atualizado (inclusive loopback off).
  const snapshot = await controller.refreshPermissions()
  assert.deepEqual(snapshot, { microphone: 'prompt', camera: 'blocked', loopbackAvailable: true })
  assert.equal(calls[1].command, CHAT_MEDIA_COMMANDS.permissionGet)

  // Clique no botão alterna a permissão (prompt -> allowed) e reflete rótulo.
  micButton.click()
  await flushPromises()
  const setCall = calls.find((call) => call.command === CHAT_MEDIA_COMMANDS.permissionSet)
  assert.deepEqual(setCall.args, { args: { kind: 'microphone', state: 'allowed' } })
  assert.equal(controller.getState().microphone, 'allowed')
  assert.equal(micValue.textContent, 'Permitido')
  assert.equal(micButton.textContent, 'Bloquear microfone')
  assert.equal(micButton.title, 'Bloquear microfone')

  // togglePermission('camera') continua a partir de blocked -> allowed.
  const toggled = await controller.togglePermission('camera')
  assert.equal(toggled.camera, 'allowed')
  assert.equal(camButton.textContent, 'Bloquear câmera')
  assert.equal(await controller.togglePermission('display'), null)

  // setPermission valida kind/state antes de chamar o backend.
  const beforeInvalid = calls.length
  assert.equal(await controller.setPermission('camera', 'denied'), null)
  assert.equal(calls.length, beforeInvalid)
  assert.match(controller.getState().statusMessage, /Permissão de mídia inválida/)
  assert.equal(ctx.errors[ctx.errors.length - 1], 'Permissão de mídia inválida.')

  controller.destroy()
})

test('erros de status/permissões definem mensagem, chamam onError e continuam utilizáveis', async () => {
  const ctx = createFixture({
    overrides: {
      [CHAT_MEDIA_COMMANDS.status]: () => {
        throw new Error('Sem status')
      },
      [CHAT_MEDIA_COMMANDS.permissionGet]: () => fail('Sem permissões'),
      [CHAT_MEDIA_COMMANDS.permissionSet]: () => {
        throw new Error('Negado pelo sistema')
      }
    }
  })
  const { controller, errors } = ctx
  assert.equal(await controller.start(), null)
  assert.equal(controller.getState().loaded, false)
  assert.equal(controller.getState().statusMessage, 'Sem status')
  assert.equal(errors[0], 'Sem status')
  const status = controller.getElement().querySelector('[data-media-status]')
  assert.equal(status.hidden, false)
  assert.equal(status.textContent, 'Sem status')

  assert.equal(await controller.refreshPermissions(), null)
  assert.equal(controller.getState().statusMessage, 'Sem permissões')
  assert.equal(errors[1], 'Sem permissões')

  assert.equal(await controller.setPermission('microphone', 'blocked'), null)
  assert.equal(controller.getState().statusMessage, 'Negado pelo sistema')
  assert.equal(errors[2], 'Negado pelo sistema')

  // Erro não-Error cai no fallback e a resposta malformada também.
  const fallback = createFixture({
    overrides: {
      [CHAT_MEDIA_COMMANDS.permissionSet]: () => ({ success: true, data: { microphone: 'x' } })
    }
  })
  assert.equal(await fallback.controller.setPermission('camera', 'allowed'), null)
  assert.match(fallback.controller.getState().statusMessage, /permissões de mídia/i)

  const nonError = createFixture({
    overrides: {
      [CHAT_MEDIA_COMMANDS.status]: () => {
        // throw síncrono não-Error vira fallback
        throw 'boom'
      }
    }
  })
  assert.equal(await nonError.controller.start(), null)
  assert.match(nonError.controller.getState().statusMessage, /carregar o estado da mídia/i)

  // onError lançando não derruba o controlador.
  const doc = createFakeDocument()
  createFakeWindow(doc)
  const host = doc.createElement('div')
  doc.body.append(host)
  const throwing = createChatMediaController({
    doc,
    win: createFakeWindow(doc),
    container: host,
    invoke: async () => fail('Falha com callback'),
    onError: () => {
      throw new Error('callback quebrou')
    }
  })
  assert.equal(await throwing.start(), null)
  assert.equal(throwing.getState().statusMessage, 'Falha com callback')
  throwing.destroy()
})

test('compartilhar tela: lista fontes, escolhe janela/áudio e envia resposta', async () => {
  const ctx = createFixture()
  const { controller, calls, doc, shares, errors } = ctx
  await controller.start()
  const root = controller.getElement()
  const shareButton = root.querySelector('[data-media-action="share"]')

  const promise = controller.openSourcePicker()
  // Chamada concorrente reaproveita a mesma promessa.
  assert.equal(controller.openSourcePicker(), promise)
  await flushPromises()
  assert.equal(controller.getState().busy, true)
  assert.equal(controller.getState().pickerOpen, true)
  assert.equal(shareButton.disabled, true)
  assert.equal(calls.filter((c) => c.command === CHAT_MEDIA_COMMANDS.listSources).length, 1)

  // Marca a janela e confirma o compartilhamento no modal.
  const windowButton = doc.body.querySelector('[data-share-source="window:1"]')
  windowButton.click()
  const shareModalButton = findButtonByText(doc.body, 'Compartilhar')
  assert.ok(shareModalButton)
  shareModalButton.click()
  const resolution = await promise
  assert.deepEqual(resolution, {
    requestId: 'display-1',
    sourceId: 'window:1',
    audio: true,
    cancelled: false
  })
  const respondCall = calls.find((c) => c.command === CHAT_MEDIA_COMMANDS.respondDisplay)
  assert.deepEqual(respondCall.args, {
    args: { requestId: 'display-1', sourceId: 'window:1', audio: true }
  })
  assert.equal(shares.length, 1)
  assert.deepEqual(shares[0], resolution)
  assert.equal(errors.length, 0)
  assert.equal(controller.getState().busy, false)
  assert.equal(controller.getState().pickerOpen, false)
  assert.deepEqual(controller.getState().lastResolution, resolution)
  assert.equal(controller.getState().statusMessage, 'Tela compartilhada com áudio do sistema.')
  const status = root.querySelector('[data-media-status]')
  assert.equal(status.hidden, false)
  assert.equal(status.textContent, 'Tela compartilhada com áudio do sistema.')
  assert.equal(status.dataset.tone, 'info')
  assert.equal(shareButton.disabled, false)

  // Fechar o modal destrói o DOM modal do body.
  assert.equal(doc.body.querySelector('.kolnd-share-modal-panel'), null)
  controller.destroy()
})

test('cancelar no seletor devolve sourceId null e mostra mensagem de cancelado', async () => {
  const ctx = createFixture({
    overrides: {
      [CHAT_MEDIA_COMMANDS.listSources]: () =>
        ok({
          requestId: 'display-9',
          sources: SOURCES,
          audioAvailable: false,
          error: null
        })
    }
  })
  const { controller, calls, doc, shares } = ctx
  const promise = controller.openSourcePicker()
  await flushPromises()
  const cancelButton = findButtonByText(doc.body, 'Cancelar')
  assert.ok(cancelButton)
  cancelButton.click()
  const resolution = await promise
  assert.deepEqual(resolution, {
    requestId: 'display-9',
    sourceId: null,
    audio: false,
    cancelled: true
  })
  const respondCall = calls.find((c) => c.command === CHAT_MEDIA_COMMANDS.respondDisplay)
  assert.deepEqual(respondCall.args, {
    args: { requestId: 'display-9', sourceId: null, audio: false }
  })
  assert.equal(shares.length, 1)
  assert.equal(controller.getState().statusMessage, 'Compartilhamento de tela cancelado.')
  assert.equal(controller.getState().busy, false)
  assert.equal(controller.getState().pickerOpen, false)
  controller.destroy()
})

test('seletor sem fontes resolve cancelado com erro e não chama respond_display', async () => {
  const ctx = createFixture({
    overrides: {
      [CHAT_MEDIA_COMMANDS.listSources]: () =>
        ok({
          requestId: 'display-vazio',
          sources: [],
          audioAvailable: false,
          error: ' Nenhuma tela encontrada. '
        })
    }
  })
  const { controller, calls, doc, shares } = ctx
  const promise = controller.openSourcePicker()
  await flushPromises()
  const closeButton = findButtonByText(doc.body, 'Fechar')
  assert.ok(closeButton)
  closeButton.click()
  const resolution = await promise
  assert.deepEqual(resolution, {
    requestId: 'display-vazio',
    sourceId: null,
    audio: false,
    cancelled: true
  })
  assert.equal(calls.some((c) => c.command === CHAT_MEDIA_COMMANDS.respondDisplay), false)
  assert.equal(shares.length, 0)
  assert.equal(controller.getState().statusMessage, 'Nenhuma tela encontrada.')
  assert.equal(controller.getState().lastResolution.sourceId, null)
  const status = controller.getElement().querySelector('[data-media-status]')
  assert.equal(status.dataset.tone, 'error')
  assert.equal(status.hidden, false)

  // Sem mensagem do backend usa o texto padrão de lista vazia.
  const fallback = createFixture({
    overrides: {
      [CHAT_MEDIA_COMMANDS.listSources]: () =>
        ok({ requestId: 'display-vazio-2', sources: [], audioAvailable: false })
    }
  })
  const promise2 = fallback.controller.openSourcePicker()
  await flushPromises()
  findButtonByText(fallback.doc.body, 'Fechar').click()
  await promise2
  assert.match(fallback.controller.getState().statusMessage, /Nenhuma tela disponível/)
  fallback.controller.destroy()
  controller.destroy()
})

test('erros ao listar/responder: mensagem, onError, retorno null e busy liberado', async () => {
  const listFail = createFixture({
    overrides: {
      [CHAT_MEDIA_COMMANDS.listSources]: () => {
        throw new Error('Listagem falhou')
      }
    }
  })
  assert.equal(await listFail.controller.openSourcePicker(), null)
  assert.equal(listFail.controller.getState().busy, false)
  assert.equal(listFail.controller.getState().pickerOpen, false)
  assert.equal(listFail.controller.getState().statusMessage, 'Listagem falhou')
  assert.equal(listFail.errors[0], 'Listagem falhou')
  const listStatus = listFail.controller.getElement().querySelector('[data-media-status]')
  assert.equal(listStatus.hidden, false)
  assert.equal(listStatus.textContent, 'Listagem falhou')
  listFail.controller.destroy()

  // Resposta inválida de list_sources também vira erro amigável.
  const invalidList = createFixture({
    overrides: {
      [CHAT_MEDIA_COMMANDS.listSources]: () => ok({ requestId: '', sources: [] })
    }
  })
  assert.equal(await invalidList.controller.openSourcePicker(), null)
  assert.match(invalidList.controller.getState().statusMessage, /seletor de tela/i)
  invalidList.controller.destroy()

  // Falha ao responder (com partilha escolhida) resolve null e reporta erro.
  const respondFail = createFixture({
    overrides: {
      [CHAT_MEDIA_COMMANDS.respondDisplay]: () => {
        throw new Error('Resposta recusada')
      }
    }
  })
  const promise = respondFail.controller.openSourcePicker()
  await flushPromises()
  findButtonByText(respondFail.doc.body, 'Compartilhar').click()
  assert.equal(await promise, null)
  assert.equal(respondFail.controller.getState().busy, false)
  assert.equal(respondFail.controller.getState().pickerOpen, false)
  assert.equal(respondFail.controller.getState().statusMessage, 'Resposta recusada')
  assert.equal(respondFail.errors[0], 'Resposta recusada')
  assert.equal(respondFail.shares.length, 0)
  respondFail.controller.destroy()

  // onShare lançando não derruba: resolução ainda é devolvida.
  const throwingShare = createFixture({
    onShare: () => {
      throw new Error('callback de share quebrou')
    }
  })
  const sharePromise = throwingShare.controller.openSourcePicker()
  await flushPromises()
  findButtonByText(throwingShare.doc.body, 'Compartilhar').click()
  const resolution = await sharePromise
  assert.equal(resolution.cancelled, false)
  assert.equal(resolution.sourceId, 'screen:0')
  throwingShare.controller.destroy()
})

test('cancelPicker fecha o modal aberto; destroy no meio do seletor resolve null', async () => {
  const pendingRespond = deferred()
  const ctx = createFixture({
    overrides: {
      [CHAT_MEDIA_COMMANDS.respondDisplay]: () => pendingRespond.promise
    }
  })
  const { controller, doc, shares } = ctx
  assert.equal(controller.cancelPicker(), false)
  const promise = controller.openSourcePicker()
  await flushPromises()
  assert.equal(controller.getState().pickerOpen, true)
  assert.equal(controller.cancelPicker(), true)
  // Modal já fechou: cancelPicker não tem mais o que fechar.
  assert.equal(controller.cancelPicker(), false)
  assert.equal(controller.getState().pickerOpen, false)
  pendingRespond.resolve(
    ok({ requestId: 'display-1', sourceId: null, audio: false, cancelled: true })
  )
  const resolution = await promise
  assert.equal(resolution.cancelled, true)
  assert.equal(shares.length, 1)
  assert.equal(controller.getState().busy, false)
  controller.destroy()

  // destroy com o modal aberto: onCancel resolve null sem responder ao backend.
  const destroyedCtx = createFixture()
  const destroyedPromise = destroyedCtx.controller.openSourcePicker()
  await flushPromises()
  assert.ok(destroyedCtx.doc.body.querySelector('.kolnd-share-modal-panel'))
  destroyedCtx.controller.destroy()
  assert.equal(await destroyedPromise, null)
  assert.equal(destroyedCtx.controller.getState().destroyed, true)
  assert.equal(destroyedCtx.controller.getState().busy, false)
  assert.equal(
    destroyedCtx.calls.some((c) => c.command === CHAT_MEDIA_COMMANDS.respondDisplay),
    false
  )
  // Métodos após destroy retornam valores seguros.
  assert.equal(await destroyedCtx.controller.start(), null)
  assert.equal(await destroyedCtx.controller.refreshPermissions(), null)
  assert.equal(await destroyedCtx.controller.setPermission('camera', 'allowed'), null)
  assert.equal(await destroyedCtx.controller.togglePermission('microphone'), null)
  assert.equal(await destroyedCtx.controller.openSourcePicker(), null)
  assert.equal(destroyedCtx.controller.cancelPicker(), false)
  destroyedCtx.controller.destroy()
  assert.equal(destroyedCtx.controller.getElement(), null)
  assert.equal(destroyedCtx.container.children.length, 0)
  assert.equal(doc.body.querySelector('.kolnd-share-modal-panel'), null)
})

test('sem integração Tauri: lista fontes falha com mensagem de integração indisponível', async () => {
  const ctx = createFixture({ useExplicitInvoke: false })
  assert.equal(await ctx.controller.start(), null)
  assert.match(ctx.controller.getState().statusMessage, /integração com o aplicativo/i)
  assert.equal(await ctx.controller.openSourcePicker(), null)
  assert.match(ctx.controller.getState().statusMessage, /integração com o aplicativo/i)
  ctx.controller.destroy()
})
