// Testes de fluxo do terminal OpenCode (fake DOM + invoke/eventos fake):
// montagem, ativação/início, eventos de saída/status/log, teclado/colagem,
// logs, ações, resize, rollback/erro e destroy. Inclui helpers puros com
// bordas de teclado/colagem/chunks/listeners.

import test from 'node:test'
import assert from 'node:assert/strict'

import {
  OPENCODE_COMMANDS,
  OPENCODE_DEFAULT_COMMAND,
  OPENCODE_EVENTS,
  OPENCODE_TEXTS,
  chunkInputText,
  createOpenCodeTerminal,
  formatLogLevel,
  formatLogTime,
  formatLogsForCopy,
  keyEventToInput,
  listenTauriEvent,
  normalizePasteText
} from './opencodeTerminal.mjs'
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

function defaultLogs() {
  return [
    { timestamp: '2026-12-17T12:00:00.000Z', level: 'info', message: 'Iniciado' },
    { timestamp: '', level: 'warn', message: 'Aviso sem hora' },
    { timestamp: 'data-invalida', level: 'error', message: 'Erro sem data' },
    { timestamp: '2026-12-17T12:00:01.000Z', level: 'desconhecido', message: 'Nível padrão' }
  ]
}

function createFixture(options = {}) {
  const doc = createFakeDocument()
  const win = createFakeWindow(doc, options.winOptions)
  options.winSetup?.(win, doc)
  const container = doc.createElement('div')
  let shell = null
  if (options.withShell) {
    shell = doc.createElement('div')
    shell.id = 'app'
    shell.setAttribute('id', 'app')
    doc.body.append(shell)
    shell.append(container)
  } else {
    doc.body.append(container)
  }
  const calls = []
  const listeners = new Map()
  const unsubscribed = []
  const data = { output: options.output, logs: options.logs, ...(options.data ?? {}) }
  const overrides = { ...(options.overrides ?? {}) }
  const invoke = (command, args) => {
    calls.push({ command, args })
    if (typeof overrides[command] === 'function') {
      return overrides[command](args, calls, data)
    }
    switch (command) {
      case OPENCODE_COMMANDS.start:
        return ok({
          status: 'ready',
          cols: args?.args?.cols ?? 20,
          rows: args?.args?.rows ?? 5,
          pid: 4321,
          opencodeAvailable: true,
          message: null,
          logs: Array.isArray(data.logs) ? data.logs : defaultLogs(),
          output: data.output ?? '\x1b[7mPronto\x1b[0m'
        })
      case OPENCODE_COMMANDS.stop:
        return ok({
          status: 'stopped',
          cols: args?.args?.cols ?? 20,
          rows: args?.args?.rows ?? 5,
          pid: null,
          opencodeAvailable: true,
          message: null,
          logs: [],
          output: ''
        })
      case OPENCODE_COMMANDS.stateGet:
        return ok({
          status: 'stopped',
          cols: 20,
          rows: 5,
          pid: null,
          opencodeAvailable: true,
          message: null,
          logs: [],
          output: ''
        })
      case OPENCODE_COMMANDS.cwdGet:
        return ok({
          cwd: 'C:\\Pasta Padrão',
          defaultCwd: 'C:\\Pasta Padrão',
          isDefault: true,
          warning: null
        })
      case OPENCODE_COMMANDS.pickCwd:
        return ok({
          canceled: true,
          cwd: 'C:\\Pasta Padrão',
          defaultCwd: 'C:\\Pasta Padrão',
          isDefault: true,
          warning: null
        })
      case OPENCODE_COMMANDS.resetCwd:
        return ok({
          cwd: 'C:\\Pasta Padrão',
          defaultCwd: 'C:\\Pasta Padrão',
          isDefault: true,
          warning: null
        })
      case OPENCODE_COMMANDS.fullscreen:
        return ok({ active: args?.args?.active === true })
      case OPENCODE_COMMANDS.startupGet:
        return ok({ api: data.startup?.api ?? '', startup: data.startup?.startup ?? '' })
      case OPENCODE_COMMANDS.setStartup: {
        data.startup = {
          api: args?.args?.api ?? '',
          startup: args?.args?.startup ?? ''
        }
        return ok(data.startup)
      }
      default:
        return ok(null)
    }
  }
  const defaultListen = (name, handler) => {
    if (!listeners.has(name)) listeners.set(name, [])
    listeners.get(name).push(handler)
    return () => unsubscribed.push(name)
  }
  const listenEvent =
    options.listenEvent === undefined ? defaultListen : options.listenEvent
  const controller = createOpenCodeTerminal({
    doc,
    win,
    container: options.noContainer ? undefined : container,
    invoke: options.noInvoke ? undefined : invoke,
    listenEvent,
    initialCols: options.initialCols ?? 20,
    initialRows: options.initialRows ?? 5
  })
  const emit = (name, event) => {
    for (const handler of [...(listeners.get(name) ?? [])]) handler(event)
  }
  return {
    doc,
    win,
    container,
    shell,
    calls,
    listeners,
    unsubscribed,
    controller,
    root: controller.getElement(),
    emit,
    data,
    overrides,
    invoke
  }
}

function button(root, label) {
  return findButtonByText(root, label)
}

function groupHidden(root, label) {
  const el = button(root, label)
  return Boolean(el) && el.parentNode.hidden === true
}

test('createOpenCodeTerminal exige document e monta o DOM inicial', () => {
  assert.throws(() => createOpenCodeTerminal({ doc: null, win: null }), TypeError)
  const ctx = createFixture()
  const { controller, container } = ctx
  const root = controller.getElement()
  assert.equal(root.parentNode, container)
  assert.match(root.className, /kolnd-opencode/)
  assert.equal(root.dataset.opencodeTerminal, expectStringId(root.dataset.opencodeTerminal))
  assert.equal(root.querySelector('.kolnd-opencode__title').textContent, OPENCODE_TEXTS.title)
  assert.equal(
    root.querySelector('.kolnd-opencode__subtitle').textContent,
    OPENCODE_TEXTS.subtitle
  )
  assert.equal(root.querySelector('.kolnd-opencode__status-label').textContent, 'Parado')

  assert.equal(groupHidden(root, OPENCODE_TEXTS.start), false)
  assert.equal(groupHidden(root, 'Parar'), true)
  assert.equal(groupHidden(root, 'Tentar novamente'), true)
  assert.equal(root.querySelector('.kolnd-opencode__error').hidden, true)
  assert.equal(root.querySelector('.kolnd-opencode__logs').hidden, false)
  const toggle = button(root, 'Logs')
  assert.equal(toggle.getAttribute('aria-expanded'), 'true')
  assert.match(toggle.getAttribute('aria-controls'), /kolnd-opencode-logs-/)
  assert.equal(root.querySelector('.kolnd-terminal').tabIndex, 0)
  assert.equal(root.querySelector('.kolnd-terminal').getAttribute('role'), 'group')
  assert.equal(root.querySelector('.kolnd-terminal__measure').textContent, 'MMMMMMMMMM')
  const empty = root.querySelector('.kolnd-opencode__log-empty')
  assert.equal(empty.textContent, OPENCODE_TEXTS.emptyLogs)

  const state = controller.getState()
  assert.equal(state.status, 'stopped')
  assert.equal(state.message, null)
  assert.equal(state.pid, null)
  assert.equal(state.opencodeAvailable, null)
  assert.equal(state.operationError, null)
  assert.equal(state.busy, false)
  assert.deepEqual(state.logs, [])
  assert.equal(state.logsOpen, true)
  assert.equal(state.cols, 20)
  assert.equal(state.rows, 5)
  assert.equal(state.activated, false)
  assert.equal(state.active, false)
  assert.equal(state.startedOnce, false)
  assert.deepEqual(controller.getEmulator().getSize(), { cols: 20, rows: 5 })

  // Clique no terminal foca a superfície; sem container explícito, mount anexa.
  root.querySelector('.kolnd-terminal').click()
  assert.equal(ctx.doc.activeElement, root.querySelector('.kolnd-terminal'))

  const doc2 = createFakeDocument()
  const win2 = createFakeWindow(doc2)
  const loose = createOpenCodeTerminal({ doc: doc2, win: win2, invoke: ctx.invoke })
  const host = doc2.createElement('div')
  doc2.body.append(host)
  assert.equal(loose.getElement().parentNode, null)
  loose.mount(host)
  assert.equal(loose.getElement().parentNode, host)
  loose.mount(host)
  assert.equal(host.children.length, 1)
  loose.destroy({ stopSession: false })
})

function expectStringId(value) {
  assert.match(value, /^\d+$/)
  return value
}

test('clique dentro do terminal foca; clique fora devolve o foco ao Hub', () => {
  const ctx = createFixture()
  const { controller, root, doc } = ctx
  const surface = root.querySelector('.kolnd-terminal')
  const terminalWrap = root.querySelector('.kolnd-opencode__terminal')
  const hubArea = doc.createElement('div')
  const hubButton = doc.createElement('button')
  hubArea.append(hubButton)
  doc.body.append(hubArea)

  // Clique em qualquer ponto da área do terminal foca a superfície.
  surface.click()
  assert.equal(doc.activeElement, surface)
  const row = doc.createElement('div')
  surface.append(row)
  doc.activeElement = doc.body
  row.click()
  assert.equal(doc.activeElement, surface)
  doc.activeElement = doc.body
  terminalWrap.dispatch('click', { target: terminalWrap })
  assert.equal(doc.activeElement, surface)

  // Clique em outro controle do bloco OpenCode (fora do canvas) não solta
  // o foco do terminal nem rouba o foco de um controle interno.
  surface.click()
  const headerTitle = root.querySelector('.kolnd-opencode__title')
  headerTitle.click()
  assert.equal(doc.activeElement, surface)

  // Clique fora (área não focável do Hub) solta o foco do terminal.
  doc.body.click()
  assert.equal(doc.activeElement, doc.body)

  // Clique fora já sem foco no terminal não altera o foco.
  const otherHub = doc.createElement('div')
  otherHub.focus()
  doc.body.click()
  assert.equal(doc.activeElement, otherHub)

  // Botão focável do Hub mantém o próprio foco.
  surface.click()
  hubButton.focus()
  hubButton.click()
  assert.equal(doc.activeElement, hubButton)

  // Evento sem alvo (borda defensiva) e blur que lança não quebram.
  surface.click()
  doc.dispatchEvent('click', { target: null })
  assert.equal(doc.activeElement, surface)
  surface.blur = () => {
    throw new Error('blur bloqueado')
  }
  assert.doesNotThrow(() => doc.body.click())

  // destroy remove o listener de clique do documento.
  assert.equal(doc.listenerCount('click'), 1)
  controller.destroy({ stopSession: false })
  assert.equal(doc.listenerCount('click'), 0)
})

test('activate inicia a sessão, reproduz saída/logs, foca e não reinicia na 2ª vez', async () => {
  const ctx = createFixture()
  const { controller, root, calls } = (() => ({
    controller: ctx.controller,
    root: ctx.controller.getElement(),
    calls: ctx.calls
  }))()
  const started = await controller.activate()
  assert.equal(started, true)
  assert.deepEqual(
    [...ctx.listeners.keys()].sort(),
    [
      OPENCODE_EVENTS.data,
      OPENCODE_EVENTS.exit,
      OPENCODE_EVENTS.log,
      OPENCODE_EVENTS.status
    ].sort()
  )
  const startCall = calls.find((call) => call.command === OPENCODE_COMMANDS.start)
  assert.deepEqual(startCall.args, { args: { cols: 20, rows: 5 } })
  const state = controller.getState()
  assert.equal(state.status, 'ready')
  assert.equal(state.pid, 4321)
  assert.equal(state.opencodeAvailable, true)
  assert.equal(state.busy, false)
  assert.equal(state.activated, true)
  assert.equal(state.active, true)
  assert.equal(state.startedOnce, true)
  assert.equal(state.logs.length, 4)
  assert.match(root.querySelector('.kolnd-opencode__status-label').textContent, /OpenCode pronta/)
  assert.equal(root.dataset.status, 'ready')
  assert.equal(groupHidden(root, OPENCODE_TEXTS.start), true)
  assert.equal(groupHidden(root, 'Parar'), false)
  assert.equal(root.querySelector('.kolnd-opencode__live').textContent, OPENCODE_TEXTS.starting)
  assert.equal(ctx.doc.activeElement, root.querySelector('.kolnd-terminal'))

  // Saída inicial foi escrita no emulador e renderizada com estilo inverso.
  const emulator = controller.getEmulator()
  assert.equal(emulator.getPlainText().includes('Pronto'), true)
  const runs = root.querySelectorAll('.kolnd-terminal__run')
  const inverseRun = runs.find((run) => run.textContent === 'Pronto')
  assert.ok(inverseRun)
  assert.equal(inverseRun.style.color, '#05080c')
  assert.equal(inverseRun.style.backgroundColor, '#d8e0e8')

  // Logs renderizados com horário apenas quando o timestamp é válido.
  const items = root.querySelectorAll('.kolnd-opencode__log-item')
  assert.equal(items.length, 4)
  assert.equal(items[0].querySelector('.kolnd-opencode__log-time') !== null, true)
  assert.equal(items[1].querySelector('.kolnd-opencode__log-time'), null)
  assert.equal(items[2].querySelector('.kolnd-opencode__log-time'), null)
  assert.equal(
    items[3].querySelector('.kolnd-opencode__log-level').textContent,
    formatLogLevel('desconhecido')
  )

  // Segunda ativação só redimensiona (sem novo start) e deactivate marca inativo.
  const again = await controller.activate()
  assert.equal(again, true)
  assert.equal(calls.filter((call) => call.command === OPENCODE_COMMANDS.start).length, 1)
  assert.equal(controller.getState().startedOnce, true)
  assert.equal(controller.deactivate(), true)
  assert.equal(controller.getState().active, false)
  controller.destroy()
})

test('eventos: saída, status (com dedupe/anúncio), logs deduplicados e exit', async () => {
  const ctx = createFixture()
  await ctx.controller.activate()
  const root = ctx.controller.getElement()

  // Saída em tempo real: payload objeto e string; inválido ignorado.
  ctx.emit(OPENCODE_EVENTS.data, { payload: { data: '\x1b[1mZ' } })
  ctx.emit(OPENCODE_EVENTS.data, 'W')
  ctx.emit(OPENCODE_EVENTS.data, { payload: { data: 42 } })
  assert.equal(ctx.controller.getEmulator().getPlainText().includes('ZW'), true)

  // Status: starting desabilita botões e anuncia; repetido não muda anúncio.
  ctx.emit(OPENCODE_EVENTS.status, { payload: { status: 'starting' } })
  assert.equal(ctx.controller.getState().status, 'starting')
  assert.equal(ctx.controller.getState().busy, true)
  assert.equal(button(root, OPENCODE_TEXTS.start).disabled, true)
  assert.equal(button(root, 'Parar').disabled, true)
  assert.equal(root.querySelector('.kolnd-opencode__live').textContent, OPENCODE_TEXTS.starting)
  ctx.emit(OPENCODE_EVENTS.status, { payload: { status: 'starting' } })
  assert.equal(root.querySelector('.kolnd-opencode__live').textContent, OPENCODE_TEXTS.starting)

  // Payload de status inválido é ignorado.
  ctx.emit(OPENCODE_EVENTS.status, { payload: { status: 'invalido' } })
  assert.equal(ctx.controller.getState().status, 'starting')

  // Error com mensagem: banner visível, anúncio com a mensagem.
  ctx.emit(OPENCODE_EVENTS.status, {
    payload: { status: 'error', message: '  Falha grave no terminal  ' }
  })
  assert.equal(ctx.controller.getState().status, 'error')
  assert.equal(ctx.controller.getState().busy, false)
  assert.equal(root.querySelector('.kolnd-opencode__live').textContent, 'Falha grave no terminal')
  assert.equal(root.querySelector('.kolnd-opencode__error').hidden, false)
  assert.equal(
    root.querySelector('.kolnd-opencode__error-text').textContent,
    'Falha grave no terminal'
  )
  assert.equal(groupHidden(root, 'Tentar novamente'), false)

  // Error sem mensagem cai no texto padrão.
  ctx.emit(OPENCODE_EVENTS.status, { payload: { status: 'error' } })
  assert.equal(
    root.querySelector('.kolnd-opencode__error-text').textContent,
    OPENCODE_TEXTS.errorFallback
  )
  assert.equal(root.querySelector('.kolnd-opencode__live').textContent, OPENCODE_TEXTS.errorFallback)

  // Ready com pid/opencodeAvailable atualiza o estado.
  ctx.emit(OPENCODE_EVENTS.status, {
    payload: { status: 'ready', pid: 999, opencodeAvailable: false }
  })
  assert.equal(ctx.controller.getState().pid, 999)
  assert.equal(ctx.controller.getState().opencodeAvailable, false)
  assert.equal(root.querySelector('.kolnd-opencode__live').textContent, OPENCODE_TEXTS.ready)

  // Stopped zera pid/startedOnce e anuncia.
  ctx.emit(OPENCODE_EVENTS.status, { payload: { status: 'stopped' } })
  assert.equal(ctx.controller.getState().status, 'stopped')
  assert.equal(ctx.controller.getState().pid, null)
  assert.equal(ctx.controller.getState().startedOnce, false)
  assert.equal(root.querySelector('.kolnd-opencode__live').textContent, OPENCODE_TEXTS.stoppedAnnounce)

  // Logs: evento válido adiciona; repetido é deduplicado; inválido ignorado.
  const logList = root.querySelector('.kolnd-opencode__log-list')
  const beforeLogs = ctx.controller.getState().logs.length
  const logPayload = {
    timestamp: '2026-12-17T12:30:00.000Z',
    level: 'error',
    message: 'Evento de log'
  }
  ctx.emit(OPENCODE_EVENTS.log, { payload: logPayload })
  assert.equal(ctx.controller.getState().logs.length, beforeLogs + 1)
  ctx.emit(OPENCODE_EVENTS.log, { payload: logPayload })
  assert.equal(ctx.controller.getState().logs.length, beforeLogs + 1)
  ctx.emit(OPENCODE_EVENTS.log, { payload: { message: '   ' } })
  ctx.emit(OPENCODE_EVENTS.log, { payload: null })
  assert.equal(ctx.controller.getState().logs.length, beforeLogs + 1)
  const lastItem = logList.querySelectorAll('.kolnd-opencode__log-item').slice(-1)[0]
  assert.equal(lastItem.dataset.level, 'error')
  assert.equal(lastItem.querySelector('.kolnd-opencode__log-level').textContent, 'ERRO')
  assert.equal(lastItem.querySelector('.kolnd-opencode__log-message').textContent, 'Evento de log')

  // Evento exit não lança.
  assert.doesNotThrow(() => ctx.emit(OPENCODE_EVENTS.exit, { payload: { code: 1 } }))
  ctx.controller.destroy()
})

test('teclado, colagem (chunks/CR) e botões Iniciar/Parar/Tentar novamente', async () => {
  const ctx = createFixture()
  const root = ctx.controller.getElement()
  const surface = root.querySelector('.kolnd-terminal')

  // Estado stopped: tecla previne default mas não envia entrada.
  const stoppedKey = surface.dispatch('keydown', { key: 'a' })
  assert.equal(stoppedKey.defaultPrevented, true)
  await flushPromises()
  assert.equal(
    ctx.calls.some((call) => call.command === OPENCODE_COMMANDS.write),
    false
  )

  // Clique em "Abrir PowerShell com OpenCode" inicia a sessão.
  button(root, OPENCODE_TEXTS.start).click()
  await flushPromises()
  assert.equal(ctx.controller.getState().status, 'ready')
  assert.equal(
    ctx.calls.filter((call) => call.command === OPENCODE_COMMANDS.start).length,
    1
  )

  // Tecla válida vira invoke write.
  const keyEvent = surface.dispatch('keydown', { key: 'a' })
  assert.equal(keyEvent.defaultPrevented, true)
  await flushPromises()
  assert.deepEqual(
    ctx.calls.filter((call) => call.command === OPENCODE_COMMANDS.write).slice(-1)[0].args,
    { data: 'a' }
  )

  // Tecla não tratada não previne default e não envia.
  const ignoredKey = surface.dispatch('keydown', { key: 'Process' })
  assert.equal(ignoredKey.defaultPrevented, false)
  surface.dispatch('keydown')

  // Colagem normaliza CRLF/NUL e usa fallback text quando text/plain está vazio.
  const writesBefore = ctx.calls.filter((call) => call.command === OPENCODE_COMMANDS.write).length
  const pasteEvent = surface.dispatch('paste', {
    clipboardData: {
      getData: (type) => (type === 'text/plain' ? '' : 'linha1\r\nlinha2\u0000')
    }
  })
  assert.equal(pasteEvent.defaultPrevented, true)
  await flushPromises()
  const pastedWrites = ctx.calls.filter((call) => call.command === OPENCODE_COMMANDS.write)
  assert.equal(pastedWrites.length, writesBefore + 1)
  assert.equal(pastedWrites[pastedWrites.length - 1].args.data, 'linha1\rlinha2')

  // Colagem sem clipboard / vazia / sem getData é ignorada.
  surface.dispatch('paste')
  surface.dispatch('paste', { clipboardData: { getData: () => '' } })
  surface.dispatch('paste', { clipboardData: {} })

  // Colagem grande é dividida em chunks de 4096.
  const beforeBig = ctx.calls.filter((call) => call.command === OPENCODE_COMMANDS.write).length
  surface.dispatch('paste', {
    clipboardData: { getData: () => 'a'.repeat(5000) }
  })
  await flushPromises()
  const bigWrites = ctx.calls
    .filter((call) => call.command === OPENCODE_COMMANDS.write)
    .slice(beforeBig)
  assert.equal(bigWrites.length, 2)
  assert.equal(bigWrites[0].args.data.length, 4096)
  assert.equal(bigWrites[1].args.data.length, 904)

  // Clique em Parar chama stop e volta a stopped.
  button(root, 'Parar').click()
  await flushPromises()
  assert.equal(ctx.controller.getState().status, 'stopped')
  assert.equal(
    ctx.calls.filter((call) => call.command === OPENCODE_COMMANDS.stop).length,
    1
  )

  // Retry em status stopped chama startSession; em error chama restartSession.
  const retry = button(root, 'Tentar novamente')
  retry.click()
  await flushPromises()
  assert.equal(
    ctx.calls.filter((call) => call.command === OPENCODE_COMMANDS.start).length,
    2
  )
  ctx.controller.destroy()
})

test('logs: ocultar/mostrar, limpar e copiar (clipboard ok, ausente, erro, vazio)', async () => {
  const ctx = createFixture()
  await ctx.controller.activate()
  const root = ctx.controller.getElement()
  const panel = root.querySelector('.kolnd-opencode__logs')
  const toggle = button(root, 'Logs')

  toggle.click()
  assert.equal(ctx.controller.getState().logsOpen, false)
  assert.equal(panel.hidden, true)
  assert.equal(toggle.getAttribute('aria-expanded'), 'false')
  assert.equal(root.querySelector('.kolnd-opencode__live').textContent, OPENCODE_TEXTS.logsHidden)
  toggle.click()
  assert.equal(ctx.controller.getState().logsOpen, true)
  assert.equal(panel.hidden, false)
  assert.equal(toggle.getAttribute('aria-expanded'), 'true')
  assert.equal(root.querySelector('.kolnd-opencode__live').textContent, OPENCODE_TEXTS.logsShown)

  // Copiar sem clipboard retorna false.
  assert.equal(await ctx.controller.copyLogs(), false)

  const copied = []
  ctx.win.navigator = {
    clipboard: {
      writeText: async (text) => {
        copied.push(text)
        return true
      }
    }
  }
  assert.equal(await ctx.controller.copyLogs(), true)
  assert.equal(copied.length, 1)
  assert.match(copied[0], /\[INFO\] Iniciado/)
  assert.equal(root.querySelector('.kolnd-opencode__live').textContent, OPENCODE_TEXTS.copiedLogs)
  // Botão Copiar logs reutiliza o mesmo fluxo.
  button(root, 'Copiar logs').click()
  await flushPromises()
  assert.equal(copied.length, 2)

  // writeText rejeitando não lança.
  ctx.win.navigator.clipboard.writeText = () => Promise.reject(new Error('sem permissão'))
  assert.equal(await ctx.controller.copyLogs(), false)

  // Limpar logs (botão) zera a lista e volta a mensagem de vazio.
  button(root, 'Limpar logs').click()
  assert.deepEqual(ctx.controller.getState().logs, [])
  const empty = root.querySelector('.kolnd-opencode__log-empty')
  assert.equal(empty.textContent, OPENCODE_TEXTS.emptyLogs)
  assert.equal(root.querySelector('.kolnd-opencode__live').textContent, OPENCODE_TEXTS.clearedLogs)
  // Sem logs, copyLogs retorna false antes do clipboard.
  assert.equal(await ctx.controller.copyLogs(), false)
  ctx.controller.clearLogsLocal()
  ctx.controller.destroy()
})

test('startSession: erro do invoke, erro não-Error, fallback e integração ausente', async () => {
  const rejects = createFixture({
    overrides: {
      [OPENCODE_COMMANDS.start]: () => {
        throw new Error('Sem terminal')
      }
    }
  })
  assert.equal(await rejects.controller.startSession(), false)
  assert.equal(rejects.controller.getState().status, 'error')
  assert.equal(rejects.controller.getState().busy, false)
  assert.equal(rejects.controller.getState().operationError, 'Sem terminal')
  const root = rejects.controller.getElement()
  assert.equal(root.querySelector('.kolnd-opencode__error').hidden, false)
  assert.equal(root.querySelector('.kolnd-opencode__error-text').textContent, 'Sem terminal')
  assert.equal(groupHidden(root, 'Tentar novamente'), false)
  // Retry em status error chama restartSession (stop + start).
  button(root, 'Tentar novamente').click()
  await flushPromises()
  assert.equal(
    rejects.calls.some((call) => call.command === OPENCODE_COMMANDS.stop),
    true
  )
  rejects.controller.destroy()

  const nonError = createFixture({
    overrides: {
      [OPENCODE_COMMANDS.start]: () => {
        throw 'string qualquer'
      }
    }
  })
  assert.equal(await nonError.controller.startSession(), false)
  assert.equal(nonError.controller.getState().operationError, OPENCODE_TEXTS.startError)
  nonError.controller.destroy()

  // Sem invoke Tauri: falha com mensagem de integração e stop/restart idem.
  const missing = createFixture({ noInvoke: true })
  assert.equal(await missing.controller.startSession(), false)
  assert.equal(missing.controller.getState().operationError, OPENCODE_TEXTS.integrationMissing)
  assert.equal(await missing.controller.stopSession(), false)
  assert.equal(missing.controller.getState().operationError, OPENCODE_TEXTS.integrationMissing)
  assert.equal(await missing.controller.restartSession(), false)
  // startSession/restartSession quando busy/destroyed retornam false.
  const busyDeferred = deferred()
  const busy = createFixture({
    overrides: {
      [OPENCODE_COMMANDS.start]: () => busyDeferred.promise
    }
  })
  const pending = busy.controller.startSession()
  assert.equal(await busy.controller.startSession(), false)
  assert.equal(await busy.controller.restartSession(), false)
  busy.controller.destroy()
  busyDeferred.resolve(ok({}))
  assert.equal(await pending, false)
})

test('stop e restart: sucesso, falha do stop ignorada, erro do start e busy', async () => {
  const ctx = createFixture()
  await ctx.controller.activate()
  // stop bem-sucedido.
  assert.equal(await ctx.controller.stopSession(), true)
  assert.equal(ctx.controller.getState().status, 'stopped')
  assert.equal(ctx.controller.getState().startedOnce, false)
  assert.equal(
    ctx.controller.getElement().querySelector('.kolnd-opencode__live').textContent,
    OPENCODE_TEXTS.stoppedAnnounce
  )

  // stop com erro propaga operação e mostra banner.
  ctx.overrides[OPENCODE_COMMANDS.stop] = () => {
    throw new Error('Parada falhou')
  }
  await ctx.controller.activate()
  assert.equal(await ctx.controller.stopSession(), false)
  assert.equal(ctx.controller.getState().busy, false)
  assert.equal(ctx.controller.getState().operationError, 'Parada falhou')
  assert.equal(
    ctx.controller.getElement().querySelector('.kolnd-opencode__error-text').textContent,
    'Parada falhou'
  )

  // restart: stop falha (ignorado) e start retorna snapshot pronto.
  ctx.overrides[OPENCODE_COMMANDS.stop] = () => {
    throw new Error('stop falhou mas é idempotente')
  }
  ctx.data.output = '\x1b[32mReiniciado\x1b[0m'
  assert.equal(await ctx.controller.restartSession(), true)
  assert.equal(ctx.controller.getState().status, 'ready')
  assert.equal(ctx.controller.getState().startedOnce, true)
  assert.equal(ctx.controller.getEmulator().getPlainText().includes('Reiniciado'), true)

  // restart com start falhando define status error e operationError.
  ctx.overrides[OPENCODE_COMMANDS.stop] = () => ok(null)
  ctx.overrides[OPENCODE_COMMANDS.start] = () => fail('Start recusado')
  assert.equal(await ctx.controller.restartSession(), false)
  assert.equal(ctx.controller.getState().status, 'error')
  assert.equal(ctx.controller.getState().busy, false)
  assert.equal(ctx.controller.getState().operationError, 'Start recusado')
  ctx.controller.destroy()
})

test('resize: debounce, envio de kolnd_ia_resize, erros e ResizeObserver', async () => {
  const observed = []
  const disconnected = []
  let observerCallback = null
  let rafQueue = []
  const ctx = createFixture({
    initialCols: 20,
    initialRows: 6,
    winSetup: (win) => {
      win.ResizeObserver = class {
        constructor(callback) {
          observerCallback = callback
        }
        observe(target) {
          observed.push(target)
        }
        disconnect() {
          disconnected.push(true)
        }
      }
      win.requestAnimationFrame = (cb) => {
        rafQueue.push(cb)
        return rafQueue.length
      }
    }
  })
  const { controller, root, win, calls } = (() => ({
    controller: ctx.controller,
    root: ctx.controller.getElement(),
    win: ctx.win,
    calls: ctx.calls
  }))()
  const surface = root.querySelector('.kolnd-terminal')
  const measure = root.querySelector('.kolnd-terminal__measure')
  // Medida inicial: 20 colunas x 6 linhas mantém o tamanho do emulador.
  surface.getBoundingClientRect = () => ({
    width: 8.4 * 20 + 24,
    height: 18.5 * 6 + 20
  })
  measure.getBoundingClientRect = () => ({ width: 84, height: 18.5 })

  await controller.startSession()
  // Render agendado via requestAnimationFrame: executa a fila pendente.
  assert.ok(rafQueue.length >= 1)
  const flushRaf = () => {
    while (rafQueue.length > 0) {
      const queue = rafQueue
      rafQueue = []
      for (const cb of queue) cb(0)
    }
  }
  flushRaf()
  const rowsHost = root.querySelector('.kolnd-terminal__rows')
  assert.equal(rowsHost.childElementCount, 6)
  assert.ok(observed.length >= 1)
  assert.equal(typeof observerCallback, 'function')

  // Disparar ResizeObserver agenda o debounce (120 ms).
  const timersBefore = win.timeouts.length
  observerCallback()
  assert.equal(win.timeouts.length, timersBefore + 1)
  assert.equal(win.timeouts[win.timeouts.length - 1].delay, 120)
  // Duas chamadas no mesmo debounce reaproveitam o timer.
  observerCallback()
  assert.equal(win.timeouts.length, timersBefore + 1)
  // Antes de disparar o timer, nada muda.
  assert.equal(controller.getState().cols, 20)

  // Aumenta a área: novas dimensões + invoke resize + render.
  surface.getBoundingClientRect = () => ({ width: 1000, height: 600 })
  win.timeouts[win.timeouts.length - 1].callback()
  const resized = controller.getState()
  assert.ok(resized.cols > 20)
  assert.ok(resized.rows > 6)
  const resizeCall = calls.find((call) => call.command === OPENCODE_COMMANDS.resize)
  assert.deepEqual(resizeCall.args, {
    args: { cols: resized.cols, rows: resized.rows }
  })
  flushRaf()

  // Mesmo tamanho não reenvia resize.
  const resizeCallsBefore = calls.filter((c) => c.command === OPENCODE_COMMANDS.resize).length
  win.listeners.get('resize')[0]()
  assert.equal(win.timeouts[win.timeouts.length - 1].delay, 120)
  win.timeouts[win.timeouts.length - 1].callback()
  assert.equal(
    calls.filter((c) => c.command === OPENCODE_COMMANDS.resize).length,
    resizeCallsBefore
  )

  // Diminui para 5 linhas: render remove a linha extra do DOM.
  surface.getBoundingClientRect = () => ({ width: 8.4 * 20 + 24, height: 18.5 * 5 + 20 })
  win.listeners.get('resize')[0]()
  const shrinkTimer = win.timeouts[win.timeouts.length - 1]
  assert.equal(shrinkTimer.delay, 120)
  shrinkTimer.callback()
  assert.equal(controller.getState().rows, 5)
  flushRaf()
  assert.equal(rowsHost.childElementCount, 5)

  // Erro de medição (getBoundingClientRect lançando) é silencioso.
  surface.getBoundingClientRect = () => {
    throw new Error('medição falhou')
  }
  win.listeners.get('resize')[0]()
  assert.doesNotThrow(() => win.timeouts[win.timeouts.length - 1].callback())

  // Erro síncrono do invoke de resize é engolido.
  surface.getBoundingClientRect = () => ({ width: 600, height: 300 })
  ctx.overrides[OPENCODE_COMMANDS.resize] = () => {
    throw new Error('resize falhou')
  }
  win.listeners.get('resize')[0]()
  assert.doesNotThrow(() => win.timeouts[win.timeouts.length - 1].callback())

  // Rejeição do invoke de resize também é engolida.
  ctx.overrides[OPENCODE_COMMANDS.resize] = () => Promise.reject(new Error('rede'))
  surface.getBoundingClientRect = () => ({ width: 700, height: 320 })
  win.listeners.get('resize')[0]()
  win.timeouts[win.timeouts.length - 1].callback()
  await flushPromises()

  // destroy limpa timer pendente, desconecta observer e remove listeners.
  win.listeners.get('resize')[0]()
  const pendingTimer = win.timeouts[win.timeouts.length - 1]
  const resizeListenerCount = (win.listeners.get('resize') ?? []).length
  controller.destroy()
  assert.equal(pendingTimer.cleared, true)
  assert.equal(disconnected.length, 1)
  assert.equal((win.listeners.get('resize') ?? []).length, resizeListenerCount - 1)
  assert.equal(surface.listenerCount('keydown'), 0)
  assert.equal(surface.listenerCount('paste'), 0)
  assert.equal(ctx.unsubscribed.length, 0)
  assert.equal(controller.getElement(), null)
  // Invoke de stop foi disparado (fire-and-forget) ao destruir.
  assert.equal(
    ctx.calls.filter((call) => call.command === OPENCODE_COMMANDS.stop).length >= 1,
    true
  )
})

test('ResizeObserver que lança no construtor e destroy com stop lançando/rejeitando', async () => {
  const ctx = createFixture({
    winSetup: (win) => {
      win.ResizeObserver = class {
        constructor() {
          throw new Error('observer indisponível')
        }
      }
    }
  })
  assert.equal(await ctx.controller.activate(), true)
  ctx.overrides[OPENCODE_COMMANDS.stop] = () => {
    throw new Error('stop sync')
  }
  assert.doesNotThrow(() => ctx.controller.destroy())
  assert.equal(ctx.controller.getElement(), null)
  // Após destroy: métodos retornam valores seguros e não chamam callbacks.
  const callsBefore = ctx.calls.length
  assert.equal(await ctx.controller.activate(), false)
  assert.equal(await ctx.controller.startSession(), false)
  assert.equal(await ctx.controller.stopSession(), false)
  assert.equal(await ctx.controller.restartSession(), false)
  assert.equal(await ctx.controller.copyLogs(), false)
  assert.equal(ctx.controller.focus(), false)
  assert.equal(ctx.controller.toggleLogs(), true)
  ctx.controller.clearLogsLocal()
  ctx.controller.destroy()
  assert.equal(ctx.calls.length, callsBefore)

  // destroy com invoke de stop rejeitando (promise) não gera unhandled.
  const rejecting = createFixture({
    overrides: {
      [OPENCODE_COMMANDS.stop]: () => Promise.reject(new Error('stop rejeitado'))
    }
  })
  await rejecting.controller.activate()
  rejecting.controller.destroy()
  await flushPromises()
  // focus com superfície cujo focus lança retorna false.
  const failingFocus = createFixture()
  const surface = failingFocus.controller.getElement().querySelector('.kolnd-terminal')
  surface.focus = () => {
    throw new Error('foco bloqueado')
  }
  assert.equal(failingFocus.controller.focus(), false)
  failingFocus.controller.destroy({ stopSession: false })
})

test('teclado/paste: colagem ignorada em stopped e tecla após destroy', async () => {
  const ctx = createFixture()
  const surface = ctx.controller.getElement().querySelector('.kolnd-terminal')
  const paste = surface.dispatch('paste', {
    clipboardData: { getData: () => 'texto' }
  })
  assert.equal(paste.defaultPrevented, true)
  await flushPromises()
  assert.equal(ctx.calls.some((call) => call.command === OPENCODE_COMMANDS.write), false)
  ctx.controller.destroy()
  assert.equal(surface.listenerCount('keydown'), 0)
  assert.equal(surface.listenerCount('paste'), 0)
})

test('helpers puros: teclado, colagem/chunks, logs e listenTauriEvent', async () => {
  // keyEventToInput
  assert.equal(keyEventToInput(null), null)
  assert.equal(keyEventToInput({}), null)
  assert.equal(keyEventToInput({ key: 'a', isComposing: true }), null)
  assert.equal(keyEventToInput({ key: 'Process' }), null)
  assert.equal(keyEventToInput({ key: 'Dead' }), null)
  assert.equal(keyEventToInput({ key: 'Tab', shiftKey: true }), '\x1b[Z')
  assert.equal(keyEventToInput({ key: 'Unidentified' }), null)
  assert.equal(keyEventToInput({ key: 'a', metaKey: true }), null)
  assert.equal(keyEventToInput({ key: 'a', ctrlKey: true }), '\x01')
  assert.equal(keyEventToInput({ key: ' ', ctrlKey: true }), '\x00')
  assert.equal(keyEventToInput({ key: '[', ctrlKey: true }), '\x1b')
  assert.equal(keyEventToInput({ key: '\\', ctrlKey: true }), '\x1c')
  assert.equal(keyEventToInput({ key: ']', ctrlKey: true }), '\x1d')
  assert.equal(keyEventToInput({ key: '1', ctrlKey: true }), null)
  assert.equal(keyEventToInput({ key: 'a', altKey: true }), '\x1ba')
  assert.equal(keyEventToInput({ key: 'ArrowUp', altKey: true }), '\x1b\x1b[A')
  assert.equal(
    keyEventToInput({ key: 'ArrowUp', altKey: true, ctrlKey: true }),
    '\x1b[A'
  )
  const named = {
    Enter: '\r',
    Backspace: '\x7f',
    Escape: '\x1b',
    ArrowDown: '\x1b[B',
    ArrowRight: '\x1b[C',
    ArrowLeft: '\x1b[D',
    Home: '\x1b[H',
    End: '\x1b[F',
    Insert: '\x1b[2~',
    Delete: '\x1b[3~',
    PageUp: '\x1b[5~',
    PageDown: '\x1b[6~',
    F1: '\x1bOP',
    F4: '\x1bOS',
    F12: '\x1b[24~'
  }
  for (const [key, expected] of Object.entries(named)) {
    assert.equal(keyEventToInput({ key }), expected, key)
  }

  // Colagem/chunks.
  assert.equal(normalizePasteText(null), '')
  assert.equal(normalizePasteText('a\r\nb\rc\nd\u0000'), 'a\rb\rc\rd')
  assert.deepEqual(chunkInputText(null), [])
  assert.deepEqual(chunkInputText(''), [])
  assert.deepEqual(chunkInputText('abcdef', 1), ['a', 'b', 'c', 'd', 'e', 'f'])
  assert.deepEqual(chunkInputText('abcdef', 0), ['abcdef'])
  const emoji = chunkInputText('😀a', 1)
  assert.deepEqual(emoji, ['😀', 'a'])

  // Logs.
  assert.equal(formatLogTime(''), '')
  assert.equal(formatLogTime(null), '')
  assert.equal(formatLogTime('nao-e-data'), '')
  assert.equal(formatLogTime('2026-12-17T12:00:00.000Z').length > 0, true)
  assert.equal(formatLogLevel('warn'), 'AVISO')
  assert.equal(formatLogLevel('error'), 'ERRO')
  assert.equal(formatLogLevel('x'), 'INFO')
  assert.equal(formatLogsForCopy(null), '')
  assert.equal(formatLogsForCopy([null, { message: '  ' }]), '')

  // listenTauriEvent: promessa normal, valor inválido, rejeição, throw e cleanup.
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
  const cancel = listenTauriEvent(win, 'x', () => {})
  await flushPromises()
  cancel()
  assert.equal(unlistenCalls, 1)

  const invalid = listenTauriEvent(
    { __TAURI__: { event: { listen: () => Promise.resolve('não-função') } } },
    'x',
    () => {}
  )
  await flushPromises()
  invalid()

  const rejecting = listenTauriEvent(
    { __TAURI__: { event: { listen: () => Promise.reject(new Error('falha')) } } },
    'x',
    () => {}
  )
  await flushPromises()
  rejecting()

  assert.equal(
    listenTauriEvent(
      {
        __TAURI__: {
          event: {
            listen: () => {
              throw new Error('sem evento')
            }
          }
        }
      },
      'x',
      () => {}
    ),
    null
  )

  const cleanupThrows = {
    __TAURI__: {
      event: {
        listen: () => () => {
          throw new Error('unlisten falhou')
        }
      }
    }
  }
  const cancelSync = listenTauriEvent(cleanupThrows, 'x', () => {})
  cancelSync()
  assert.equal(listenTauriEvent({}, 'x', () => {}), null)
  assert.equal(listenTauriEvent(null, 'x', () => {}), null)
})

// ── Pasta de trabalho configurável ─────────────────────────────────────────

const CWD_DEFAULT = {
  cwd: 'C:\\Pasta Padrão',
  defaultCwd: 'C:\\Pasta Padrão',
  isDefault: true,
  warning: null
}

test('início do OpenCode: API/código, salvar, pendência de reinício, reiniciar e erros', async () => {
  const ctx = createFixture({
    data: { startup: { api: 'coarena/modelo', startup: "$env:FOO='bar'" } }
  })
  const { controller, root, calls, overrides } = ctx
  await controller.activate()
  const inputs = root.querySelectorAll('.kolnd-opencode__input')
  assert.equal(inputs.length, 2)
  const [apiInput, codeInput] = inputs
  assert.equal(apiInput.value, 'coarena/modelo')
  assert.equal(codeInput.value, "$env:FOO='bar'")

  // Botão Reiniciar visível enquanto o terminal está ativo.
  const restartBtn = button(root, 'Reiniciar')
  assert.ok(restartBtn)
  assert.equal(groupHidden(root, 'Reiniciar'), false)

  // Salvar com o terminal rodando: aplica no próximo início e avisa.
  apiInput.value = 'a/b'
  apiInput.dispatch('input')
  codeInput.value = 'Write-Output ok'
  codeInput.dispatch('input')
  button(root, 'Salvar inicialização').dispatch('click')
  await flushPromises()
  const saveCall = calls.find((call) => call.command === OPENCODE_COMMANDS.setStartup)
  assert.deepEqual(saveCall.args, {
    args: { api: 'a/b', startup: 'Write-Output ok' }
  })
  let state = controller.getState()
  assert.equal(state.startup.api, 'a/b')
  assert.equal(state.startup.startup, 'Write-Output ok')
  assert.equal(state.startupPendingRestart, true)
  assert.equal(state.startupFeedback.tone, 'warning')
  const restartNow = root.querySelector('[data-opencode-action="restart-startup"]')
  assert.ok(restartNow)
  assert.equal(restartNow.parentNode.hidden, false)

  // Reiniciar pelo cabeçalho: para o PTY, inicia de novo e limpa pendência.
  const stopsBefore = calls.filter((call) => call.command === OPENCODE_COMMANDS.stop).length
  const startsBefore = calls.filter((call) => call.command === OPENCODE_COMMANDS.start).length
  restartBtn.dispatch('click')
  await flushPromises()
  assert.equal(
    calls.filter((call) => call.command === OPENCODE_COMMANDS.stop).length,
    stopsBefore + 1
  )
  assert.equal(
    calls.filter((call) => call.command === OPENCODE_COMMANDS.start).length,
    startsBefore + 1
  )
  state = controller.getState()
  assert.equal(state.startupPendingRestart, false)
  assert.equal(state.startupFeedback, null)

  // Validação local: API inválida ou comando com quebra de linha não chamam IPC.
  const savesBefore = calls.filter((call) => call.command === OPENCODE_COMMANDS.setStartup).length
  apiInput.value = 'modelo invalido'
  apiInput.dispatch('input')
  button(root, 'Salvar inicialização').dispatch('click')
  await flushPromises()
  state = controller.getState()
  assert.equal(state.startupFeedback.tone, 'error')
  assert.equal(state.startupFeedback.text, OPENCODE_TEXTS.startupInvalidApi)
  assert.equal(
    calls.filter((call) => call.command === OPENCODE_COMMANDS.setStartup).length,
    savesBefore
  )
  apiInput.value = 'a/b'
  apiInput.dispatch('input')
  codeInput.value = 'linha1\nlinha2'
  codeInput.dispatch('input')
  button(root, 'Salvar inicialização').dispatch('click')
  await flushPromises()
  assert.equal(
    controller.getState().startupFeedback.text,
    OPENCODE_TEXTS.startupInvalidCode
  )
  codeInput.value = 'ok'
  codeInput.dispatch('input')

  // Falha do backend no salvamento.
  overrides[OPENCODE_COMMANDS.setStartup] = () =>
    Promise.resolve(fail('preferência recusada'))
  button(root, 'Salvar inicialização').dispatch('click')
  await flushPromises()
  state = controller.getState()
  assert.equal(state.startupBusy, false)
  assert.equal(state.startupFeedback.tone, 'error')
  assert.equal(state.startupFeedback.text, 'preferência recusada')

  // Resposta inválida do backend.
  overrides[OPENCODE_COMMANDS.setStartup] = () => Promise.resolve(ok({ api: 1 }))
  button(root, 'Salvar inicialização').dispatch('click')
  await flushPromises()
  assert.equal(controller.getState().startupFeedback.text, OPENCODE_TEXTS.invalidResponse)
  delete overrides[OPENCODE_COMMANDS.setStartup]

  // Com o terminal parado, salvar não pede reinício e mostra sucesso.
  await controller.stopSession()
  await flushPromises()
  assert.equal(groupHidden(root, 'Reiniciar'), true)
  apiInput.value = 'provider/model#v'
  apiInput.dispatch('input')
  button(root, 'Salvar inicialização').dispatch('click')
  await flushPromises()
  state = controller.getState()
  assert.equal(state.startup.api, 'provider/model#v')
  assert.equal(state.startupPendingRestart, false)
  assert.equal(state.startupFeedback.tone, 'success')
  assert.equal(state.startupFeedback.text, OPENCODE_TEXTS.startupSaved)

  // Reinício explícito pelo botão do aviso (terminal rodando).
  await controller.startSession()
  await flushPromises()
  apiInput.value = 'outro/modelo'
  apiInput.dispatch('input')
  button(root, 'Salvar inicialização').dispatch('click')
  await flushPromises()
  assert.equal(controller.getState().startupPendingRestart, true)
  const restartCallsBefore = calls.filter((call) => call.command === OPENCODE_COMMANDS.start).length
  root.querySelector('[data-opencode-action="restart-startup"]').dispatch('click')
  await flushPromises()
  assert.equal(
    calls.filter((call) => call.command === OPENCODE_COMMANDS.start).length,
    restartCallsBefore + 1
  )
  assert.equal(controller.getState().startupPendingRestart, false)

  // Refresh com erro é silencioso.
  overrides[OPENCODE_COMMANDS.startupGet] = () => Promise.reject(new Error('sem prefs'))
  assert.equal(await controller.refreshStartup(), null)
  delete overrides[OPENCODE_COMMANDS.startupGet]
})

test('início do OpenCode: falha de integração e destroy limpa referências', async () => {
  const ctx = createFixture({ noInvoke: true })
  const { controller, root } = ctx
  const state = controller.getState()
  assert.equal(state.startupLoaded, false)
  assert.equal(await controller.saveStartup(), false)
  assert.equal(controller.getState().startupFeedback.tone, 'error')
  assert.equal(controller.getState().startupFeedback.text, OPENCODE_TEXTS.integrationMissing)
  // Sem invoke, refresh é silencioso.
  assert.equal(await controller.refreshStartup(), null)
  controller.destroy({ stopSession: false })
  assert.equal(root.parentNode, null)
})

test('cwd: estado inicial, carga no activate, aviso de fallback e falha silenciosa', async () => {
  const ctx = createFixture({
    overrides: {
      [OPENCODE_COMMANDS.cwdGet]: () =>
        ok({
          cwd: 'C:\\Projetos\\Ação 日本語',
          defaultCwd: 'C:\\Users\\Tiffo',
          isDefault: false,
          warning: 'A pasta configurada não existe mais.'
        })
    }
  })
  const root = ctx.controller.getElement()
  const cwdPath = root.querySelector('.kolnd-opencode__cwd-path')
  const feedback = root.querySelector('.kolnd-opencode__cwd-feedback')
  const feedbackText = root.querySelector('.kolnd-opencode__cwd-feedback-text')
  const reset = button(root, OPENCODE_TEXTS.cwdReset)
  const choose = button(root, OPENCODE_TEXTS.cwdChoose)
  assert.equal(cwdPath.textContent, OPENCODE_TEXTS.cwdUnknown)
  assert.equal(cwdPath.title, OPENCODE_TEXTS.cwdUnknown)
  assert.equal(choose !== null, true)
  assert.equal(reset.parentNode.hidden, true)
  assert.equal(feedback.hidden, true)
  assert.equal(root.querySelector('.kolnd-opencode__workspace').getAttribute('role'), 'group')

  assert.equal(await ctx.controller.activate(), true)
  const state = ctx.controller.getState()
  assert.equal(state.cwdLoaded, true)
  assert.equal(state.cwd.cwd, 'C:\\Projetos\\Ação 日本語')
  assert.equal(state.cwd.isDefault, false)
  assert.equal(cwdPath.textContent, 'C:\\Projetos\\Ação 日本語')
  assert.equal(cwdPath.title, 'C:\\Projetos\\Ação 日本語')
  assert.equal(cwdPath.getAttribute('aria-label'), 'Pasta de trabalho: C:\\Projetos\\Ação 日本語')
  assert.equal(reset.parentNode.hidden, false)
  assert.equal(feedback.hidden, false)
  assert.equal(feedbackText.textContent, 'A pasta configurada não existe mais.')
  assert.equal(feedback.dataset.tone, 'warning')
  assert.equal(feedback.getAttribute('role'), 'status')
  assert.equal(root.dataset.cwdState, 'custom')
  ctx.controller.destroy()

  // Falha ou resposta inválida em cwd_get não impede o start nem mostra erro.
  for (const cwdGet of [
    () => fail('cwd falhou'),
    () => ok(null),
    () => {
      throw new Error('sem ipc')
    }
  ]) {
    const silent = createFixture({
      overrides: { [OPENCODE_COMMANDS.cwdGet]: cwdGet }
    })
    assert.equal(await silent.controller.activate(), true)
    const silentRoot = silent.controller.getElement()
    assert.equal(silent.controller.getState().status, 'ready')
    assert.equal(silent.controller.getState().cwdLoaded, false)
    assert.equal(silent.controller.getState().operationError, null)
    assert.equal(silentRoot.querySelector('.kolnd-opencode__cwd-feedback').hidden, true)
    silent.controller.destroy()
  }
})

test('cwd: escolher local com sucesso, cancelamento, erro, busy e sem invoke', async () => {
  const chosen = {
    canceled: false,
    cwd: 'C:\\Nova Pasta',
    defaultCwd: 'C:\\Users\\x',
    isDefault: false,
    warning: null
  }
  const ctx = createFixture({
    overrides: {
      [OPENCODE_COMMANDS.pickCwd]: () => ok(chosen)
    }
  })
  const root = ctx.controller.getElement()
  const feedback = root.querySelector('.kolnd-opencode__cwd-feedback')
  const feedbackText = root.querySelector('.kolnd-opencode__cwd-feedback-text')
  const reset = button(root, OPENCODE_TEXTS.cwdReset)

  button(root, OPENCODE_TEXTS.cwdChoose).click()
  await flushPromises()
  assert.equal(ctx.controller.getState().cwd.cwd, 'C:\\Nova Pasta')
  assert.equal(ctx.controller.getState().cwdPendingRestart, false)
  assert.equal(root.querySelector('.kolnd-opencode__cwd-path').textContent, 'C:\\Nova Pasta')
  assert.equal(feedback.hidden, false)
  assert.equal(feedback.dataset.tone, 'success')
  assert.equal(feedbackText.textContent, OPENCODE_TEXTS.cwdChanged)
  assert.equal(reset.parentNode.hidden, false)
  assert.equal(
    ctx.calls.filter((call) => call.command === OPENCODE_COMMANDS.pickCwd).length,
    1
  )

  // Cancelamento: não altera a pasta e informa.
  ctx.overrides[OPENCODE_COMMANDS.pickCwd] = () =>
    ok({ ...CWD_DEFAULT, canceled: true, cwd: 'C:\\Nova Pasta', isDefault: false })
  assert.equal(await ctx.controller.chooseCwd(), false)
  assert.equal(ctx.controller.getState().cwd.cwd, 'C:\\Nova Pasta')
  assert.equal(feedback.dataset.tone, 'info')
  assert.equal(feedbackText.textContent, OPENCODE_TEXTS.cwdCanceled)

  // Erro estruturado, exceção e respostas inválidas.
  for (const [impl, expected] of [
    [() => fail('Pasta recusada'), 'Pasta recusada'],
    [
      () => {
        throw new Error('Falha inesperada')
      },
      'Falha inesperada'
    ],
    [() => ok(null), OPENCODE_TEXTS.invalidResponse],
    [() => ok({ canceled: false }), OPENCODE_TEXTS.invalidResponse],
    [() => ok({ canceled: 'sim', cwd: 'C:\\x', isDefault: true }), OPENCODE_TEXTS.invalidResponse],
    [() => ok({ canceled: true, cwd: 42, isDefault: true }), OPENCODE_TEXTS.invalidResponse]
  ]) {
    ctx.overrides[OPENCODE_COMMANDS.pickCwd] = impl
    assert.equal(await ctx.controller.chooseCwd(), false)
    assert.equal(feedback.dataset.tone, 'error')
    assert.equal(feedback.getAttribute('role'), 'alert')
    assert.equal(feedbackText.textContent, expected)
    assert.equal(ctx.controller.getState().cwdBusy, false)
  }

  // Busy: segunda chamada durante o seletor é ignorada e botões desabilitados.
  const pending = deferred()
  ctx.overrides[OPENCODE_COMMANDS.pickCwd] = () => pending.promise
  const first = ctx.controller.chooseCwd()
  assert.equal(ctx.controller.getState().cwdBusy, true)
  assert.equal(button(root, OPENCODE_TEXTS.cwdChoose).disabled, true)
  assert.equal(await ctx.controller.chooseCwd(), false)
  pending.resolve(ok({ ...CWD_DEFAULT, canceled: true }))
  assert.equal(await first, false)
  assert.equal(ctx.controller.getState().cwdBusy, false)
  assert.equal(button(root, OPENCODE_TEXTS.cwdChoose).disabled, false)
  ctx.controller.destroy()

  // Sem invoke: escolher e restaurar falham com mensagem amigável.
  const missing = createFixture({ noInvoke: true })
  const missingRoot = missing.controller.getElement()
  assert.equal(await missing.controller.chooseCwd(), false)
  assert.equal(
    missingRoot.querySelector('.kolnd-opencode__cwd-feedback-text').textContent,
    OPENCODE_TEXTS.integrationMissing
  )
  assert.equal(await missing.controller.resetCwd(), false)
  assert.equal(
    missingRoot.querySelector('.kolnd-opencode__cwd-feedback-text').textContent,
    OPENCODE_TEXTS.integrationMissing
  )
  missing.controller.destroy()
})

test('cwd: reset e troca com terminal rodando exigem reinício explícito', async () => {
  const ctx = createFixture()
  const root = ctx.controller.getElement()
  const feedback = root.querySelector('.kolnd-opencode__cwd-feedback')
  const feedbackText = root.querySelector('.kolnd-opencode__cwd-feedback-text')
  await ctx.controller.activate()
  assert.equal(ctx.controller.getState().cwd.cwd, 'C:\\Pasta Padrão')
  assert.equal(ctx.controller.getState().cwd.isDefault, true)

  ctx.overrides[OPENCODE_COMMANDS.pickCwd] = () =>
    ok({
      canceled: false,
      cwd: 'C:\\Nova Pasta',
      defaultCwd: 'C:\\Pasta Padrão',
      isDefault: false,
      warning: null
    })
  assert.equal(await ctx.controller.chooseCwd(), true)
  assert.equal(ctx.controller.getState().cwdPendingRestart, true)
  assert.equal(feedback.dataset.tone, 'warning')
  assert.equal(feedbackText.textContent, OPENCODE_TEXTS.cwdChangedPending)
  const restart = button(root, OPENCODE_TEXTS.cwdRestart)
  assert.equal(restart.parentNode.hidden, false)
  assert.equal(root.querySelector('.kolnd-opencode__cwd-feedback').hidden, false)

  // Reiniciar agora: stop + start e limpa o aviso pendente.
  const stopBefore = ctx.calls.filter((c) => c.command === OPENCODE_COMMANDS.stop).length
  const startBefore = ctx.calls.filter((c) => c.command === OPENCODE_COMMANDS.start).length
  restart.click()
  await flushPromises()
  assert.equal(
    ctx.calls.filter((c) => c.command === OPENCODE_COMMANDS.stop).length,
    stopBefore + 1
  )
  assert.equal(
    ctx.calls.filter((c) => c.command === OPENCODE_COMMANDS.start).length,
    startBefore + 1
  )
  assert.equal(ctx.controller.getState().status, 'ready')
  assert.equal(ctx.controller.getState().cwdPendingRestart, false)
  assert.equal(ctx.controller.getState().cwdFeedback, null)
  assert.equal(restart.parentNode.hidden, true)
  assert.equal(feedback.hidden, true)
  assert.equal(ctx.controller.getState().cwd.cwd, 'C:\\Nova Pasta')

  // Reset com terminal rodando também marca reinício pendente.
  ctx.overrides[OPENCODE_COMMANDS.resetCwd] = () => ok(CWD_DEFAULT)
  assert.equal(await ctx.controller.resetCwd(), true)
  assert.equal(ctx.controller.getState().cwd.cwd, 'C:\\Pasta Padrão')
  assert.equal(ctx.controller.getState().cwdPendingRestart, true)
  assert.equal(feedbackText.textContent, OPENCODE_TEXTS.cwdResetDonePending)
  assert.equal(feedback.dataset.tone, 'warning')
  assert.equal(restart.parentNode.hidden, false)

  // Parar o terminal limpa a pendência e o aviso de reinício.
  assert.equal(await ctx.controller.stopSession(), true)
  assert.equal(ctx.controller.getState().cwdPendingRestart, false)
  assert.equal(ctx.controller.getState().cwdFeedback, null)
  assert.equal(restart.parentNode.hidden, true)
  assert.equal(feedback.hidden, true)

  // Reset em repouso (sem terminal rodando) conclui sem pendência.
  ctx.overrides[OPENCODE_COMMANDS.resetCwd] = () => ok(CWD_DEFAULT)
  assert.equal(await ctx.controller.resetCwd(), true)
  assert.equal(ctx.controller.getState().cwdPendingRestart, false)
  assert.equal(feedbackText.textContent, OPENCODE_TEXTS.cwdResetDone)
  assert.equal(feedback.dataset.tone, 'success')

  // Erros de reset: resposta inválida, falha estruturada, exceção e busy.
  for (const [impl, expected] of [
    [() => ok(null), OPENCODE_TEXTS.invalidResponse],
    [() => fail('Reset recusado'), 'Reset recusado'],
    [
      () => {
        throw new Error('Reset explodiu')
      },
      'Reset explodiu'
    ]
  ]) {
    ctx.overrides[OPENCODE_COMMANDS.resetCwd] = impl
    assert.equal(await ctx.controller.resetCwd(), false)
    assert.equal(feedback.dataset.tone, 'error')
    assert.equal(feedbackText.textContent, expected)
    assert.equal(ctx.controller.getState().cwdBusy, false)
  }
  const pendingReset = deferred()
  ctx.overrides[OPENCODE_COMMANDS.resetCwd] = () => pendingReset.promise
  const inFlight = ctx.controller.resetCwd()
  assert.equal(ctx.controller.getState().cwdBusy, true)
  assert.equal(await ctx.controller.resetCwd(), false)
  pendingReset.resolve(ok(CWD_DEFAULT))
  assert.equal(await inFlight, true)
  assert.equal(ctx.controller.getState().cwdBusy, false)

  // Status stopped vindo do backend limpa pendência/feedback de reinício.
  ctx.overrides[OPENCODE_COMMANDS.pickCwd] = () =>
    ok({ canceled: false, cwd: 'C:\\Outra', defaultCwd: 'C:\\Pasta Padrão', isDefault: false })
  assert.equal(await ctx.controller.startSession(), true)
  await ctx.controller.chooseCwd()
  assert.equal(ctx.controller.getState().cwdPendingRestart, true)
  ctx.emit(OPENCODE_EVENTS.status, { payload: { status: 'stopped' } })
  assert.equal(ctx.controller.getState().cwdPendingRestart, false)
  assert.equal(ctx.controller.getState().cwdFeedback, null)
  ctx.controller.destroy()
})

// ── Tela cheia do terminal ────────────────────────────────────────────────

test('tela cheia: overlay, shell inerte, foco, resize do PTY e restauração', async () => {
  const ctx = createFixture({
    withShell: true,
    initialCols: 20,
    initialRows: 6
  })
  const { controller, root, shell, doc, calls } = ctx
  const surface = root.querySelector('.kolnd-terminal')
  const measure = root.querySelector('.kolnd-terminal__measure')
  surface.getBoundingClientRect = () =>
    root.classList.contains('kolnd-opencode--fullscreen')
      ? { width: 8.4 * 80 + 24, height: 18.5 * 20 + 20 }
      : { width: 8.4 * 20 + 24, height: 18.5 * 6 + 20 }
  measure.getBoundingClientRect = () => ({ width: 84, height: 18.5 })
  shell.setAttribute('aria-hidden', 'false')

  await controller.activate()
  const startCall = calls.find((call) => call.command === OPENCODE_COMMANDS.start)
  assert.deepEqual(startCall.args, { args: { cols: 20, rows: 6 } })
  const fullscreenButton = root.querySelector('[data-opencode-action="fullscreen"]')
  assert.equal(fullscreenButton.getAttribute('aria-label'), OPENCODE_TEXTS.fullscreenEnterLabel)

  fullscreenButton.click()
  assert.equal(controller.getState().fullscreen, true)
  assert.equal(controller.isFullscreen(), true)
  assert.equal(root.parentNode, doc.body)
  assert.equal(root.classList.contains('kolnd-opencode--fullscreen'), true)
  assert.equal(root.dataset.fullscreen, 'true')
  assert.equal(shell.hasAttribute('inert'), true)
  assert.equal(shell.getAttribute('aria-hidden'), 'true')
  assert.equal(fullscreenButton.getAttribute('aria-label'), OPENCODE_TEXTS.fullscreenExitLabel)
  assert.equal(fullscreenButton.querySelector('.kolnd-btn-label').textContent, OPENCODE_TEXTS.fullscreenExit)
  assert.equal(doc.activeElement, surface)
  assert.equal(
    calls.filter((call) => call.command === OPENCODE_COMMANDS.fullscreen).slice(-1)[0].args.args
      .active,
    true
  )
  assert.deepEqual(
    calls.filter((call) => call.command === OPENCODE_COMMANDS.resize).slice(-1)[0].args,
    { args: { cols: 80, rows: 20 } }
  )
  assert.equal(controller.getState().cols, 80)
  assert.equal(controller.getState().rows, 20)
  assert.equal(controller.getState().live, undefined)
  assert.equal(root.querySelector('.kolnd-opencode__live').textContent, OPENCODE_TEXTS.fullscreenEntered)
  assert.equal(controller.enterFullscreen(), false)

  // Esc no documento (fora do terminal) sai da tela cheia.
  doc.dispatchEvent('keydown', { key: 'Escape' })
  assert.equal(controller.getState().fullscreen, false)
  assert.equal(root.parentNode, ctx.container)
  assert.equal(root.classList.contains('kolnd-opencode--fullscreen'), false)
  assert.equal(shell.hasAttribute('inert'), false)
  assert.equal(shell.getAttribute('aria-hidden'), 'false')
  assert.equal(fullscreenButton.getAttribute('aria-label'), OPENCODE_TEXTS.fullscreenEnterLabel)
  assert.equal(doc.activeElement, surface)
  assert.equal(
    calls.filter((call) => call.command === OPENCODE_COMMANDS.fullscreen).slice(-1)[0].args.args
      .active,
    false
  )
  assert.deepEqual(
    calls.filter((call) => call.command === OPENCODE_COMMANDS.resize).slice(-1)[0].args,
    { args: { cols: 20, rows: 6 } }
  )
  assert.equal(doc.listenerCount('keydown'), 0)
  assert.equal(root.querySelector('.kolnd-opencode__live').textContent, OPENCODE_TEXTS.fullscreenExited)

  // F11 na superfície entra sem enviar sequência para o PTY.
  const writesBefore = calls.filter((call) => call.command === OPENCODE_COMMANDS.write).length
  const f11 = surface.dispatch('keydown', { key: 'F11' })
  assert.equal(f11.defaultPrevented, true)
  assert.equal(controller.getState().fullscreen, true)
  assert.equal(calls.filter((call) => call.command === OPENCODE_COMMANDS.write).length, writesBefore)

  // Esc na superfície sai sem enviar ESC para o PTY.
  const esc = surface.dispatch('keydown', { key: 'Escape' })
  assert.equal(esc.defaultPrevented, true)
  assert.equal(controller.getState().fullscreen, false)
  assert.equal(calls.filter((call) => call.command === OPENCODE_COMMANDS.write).length, writesBefore)

  // F11 em um botão do cabeçalho borbulha para a raiz e alterna.
  const chooseButton = root.querySelector('[data-opencode-action="choose-cwd"]')
  chooseButton.dispatch('keydown', { key: 'F11' })
  assert.equal(controller.getState().fullscreen, true)
  // Esc no cabeçalho (fora do terminal) também sai.
  chooseButton.dispatch('keydown', { key: 'Escape' })
  assert.equal(controller.getState().fullscreen, false)

  // F11 na superfície alterna; tecla comum no documento não altera;
  // exitFullscreen é idempotente.
  surface.dispatch('keydown', { key: 'F11' })
  assert.equal(controller.getState().fullscreen, true)
  doc.dispatchEvent('keydown', { key: 'a' })
  assert.equal(controller.getState().fullscreen, true)
  doc.dispatchEvent('keydown', { key: 'F11' })
  assert.equal(controller.getState().fullscreen, false)
  assert.equal(controller.enterFullscreen(), true)
  assert.equal(controller.exitFullscreen(), true)
  assert.equal(controller.exitFullscreen(), false)
  assert.equal(controller.getState().fullscreen, false)

  // Esc fora da tela cheia volta a ir para o PTY.
  surface.dispatch('keydown', { key: 'Escape' })
  await flushPromises()
  assert.equal(
    calls.filter((call) => call.command === OPENCODE_COMMANDS.write).slice(-1)[0].args.data,
    '\x1b'
  )
  controller.destroy()
})

test('tela cheia: fallbacks, erros do backend, deactivate, destroy e raiz sem pai', async () => {
  // Sem invoke: overlay funciona e não há chamada de backend.
  const noInvoke = createFixture({ noInvoke: true, withShell: true })
  assert.equal(noInvoke.controller.enterFullscreen(), true)
  assert.equal(noInvoke.controller.toggleFullscreen(), true)
  assert.equal(noInvoke.controller.getState().fullscreen, false)
  assert.equal(noInvoke.controller.exitFullscreen(), false)

  // Backend que lança/rejeita na tela cheia não derruba o overlay.
  const failing = createFixture({
    withShell: true,
    overrides: {
      [OPENCODE_COMMANDS.fullscreen]: () => {
        throw new Error('sem backend')
      }
    }
  })
  assert.equal(failing.controller.enterFullscreen(), true)
  failing.overrides[OPENCODE_COMMANDS.fullscreen] = () =>
    Promise.reject(new Error('rejeitou'))
  assert.equal(failing.controller.exitFullscreen(), true)
  await flushPromises()
  // Shell que já estava inerte/oculto antes é preservado ao sair.
  failing.shell.setAttribute('inert', '')
  failing.shell.setAttribute('aria-hidden', 'true')
  failing.controller.enterFullscreen()
  failing.controller.exitFullscreen()
  assert.equal(failing.shell.hasAttribute('inert'), true)
  assert.equal(failing.shell.getAttribute('aria-hidden'), 'true')
  failing.controller.destroy()

  // Raiz sem pai: entra no body e volta a ficar solta ao sair.
  const doc = createFakeDocument()
  const win = createFakeWindow(doc)
  const loose = createOpenCodeTerminal({
    doc,
    win,
    invoke: () => Promise.resolve(ok(null))
  })
  assert.equal(loose.getElement().parentNode, null)
  assert.equal(loose.enterFullscreen(), true)
  assert.equal(loose.getElement().parentNode, doc.body)
  assert.equal(loose.exitFullscreen(), true)
  assert.equal(loose.getElement().parentNode, null)
  loose.destroy({ stopSession: false })

  // Sem shell no documento (#app ausente) também funciona.
  const noShell = createFixture()
  assert.equal(noShell.controller.enterFullscreen(), true)
  assert.equal(noShell.controller.exitFullscreen(), true)
  noShell.controller.destroy()

  // deactivate sai da tela cheia sem roubar foco; destroy também restaura shell.
  const deactivating = createFixture({ withShell: true })
  await deactivating.controller.activate()
  deactivating.controller.enterFullscreen()
  assert.equal(deactivating.controller.getState().fullscreen, true)
  assert.equal(deactivating.controller.deactivate(), true)
  assert.equal(deactivating.controller.getState().fullscreen, false)
  assert.equal(deactivating.controller.getElement().parentNode, deactivating.container)
  assert.equal(deactivating.shell.hasAttribute('inert'), false)
  deactivating.controller.destroy()

  const destroying = createFixture({ withShell: true })
  await destroying.controller.activate()
  destroying.controller.enterFullscreen()
  assert.equal(destroying.controller.getState().fullscreen, true)
  destroying.controller.destroy()
  assert.equal(destroying.shell.hasAttribute('inert'), false)
  assert.equal(destroying.doc.listenerCount('keydown'), 0)
  assert.equal(destroying.controller.getElement(), null)
  assert.equal(
    destroying.calls
      .filter((c) => c.command === OPENCODE_COMMANDS.fullscreen)
      .slice(-1)[0].args.args.active,
    false
  )
})

test('grade/cursor: altura de linha medida, cursor visível e ocultação por ?25l', async () => {
  const ctx = createFixture({
    initialCols: 20,
    initialRows: 6,
    winSetup: (win) => {
      win.requestAnimationFrame = (cb) => {
        cb(0)
        return 1
      }
    }
  })
  const { controller, root } = ctx
  const surface = root.querySelector('.kolnd-terminal')
  const measure = root.querySelector('.kolnd-terminal__measure')
  surface.getBoundingClientRect = () => ({ width: 8.4 * 20 + 24, height: 18.5 * 6 + 20 })
  measure.getBoundingClientRect = () => ({ width: 84, height: 18.5 })
  await controller.activate()
  const state = controller.getState()
  assert.equal(state.cellWidth, 8.4)
  assert.equal(state.cellHeight, 18.5)
  const rows = root.querySelectorAll('.kolnd-terminal__row')
  assert.equal(rows.length, 6)
  assert.equal(rows[0].style.height, '18.5px')
  assert.equal(rows[0].style.lineHeight, '18.5px')
  const cursor = root.querySelector('.kolnd-terminal__cursor')
  assert.equal(cursor.hidden, false)
  assert.equal(surface.dataset.cursorVisible, 'true')
  // Saída inicial "Pronto" tem 6 caracteres: cursor em x=6, y=0.
  assert.equal(cursor.style.left, `${12 + 6 * 8.4}px`)
  assert.equal(cursor.style.top, '10px')
  assert.equal(cursor.style.width, '8.4px')
  assert.equal(cursor.style.height, '18.5px')

  // ?25l oculta o cursor; ?25h volta a exibir.
  ctx.emit(OPENCODE_EVENTS.data, { payload: { data: '\x1b[?25l' } })
  assert.equal(cursor.hidden, true)
  assert.equal(surface.dataset.cursorVisible, 'false')
  ctx.emit(OPENCODE_EVENTS.data, { payload: { data: '\x1b[?25h\x1b[1;1H' } })
  assert.equal(cursor.hidden, false)
  assert.equal(cursor.style.left, '12px')
  assert.equal(cursor.style.top, '10px')

  // Cursor na coluna limite (wrap pendente) é preso à última célula.
  ctx.emit(OPENCODE_EVENTS.data, { payload: { data: '\x1b[2J\x1b[H' + 'a'.repeat(20) } })
  assert.equal(cursor.style.left, `${12 + 19 * 8.4}px`)
  assert.equal(cursor.style.top, '10px')

  // Parar a sessão oculta o cursor.
  await controller.stopSession()
  assert.equal(cursor.hidden, true)
  assert.equal(surface.dataset.cursorVisible, 'true')
  controller.destroy()
})

test('UI: botão "Abrir PowerShell com OpenCode" e comando padrão opencode.cmd', () => {
  const ctx = createFixture()
  const root = ctx.controller.getElement()
  const commandNote = root.querySelector('.kolnd-opencode__command')
  assert.ok(commandNote)
  assert.equal(
    commandNote.textContent,
    `${OPENCODE_TEXTS.commandPrefix}${OPENCODE_DEFAULT_COMMAND}`
  )
  assert.equal(commandNote.getAttribute('aria-label'), OPENCODE_TEXTS.commandAria)
  assert.equal(
    commandNote.querySelector('.kolnd-opencode__command-code').textContent,
    'opencode.cmd'
  )
  const openButton = button(root, OPENCODE_TEXTS.start)
  assert.ok(openButton)
  assert.equal(openButton.dataset.opencodeAction, 'open-powershell')
  assert.equal(openButton.getAttribute('aria-label'), OPENCODE_TEXTS.startAria)
  assert.match(openButton.title, /opencode\.cmd/)
  assert.equal(ctx.controller.getState().defaultCommand, 'opencode.cmd')
  ctx.controller.destroy({ stopSession: false })
})

test('Parar → Abrir PowerShell com OpenCode limpa a tela, replica o snapshot e foca', async () => {
  const ctx = createFixture({
    winSetup: (win) => {
      win.requestAnimationFrame = (cb) => {
        cb(0)
        return 1
      }
    }
  })
  const { controller, root, doc } = ctx
  const surface = root.querySelector('.kolnd-terminal')
  await controller.activate()
  ctx.emit(OPENCODE_EVENTS.data, { payload: { data: 'SAIDA-ANTIGA' } })
  assert.match(controller.getEmulator().getPlainText(), /SAIDA-ANTIGA/)
  await controller.stopSession()
  assert.equal(controller.getState().status, 'stopped')
  // Tira o foco para confirmar que o novo início devolve o foco ao terminal.
  surface.blur()
  assert.notEqual(doc.activeElement, surface)
  const started = await controller.startSession()
  assert.equal(started, true)
  assert.equal(controller.getState().status, 'ready')
  const text = controller.getEmulator().getPlainText()
  assert.equal(text.includes('SAIDA-ANTIGA'), false)
  assert.equal(text.includes('Pronto'), true)
  assert.equal(doc.activeElement, surface)
  controller.destroy()
})

test('mouse: clique, arrasto, soltar, roda e menu de contexto reportam em SGR', async () => {
  const ctx = createFixture({
    winSetup: (win) => {
      win.requestAnimationFrame = (cb) => {
        cb(0)
        return 1
      }
    }
  })
  const { controller, root, doc, calls } = ctx
  const surface = root.querySelector('.kolnd-terminal')
  const measure = root.querySelector('.kolnd-terminal__measure')
  surface.getBoundingClientRect = () => ({
    left: 100,
    top: 50,
    width: 224,
    height: 95,
    right: 324,
    bottom: 145
  })
  measure.getBoundingClientRect = () => ({
    left: 0,
    top: 0,
    width: 100,
    height: 15,
    right: 100,
    bottom: 15
  })
  await controller.activate()
  const writes = () =>
    calls
      .filter((call) => call.command === OPENCODE_COMMANDS.write)
      .map((call) => call.args.data)
  const point = (col, row) => ({
    clientX: 100 + 12 + (col - 1 + 0.5) * 10,
    clientY: 50 + 10 + (row - 1 + 0.5) * 15
  })
  // Sem modos de mouse ligados nada é enviado nem prevenido.
  const ignoredDown = surface.dispatch('mousedown', { ...point(3, 2), button: 0 })
  assert.equal(ignoredDown.defaultPrevented, false)
  assert.deepEqual(writes(), [])
  const ignoredWheel = surface.dispatch('wheel', {
    ...point(3, 2),
    deltaY: 120
  })
  assert.equal(ignoredWheel.defaultPrevented, false)

  // A TUI da OpenCode liga 1000/1002/1003/1006 ao abrir.
  ctx.emit(OPENCODE_EVENTS.data, {
    payload: { data: '\x1b[?1000h\x1b[?1002h\x1b[?1003h\x1b[?1006h' }
  })
  const down = surface.dispatch('mousedown', { ...point(3, 2), button: 0 })
  assert.equal(down.defaultPrevented, true)
  assert.equal(doc.activeElement, surface)
  assert.deepEqual(writes().slice(-1), ['\x1b[<0;3;2M'])

  // Movimento com botão pressionado (arrasto) e dedupe por célula.
  surface.dispatch('mousemove', { ...point(4, 2), button: 0 })
  surface.dispatch('mousemove', { ...point(4, 2), button: 0 })
  assert.deepEqual(writes().slice(-1), ['\x1b[<32;4;2M'])
  const countBeforeDuplicate = writes().length
  surface.dispatch('mousemove', { ...point(4, 2), button: 0 })
  assert.equal(writes().length, countBeforeDuplicate)

  // Soltar com SGR usa 'm' minúsculo; depois movimento sem botão usa 35.
  const up = surface.dispatch('mouseup', { ...point(4, 2), button: 0 })
  assert.equal(up.defaultPrevented, true)
  assert.deepEqual(writes().slice(-1), ['\x1b[<0;4;2m'])
  surface.dispatch('mousemove', { ...point(5, 3), altKey: true })
  assert.deepEqual(writes().slice(-1), ['\x1b[<43;5;3M'])

  // Roda (cima/baixo) e botão direito com modificador Ctrl.
  surface.dispatch('wheel', { ...point(3, 2), deltaY: 120 })
  assert.deepEqual(writes().slice(-1), ['\x1b[<65;3;2M'])
  surface.dispatch('wheel', { ...point(3, 2), deltaY: -120 })
  assert.deepEqual(writes().slice(-1), ['\x1b[<64;3;2M'])
  surface.dispatch('wheel', { ...point(3, 2), deltaX: 120 })
  assert.deepEqual(writes().slice(-1), ['\x1b[<67;3;2M'])
  surface.dispatch('mousedown', { ...point(3, 2), button: 2, ctrlKey: true })
  assert.deepEqual(writes().slice(-1), ['\x1b[<18;3;2M'])
  surface.dispatch('mouseup', { ...point(3, 2), button: 2, ctrlKey: true })
  assert.deepEqual(writes().slice(-1), ['\x1b[<18;3;2m'])
  // mouseup sem botão pressionado é ignorado.
  const countBeforeOrphanUp = writes().length
  surface.dispatch('mouseup', { ...point(3, 2), button: 0 })
  assert.equal(writes().length, countBeforeOrphanUp)

  // menu de contexto é suprimido quando o mouse está reportando.
  const menu = surface.dispatch('contextmenu')
  assert.equal(menu.defaultPrevented, true)
  // Clique fora dos limites (fora da área útil) vira célula 1,1 sem erro.
  surface.dispatch('mousedown', { clientX: 0, clientY: 0, button: 0 })
  assert.deepEqual(writes().slice(-1), ['\x1b[<0;1;1M'])
  surface.dispatch('mouseup', { clientX: 0, clientY: 0, button: 0 })

  // Depois de parar a sessão, eventos de mouse não são enviados.
  await controller.stopSession()
  const countAfterStop = writes().length
  surface.dispatch('mousedown', { ...point(3, 2), button: 0 })
  surface.dispatch('wheel', { ...point(3, 2), deltaY: 120 })
  assert.equal(writes().length, countAfterStop)
  controller.destroy({ stopSession: false })
})

test('colagem com bracketed paste e reporte de foco (1004)', async () => {
  const ctx = createFixture()
  const { controller, root, calls } = ctx
  const surface = root.querySelector('.kolnd-terminal')
  await controller.activate()
  const writes = () =>
    calls
      .filter((call) => call.command === OPENCODE_COMMANDS.write)
      .map((call) => call.args.data)

  ctx.emit(OPENCODE_EVENTS.data, { payload: { data: '\x1b[?2004h\x1b[?1004h' } })
  const before = writes().length
  surface.dispatch('paste', {
    clipboardData: { getData: () => 'linha1\r\nlinha2' }
  })
  const pasted = writes().slice(before)
  assert.deepEqual(pasted, ['\x1b[200~', 'linha1\rlinha2', '\x1b[201~'])

  // Colagem grande em bracketed paste mantém os marcadores e os chunks.
  const beforeBig = writes().length
  surface.dispatch('paste', {
    clipboardData: { getData: () => 'a'.repeat(5000) }
  })
  const big = writes().slice(beforeBig)
  assert.equal(big.length, 4)
  assert.equal(big[0], '\x1b[200~')
  assert.equal(big[1].length, 4096)
  assert.equal(big[2].length, 904)
  assert.equal(big[3], '\x1b[201~')

  // Foco/desfoque com o modo 1004 ativo reportam CSI I/O.
  surface.dispatch('focus')
  assert.deepEqual(writes().slice(-1), ['\x1b[I'])
  surface.dispatch('blur')
  assert.deepEqual(writes().slice(-1), ['\x1b[O'])

  // Modo 1004 desligado e sessão parada não enviam nada.
  ctx.emit(OPENCODE_EVENTS.data, { payload: { data: '\x1b[?1004l' } })
  const beforeOff = writes().length
  surface.dispatch('focus')
  surface.dispatch('blur')
  assert.equal(writes().length, beforeOff)
  await controller.stopSession()
  const beforeStopped = writes().length
  surface.dispatch('focus')
  surface.dispatch('blur')
  assert.equal(writes().length, beforeStopped)
  controller.destroy({ stopSession: false })
})
