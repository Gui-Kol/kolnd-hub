// Testes de fluxo do banner de atualização com fake DOM + invoke/eventos
// fake: checagem, banner, fases de download/instalação/erro, cancelar,
// abrir página do release, "Depois", silêncio de rede e destroy.

import test from 'node:test'
import assert from 'node:assert/strict'

import {
  UPDATE_BANNER_CLASS,
  createUpdateBanner,
  listenTauriEvent,
  validateReleaseAsset
} from './updateBanner.mjs'
import {
  attachFakeTauri,
  createFakeDocument,
  createFakeEventBus,
  createFakeWindow,
  deferred,
  findButtonByText,
  flushPromises
} from '../../test/fakeDom.mjs'

const RELEASE_URL = 'https://github.com/Gui-Kol/kolnd-hub/releases/tag/v1.5.0'
const SETUP_URL =
  'https://github.com/Gui-Kol/kolnd-hub/releases/download/v1.5.0/Kolnd.Hub.Setup.1.5.0.exe'
const DIGEST = `sha256:${'a'.repeat(64)}`

function makeRelease(overrides = {}) {
  return {
    id: 123,
    tag: 'v1.5.0',
    name: 'Kolnd Hub v1.5.0',
    pageUrl: RELEASE_URL,
    publishedAt: '2026-12-16T10:00:00Z',
    notes: 'Notas',
    installer: {
      name: 'Kolnd.Hub.Setup.1.5.0.exe',
      size: 300 * 1024 * 1024,
      downloadUrl: SETUP_URL,
      digest: DIGEST
    },
    ...overrides
  }
}

function ok(data) {
  return { success: true, data }
}

function createFixture(options = {}) {
  const doc = createFakeDocument()
  const win = createFakeWindow(doc)
  const bus = createFakeEventBus()
  const calls = []
  const handlers = { ...(options.handlers ?? {}) }
  const invoke = async (command, args) => {
    calls.push({ command, args })
    if (typeof handlers[command] === 'function') {
      return handlers[command](args, calls)
    }
    if (command === 'updates_check') {
      return ok({
        ok: true,
        release: makeRelease(),
        updateAvailable: true,
        canAutoInstall: true
      })
    }
    return ok(null)
  }
  attachFakeTauri(win, { invoke, bus })
  const container = doc.createElement('div')
  doc.body.append(container)
  const dismissed = []
  const banner = createUpdateBanner({
    doc,
    win,
    container,
    invoke: options.useExplicitInvoke === false ? undefined : invoke,
    onDismiss: () => dismissed.push(true),
    autoCheck: options.autoCheck
  })
  return { doc, win, bus, calls, invoke, container, banner, dismissed, handlers }
}

function button(root, label) {
  return findButtonByText(root, label)
}

function groupHidden(root, label) {
  return button(root, label).parentNode.hidden === true
}

test('createUpdateBanner exige document', () => {
  assert.throws(() => createUpdateBanner({}), /document/)
})

test('start checa uma vez, mostra o banner, atualiza progresso e "Depois" dispensa', async () => {
  const ctx = createFixture()
  const { banner, doc, bus, calls, container, dismissed } = ctx
  const result = await banner.start()
  assert.equal(result.updateAvailable, true)
  assert.equal(banner.isVisible(), true)
  assert.equal(banner.isDismissed(), false)
  assert.equal(await banner.start(), null)
  assert.equal(calls.filter((call) => call.command === 'updates_check').length, 1)

  const root = banner.getElement()
  assert.ok(root)
  assert.equal(root.parentNode, container)
  assert.match(root.className, new RegExp(UPDATE_BANNER_CLASS))
  assert.equal(root.getAttribute('data-testid'), 'update-banner')
  assert.equal(root.getAttribute('role'), 'region')
  assert.equal(root.querySelector('.kolnd-update-banner__tag').textContent, 'v1.5.0')
  assert.match(
    root.querySelector('.kolnd-update-banner__detail').textContent,
    /Baixe e instale/
  )
  assert.equal(button(root, 'Atualizar agora').disabled, false)
  assert.equal(groupHidden(root, 'Cancelar'), true)
  assert.equal(groupHidden(root, 'Depois'), false)

  // Evento de progresso fora da fase de download é ignorado.
  bus.emit('update:progress', { received: 1, bytesTotal: 2, percent: 50 })
  assert.match(
    root.querySelector('.kolnd-update-banner__detail').textContent,
    /Baixe e instale/
  )

  // "Depois" remove o banner e não reaparece no check seguinte.
  button(root, 'Depois').click()
  assert.equal(banner.isDismissed(), true)
  assert.equal(banner.isVisible(), false)
  assert.equal(root.parentNode, null)
  assert.equal(dismissed.length, 1)
  assert.equal(banner.getState().release, null)
  const afterDismiss = await banner.check()
  assert.equal(afterDismiss.updateAvailable, true)
  assert.equal(banner.isVisible(), false)
  assert.equal(banner.show(makeRelease(), true), false)
  banner.destroy()
  assert.equal(banner.getElement(), null)
  assert.equal(doc.listenerCount('x'), 0)
})

test('falha de rede/check inválido é silenciosa; check após destroy não mostra banner', async () => {
  const throwCtx = createFixture({
    handlers: {
      updates_check: () => {
        throw new Error('rede caiu')
      }
    }
  })
  assert.equal(await throwCtx.banner.start(), null)
  assert.equal(throwCtx.banner.isVisible(), false)

  const failCtx = createFixture({
    handlers: { updates_check: () => ({ success: false, error: { message: 'falha' } }) }
  })
  assert.equal(await failCtx.banner.start(), null)
  assert.equal(failCtx.banner.isVisible(), false)

  const noUpdate = createFixture({
    handlers: {
      updates_check: () =>
        ok({ ok: true, release: null, updateAvailable: false, canAutoInstall: false })
    }
  })
  const result = await noUpdate.banner.start()
  assert.equal(result.updateAvailable, false)
  assert.equal(noUpdate.banner.isVisible(), false)

  // destroy durante o await: o resultado volta, mas o banner não aparece.
  const pending = deferred()
  const late = createFixture({
    handlers: { updates_check: () => pending.promise }
  })
  const startPromise = late.banner.start()
  late.banner.destroy()
  pending.resolve(
    ok({ ok: true, release: makeRelease(), updateAvailable: true, canAutoInstall: true })
  )
  const resultLate = await startPromise
  assert.equal(resultLate.updateAvailable, true)
  assert.equal(late.banner.getElement(), null)
  assert.equal(await late.banner.check(), null)
})

test('show valida release e mount/hide controlam o container', () => {
  const doc = createFakeDocument()
  const win = createFakeWindow(doc)
  const invokes = []
  const banner = createUpdateBanner({
    doc,
    win,
    container: null,
    invoke: async (command) => {
      invokes.push(command)
      return ok(null)
    },
    autoCheck: false
  })
  assert.equal(banner.show({ id: 0 }, true), false)
  assert.equal(banner.getElement(), null)
  assert.equal(banner.show(makeRelease(), false), true)
  const root = banner.getElement()
  assert.ok(root)
  assert.equal(root.parentNode, null)
  assert.equal(banner.isVisible(), true)
  const host = doc.createElement('div')
  doc.body.append(host)
  banner.mount(host)
  assert.equal(root.parentNode, host)
  banner.mount(host)
  assert.equal(host.children.length, 1)
  banner.mount()
  assert.equal(root.parentNode, host)
  banner.hide()
  assert.equal(root.parentNode, null)
  assert.equal(banner.isVisible(), false)
  // hide não zera release; primary continua abrindo a página do release.
  button(root, 'Abrir página do release').click()
  assert.equal(invokes.includes('updates_open_release_page'), true)
  banner.destroy()
  banner.destroy()
  banner.mount(host)
})

test('release sem instalação automática abre a página do release (e falha é silenciosa)', async () => {
  const ctx = createFixture({
    handlers: {
      updates_check: () =>
        ok({
          ok: true,
          release: makeRelease({ installer: null }),
          updateAvailable: true,
          canAutoInstall: true
        }),
      updates_open_release_page: () => {
        throw new Error('Shell recusou')
      }
    }
  })
  await ctx.banner.start()
  const root = ctx.banner.getElement()
  assert.match(
    root.querySelector('.kolnd-update-banner__detail').textContent,
    /não tem um instalador/
  )
  const primary = button(root, 'Abrir página do release')
  assert.equal(primary.disabled, false)
  assert.equal(ctx.banner.canInstallNow(), false)
  primary.click()
  button(root, 'Ver no GitHub').click()
  await flushPromises()
  const opens = ctx.calls.filter((call) => call.command === 'updates_open_release_page')
  assert.equal(opens.length, 2)
  assert.deepEqual(opens[0].args, { url: RELEASE_URL })
  ctx.banner.destroy()
})

test('download: progresso, cancelar (erro e ok), cancelado e instalação', async () => {
  const installDeferred = deferred()
  const cancelDeferred = deferred()
  const ctx = createFixture({
    handlers: {
      updates_install: () => installDeferred.promise,
      updates_cancel: () => cancelDeferred.promise
    }
  })
  await ctx.banner.start()
  const root = ctx.banner.getElement()
  const primary = button(root, 'Atualizar agora')
  const cancel = button(root, 'Cancelar')
  primary.click()
  await flushPromises()
  assert.equal(ctx.banner.getState().phase, 'downloading')
  assert.equal(ctx.banner.getState().cancelling, false)
  const progress = root.querySelector('[role="progressbar"]')
  assert.equal(progress.hidden, false)
  assert.equal(progress.getAttribute('aria-valuenow'), '0')
  assert.equal(groupHidden(root, 'Cancelar'), false)
  assert.equal(groupHidden(root, 'Depois'), true)
  assert.equal(primary.disabled, true)

  // Evento de progresso atualiza barra, textos e acessibilidade.
  ctx.bus.emit('update:progress', {
    received: 120 * 1024 * 1024,
    bytesTotal: 300 * 1024 * 1024,
    percent: 42
  })
  assert.equal(progress.getAttribute('aria-valuenow'), '42')
  assert.equal(progress.getAttribute('aria-valuetext'), '42%')
  assert.equal(root.querySelector('.kolnd-update-banner__progress-bar').style.width, '42%')
  assert.match(root.querySelector('.kolnd-update-banner__detail').textContent, /300 MB.*42%/)
  assert.equal(
    root.querySelector('.kolnd-update-banner__actions').querySelector('.kolnd-btn-label')
      .textContent,
    'Ver no GitHub'
  )
  const primaryLabel = primary.querySelector('.kolnd-btn-label')
  assert.equal(primaryLabel.textContent, 'Baixando… 42%')
  // Payload inválido é ignorado.
  ctx.bus.emit('update:progress', { received: -1, bytesTotal: 10, percent: 50 })
  assert.equal(progress.getAttribute('aria-valuenow'), '42')

  // Cancelar: desabilita o botão e chama updates_cancel.
  cancel.click()
  await flushPromises()
  assert.equal(ctx.banner.getState().cancelling, true)
  assert.equal(cancel.disabled, true)
  // Segundo clique durante o cancelamento não repete o comando.
  cancel.click()
  cancelDeferred.reject(new Error('cancel falhou'))
  await flushPromises()
  assert.equal(ctx.banner.getState().cancelling, false)
  assert.equal(cancel.disabled, false)
  assert.equal(ctx.calls.filter((call) => call.command === 'updates_cancel').length, 1)

  // Dismiss e primary durante fases ocupadas são ignorados.
  ctx.banner.dismiss()
  assert.equal(ctx.banner.isDismissed(), false)
  primary.click()
  await flushPromises()
  assert.equal(ctx.calls.filter((call) => call.command === 'updates_install').length, 1)

  // Backend cancela o download: volta para idle com botões normais.
  installDeferred.resolve(ok({ ok: false, cancelled: true }))
  await flushPromises()
  assert.equal(ctx.banner.getState().phase, 'idle')
  assert.equal(progress.hidden, true)
  assert.equal(groupHidden(root, 'Cancelar'), true)
  assert.equal(groupHidden(root, 'Depois'), false)
  assert.equal(primary.disabled, false)
  assert.equal(primaryLabel.textContent, 'Atualizar agora')
  ctx.banner.destroy()
})

test('download: instalação, dados inválidos, erro do backend e exceção do invoke', async () => {
  const outcomes = [
    () => ok({ ok: false, cancelled: false, error: 'Assinatura inválida.' }),
    () => ok({ ok: false, cancelled: false }),
    () => {
      throw new Error('Falha de rede no download.')
    },
    () => ok({ ok: 'não-é-objeto' }),
    () => ok({ ok: true, action: 'installer', cancelled: false })
  ]
  let installIndex = 0
  const ctx = createFixture({
    handlers: {
      updates_install: () => outcomes[installIndex++](),
      updates_cancel: () => ok({ ok: true, cancelled: true })
    }
  })
  await ctx.banner.start()
  const root = ctx.banner.getElement()
  const primary = button(root, 'Atualizar agora')
  const detail = () => root.querySelector('.kolnd-update-banner__detail')
  const primaryLabel = primary.querySelector('.kolnd-btn-label')

  // Erro do backend na fase de download.
  primary.click()
  await flushPromises()
  assert.equal(ctx.banner.getState().phase, 'error')
  assert.equal(detail().textContent, 'Assinatura inválida.')
  assert.equal(detail().getAttribute('role'), 'alert')
  assert.equal(primaryLabel.textContent, 'Tentar novamente')

  // Erro sem mensagem cai no texto padrão.
  primary.click()
  await flushPromises()
  assert.equal(detail().textContent, 'Não foi possível baixar a atualização.')
  assert.equal(detail().getAttribute('role'), 'alert')

  // Exceção do invoke usa a mensagem do Error.
  primary.click()
  await flushPromises()
  assert.equal(detail().textContent, 'Falha de rede no download.')

  // Resultado inválido do backend cai no texto padrão.
  primary.click()
  await flushPromises()
  assert.equal(detail().textContent, 'Não foi possível baixar a atualização.')

  // Sucesso: fase installing, botões principais ocultos.
  primary.click()
  await flushPromises()
  assert.equal(ctx.banner.getState().phase, 'installing')
  assert.equal(primary.parentNode.hidden, true)
  assert.equal(groupHidden(root, 'Cancelar'), true)
  assert.equal(groupHidden(root, 'Depois'), true)
  assert.match(detail().textContent, /Instalador aberto/)
  assert.equal(detail().getAttribute('role'), null)
  assert.equal(primaryLabel.textContent, 'Instalando…')

  // Cliques durante installing não disparam novas ações.
  primary.click()
  ctx.banner.dismiss()
  await flushPromises()
  assert.equal(outcomes.length, 5)
  assert.equal(ctx.calls.filter((call) => call.command === 'updates_install').length, 5)
  assert.equal(ctx.banner.isDismissed(), false)
  ctx.banner.destroy()
})

test('sem invoke: falha ao baixar e abrir release é no-op; cancelar não lança', async () => {
  const doc = createFakeDocument()
  const win = createFakeWindow(doc)
  const banner = createUpdateBanner({
    doc,
    win,
    invoke: null,
    autoCheck: false
  })
  assert.equal(await banner.check(), null)
  assert.equal(await banner.start(), null)
  // Mostra manualmente um release instalável e tenta atualizar.
  assert.equal(banner.show(makeRelease(), true), true)
  const root = banner.getElement()
  const primary = button(root, 'Atualizar agora')
  primary.click()
  await flushPromises()
  assert.equal(banner.getState().phase, 'error')
  assert.equal(
    root.querySelector('.kolnd-update-banner__detail').textContent,
    'Não foi possível baixar a atualização.'
  )
  // Cancelar na fase idle é no-op silencioso.
  button(root, 'Cancelar').click()
  await flushPromises()

  // Instalável=false (sem hash): primary só tenta abrir a página, sem invoke.
  assert.equal(banner.show(makeRelease({ installer: { ...makeRelease().installer, digest: null } }), true), true)
  const root2 = banner.getElement()
  assert.equal(button(root2, 'Abrir página do release').disabled, false)
  button(root2, 'Abrir página do release').click()
  await flushPromises()
  banner.destroy()
})

test('start sem autoCheck só assina o evento; destroy cancela o listener', async () => {
  const doc = createFakeDocument()
  const win = createFakeWindow(doc)
  let unlistenCalls = 0
  let registeredHandler = null
  let listenName = null
  win.__TAURI__ = {
    core: { invoke: async () => ok(null) },
    event: {
      listen: (name, handler) => {
        listenName = name
        registeredHandler = handler
        return () => {
          unlistenCalls += 1
          throw new Error('unlisten falhou')
        }
      }
    }
  }
  const calls = []
  const banner = createUpdateBanner({
    doc,
    win,
    invoke: async (command) => {
      calls.push(command)
      return ok(null)
    },
    autoCheck: false
  })
  assert.equal(await banner.start(), null)
  assert.equal(calls.length, 0)
  assert.equal(listenName, 'update:progress')
  assert.equal(typeof registeredHandler, 'function')
  banner.destroy()
  assert.equal(unlistenCalls, 1)
  banner.destroy()
})

test('listenTauriEvent cobre promessa normal, valor inválido, throw e cleanup com erro', async () => {
  let unlistenCalls = 0
  const win = {
    __TAURI__: {
      event: {
        listen: () => Promise.resolve(() => {
          unlistenCalls += 1
        })
      }
    }
  }
  const cancel = listenTauriEvent(win, 'update:progress', () => {})
  await flushPromises()
  cancel()
  assert.equal(unlistenCalls, 1)

  const invalid = listenTauriEvent(
    {
      __TAURI__: {
        event: { listen: () => Promise.resolve('não-é-função') }
      }
    },
    'update:progress',
    () => {}
  )
  await flushPromises()
  invalid()

  const throwing = {
    __TAURI__: {
      event: {
        listen: () => {
          throw new Error('sem evento')
        }
      }
    }
  }
  assert.equal(
    listenTauriEvent(throwing, 'update:progress', () => {}),
    null
  )

  const rejecting = {
    __TAURI__: {
      event: { listen: () => Promise.reject(new Error('sem evento')) }
    }
  }
  const cancelRejected = listenTauriEvent(rejecting, 'update:progress', () => {})
  await flushPromises()
  cancelRejected()

  const cleanupThrows = {
    __TAURI__: {
      event: {
        listen: () => () => {
          throw new Error('unlisten falhou')
        }
      }
    }
  }
  const cancelThrow = listenTauriEvent(cleanupThrows, 'update:progress', () => {})
  cancelThrow()
})

test('validateReleaseAsset rejeita URLs malformadas e tipos inválidos', () => {
  assert.equal(
    validateReleaseAsset({ name: 'setup.exe', downloadUrl: null, size: 1, digest: null }),
    null
  )
  assert.equal(
    validateReleaseAsset({ name: 'setup.exe', downloadUrl: 'https://[', size: 1, digest: null }),
    null
  )
  assert.equal(
    validateReleaseAsset({
      name: 'setup.exe',
      downloadUrl: 'https://objects.githubusercontent.com/ok.exe',
      size: 'grande',
      digest: null
    }).size,
    0
  )
  assert.equal(
    validateReleaseAsset({
      name: 'setup.exe',
      downloadUrl: 'https://github.com/Gui-Kol/kolnd-hub/releases/download/v1/setup.exe',
      size: 10,
      digest: 42
    }).digest,
    null
  )
})
