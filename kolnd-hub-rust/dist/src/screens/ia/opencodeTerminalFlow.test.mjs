// Testes de fluxo do terminal OpenCode (fake DOM + invoke/eventos fake):
// montagem, ativação/início, eventos de saída/status/log, teclado/colagem,
// logs, ações, resize, rollback/erro e destroy. Inclui helpers puros com
// bordas de teclado/colagem/chunks/listeners.

import test from 'node:test'
import assert from 'node:assert/strict'

import {
  OPENCODE_COMMANDS,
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
  doc.body.append(container)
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
    calls,
    listeners,
    unsubscribed,
    controller,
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

  assert.equal(groupHidden(root, 'Iniciar'), false)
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
  assert.equal(groupHidden(root, 'Iniciar'), true)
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
  assert.equal(button(root, 'Iniciar').disabled, true)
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

  // Clique em Iniciar inicia a sessão.
  button(root, 'Iniciar').click()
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
