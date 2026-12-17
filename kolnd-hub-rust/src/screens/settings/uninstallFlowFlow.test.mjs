// Testes de fluxo dos modais de desinstalação do Hub (fake DOM + createModal reais):
// confirmação digitada, progresso/log ao vivo, backup opcional, wipe, erros,
// eventos, destruição e opções defensivas.

import test from 'node:test'
import assert from 'node:assert/strict'

import { createModal } from '../../components/modal.mjs'
import { createUninstallFlow } from './uninstallFlow.mjs'
import {
  createFakeDocument,
  createFakeWindow,
  deferred,
  findAll,
  findButtonByText,
  flushPromises
} from '../../test/fakeDom.mjs'

function createSyncBus() {
  const listeners = new Map()
  return {
    listeners,
    listen(name, handler) {
      if (!listeners.has(name)) listeners.set(name, new Set())
      listeners.get(name).add(handler)
      return () => listeners.get(name)?.delete(handler)
    },
    emit(name, payload) {
      for (const handler of [...(listeners.get(name) ?? [])]) handler({ event: name, payload })
    },
    count(name) {
      return listeners.get(name)?.size ?? 0
    }
  }
}

function createFlowFixture(options = {}) {
  const doc = createFakeDocument()
  const win = createFakeWindow(doc)
  const bus = createSyncBus()
  const calls = []
  const toasts = []
  const locks = []
  const refreshes = []
  const dismissals = []
  const overrides = { ...(options.overrides ?? {}) }
  const call = (command, args) => {
    calls.push({ command, args })
    if (typeof overrides[command] === 'function') {
      return overrides[command](args, calls)
    }
    switch (command) {
      case 'uninstall_open_logs':
        return Promise.resolve(null)
      case 'uninstall_hub':
        return Promise.resolve({ success: true, spawned: true })
      case 'uninstall_backup_data':
        return Promise.resolve({ success: true, path: 'C:\\Backups\\hub' })
      default:
        return Promise.resolve(null)
    }
  }
  const flowOptions = {
    doc,
    win,
    call,
    openModal: (modalOptions) => {
      if (typeof overrides.openModal === 'function') return overrides.openModal(modalOptions)
      const modal = createModal({ doc, win, ...modalOptions })
      modal.open()
      return modal
    },
    showToast: (kind, message) => {
      toasts.push({ kind, message })
      if (typeof overrides.showToast === 'function') overrides.showToast(kind, message)
    },
    listenEvent: (name, handler) => {
      if (typeof overrides.listenEvent === 'function') return overrides.listenEvent(name, handler)
      return bus.listen(name, handler)
    },
    applyLocked: (value) => {
      locks.push(value)
      if (typeof overrides.applyLocked === 'function') overrides.applyLocked(value)
    },
    refreshLockStatus: (opts) => {
      refreshes.push(opts)
      if (typeof overrides.refreshLockStatus === 'function')
        return overrides.refreshLockStatus(opts)
    },
    onDismiss: () => {
      dismissals.push(true)
      if (typeof overrides.onDismiss === 'function') overrides.onDismiss()
    },
    isLocked: () =>
      typeof overrides.isLocked === 'function' ? overrides.isLocked() : options.locked === true
  }
  const flow = createUninstallFlow(flowOptions)
  return { doc, win, bus, calls, toasts, locks, refreshes, dismissals, overrides, flow, call }
}

function currentModal(doc) {
  return doc.body.querySelector('.kolnd-modal')
}

function setInput(input, value) {
  input.value = value
  input.dispatch('input')
}

function lastToast(toasts) {
  return toasts[toasts.length - 1] ?? null
}

function buttonByText(root, text) {
  return findButtonByText(root, text)
}

async function openHubAndConfirm(fixture, phrase = 'Kolnd Hub') {
  fixture.flow.openHub({ isPackaged: true, available: true })
  const modal = currentModal(fixture.doc)
  const input = modal.querySelector('#kolnd-uninstall-hub-phrase')
  setInput(input, phrase)
  buttonByText(modal, 'Desinstalar Kolnd Hub').dispatch('click')
  await flushPromises(2)
  return currentModal(fixture.doc)
}

test('fluxo Hub: confirmação, progresso/log, sucesso, logs e fechar', async () => {
  const hubDeferred = deferred()
  const fixture = createFlowFixture({
    overrides: {
      uninstall_hub: () => hubDeferred.promise
    }
  })
  const { doc, bus, flow, calls, toasts, locks, refreshes, dismissals } = fixture

  flow.openHub({ isPackaged: true, available: true })
  let modal = currentModal(doc)
  assert.ok(modal)
  assert.match(modal.textContent, /Desinstalar o Kolnd Hub\?/)
  assert.equal(modal.textContent.includes('Kloud'), false)
  const steps = modal.querySelectorAll('.kolnd-settings__uninstall-steps li')
  assert.equal(steps.length, 2)
  const input = modal.querySelector('#kolnd-uninstall-hub-phrase')
  assert.ok(input)
  assert.equal(input.focusCount >= 1, true)
  const confirm = buttonByText(modal, 'Desinstalar Kolnd Hub')
  assert.equal(confirm.disabled, true)

  // Texto errado limpa o erro no input e mantém o botão desabilitado.
  setInput(input, 'errado')
  assert.equal(confirm.disabled, true)
  // Clique forçado no botão desabilitado com frase errada mostra erro no campo.
  confirm.dispatch('click')
  assert.equal(confirm.disabled, true)
  const fieldError = input.parentNode.querySelector('.kolnd-settings__field-error')
  assert.equal(fieldError.hidden, false)
  assert.match(fieldError.textContent, /Digite Kolnd Hub para confirmar\./)

  // Frase correta (case-insensitive) habilita e inicia o fluxo.
  setInput(input, 'kolnd hub')
  assert.equal(confirm.disabled, false)
  assert.equal(fieldError.hidden, true)
  confirm.dispatch('click')
  await flushPromises(2)

  const hubCall = calls.find((call) => call.command === 'uninstall_hub')
  assert.deepEqual(hubCall.args, {
    args: { confirmation: 'kolnd hub', wipeUserData: false, backupPath: null }
  })
  assert.deepEqual(locks, [true])
  modal = currentModal(doc)
  assert.match(modal.textContent, /Desinstalação em andamento/)
  const progressBar = modal.querySelector('[role="progressbar"]')
  assert.equal(progressBar.getAttribute('aria-valuenow'), '0')
  const statusText = modal.querySelector('[role="status"]')
  assert.ok(statusText)
  assert.equal(modal.querySelectorAll('.kolnd-settings__uninstall-step').length, 4)

  // Progresso/log: evento com passo desconhecido é ignorado; log não-string ignorado.
  bus.emit('uninstall:progress', { stepId: 'nao-existe', status: 'running', progress: 5 })
  bus.emit('uninstall:progress', { stepId: 'kloud', status: 'running', progress: 5 })
  bus.emit('uninstall:log', '')
  bus.emit('uninstall:log', 123)
  bus.emit('uninstall:progress', {
    stepId: 'backup',
    status: 'running',
    progress: 20,
    message: 'Verificando backup…'
  })
  assert.equal(statusText.textContent, 'Verificando backup…')
  assert.equal(progressBar.getAttribute('aria-valuenow'), '20')
  assert.equal(modal.querySelector('.kolnd-settings__progress-value').textContent, '20%')
  assert.equal(modal.querySelector('.kolnd-settings__progress-fill').style.width, '20%')

  bus.emit('uninstall:progress', { stepId: 'spawn', status: 'done', progress: 88 })
  const stepRows = modal.querySelectorAll('.kolnd-settings__uninstall-step')
  assert.equal(stepRows[0].classList.contains('kolnd-settings__uninstall-step--done'), true)
  assert.equal(stepRows[1].classList.contains('kolnd-settings__uninstall-step--current'), true)
  assert.equal(stepRows[0].querySelector('.kolnd-settings__uninstall-step-marker').textContent, '✓')
  assert.equal(stepRows[1].querySelector('.kolnd-settings__uninstall-step-marker').textContent, '✓')
  assert.equal(statusText.textContent, 'Iniciando o desinstalador do Kolnd Hub…')

  bus.emit('uninstall:log', '[backup] Início')
  bus.emit('uninstall:log', '[spawn] Desinstalador iniciado')
  const logSummary = modal.querySelector('.kolnd-settings__uninstall-logs-summary')
  assert.equal(logSummary.textContent, 'Log ao vivo (2 linhas)')
  assert.equal(modal.querySelectorAll('.kolnd-settings__uninstall-log-line').length, 2)

  // Mais de 200 linhas: mantém o limite visual e atualiza o contador.
  for (let index = 0; index < 201; index += 1) bus.emit('uninstall:log', `linha ${index}`)
  const logBox = modal.querySelector('.kolnd-settings__uninstall-log')
  assert.equal(logBox.children.length, 200)
  assert.equal(logSummary.textContent, 'Log ao vivo (203 linhas)')

  // Resolução do IPC: troca para o sucesso, desliga listeners e destrava.
  hubDeferred.resolve({ success: true, spawned: true })
  await flushPromises()
  modal = currentModal(doc)
  assert.match(modal.textContent, /Desinstalador do Kolnd Hub iniciado/)
  assert.deepEqual(refreshes, [{ render: false }])
  assert.equal(lastToast(toasts).kind, 'success')
  assert.equal(lastToast(toasts).message, 'Desinstalador do Kolnd Hub iniciado. O Hub vai encerrar.')
  assert.equal(bus.count('uninstall:progress'), 0)
  assert.equal(bus.count('uninstall:log'), 0)
  assert.equal(bus.count('uninstall:complete'), 0)

  // Abrir pasta de logs fica aberto; "Fechar" fecha e dispara onDismiss.
  buttonByText(modal, 'Abrir pasta de logs').dispatch('click')
  await flushPromises()
  assert.equal(calls.filter((call) => call.command === 'uninstall_open_logs').length, 1)
  assert.ok(currentModal(doc))
  buttonByText(modal, 'Fechar').dispatch('click')
  assert.equal(currentModal(doc), null)
  assert.equal(dismissals.length, 1)
})

test('fluxo Hub: gate bloqueado, locked, troca de sessão e destroy', async () => {
  const gateFixture = createFlowFixture()
  gateFixture.flow.openHub({ isPackaged: false, available: false })
  let modal = currentModal(gateFixture.doc)
  assert.match(modal.textContent, /Desinstalar o Kolnd Hub\?/)
  assert.match(modal.textContent, /Disponível apenas no app instalado/)
  const gateInput = modal.querySelector('#kolnd-uninstall-hub-phrase')
  setInput(gateInput, 'Kolnd Hub')
  assert.equal(buttonByText(modal, 'Desinstalar Kolnd Hub').disabled, true)
  buttonByText(modal, 'Cancelar').dispatch('click')
  assert.equal(currentModal(gateFixture.doc), null)
  assert.equal(gateFixture.dismissals.length, 1)

  const fixture = createFlowFixture({ locked: true })
  const { doc, flow, dismissals, bus } = fixture
  flow.openHub({ isPackaged: true, available: true })
  modal = currentModal(doc)
  const input = modal.querySelector('#kolnd-uninstall-hub-phrase')
  setInput(input, 'Kolnd Hub')
  assert.equal(buttonByText(modal, 'Desinstalar Kolnd Hub').disabled, true)

  // Abrir outro fluxo descarta o modal anterior (uma sessão ativa por vez).
  flow.openHub({ isPackaged: true, available: true })
  assert.equal(doc.body.querySelectorAll('.kolnd-modal').length, 1)

  // destroy fecha o modal ativo; abrir depois do destroy é inerte.
  flow.destroy()
  assert.equal(currentModal(doc), null)
  assert.equal(bus.count('uninstall:progress'), 0)
  flow.openHub({ isPackaged: true, available: true })
  assert.equal(currentModal(doc), null)
  assert.equal(dismissals.length, 0)
})

test('fluxo Hub: opções de dados, backup (sucesso/erro/busy/stale) e confirmação', async () => {
  const backupDeferred = deferred()
  const hubDeferred = deferred()
  let backupMode = 'deferred'
  const fixture = createFlowFixture({
    overrides: {
      uninstall_backup_data: () => {
        if (backupMode === 'deferred') return backupDeferred.promise
        if (backupMode === 'error') return Promise.resolve({ success: false, error: 'Sem espaço.' })
        if (backupMode === 'reject') return Promise.reject(new Error('backup caiu'))
        if (backupMode === 'throw') throw new Error('backup sincrono')
        if (backupMode === 'no-path') return Promise.resolve({ success: true })
        return Promise.resolve({ success: true, path: 'C:\\Backups\\hub' })
      },
      uninstall_hub: () => hubDeferred.promise
    }
  })
  const { doc, flow, toasts, calls, locks, bus } = fixture

  flow.openHub({ isPackaged: true, available: true })
  let modal = currentModal(doc)
  assert.match(modal.textContent, /Desinstalar o Kolnd Hub\?/)
  const radios = findAll(modal, (node) => node.tagName === 'INPUT' && node.type === 'radio')
  assert.equal(radios.length, 2)
  const keepRadio = radios[0]
  const wipeRadio = radios[1]
  const wipeWarning = modal.querySelector('.kolnd-settings__warning')
  assert.equal(wipeWarning.hidden, true)
  wipeRadio.checked = true
  wipeRadio.dispatch('change')
  assert.equal(keepRadio.checked, false)
  assert.equal(wipeWarning.hidden, false)
  keepRadio.checked = true
  keepRadio.dispatch('change')
  assert.equal(wipeRadio.checked, false)
  assert.equal(wipeWarning.hidden, true)
  wipeRadio.checked = true
  wipeRadio.dispatch('change')

  const targetInput = modal.querySelector('#kolnd-uninstall-backup-target')
  const backupButton = buttonByText(modal, 'Fazer backup dos meus dados')
  assert.ok(backupButton)
  // Backup com caminho vazio envia payload null; enquanto busy ignora clique duplicado.
  backupButton.dispatch('click')
  backupButton.dispatch('click')
  const backupCall = calls.find((call) => call.command === 'uninstall_backup_data')
  assert.deepEqual(backupCall.args, { payload: null })
  assert.equal(backupButton.disabled, true)
  assert.equal(
    modal.querySelectorAll('.kolnd-settings__uninstall-backup p')[1].textContent,
    'Fazendo backup…'
  )
  backupDeferred.resolve({ success: true, path: 'C:\\Backups\\hub' })
  await flushPromises()
  assert.equal(backupButton.disabled, false)
  assert.match(modal.textContent, /Backup salvo em: C:\\Backups\\hub/)

  // Erro retornado pelo backend.
  backupMode = 'error'
  targetInput.value = 'C:\\Backups\\custom'
  backupButton.dispatch('click')
  await flushPromises()
  assert.match(modal.textContent, /Sem espaço\./)
  assert.equal(backupButton.disabled, false)

  // Rejeição e exceção síncrona.
  backupMode = 'reject'
  backupButton.dispatch('click')
  await flushPromises()
  assert.match(modal.textContent, /backup caiu/)
  backupMode = 'throw'
  backupButton.dispatch('click')
  assert.match(modal.textContent, /backup sincrono/)

  // Sucesso sem path mantém estado done sem texto de caminho.
  backupMode = 'no-path'
  backupButton.dispatch('click')
  await flushPromises()
  assert.equal(modal.textContent.includes('Backup salvo em:'), false)

  // Erro sem mensagem usa fallback.
  backupMode = 'error'
  fixture.overrides.uninstall_backup_data = () => Promise.resolve({ success: false })
  backupButton.dispatch('click')
  await flushPromises()
  assert.match(modal.textContent, /Não foi possível fazer o backup dos dados\./)

  // Faz um backup válido por último para enviar backupPath ao uninstall_hub.
  backupMode = 'success'
  delete fixture.overrides.uninstall_backup_data
  backupButton.dispatch('click')
  await flushPromises()
  assert.match(modal.textContent, /Backup salvo em: C:\\Backups\\hub/)

  // Confirmação digitada: erro no campo com frase errada; correta inicia o fluxo.
  const input = modal.querySelector('#kolnd-uninstall-hub-phrase')
  const confirm = buttonByText(modal, 'Desinstalar Kolnd Hub')
  setInput(input, 'errado')
  confirm.dispatch('click')
  const hubFieldErrors = findAll(modal, (node) =>
    node.className.includes('kolnd-settings__field-error')
  )
  assert.match(hubFieldErrors.at(-1).textContent, /Digite Kolnd Hub/)
  setInput(input, 'kolnd hub')
  assert.equal(confirm.disabled, false)
  confirm.dispatch('click')
  await flushPromises(2)

  const hubCall = calls.find((call) => call.command === 'uninstall_hub')
  assert.deepEqual(hubCall.args, {
    args: {
      confirmation: 'kolnd hub',
      wipeUserData: true,
      backupPath: 'C:\\Backups\\hub'
    }
  })
  assert.deepEqual(locks, [true])
  modal = currentModal(doc)
  assert.match(modal.textContent, /Desinstalação em andamento/)
  assert.equal(modal.querySelectorAll('.kolnd-settings__uninstall-step').length, 4)

  // Progresso do Hub ignora passos desconhecidos; log e complete funcionam.
  bus.emit('uninstall:progress', { stepId: 'check', status: 'running', progress: 10 })
  assert.equal(modal.querySelector('[role="status"]').textContent, 'Iniciando…')
  bus.emit('uninstall:progress', {
    stepId: 'wipe',
    status: 'running',
    progress: 30,
    message: 'Apagando seus dados…'
  })
  assert.equal(modal.querySelector('[role="status"]').textContent, 'Apagando seus dados…')
  bus.emit('uninstall:log', 'log do hub')
  assert.equal(modal.querySelectorAll('.kolnd-settings__uninstall-log-line').length, 1)
  bus.emit('uninstall:complete', { success: true, spawned: true })
  modal = currentModal(doc)
  assert.match(modal.textContent, /Desinstalador do Kolnd Hub iniciado/)
  assert.equal(lastToast(toasts).kind, 'success')
  assert.match(lastToast(toasts).message, /Desinstalador do Kolnd Hub iniciado/)
  buttonByText(modal, 'Fechar').dispatch('click')
  assert.equal(currentModal(doc), null)
})

test('fluxo Hub: backup obsoleto após fechar modal é ignorado (sucesso e rejeição)', async () => {
  const pendingSuccess = deferred()
  const fixture = createFlowFixture({
    overrides: {
      uninstall_backup_data: () => pendingSuccess.promise
    }
  })
  fixture.flow.openHub({ isPackaged: true, available: true })
  let modal = currentModal(fixture.doc)
  buttonByText(modal, 'Fazer backup dos meus dados').dispatch('click')
  buttonByText(modal, 'Cancelar').dispatch('click')
  assert.equal(currentModal(fixture.doc), null)
  pendingSuccess.resolve({ success: true, path: 'C:\\Backups\\tarde' })
  await flushPromises()

  const pendingReject = deferred()
  fixture.overrides.uninstall_backup_data = () => pendingReject.promise
  fixture.flow.openHub({ isPackaged: true, available: true })
  modal = currentModal(fixture.doc)
  buttonByText(modal, 'Fazer backup dos meus dados').dispatch('click')
  buttonByText(modal, 'Cancelar').dispatch('click')
  pendingReject.reject(new Error('tarde'))
  await flushPromises()
  assert.equal(fixture.dismissals.length, 2)
})

test('fluxo Hub: falha com aviso/wipeErrors, rejeição, throw e sucesso com wipeErrors', async () => {
  const fixture = createFlowFixture({
    overrides: {
      uninstall_hub: () =>
        Promise.resolve({
          success: false,
          error: 'Falha no desinstalador.',
          wipeErrors: ['config.json: negado', 'logs: bloqueado']
        })
    }
  })
  const { doc, flow, toasts, calls } = fixture
  flow.openHub({ isPackaged: true, available: true })
  let modal = currentModal(doc)
  setInput(modal.querySelector('#kolnd-uninstall-hub-phrase'), 'Kolnd Hub')
  buttonByText(modal, 'Desinstalar Kolnd Hub').dispatch('click')
  await flushPromises()

  modal = currentModal(doc)
  assert.match(modal.textContent, /Desinstalar o Kolnd Hub\?/)
  assert.match(modal.textContent, /Falha no desinstalador\./)
  assert.match(modal.textContent, /2 itens não puderam ser apagados/)
  assert.match(modal.textContent, /config\.json: negado/)
  assert.equal(lastToast(toasts).kind, 'error')
  assert.match(
    lastToast(toasts).message,
    /Falha ao desinstalar o Kolnd Hub: Falha no desinstalador\./
  )

  // Cancelar fecha.
  buttonByText(modal, 'Cancelar').dispatch('click')
  assert.equal(currentModal(doc), null)

  // Falha sem mensagem e um wipeError (singular).
  fixture.overrides.uninstall_hub = () =>
    Promise.resolve({ success: false, error: null, wipeErrors: ['um item'] })
  flow.openHub({ isPackaged: true, available: true })
  modal = currentModal(doc)
  setInput(modal.querySelector('#kolnd-uninstall-hub-phrase'), 'Kolnd Hub')
  buttonByText(modal, 'Desinstalar Kolnd Hub').dispatch('click')
  await flushPromises()
  modal = currentModal(doc)
  assert.match(modal.textContent, /Não foi possível desinstalar o Kolnd Hub\./)
  assert.match(modal.textContent, /1 item não pôde ser apagado/)
  buttonByText(modal, 'Cancelar').dispatch('click')

  // Sucesso com wipeErrors (plural) + abrir logs com falha assíncrona.
  fixture.overrides.uninstall_hub = () =>
    Promise.resolve({ success: true, spawned: true, wipeErrors: ['a', 'b'] })
  fixture.overrides.uninstall_open_logs = () => Promise.reject(new Error('Explorer falhou'))
  flow.openHub({ isPackaged: true, available: true })
  modal = currentModal(doc)
  setInput(modal.querySelector('#kolnd-uninstall-hub-phrase'), 'Kolnd Hub')
  buttonByText(modal, 'Desinstalar Kolnd Hub').dispatch('click')
  await flushPromises()
  modal = currentModal(doc)
  assert.match(modal.textContent, /2 itens não puderam ser apagados/)
  buttonByText(modal, 'Abrir pasta de logs').dispatch('click')
  await flushPromises()
  assert.equal(lastToast(toasts).message, 'Explorer falhou')
  assert.equal(
    calls.some((call) => call.command === 'uninstall_open_logs'),
    true
  )
  // Logs que lançam sincronamente também viram toast.
  fixture.overrides.uninstall_open_logs = () => {
    throw new Error('sincrono')
  }
  buttonByText(modal, 'Abrir pasta de logs').dispatch('click')
  assert.equal(lastToast(toasts).message, 'sincrono')
  // Logs com retorno não-thenable não quebra.
  fixture.overrides.uninstall_open_logs = () => undefined
  const toastCount = toasts.length
  buttonByText(modal, 'Abrir pasta de logs').dispatch('click')
  assert.equal(toasts.length, toastCount)
  delete fixture.overrides.uninstall_open_logs
  buttonByText(modal, 'Fechar').dispatch('click')

  // Sucesso com um wipeError (singular).
  fixture.overrides.uninstall_hub = () =>
    Promise.resolve({ success: true, spawned: true, wipeErrors: ['um'] })
  flow.openHub({ isPackaged: true, available: true })
  modal = currentModal(doc)
  setInput(modal.querySelector('#kolnd-uninstall-hub-phrase'), 'Kolnd Hub')
  buttonByText(modal, 'Desinstalar Kolnd Hub').dispatch('click')
  await flushPromises()
  modal = currentModal(doc)
  assert.match(modal.textContent, /1 item não pôde ser apagado/)
  buttonByText(modal, 'Fechar').dispatch('click')

  // Rejeição do IPC e throw síncrono.
  fixture.overrides.uninstall_hub = () => Promise.reject({})
  flow.openHub({ isPackaged: true, available: true })
  modal = currentModal(doc)
  setInput(modal.querySelector('#kolnd-uninstall-hub-phrase'), 'Kolnd Hub')
  buttonByText(modal, 'Desinstalar Kolnd Hub').dispatch('click')
  await flushPromises()
  modal = currentModal(doc)
  assert.match(modal.textContent, /Não foi possível concluir a ação\./)
  assert.equal(lastToast(toasts).kind, 'error')
  buttonByText(modal, 'Cancelar').dispatch('click')

  fixture.overrides.uninstall_hub = () => {
    throw new Error('hub explodiu')
  }
  flow.openHub({ isPackaged: true, available: true })
  modal = currentModal(doc)
  setInput(modal.querySelector('#kolnd-uninstall-hub-phrase'), 'Kolnd Hub')
  buttonByText(modal, 'Desinstalar Kolnd Hub').dispatch('click')
  await flushPromises()
  modal = currentModal(doc)
  assert.match(modal.textContent, /hub explodiu/)
  buttonByText(modal, 'Cancelar').dispatch('click')
})

test('fluxo Hub: evento uninstall:complete antecipado vence a promessa', async () => {
  const pending = deferred()
  const fixture = createFlowFixture({
    overrides: {
      uninstall_hub: () => pending.promise
    }
  })
  const { doc, bus, flow, toasts } = fixture
  flow.openHub({ isPackaged: true, available: true })
  let modal = currentModal(doc)
  setInput(modal.querySelector('#kolnd-uninstall-hub-phrase'), 'Kolnd Hub')
  buttonByText(modal, 'Desinstalar Kolnd Hub').dispatch('click')
  await flushPromises(2)
  bus.emit('uninstall:complete', { success: true, spawned: true })
  modal = currentModal(doc)
  assert.match(modal.textContent, /Desinstalador do Kolnd Hub iniciado/)
  const toastCount = toasts.length
  bus.emit('uninstall:complete', { success: true, spawned: true })
  pending.resolve({ success: true, spawned: true })
  await flushPromises()
  assert.equal(toasts.length, toastCount)
  assert.equal(bus.count('uninstall:complete'), 0)
  buttonByText(modal, 'Fechar').dispatch('click')
})

test('opções defensivas: applyLocked/refreshLockStatus com erro e cleanups que lançam', async () => {
  let cleanupCalled = 0
  const fixture = createFlowFixture({
    overrides: {
      applyLocked: () => {
        throw new Error('applyLocked quebrou')
      },
      refreshLockStatus: () => {
        throw new Error('refresh sincrono')
      },
      listenEvent: (name, handler) => {
        const off = createSyncBus().listen(name, handler)
        return () => {
          cleanupCalled += 1
          off()
          throw new Error('cleanup quebrou')
        }
      }
    }
  })
  const modal = await openHubAndConfirm(fixture)
  assert.match(modal.textContent, /Desinstalador do Kolnd Hub iniciado/)
  assert.equal(cleanupCalled, 3)
  buttonByText(modal, 'Fechar').dispatch('click')

  // refreshLockStatus retornando promessa rejeitada também é ignorado.
  const rejectFixture = createFlowFixture({
    overrides: {
      refreshLockStatus: () => Promise.reject(new Error('refresh rejeitou'))
    }
  })
  const rejectModal = await openHubAndConfirm(rejectFixture)
  assert.match(rejectModal.textContent, /Desinstalador do Kolnd Hub iniciado/)
  buttonByText(rejectModal, 'Fechar').dispatch('click')

  // refreshLockStatus retornando valor simples.
  const plainFixture = createFlowFixture({
    overrides: {
      refreshLockStatus: () => undefined
    }
  })
  const plainModal = await openHubAndConfirm(plainFixture)
  buttonByText(plainModal, 'Fechar').dispatch('click')
})

test('modais que lançam ao fechar/destruir são tolerados; listener sem cleanup', async () => {
  let closeCalls = 0
  let destroyCalls = 0
  const modalFactory = () => ({
    open() {},
    close() {
      closeCalls += 1
      if (closeCalls === 1) return
      throw new Error('close quebrou')
    },
    destroy() {
      destroyCalls += 1
      throw new Error('destroy quebrou')
    },
    getAction: () => ({ disabled: false })
  })
  const fixture = createFlowFixture({
    overrides: {
      openModal: () => modalFactory(),
      listenEvent: () => null
    }
  })
  fixture.flow.openHub({ isPackaged: true, available: true })
  fixture.flow.openHub({ isPackaged: true, available: true })
  fixture.flow.destroy()
  assert.equal(destroyCalls, 2)
  fixture.flow.destroy()
})

test('handlers com getAction ausente não quebram a confirmação', async () => {
  const doc = createFakeDocument()
  const win = createFakeWindow(doc)
  const calls = []
  let modalElement = null
  const flow = createUninstallFlow({
    doc,
    win,
    call: (command, args) => {
      calls.push({ command, args })
      return Promise.resolve({ success: true, spawned: true })
    },
    openModal: (modalOptions) => {
      const modal = createModal({ doc, win, ...modalOptions })
      modal.open()
      modalElement = modal
      return {
        ...modal,
        getAction: () => null
      }
    },
    listenEvent: () => () => {},
    refreshLockStatus: () => {},
    isLocked: () => false
  })
  flow.openHub({ isPackaged: true, available: true })
  const modal = doc.body.querySelector('.kolnd-modal')
  const input = modal.querySelector('#kolnd-uninstall-hub-phrase')
  setInput(input, 'Kolnd Hub')
  buttonByText(modal, 'Desinstalar Kolnd Hub').dispatch('click')
  await flushPromises()
  assert.ok(modalElement)
  assert.equal(calls[0].command, 'uninstall_hub')
  flow.destroy()
})
