// Testes de fluxo dos modais de desinstalação (fake DOM + createModal reais):
// confirmação digitada, progresso/log ao vivo, laudo, escolha "só o Hub",
// backup opcional, wipe, erros/retry, eventos e destroy.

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

const KLOUD_REPORT_OK = {
  success: true,
  cancelled: false,
  needsReboot: false,
  remaining: [],
  logPath: 'C:\\logs\\kloud-games-uninstall.log',
  error: null,
  stage: null,
  msiexecKind: null,
  report: {
    exeGone: true,
    serviceGone: true,
    registryGone: true,
    shortcutsGone: true,
    tempCleaned: true,
    configGone: true,
    remaining: [],
    logPath: 'C:\\logs\\kloud-games-uninstall.log'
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
      case 'uninstall_kloud_games':
        return Promise.resolve(KLOUD_REPORT_OK)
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

async function openKloudAndConfirm(fixture, phrase = 'KLOUD_GAMES') {
  fixture.flow.openKloud({
    status: 'installed',
    exePath: 'C:\\Program Files\\KLOUD_GAMES\\KLOUD_GAMES.exe',
    service: 'running',
    entry: {
      installLocation: 'C:\\Program Files\\KLOUD_GAMES',
      displayVersion: '2.1.0'
    }
  })
  let modal = currentModal(fixture.doc)
  const input = modal.querySelector('#kolnd-uninstall-kloud-phrase')
  setInput(input, phrase)
  buttonByText(modal, 'Desinstalar Kloud Games').dispatch('click')
  await flushPromises(2)
  return currentModal(fixture.doc)
}

async function openHubAndConfirm(fixture, phrase = 'Kolnd Hub') {
  fixture.flow.openHub({ isPackaged: true, available: true })
  let modal = currentModal(fixture.doc)
  const input = modal.querySelector('#kolnd-uninstall-hub-phrase')
  setInput(input, phrase)
  buttonByText(modal, 'Desinstalar Kolnd Hub').dispatch('click')
  await flushPromises(2)
  return currentModal(fixture.doc)
}

function buttonByText(root, text) {
  return findButtonByText(root, text)
}

test('fluxo Kloud Games: confirmação, progresso/log, laudo, logs e concluir', async () => {
  const gameDeferred = deferred()
  const fixture = createFlowFixture({
    overrides: {
      uninstall_kloud_games: () => gameDeferred.promise
    }
  })
  const { doc, bus, flow, calls, toasts, locks, refreshes, dismissals } = fixture

  flow.openKloud({
    status: 'installed',
    exePath: 'C:\\Program Files\\KLOUD_GAMES\\KLOUD_GAMES.exe',
    service: 'running',
    entry: { installLocation: 'C:\\Program Files\\KLOUD_GAMES', displayVersion: '2.1.0' }
  })
  let modal = currentModal(doc)
  assert.ok(modal)
  assert.match(modal.textContent, /Desinstalar Kloud Games/)
  assert.match(modal.textContent, /Instalado em C:\\Program Files\\KLOUD_GAMES/)
  const input = modal.querySelector('#kolnd-uninstall-kloud-phrase')
  assert.ok(input)
  assert.equal(input.focusCount >= 1, true)
  const confirm = buttonByText(modal, 'Desinstalar Kloud Games')
  assert.equal(confirm.disabled, true)

  // Texto errado limpa o erro no input e mantém o botão desabilitado.
  setInput(input, 'errado')
  assert.equal(confirm.disabled, true)
  // Clique forçado no botão desabilitado com frase errada mostra erro no campo.
  confirm.dispatch('click')
  assert.equal(confirm.disabled, true)
  const fieldError = modal.querySelector('.kolnd-settings__field-error')
  assert.equal(fieldError.hidden, false)
  assert.match(fieldError.textContent, /Digite KLOUD_GAMES para confirmar\./)

  // Frase correta (case-insensitive) habilita e inicia o fluxo.
  setInput(input, 'kloud_games')
  assert.equal(confirm.disabled, false)
  assert.equal(fieldError.hidden, true)
  confirm.dispatch('click')
  await flushPromises(2)

  const kloudCall = calls.find((call) => call.command === 'uninstall_kloud_games')
  assert.deepEqual(kloudCall.args, { confirmation: 'kloud_games' })
  assert.deepEqual(locks, [true])
  modal = currentModal(doc)
  assert.match(modal.textContent, /Desinstalação em andamento/)
  const progressBar = modal.querySelector('[role="progressbar"]')
  assert.equal(progressBar.getAttribute('aria-valuenow'), '0')
  const statusText = modal.querySelector('[role="status"]')
  assert.ok(statusText)

  // Progresso/log: evento com passo desconhecido é ignorado; log não-string ignorado.
  bus.emit('uninstall:progress', { stepId: 'nao-existe', status: 'running', progress: 5 })
  bus.emit('uninstall:log', '')
  bus.emit('uninstall:log', 123)
  bus.emit('uninstall:progress', {
    stepId: 'check',
    status: 'running',
    progress: 20,
    message: 'Verificando instalação…'
  })
  assert.equal(statusText.textContent, 'Verificando instalação…')
  assert.equal(progressBar.getAttribute('aria-valuenow'), '20')
  assert.equal(modal.querySelector('.kolnd-settings__progress-value').textContent, '20%')
  assert.equal(modal.querySelector('.kolnd-settings__progress-fill').style.width, '20%')

  bus.emit('uninstall:progress', { stepId: 'kill', status: 'done', progress: 55 })
  const steps = modal.querySelectorAll('.kolnd-settings__uninstall-step')
  assert.equal(steps.length, 6)
  assert.equal(steps[0].classList.contains('kolnd-settings__uninstall-step--done'), true)
  assert.equal(steps[1].classList.contains('kolnd-settings__uninstall-step--current'), true)
  assert.equal(steps[0].querySelector('.kolnd-settings__uninstall-step-marker').textContent, '✓')
  assert.equal(steps[1].querySelector('.kolnd-settings__uninstall-step-marker').textContent, '✓')

  bus.emit('uninstall:log', '[check] Início')
  bus.emit('uninstall:log', '[kill] Processo encerrado')
  const logSummary = modal.querySelector('.kolnd-settings__uninstall-logs-summary')
  assert.equal(logSummary.textContent, 'Log ao vivo (2 linhas)')
  assert.equal(modal.querySelectorAll('.kolnd-settings__uninstall-log-line').length, 2)

  // Mais de 200 linhas: mantém o limite visual e atualiza o contador.
  for (let index = 0; index < 201; index += 1) bus.emit('uninstall:log', `linha ${index}`)
  const logBox = modal.querySelector('.kolnd-settings__uninstall-log')
  assert.equal(logBox.children.length, 200)
  assert.equal(logSummary.textContent, 'Log ao vivo (203 linhas)')

  // Resolução do IPC: troca para o laudo, desliga listeners e destrava.
  gameDeferred.resolve(KLOUD_REPORT_OK)
  await flushPromises()
  modal = currentModal(doc)
  assert.match(modal.textContent, /Kloud Games desinstalado/)
  assert.match(modal.textContent, /Executável KLOUD_GAMES\.exe/)
  assert.equal(modal.querySelectorAll('.kolnd-settings__uninstall-check--ok').length, 6)
  assert.deepEqual(refreshes, [{ render: false }])
  assert.equal(lastToast(toasts).kind, 'success')
  assert.equal(lastToast(toasts).message, 'Kloud Games desinstalado.')
  assert.equal(bus.count('uninstall:progress'), 0)
  assert.equal(bus.count('uninstall:log'), 0)
  assert.equal(bus.count('uninstall:complete'), 0)

  // Abrir pasta de logs fica aberto; "Concluir" fecha e dispara onDismiss.
  buttonByText(modal, 'Abrir pasta de logs').dispatch('click')
  await flushPromises()
  assert.equal(calls.filter((call) => call.command === 'uninstall_open_logs').length, 1)
  assert.ok(currentModal(doc))
  buttonByText(modal, 'Concluir').dispatch('click')
  assert.equal(currentModal(doc), null)
  assert.equal(dismissals.length, 1)
})

test('fluxo Kloud Games: laudo parcial, reboot, relatório com falhas e logs com erro', async () => {
  const fixture = createFlowFixture({
    overrides: {
      uninstall_kloud_games: () =>
        Promise.resolve({
          success: true,
          cancelled: false,
          needsReboot: true,
          remaining: ['Atalho restante'],
          logPath: 'C:\\logs\\kloud.log',
          error: null,
          stage: null,
          msiexecKind: null,
          report: {
            exeGone: true,
            serviceGone: true,
            registryGone: false,
            shortcutsGone: false,
            tempCleaned: true,
            configGone: true,
            remaining: [],
            logPath: 'C:\\logs\\kloud.log'
          }
        }),
      uninstall_open_logs: () => Promise.reject(new Error('Explorer falhou'))
    }
  })
  const { doc, flow, toasts } = fixture

  flow.openKloud({ status: 'installed', service: 'stopped', entry: null })
  let modal = currentModal(doc)
  assert.match(modal.textContent, /versão —/)
  assert.match(modal.textContent, /serviço KLOUD_GAMESsvc: parado/)
  const input = modal.querySelector('#kolnd-uninstall-kloud-phrase')
  setInput(input, 'KLOUD_GAMES')
  buttonByText(modal, 'Desinstalar Kloud Games').dispatch('click')
  await flushPromises()

  modal = currentModal(doc)
  assert.match(modal.textContent, /Desinstalação concluída parcialmente/)
  assert.match(modal.textContent, /Atalho restante/)
  assert.match(modal.textContent, /Reinicie o PC para concluir a remoção\./)
  assert.equal(lastToast(toasts).kind, 'info')
  assert.match(lastToast(toasts).message, /parcialmente/)

  // Logs com rejeição vira toast de erro sem fechar o modal.
  buttonByText(modal, 'Abrir pasta de logs').dispatch('click')
  await flushPromises()
  assert.equal(lastToast(toasts).message, 'Explorer falhou')
  buttonByText(modal, 'Concluir').dispatch('click')
  assert.equal(currentModal(doc), null)

  // Logs que lançam sincronamente também viram toast.
  const throwFixture = createFlowFixture({
    overrides: {
      uninstall_kloud_games: () => Promise.resolve(KLOUD_REPORT_OK),
      uninstall_open_logs: () => {
        throw new Error('sincrono')
      }
    }
  })
  throwFixture.flow.openKloud({ status: 'missing' })
  let throwModal = currentModal(throwFixture.doc)
  assert.match(throwModal.textContent, /Não instalado\./)
  setInput(throwModal.querySelector('#kolnd-uninstall-kloud-phrase'), 'KLOUD_GAMES')
  buttonByText(throwModal, 'Desinstalar Kloud Games').dispatch('click')
  await flushPromises()
  throwModal = currentModal(throwFixture.doc)
  buttonByText(throwModal, 'Abrir pasta de logs').dispatch('click')
  assert.equal(lastToast(throwFixture.toasts).message, 'sincrono')
  buttonByText(throwModal, 'Concluir').dispatch('click')

  // openLogs com retorno não-thenable não quebra.
  const plainFixture = createFlowFixture({
    overrides: {
      uninstall_kloud_games: () => Promise.resolve(KLOUD_REPORT_OK),
      uninstall_open_logs: () => undefined
    }
  })
  plainFixture.flow.openKloud({ status: 'partial', service: 'stopped' })
  let plainModal = currentModal(plainFixture.doc)
  assert.match(plainModal.textContent, /Instalação quebrada/)
  setInput(plainModal.querySelector('#kolnd-uninstall-kloud-phrase'), 'KLOUD_GAMES')
  buttonByText(plainModal, 'Desinstalar Kloud Games').dispatch('click')
  await flushPromises()
  plainModal = currentModal(plainFixture.doc)
  buttonByText(plainModal, 'Abrir pasta de logs').dispatch('click')
  assert.equal(plainFixture.toasts.length, 1)
  buttonByText(plainModal, 'Concluir').dispatch('click')
})

test('fluxo Kloud Games: erro/cancelado, retry com aviso, rejeição e throw síncrono', async () => {
  const failure = {
    success: false,
    cancelled: false,
    needsReboot: false,
    remaining: [],
    logPath: 'C:\\logs\\kloud.log',
    error: 'MSI falhou.',
    stage: 'kill',
    msiexecKind: 'failed',
    report: null
  }
  const fixture = createFlowFixture({
    overrides: {
      uninstall_kloud_games: () => Promise.resolve(failure)
    }
  })
  const { doc, flow, toasts, dismissals } = fixture
  flow.openKloud({ status: 'installed', entry: null })
  let modal = currentModal(doc)
  setInput(modal.querySelector('#kolnd-uninstall-kloud-phrase'), 'KLOUD_GAMES')
  buttonByText(modal, 'Desinstalar Kloud Games').dispatch('click')
  await flushPromises()

  modal = currentModal(doc)
  assert.match(modal.textContent, /Falha ao desinstalar/)
  assert.match(modal.textContent, /MSI falhou\./)
  assert.match(modal.textContent, /Gerenciador de Tarefas/)
  assert.equal(lastToast(toasts).kind, 'error')
  assert.match(lastToast(toasts).message, /Falha ao desinstalar o Kloud Games: MSI falhou\./)

  // Retry volta para a confirmação mostrando o erro anterior e foca o campo.
  buttonByText(modal, 'Tentar novamente').dispatch('click')
  modal = currentModal(doc)
  assert.match(modal.textContent, /Desinstalar Kloud Games/)
  assert.match(modal.textContent, /⚠ MSI falhou\./)
  assert.equal(modal.querySelector('#kolnd-uninstall-kloud-phrase').focusCount >= 1, true)
  buttonByText(modal, 'Cancelar').dispatch('click')
  assert.equal(currentModal(doc), null)
  assert.equal(dismissals.length, 1)

  // Cancelado pelo usuário (msiexecKind cancelled) usa tom neutro/info.
  const cancelledFixture = createFlowFixture({
    overrides: {
      uninstall_kloud_games: () =>
        Promise.resolve({ ...failure, error: null, stage: null, msiexecKind: 'cancelled' })
    }
  })
  cancelledFixture.flow.openKloud({ status: 'installed', entry: null })
  modal = currentModal(cancelledFixture.doc)
  setInput(modal.querySelector('#kolnd-uninstall-kloud-phrase'), 'KLOUD_GAMES')
  buttonByText(modal, 'Desinstalar Kloud Games').dispatch('click')
  await flushPromises()
  modal = currentModal(cancelledFixture.doc)
  assert.match(modal.textContent, /Cancelado por você\./)
  assert.equal(lastToast(cancelledFixture.toasts).kind, 'info')
  assert.equal(lastToast(cancelledFixture.toasts).message, 'Desinstalação cancelada.')
  buttonByText(modal, 'Fechar').dispatch('click')
  assert.equal(currentModal(cancelledFixture.doc), null)

  // Rejeição do IPC sem mensagem usa fallback.
  const rejectFixture = createFlowFixture({
    overrides: {
      uninstall_kloud_games: () => Promise.reject({})
    }
  })
  rejectFixture.flow.openKloud({ status: 'installed', entry: null })
  modal = currentModal(rejectFixture.doc)
  setInput(modal.querySelector('#kolnd-uninstall-kloud-phrase'), 'KLOUD_GAMES')
  buttonByText(modal, 'Desinstalar Kloud Games').dispatch('click')
  await flushPromises()
  modal = currentModal(rejectFixture.doc)
  assert.match(modal.textContent, /Não foi possível concluir a ação\./)
  assert.match(rejectFixture.toasts.at(-1).message, /erro desconhecido|Falha/)

  // Exceção síncrona do call também vira tela de erro.
  const throwFixture = createFlowFixture({
    overrides: {
      uninstall_kloud_games: () => {
        throw new Error('call explodiu')
      }
    }
  })
  throwFixture.flow.openKloud({ status: 'installed', entry: null })
  modal = currentModal(throwFixture.doc)
  setInput(modal.querySelector('#kolnd-uninstall-kloud-phrase'), 'KLOUD_GAMES')
  buttonByText(modal, 'Desinstalar Kloud Games').dispatch('click')
  await flushPromises()
  modal = currentModal(throwFixture.doc)
  assert.match(modal.textContent, /call explodiu/)
  buttonByText(modal, 'Fechar').dispatch('click')
})

test('fluxo Kloud Games: evento uninstall:complete antecipado vence a promessa', async () => {
  const pending = deferred()
  const fixture = createFlowFixture({
    overrides: {
      uninstall_kloud_games: () => pending.promise
    }
  })
  const { doc, bus, flow, toasts } = fixture
  flow.openKloud({ status: 'installed', entry: null })
  let modal = currentModal(doc)
  setInput(modal.querySelector('#kolnd-uninstall-kloud-phrase'), 'KLOUD_GAMES')
  buttonByText(modal, 'Desinstalar Kloud Games').dispatch('click')
  await flushPromises(2)

  bus.emit('uninstall:complete', KLOUD_REPORT_OK)
  modal = currentModal(doc)
  assert.match(modal.textContent, /Kloud Games desinstalado/)
  const toastCount = toasts.length
  // Evento duplicado e promessa atrasada são ignorados.
  bus.emit('uninstall:complete', KLOUD_REPORT_OK)
  pending.resolve(KLOUD_REPORT_OK)
  await flushPromises()
  assert.equal(toasts.length, toastCount)
  assert.equal(bus.count('uninstall:complete'), 0)
  buttonByText(modal, 'Concluir').dispatch('click')
})

test('fluxo Kloud Games: locked bloqueia confirmação; sessão substituída e destroy', async () => {
  const fixture = createFlowFixture({ locked: true })
  const { doc, flow, dismissals, bus } = fixture
  flow.openKloud({ status: 'installed', entry: null })
  let modal = currentModal(doc)
  const input = modal.querySelector('#kolnd-uninstall-kloud-phrase')
  setInput(input, 'KLOUD_GAMES')
  assert.equal(buttonByText(modal, 'Desinstalar Kloud Games').disabled, true)

  // Abrir outro fluxo descarta o modal anterior (uma sessão ativa por vez).
  flow.openKloud({ status: 'missing' })
  const modals = doc.body.querySelectorAll('.kolnd-modal')
  assert.equal(modals.length, 1)
  assert.match(currentModal(doc).textContent, /Não instalado\./)

  // destroy fecha o modal ativo; abrir depois do destroy é inerte.
  flow.destroy()
  assert.equal(currentModal(doc), null)
  assert.equal(bus.count('uninstall:progress'), 0)
  flow.openKloud({ status: 'installed' })
  flow.openHub({ isPackaged: true, available: true })
  assert.equal(currentModal(doc), null)
  assert.equal(dismissals.length, 0)
})

test('fluxo Hub: gate bloqueado, opções de dados, backup (sucesso/erro/busy/stale) e confirmação', async () => {
  const backupDeferred = deferred()
  const hubDeferred = deferred()
  let backupMode = 'deferred'
  const fixture = createFlowFixture({
    overrides: {
      uninstall_backup_data: (args) => {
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
  const { doc, flow, toasts, calls, locks, dismissals, bus } = fixture

  // Gate bloqueado (não empacotado).
  flow.openHub({ isPackaged: false, available: false })
  let modal = currentModal(doc)
  assert.match(modal.textContent, /Desinstalar o Kolnd Hub\?/)
  assert.match(modal.textContent, /Disponível apenas no app instalado/)
  const gateInput = modal.querySelector('#kolnd-uninstall-hub-phrase')
  setInput(gateInput, 'Kolnd Hub')
  assert.equal(buttonByText(modal, 'Desinstalar Kolnd Hub').disabled, true)
  buttonByText(modal, 'Cancelar').dispatch('click')
  assert.equal(currentModal(doc), null)
  assert.equal(dismissals.length, 1)

  // Gate liberado: opções de dados e backup.
  flow.openHub({ isPackaged: true, available: true })
  modal = currentModal(doc)
  assert.equal(modal.querySelector('#kolnd-uninstall-hub-phrase').focusCount >= 1, true)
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
  const backupStatus = modal.querySelector('.kolnd-settings__meta')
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

  // Faz um backup válido por último para enviar backupPath ao uninstall_hub.
  backupMode = 'success'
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
      skipKloud: false,
      backupPath: 'C:\\Backups\\hub'
    }
  })
  assert.deepEqual(locks, [true])
  modal = currentModal(doc)
  assert.match(modal.textContent, /Desinstalação em andamento/)
  assert.equal(modal.querySelectorAll('.kolnd-settings__uninstall-step').length, 5)

  // Progresso do Hub ignora subpassos do Kloud; log e complete funcionam.
  bus.emit('uninstall:progress', { stepId: 'check', status: 'running', progress: 10 })
  bus.emit('uninstall:progress', { stepId: 'kloud', status: 'running', progress: 30 })
  assert.equal(modal.querySelector('[role="status"]').textContent, 'Desinstalando o Kloud Games…')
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

test('fluxo Hub: pausa no Kloud, escolha só o Hub, cancelar e preservação de opções', async () => {
  const hubCalls = []
  let hubResult = { success: false, paused: true, kloudError: 'UAC recusado' }
  let secondFlowCalls = 0
  const fixture = createFlowFixture({
    overrides: {
      uninstall_hub: (args) => {
        hubCalls.push(args)
        return Promise.resolve(hubResult)
      }
    }
  })
  const { doc, flow, toasts, dismissals } = fixture

  flow.openHub({ isPackaged: true, available: true })
  let modal = currentModal(doc)
  const radios = findAll(modal, (node) => node.tagName === 'INPUT' && node.type === 'radio')
  radios[1].checked = true
  radios[1].dispatch('change')
  setInput(modal.querySelector('#kolnd-uninstall-hub-phrase'), 'Kolnd Hub')
  buttonByText(modal, 'Desinstalar Kolnd Hub').dispatch('click')
  await flushPromises()

  modal = currentModal(doc)
  assert.match(modal.textContent, /Não foi possível desinstalar o Kloud Games/)
  assert.match(modal.textContent, /motivo: UAC recusado/)
  assert.match(modal.textContent, /apagar tudo/)
  assert.equal(hubCalls.length, 1)

  // Cancelar na escolha fecha e dispara onDismiss.
  buttonByText(modal, 'Cancelar').dispatch('click')
  assert.equal(currentModal(doc), null)
  assert.equal(dismissals.length, 1)

  // Reabrir e escolher "só o Hub" preserva opções e envia skipKloud: true.
  hubResult = { success: true, spawned: true }
  flow.openHub({ isPackaged: true, available: true })
  modal = currentModal(doc)
  const radios2 = findAll(modal, (node) => node.tagName === 'INPUT' && node.type === 'radio')
  radios2[1].checked = true
  radios2[1].dispatch('change')
  setInput(modal.querySelector('#kolnd-uninstall-hub-phrase'), 'Kolnd Hub')
  fixture.overrides.uninstall_hub = (args) => {
    hubCalls.push(args)
    secondFlowCalls += 1
    return Promise.resolve(
      secondFlowCalls === 1 ? { success: false, paused: true, error: 'erro genérico' } : hubResult
    )
  }
  buttonByText(modal, 'Desinstalar Kolnd Hub').dispatch('click')
  await flushPromises()
  modal = currentModal(doc)
  assert.match(modal.textContent, /motivo: erro genérico/)
  assert.match(modal.textContent, /apagar tudo/)
  buttonByText(modal, 'Desinstalar só o Hub').dispatch('click')
  await flushPromises()
  assert.equal(hubCalls.length, 3)
  assert.equal(hubCalls[2].args.skipKloud, true)
  assert.equal(hubCalls[2].args.wipeUserData, true)
  modal = currentModal(doc)
  assert.match(modal.textContent, /Desinstalador do Kolnd Hub iniciado/)
  assert.equal(lastToast(toasts).kind, 'success')
  buttonByText(modal, 'Fechar').dispatch('click')
})

test('fluxo Hub: falha não pausada mostra aviso/wipeErrors, rejeição, throw e sucesso com wipeErrors', async () => {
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

  // Sucesso com wipeErrors (plural) + abrir logs.
  fixture.overrides.uninstall_hub = () =>
    Promise.resolve({ success: true, spawned: true, wipeErrors: ['a', 'b'] })
  flow.openHub({ isPackaged: true, available: true })
  modal = currentModal(doc)
  setInput(modal.querySelector('#kolnd-uninstall-hub-phrase'), 'Kolnd Hub')
  buttonByText(modal, 'Desinstalar Kolnd Hub').dispatch('click')
  await flushPromises()
  modal = currentModal(doc)
  assert.match(modal.textContent, /2 itens não puderam ser apagados/)
  buttonByText(modal, 'Abrir pasta de logs').dispatch('click')
  await flushPromises()
  assert.equal(
    calls.some((call) => call.command === 'uninstall_open_logs'),
    true
  )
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
      },
      uninstall_kloud_games: () => Promise.resolve(KLOUD_REPORT_OK)
    }
  })
  fixture.flow.openKloud({ status: 'installed', entry: null })
  let modal = currentModal(fixture.doc)
  setInput(modal.querySelector('#kolnd-uninstall-kloud-phrase'), 'KLOUD_GAMES')
  buttonByText(modal, 'Desinstalar Kloud Games').dispatch('click')
  await flushPromises()
  modal = currentModal(fixture.doc)
  assert.match(modal.textContent, /Kloud Games desinstalado/)
  assert.equal(cleanupCalled, 3)
  buttonByText(modal, 'Concluir').dispatch('click')

  // refreshLockStatus retornando promessa rejeitada também é ignorado.
  const rejectFixture = createFlowFixture({
    overrides: {
      refreshLockStatus: () => Promise.reject(new Error('refresh rejeitou')),
      uninstall_kloud_games: () => Promise.resolve(KLOUD_REPORT_OK)
    }
  })
  rejectFixture.flow.openKloud({ status: 'installed', entry: null })
  modal = currentModal(rejectFixture.doc)
  setInput(modal.querySelector('#kolnd-uninstall-kloud-phrase'), 'KLOUD_GAMES')
  buttonByText(modal, 'Desinstalar Kloud Games').dispatch('click')
  await flushPromises()
  modal = currentModal(rejectFixture.doc)
  assert.match(modal.textContent, /Kloud Games desinstalado/)
  buttonByText(modal, 'Concluir').dispatch('click')

  // refreshLockStatus retornando valor simples.
  const plainFixture = createFlowFixture({
    overrides: {
      refreshLockStatus: () => undefined,
      uninstall_kloud_games: () => Promise.resolve(KLOUD_REPORT_OK)
    }
  })
  plainFixture.flow.openKloud({ status: 'installed', entry: null })
  modal = currentModal(plainFixture.doc)
  setInput(modal.querySelector('#kolnd-uninstall-kloud-phrase'), 'KLOUD_GAMES')
  buttonByText(modal, 'Desinstalar Kloud Games').dispatch('click')
  await flushPromises()
  buttonByText(currentModal(plainFixture.doc), 'Concluir').dispatch('click')
})

test('modais que lançam ao fechar/destruir são tolerados; listener sem cleanup', async () => {
  let closeCalls = 0
  let destroyCalls = 0
  let opened = 0
  const modalFactory = () => {
    const modal = {
      open() {},
      close() {
        closeCalls += 1
        if (opened === 1) throw new Error('close quebrou')
      },
      destroy() {
        destroyCalls += 1
        throw new Error('destroy quebrou')
      },
      getAction: () => ({ disabled: false })
    }
    return modal
  }
  const fixture = createFlowFixture({
    overrides: {
      openModal: () => {
        opened += 1
        return modalFactory()
      },
      listenEvent: () => null,
      uninstall_kloud_games: () => Promise.resolve(KLOUD_REPORT_OK)
    }
  })
  fixture.flow.openKloud({ status: 'installed', entry: null })
  // Confirm action handler precisa de input real; aqui o modal fake não tem DOM,
  // então só exercitamos a troca de modal e o destroy tolerante.
  fixture.flow.openKloud({ status: 'missing' })
  assert.equal(closeCalls, 0)
  fixture.flow.destroy()
  assert.equal(destroyCalls, 2)
  fixture.flow.destroy()
})

test('handlers com getAction ausente não quebram a confirmação', async () => {
  const doc = createFakeDocument()
  const win = createFakeWindow(doc)
  const calls = []
  let modalElement = null
  const fixture = createFlowFixture({
    overrides: {
      openModal: (modalOptions) => {
        // Usa createModal real, mas remove getAction do retorno para cobrir o guard.
        const modal = createModal({ doc, win, ...modalOptions })
        modal.open()
        modalElement = modal
        const wrapped = {
          ...modal,
          getAction: () => null,
          close: modal.close,
          destroy: modal.destroy
        }
        return wrapped
      }
    }
  })
  // O fixture acima usa outro doc; refaz no doc local para inspecionar o DOM.
  const flow = createUninstallFlow({
    doc,
    win,
    call: () => Promise.resolve(KLOUD_REPORT_OK),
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
  flow.openKloud({ status: 'installed', entry: null })
  const modal = doc.body.querySelector('.kolnd-modal')
  const input = modal.querySelector('#kolnd-uninstall-kloud-phrase')
  setInput(input, 'KLOUD_GAMES')
  buttonByText(modal, 'Desinstalar Kloud Games').dispatch('click')
  await flushPromises()
  assert.ok(modalElement)
  flow.destroy()
  assert.equal(calls.length, 0)
  assert.equal(fixture.dismissals.length, 0)
})
