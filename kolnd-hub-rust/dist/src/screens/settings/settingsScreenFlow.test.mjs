// Testes de fluxo da tela Configurações (fake DOM + invoke fake, sem DOM real):
// carregamento imediato/acessível, abas, formulários, atalhos (captura e
// conflitos), modo foco, registro de uso (resumo/filtros/exportação/limpeza),
// zona de perigo (status/gate/modais via uninstallFlow), eventos Tauri,
// bloqueio destrutivo e destroy.

import test from 'node:test'
import assert from 'node:assert/strict'

import { TABS, createSettingsScreen, listenTauriEvent } from './settingsScreen.mjs'
import {
  attachFakeTauri,
  createFakeDocument,
  createFakeEventBus,
  createFakeWindow,
  deferred,
  findAll,
  findButtonByText,
  flushPromises
} from '../../test/fakeDom.mjs'

const ok = (data) => ({ success: true, data })
const fail = (message = 'Falha simulada.') => ({
  success: false,
  error: { code: 'invalid_argument', message }
})

function fixtureGeneral(overrides = {}) {
  return {
    theme: 'dark',
    language: 'pt-BR',
    notifyOnCrash: true,
    startWithWindows: false,
    launchKloudOnStart: false,
    usageLog: { enabled: true, retentionDays: 30 },
    autostartSupported: true,
    ...overrides
  }
}

function fixtureShortcuts() {
  return {
    hud: { accelerator: 'Shift+Insert', registered: true },
    bigPicture: { accelerator: null, registered: false },
    focus: { accelerator: 'Control+Alt+M', registered: false, error: 'Em uso por outro app.' }
  }
}

function fixtureSummary() {
  return {
    totalSessions: 2,
    totalSeconds: 5400,
    byDay: [{ date: '2026-12-16', events: 5, seconds: 600 }],
    topApps: [
      { id: 'absolem', name: 'Absolem', launches: 3 },
      { id: 'sem-nome', name: '', launches: 1 }
    ],
    topGames: [{ id: 'g1', name: 'Jogo Exemplo', launches: 2 }],
    pageViews: { dashboard: 1, settings: 4, inicializacao: 2, biblioteca: 1, chat: 1, absolem: 3 }
  }
}

function fixtureEvents() {
  return [
    { ts: '2026-12-16T12:00:00.000Z', type: 'session-start', version: '1.5.0' },
    { ts: '2026-12-16T12:01:00.000Z', type: 'page-view', page: 'settings' },
    { ts: '2026-12-16T12:02:00.000Z', type: 'app-launch', appId: 'a1', name: 'Absolem' },
    { ts: '2026-12-16T12:03:00.000Z', type: 'game-launch', gameId: 'g1', name: 'Jogo' },
    { ts: '2026-12-16T12:04:00.000Z', type: 'action', action: 'config-export' },
    { ts: '2026-12-16T12:05:00.000Z', type: 'session-end', durationSeconds: 125 }
  ]
}

function fixtureKloud(overrides = {}) {
  return {
    status: 'installed',
    exePath: 'C:\\Program Files\\KLOUD_GAMES\\KLOUD_GAMES.exe',
    service: 'running',
    entry: {
      productCode: '{12345678-1234-1234-1234-1234567890AB}',
      uninstallString: 'MsiExec.exe /I{12345678-1234-1234-1234-1234567890AB}',
      displayName: 'KLOUD_GAMES',
      displayVersion: '2.1.0',
      installLocation: 'C:\\Program Files\\KLOUD_GAMES',
      scope: 'machine'
    },
    ...overrides
  }
}

function fixtureHub(overrides = {}) {
  return {
    available: true,
    uninstallerPath: 'C:\\Apps\\Kolnd Hub\\Uninstall Kolnd Hub.exe',
    isPackaged: true,
    ...overrides
  }
}

function createSettingsFixture(options = {}) {
  const calls = []
  const data = {
    locked: false,
    general: fixtureGeneral(),
    shortcuts: fixtureShortcuts(),
    focus: { ativo: false, sairNoFimDoJogo: true },
    usagePrefs: { enabled: true, retentionDays: 30 },
    usageSummary: fixtureSummary(),
    usageEvents: fixtureEvents(),
    kloud: fixtureKloud(),
    hub: fixtureHub(),
    ...(options.data ?? {})
  }
  const overrides = { ...(options.overrides ?? {}) }
  const invoke = async (command, args) => {
    calls.push({ command, args })
    if (typeof overrides[command] === 'function') {
      return overrides[command](args, calls, data)
    }
    switch (command) {
      case 'config_flow_status':
        return ok({ locked: data.locked })
      case 'config_general_get':
        return ok(data.general)
      case 'config_general_set':
        data.general = { ...data.general, ...(args?.patch ?? {}) }
        return ok(data.general)
      case 'shortcuts_get':
        return ok(data.shortcuts)
      case 'shortcuts_set': {
        const accelerator = args?.accelerator ?? null
        data.shortcuts = {
          ...data.shortcuts,
          [args.action]: { accelerator, registered: Boolean(accelerator) }
        }
        return ok({ success: true, status: data.shortcuts })
      }
      case 'focus_get':
        return ok(data.focus)
      case 'focus_set_active':
        data.focus = { ...data.focus, ativo: Boolean(args?.value) }
        return ok(data.focus)
      case 'focus_set_auto_exit':
        data.focus = { ...data.focus, sairNoFimDoJogo: Boolean(args?.value) }
        return ok(data.focus)
      case 'prefs_get_usage_log':
        return ok(data.usagePrefs)
      case 'usage_summary':
        return ok(data.usageSummary)
      case 'usage_read':
        return ok(data.usageEvents)
      case 'prefs_set_usage_log':
        data.usagePrefs = { ...(args?.value ?? {}) }
        return ok(data.usagePrefs)
      case 'usage_export':
        return ok({ success: true, path: 'C:\\logs\\usage.json' })
      case 'usage_clear':
        return ok({ success: true, removed: 2 })
      case 'uninstall_kloud_status':
        return ok(data.kloud)
      case 'uninstall_hub_status':
        return ok(data.hub)
      case 'uninstall_kloud_games':
        return ok({ success: true, report: null })
      case 'uninstall_hub':
        return ok({ success: true, spawned: true })
      case 'uninstall_backup_data':
        return ok({ success: true, path: 'C:\\Backups\\hub' })
      case 'uninstall_open_logs':
        return ok(null)
      default:
        return fail(`Comando desconhecido: ${command}`)
    }
  }
  const doc = createFakeDocument()
  const win = createFakeWindow(doc)
  const bus = createFakeEventBus()
  attachFakeTauri(win, { invoke, bus })
  const container = doc.createElement('div')
  doc.body.append(container)
  const toastRegion = doc.createElement('div')
  toastRegion.className = 'kolnd-toast-region'
  doc.body.append(toastRegion)
  const screen = createSettingsScreen({
    doc,
    win,
    container,
    toastRegion,
    ...(options.screenOptions ?? {})
  })
  return { doc, win, bus, calls, invoke, data, screen, container, toastRegion, overrides }
}

function tabButton(fixture, id) {
  return fixture.container.querySelector(`#kolnd-settings-tab-${id}`)
}

function panelOf(fixture, id) {
  return fixture.container.querySelector(`#kolnd-settings-panel-${id}`)
}

function toastMessages(fixture) {
  return fixture.toastRegion
    .querySelectorAll('.kolnd-toast')
    .map((toast) => toast.querySelector('.kolnd-toast__message')?.textContent ?? toast.textContent)
}

function lastToast(fixture) {
  const messages = toastMessages(fixture)
  return messages[messages.length - 1] ?? ''
}

async function startScreen(fixture) {
  await fixture.screen.start()
  await flushPromises()
}

function clickTab(fixture, id) {
  tabButton(fixture, id).dispatch('click')
}

function buttonByText(root, text) {
  return findButtonByText(root, text)
}

test('start mostra placeholder acessível antes do status e carrega Geral depois', async () => {
  const statusDeferred = deferred()
  const fixture = createSettingsFixture({
    overrides: {
      config_flow_status: () => statusDeferred.promise
    }
  })
  const { screen, container, doc } = fixture

  const startPromise = screen.start()
  // Antes do IPC de status responder: esqueleto visível com aba selecionada e
  // placeholder role=status + aria-busy no painel.
  const activeTab = tabButton(fixture, 'general')
  const panel = panelOf(fixture, 'general')
  assert.equal(activeTab.getAttribute('aria-selected'), 'true')
  assert.equal(panel.hidden, false)
  assert.equal(panel.getAttribute('aria-busy'), 'true')
  const loading = panel.querySelector('.kolnd-settings__loading')
  assert.ok(loading)
  assert.equal(loading.getAttribute('role'), 'status')
  assert.equal(loading.getAttribute('aria-live'), 'polite')
  assert.match(loading.textContent, /Carregando Geral/)

  statusDeferred.resolve(ok({ locked: false }))
  await startPromise
  await flushPromises()

  assert.equal(panel.getAttribute('aria-busy'), 'false')
  assert.equal(panel.querySelector('.kolnd-settings__loading'), null)
  assert.equal(container.querySelector('#kolnd-settings-theme').value, 'dark')
  assert.equal(container.querySelector('#kolnd-settings-language').value, 'pt-BR')
  assert.equal(container.querySelector('#kolnd-settings-notify-crash').checked, true)

  const callsBefore = fixture.calls.length
  await screen.start()
  assert.equal(fixture.calls.length, callsBefore)
  assert.equal(screen.getActiveTab(), 'general')
  assert.equal(screen.isLocked(), false)
  assert.ok(doc.body.contains(container))
})

test('navegação por clique e teclado cobre setas/Home/End e aba inválida', async () => {
  const fixture = createSettingsFixture()
  await startScreen(fixture)
  const { screen, doc } = fixture

  clickTab(fixture, 'shortcuts')
  await flushPromises()
  assert.equal(screen.getActiveTab(), 'shortcuts')
  assert.equal(panelOf(fixture, 'shortcuts').hidden, false)
  assert.equal(panelOf(fixture, 'general').hidden, true)
  assert.equal(tabButton(fixture, 'shortcuts').getAttribute('aria-selected'), 'true')

  screen.selectTab('inexistente')
  assert.equal(screen.getActiveTab(), 'shortcuts')

  const shortcutsTab = tabButton(fixture, 'shortcuts')
  let event = shortcutsTab.dispatch('keydown', { key: 'ArrowRight' })
  await flushPromises()
  assert.equal(event.defaultPrevented, true)
  assert.equal(screen.getActiveTab(), 'focus')
  assert.equal(doc.activeElement, tabButton(fixture, 'focus'))

  event = tabButton(fixture, 'focus').dispatch('keydown', { key: 'ArrowLeft' })
  await flushPromises()
  assert.equal(screen.getActiveTab(), 'shortcuts')
  assert.equal(doc.activeElement, shortcutsTab)

  tabButton(fixture, 'shortcuts').dispatch('keydown', { key: 'Home' })
  await flushPromises()
  assert.equal(screen.getActiveTab(), 'general')

  tabButton(fixture, 'general').dispatch('keydown', { key: 'ArrowLeft' })
  await flushPromises()
  assert.equal(screen.getActiveTab(), 'danger')

  tabButton(fixture, 'danger').dispatch('keydown', { key: 'End' })
  await flushPromises()
  assert.equal(screen.getActiveTab(), 'danger')

  event = tabButton(fixture, 'danger').dispatch('keydown', { key: 'ArrowRight' })
  await flushPromises()
  assert.equal(event.defaultPrevented, true)
  assert.equal(screen.getActiveTab(), 'general')

  event = tabButton(fixture, 'general').dispatch('keydown', { key: 'Enter' })
  assert.equal(event.defaultPrevented, false)
  assert.equal(screen.getActiveTab(), 'general')

  // Ação do cabeçalho força recarregar a aba ativa.
  const before = fixture.calls.filter((call) => call.command === 'config_general_get').length
  const header = fixture.container.querySelector('.kolnd-settings__header-actions')
  buttonByText(header, 'Atualizar').dispatch('click')
  await flushPromises()
  const after = fixture.calls.filter((call) => call.command === 'config_general_get').length
  assert.equal(after, before + 1)
})

test('Geral salva, valida e mostra erros; autostart indisponível fica desabilitado', async () => {
  const fixture = createSettingsFixture({
    data: { general: fixtureGeneral({ autostartSupported: false }) }
  })
  await startScreen(fixture)
  const { container, screen } = fixture

  const autostart = container.querySelector('#kolnd-settings-autostart')
  assert.equal(autostart.disabled, true)
  const panel = panelOf(fixture, 'general')
  assert.match(panel.textContent, /Disponível apenas no app instalado/)

  container.querySelector('#kolnd-settings-notify-crash').checked = false
  container.querySelector('#kolnd-settings-launch-kloud').checked = true
  container.querySelector('#kolnd-settings-autostart').checked = false
  buttonByText(panel, 'Salvar preferências').dispatch('click')
  await flushPromises()
  const setCall = fixture.calls.find((call) => call.command === 'config_general_set')
  assert.deepEqual(setCall.args.patch, {
    theme: 'dark',
    language: 'pt-BR',
    notifyOnCrash: false,
    startWithWindows: false,
    launchKloudOnStart: true
  })
  assert.equal(lastToast(fixture), 'Preferências salvas.')
  assert.equal(screen.getState().general.notifyOnCrash, false)

  // Validação local: tema fora da allowlist não chama o backend.
  const theme = container.querySelector('#kolnd-settings-theme')
  theme.value = 'claro'
  const setCount = fixture.calls.filter((call) => call.command === 'config_general_set').length
  buttonByText(panelOf(fixture, 'general'), 'Salvar preferências').dispatch('click')
  await flushPromises()
  assert.equal(
    fixture.calls.filter((call) => call.command === 'config_general_set').length,
    setCount
  )
  assert.equal(lastToast(fixture), 'Revise as preferências destacadas.')
  container.querySelector('#kolnd-settings-theme').value = 'dark'

  // Erro do backend vira toast de erro.
  fixture.overrides.config_general_set = () => Promise.resolve(fail('Não foi possível salvar.'))
  buttonByText(panelOf(fixture, 'general'), 'Salvar preferências').dispatch('click')
  await flushPromises()
  assert.equal(lastToast(fixture), 'Não foi possível salvar.')
})

test('Atalhos: status, captura por teclado, validação, conflito, gravar/desativar e erros', async () => {
  const fixture = createSettingsFixture()
  await startScreen(fixture)
  clickTab(fixture, 'shortcuts')
  await flushPromises()
  const { screen, doc, data } = fixture
  const panel = panelOf(fixture, 'shortcuts')

  const cards = panel.querySelectorAll('.kolnd-settings__card')
  assert.equal(cards.length, 3)
  assert.match(cards[0].textContent, /Registrado/)
  assert.match(cards[0].textContent, /Atalho atual: Shift \+ Insert/)
  assert.match(cards[1].textContent, /Desativado/)
  assert.match(cards[1].textContent, /Atalho atual: desativado/)
  assert.match(cards[2].textContent, /Falha no registro/)
  assert.match(cards[2].textContent, /Em uso por outro app\./)

  const hudCard = cards[0]
  const hudInput = panel.querySelector('#kolnd-shortcut-hud')
  assert.equal(hudInput.value, 'Shift+Insert')
  assert.equal(hudInput.maxLength, 64)

  // Captura: Esc cancela e remove o listener.
  const listenersBefore = doc.listenerCount('keydown')
  buttonByText(hudCard, 'Capturar').dispatch('click')
  assert.equal(doc.listenerCount('keydown'), listenersBefore + 1)
  assert.match(lastToast(fixture), /Pressione a combinação para HUD/)
  let escape = doc.dispatchEvent('keydown', { key: 'Escape' })
  assert.equal(escape.defaultPrevented, true)
  assert.equal(doc.listenerCount('keydown'), listenersBefore)

  // Captura: combinação válida preenche o campo; tecla sem modificador é ignorada.
  buttonByText(hudCard, 'Capturar').dispatch('click')
  doc.dispatchEvent('keydown', { key: 'k' })
  assert.equal(hudInput.value, 'Shift+Insert')
  doc.dispatchEvent('keydown', { key: 'k', ctrlKey: true, altKey: true })
  assert.equal(hudInput.value, 'Control+Alt+K')
  assert.equal(doc.listenerCount('keydown'), listenersBefore)

  // Iniciar captura em outro cartão limpa a captura anterior.
  buttonByText(hudCard, 'Capturar').dispatch('click')
  const bigCard = cards[1]
  buttonByText(bigCard, 'Capturar').dispatch('click')
  assert.equal(doc.listenerCount('keydown'), listenersBefore + 1)
  doc.dispatchEvent('keydown', { key: 'Escape' })
  assert.equal(doc.listenerCount('keydown'), listenersBefore)

  // Entrada inválida não chama IPC e mostra erro no campo.
  hudInput.value = 'lixo'
  buttonByText(hudCard, 'Gravar atalho').dispatch('click')
  const hudError = hudCard.querySelector('.kolnd-settings__field-error')
  assert.equal(hudError.hidden, false)
  assert.match(hudError.textContent, /Atalho inválido/)
  assert.equal(hudInput.getAttribute('aria-invalid'), 'true')
  assert.equal(fixture.calls.filter((call) => call.command === 'shortcuts_set').length, 0)

  // Conflito com outro atalho (focus usa Control+Alt+M).
  hudInput.value = 'Control+Alt+M'
  buttonByText(hudCard, 'Gravar atalho').dispatch('click')
  assert.match(
    hudCard.querySelector('.kolnd-settings__field-error').textContent,
    /Big Picture|modo foco/
  )
  assert.equal(fixture.calls.filter((call) => call.command === 'shortcuts_set').length, 0)

  // Gravação válida atualiza estado e mostra toast.
  hudInput.value = 'ctrl+alt+h'
  buttonByText(hudCard, 'Gravar atalho').dispatch('click')
  await flushPromises()
  const setCall = fixture.calls.find((call) => call.command === 'shortcuts_set')
  assert.deepEqual(setCall.args, { action: 'hud', accelerator: 'Control+Alt+H' })
  assert.equal(data.shortcuts.hud.accelerator, 'Control+Alt+H')
  assert.equal(lastToast(fixture), 'Atalho atualizado.')
  assert.equal(screen.getState().shortcuts.hud.accelerator, 'Control+Alt+H')

  // Backend recusa sem mensagem: usa erro padrão e não quebra.
  const refreshed = panelOf(fixture, 'shortcuts')
  const refreshedHud = refreshed.querySelectorAll('.kolnd-settings__card')[0]
  fixture.overrides.shortcuts_set = () =>
    Promise.resolve(ok({ success: false, status: fixtureShortcuts() }))
  refreshed.querySelector('#kolnd-shortcut-hud').value = 'Control+Alt+H'
  buttonByText(refreshedHud, 'Gravar atalho').dispatch('click')
  await flushPromises()
  assert.equal(lastToast(fixture), 'Não foi possível salvar o atalho.')
  assert.equal(
    refreshedHud.querySelector('.kolnd-settings__field-error').textContent,
    'Não foi possível salvar o atalho.'
  )

  // Rejeição do IPC mostra erro no campo e toast.
  const afterRefusal = panelOf(fixture, 'shortcuts')
  const refusalCard = afterRefusal.querySelectorAll('.kolnd-settings__card')[0]
  fixture.overrides.shortcuts_set = () => Promise.reject(new Error('IPC caiu.'))
  afterRefusal.querySelector('#kolnd-shortcut-hud').value = 'Control+Alt+H'
  buttonByText(refusalCard, 'Gravar atalho').dispatch('click')
  await flushPromises()
  assert.equal(lastToast(fixture), 'IPC caiu.')
  assert.equal(refusalCard.querySelector('.kolnd-settings__field-error').textContent, 'IPC caiu.')

  // Desativar envia accelerator null, limpa o campo e recarrega os cartões.
  const afterError = panelOf(fixture, 'shortcuts')
  const disableCard = afterError.querySelectorAll('.kolnd-settings__card')[1]
  const bigInput = afterError.querySelector('#kolnd-shortcut-bigPicture')
  bigInput.value = 'Control+Alt+B'
  fixture.overrides.shortcuts_set = (args, calls, state) =>
    Promise.resolve(
      ok({
        success: true,
        status: { ...state.shortcuts, [args.action]: { accelerator: null, registered: false } }
      })
    )
  buttonByText(disableCard, 'Desativar').dispatch('click')
  await flushPromises()
  const lastSet = fixture.calls.filter((call) => call.command === 'shortcuts_set').at(-1)
  assert.deepEqual(lastSet.args, { action: 'bigPicture', accelerator: null })
  assert.equal(lastToast(fixture), 'Atalho atualizado.')
  assert.equal(panelOf(fixture, 'shortcuts').querySelector('#kolnd-shortcut-bigPicture').value, '')
})

test('Modo foco: toggles, data-focus-mode, erros e evento focus:changed', async () => {
  const fixture = createSettingsFixture()
  await startScreen(fixture)
  clickTab(fixture, 'focus')
  await flushPromises()
  const { container, doc, bus, data, screen } = fixture
  let panel = panelOf(fixture, 'focus')
  assert.match(panel.textContent, /Inativo: notificações nativas do Hub permitidas/)
  assert.match(panel.textContent, /Saída automática/)
  assert.equal(container.querySelector('#kolnd-settings-focus-active').checked, false)
  assert.equal(container.querySelector('#kolnd-settings-focus-auto-exit').checked, true)
  assert.equal(doc.documentElement.dataset.focusMode, undefined)

  const active = container.querySelector('#kolnd-settings-focus-active')
  active.checked = true
  active.dispatch('change')
  await flushPromises()
  assert.equal(
    fixture.calls.filter((call) => call.command === 'focus_set_active').at(-1).args.value,
    true
  )
  assert.equal(screen.getState().focus.ativo, true)
  assert.equal(doc.documentElement.dataset.focusMode, 'true')
  assert.equal(lastToast(fixture), 'Modo foco atualizado.')
  panel = panelOf(fixture, 'focus')
  assert.match(panel.textContent, /Ativo: notificações nativas do Hub suprimidas/)

  const autoExit = container.querySelector('#kolnd-settings-focus-auto-exit')
  autoExit.checked = false
  autoExit.dispatch('change')
  await flushPromises()
  assert.equal(
    fixture.calls.filter((call) => call.command === 'focus_set_auto_exit').at(-1).args.value,
    false
  )
  assert.equal(screen.getState().focus.sairNoFimDoJogo, false)
  assert.match(panelOf(fixture, 'focus').textContent, /Desligada/)

  // Falha no set: toast de erro, tenta recarregar focus_get e re-renderiza.
  fixture.overrides.focus_set_active = () => Promise.resolve(fail('Não foi possível ativar.'))
  const activeAgain = container.querySelector('#kolnd-settings-focus-active')
  activeAgain.checked = false
  activeAgain.dispatch('change')
  await flushPromises()
  assert.equal(lastToast(fixture), 'Não foi possível ativar.')
  assert.equal(fixture.calls.filter((call) => call.command === 'focus_get').length, 2)

  // Falha também no focus_get de recuperação: mantém estado anterior.
  fixture.overrides.focus_get = () => Promise.reject(new Error('leitura falhou'))
  const activeThird = container.querySelector('#kolnd-settings-focus-active')
  activeThird.checked = true
  activeThird.dispatch('change')
  await flushPromises()
  assert.equal(lastToast(fixture), 'Não foi possível ativar.')
  assert.equal(screen.getState().focus.ativo, true)

  // Evento focus:changed atualiza estado/DOM; payload inválido é ignorado.
  delete fixture.overrides.focus_set_active
  delete fixture.overrides.focus_get
  bus.emit('focus:changed', { ativo: false, sairNoFimDoJogo: true })
  assert.equal(screen.getState().focus.ativo, false)
  assert.equal(doc.documentElement.dataset.focusMode, undefined)
  bus.emit('focus:changed', null)
  assert.equal(screen.getState().focus.sairNoFimDoJogo, true)

  // Com outra aba ativa o evento ainda atualiza estado, mas não renderiza o painel.
  clickTab(fixture, 'general')
  await flushPromises()
  const focusPanel = panelOf(fixture, 'focus')
  const beforeChildren = focusPanel.children.length
  bus.emit('focus:changed', { ativo: true })
  assert.equal(screen.getState().focus.ativo, true)
  assert.equal(doc.documentElement.dataset.focusMode, 'true')
  assert.equal(focusPanel.children.length, beforeChildren)
  assert.equal(data.focus.ativo, true)
})

test('Registro de uso: resumo, eventos, filtros, preferências, exportação e limpeza', async () => {
  const fixture = createSettingsFixture()
  await startScreen(fixture)
  clickTab(fixture, 'usage')
  await flushPromises()
  const { container, doc, data } = fixture
  let panel = panelOf(fixture, 'usage')

  assert.match(panel.textContent, /Sessões/)
  assert.match(panel.textContent, /1 h 30 min/)
  assert.match(panel.textContent, /Absolem/)
  assert.match(panel.textContent, /Jogo Exemplo/)
  assert.match(panel.textContent, /Últimos dias/)
  assert.match(panel.textContent, /Eventos \(6\)/)
  assert.match(panel.textContent, /Página aberta: Configurações/)
  const summaryCall = fixture.calls.find((call) => call.command === 'usage_summary')
  assert.deepEqual(summaryCall.args, { payload: {} })
  const readCall = fixture.calls.find((call) => call.command === 'usage_read')
  assert.deepEqual(readCall.args, { payload: { limit: 300 } })

  // Preferências: salvar sucesso.
  container.querySelector('#kolnd-settings-usage-enabled').checked = false
  container.querySelector('#kolnd-settings-usage-retention').value = '7'
  buttonByText(panelOf(fixture, 'usage'), 'Salvar preferências do registro').dispatch('click')
  await flushPromises()
  const prefsSet = fixture.calls.find((call) => call.command === 'prefs_set_usage_log')
  assert.deepEqual(prefsSet.args, { value: { enabled: false, retentionDays: 7 } })
  assert.equal(lastToast(fixture), 'Preferências do registro de uso salvas.')
  assert.deepEqual(data.usagePrefs, { enabled: false, retentionDays: 7 })

  // Validação local de retenção.
  panel = panelOf(fixture, 'usage')
  container.querySelector('#kolnd-settings-usage-retention').value = '14'
  buttonByText(panel, 'Salvar preferências do registro').dispatch('click')
  await flushPromises()
  assert.match(lastToast(fixture), /7, 30 ou 90/)
  container.querySelector('#kolnd-settings-usage-retention').value = '30'

  // Erro do backend ao salvar preferências.
  fixture.overrides.prefs_set_usage_log = () => Promise.reject(new Error('prefs falhou'))
  panel = panelOf(fixture, 'usage')
  buttonByText(panel, 'Salvar preferências do registro').dispatch('click')
  await flushPromises()
  assert.equal(lastToast(fixture), 'prefs falhou')
  delete fixture.overrides.prefs_set_usage_log

  // Filtros válidos.
  panel = panelOf(fixture, 'usage')
  container.querySelector('#kolnd-settings-usage-from').value = '2026-12-01'
  container.querySelector('#kolnd-settings-usage-to').value = '2026-12-16'
  container.querySelector('#kolnd-settings-usage-type').value = 'page-view'
  container.querySelector('#kolnd-settings-usage-page').value = 'settings'
  const callsBeforeFilter = fixture.calls.length
  buttonByText(panel, 'Aplicar filtros').dispatch('click')
  await flushPromises()
  const filterSummary = fixture.calls
    .slice(callsBeforeFilter)
    .find((call) => call.command === 'usage_summary')
  assert.deepEqual(filterSummary.args, {
    payload: { from: '2026-12-01', to: '2026-12-16', type: 'page-view', page: 'settings' }
  })
  assert.deepEqual(fixture.screen.getState().usageFilters, {
    from: '2026-12-01',
    to: '2026-12-16',
    type: 'page-view',
    page: 'settings'
  })

  // Filtros inválidos mostram erro nos campos e toast.
  panel = panelOf(fixture, 'usage')
  container.querySelector('#kolnd-settings-usage-from').value = '2026-12-20'
  container.querySelector('#kolnd-settings-usage-to').value = '2026-12-10'
  const callsBeforeInvalid = fixture.calls.length
  buttonByText(panel, 'Aplicar filtros').dispatch('click')
  await flushPromises()
  assert.equal(fixture.calls.length, callsBeforeInvalid)
  assert.equal(lastToast(fixture), 'Revise os filtros do registro.')
  assert.equal(
    container.querySelector('#kolnd-settings-usage-to').getAttribute('aria-invalid'),
    'true'
  )

  // Limpar filtros volta ao padrão.
  panel = panelOf(fixture, 'usage')
  buttonByText(panel, 'Limpar filtros').dispatch('click')
  await flushPromises()
  assert.deepEqual(fixture.screen.getState().usageFilters, {
    from: '',
    to: '',
    type: '',
    page: ''
  })

  // Exportação JSON/CSV: sucesso, cancelado, erro retornado e rejeição.
  panel = panelOf(fixture, 'usage')
  buttonByText(panel, 'Exportar JSON').dispatch('click')
  await flushPromises()
  const exportJson = fixture.calls.filter((call) => call.command === 'usage_export').at(-1)
  assert.deepEqual(exportJson.args, { payload: { format: 'json' } })
  assert.match(lastToast(fixture), /Registro exportado para C:\\logs\\usage\.json\./)

  fixture.overrides.usage_export = (args) => Promise.resolve(ok({ success: false, canceled: true }))
  buttonByText(panel, 'Exportar CSV').dispatch('click')
  await flushPromises()
  const exportCsv = fixture.calls.filter((call) => call.command === 'usage_export').at(-1)
  assert.deepEqual(exportCsv.args, { payload: { format: 'csv' } })
  assert.equal(lastToast(fixture), 'Exportação cancelada.')

  fixture.overrides.usage_export = () =>
    Promise.resolve(ok({ success: false, error: 'Disco cheio.' }))
  buttonByText(panel, 'Exportar JSON').dispatch('click')
  await flushPromises()
  assert.equal(lastToast(fixture), 'Disco cheio.')

  fixture.overrides.usage_export = () => Promise.reject(new Error('export falhou'))
  buttonByText(panel, 'Exportar JSON').dispatch('click')
  await flushPromises()
  assert.equal(lastToast(fixture), 'export falhou')
  delete fixture.overrides.usage_export

  // Limpar histórico: cancelar fecha sem chamar usage_clear.
  buttonByText(panel, 'Limpar histórico').dispatch('click')
  let modal = doc.body.querySelector('.kolnd-modal')
  assert.ok(modal)
  assert.match(modal.textContent, /Limpar registro de uso\?/)
  buttonByText(modal, 'Cancelar').dispatch('click')
  assert.equal(doc.body.querySelector('.kolnd-modal'), null)
  assert.equal(
    fixture.calls.some((call) => call.command === 'usage_clear'),
    false
  )

  // Confirmar: sucesso com 1 arquivo; recarrega a aba.
  buttonByText(panel, 'Limpar histórico').dispatch('click')
  modal = doc.body.querySelector('.kolnd-modal')
  fixture.overrides.usage_clear = () => Promise.resolve(ok({ success: true, removed: 1 }))
  buttonByText(modal, 'Limpar registro').dispatch('click')
  await flushPromises()
  assert.equal(lastToast(fixture), '1 arquivo do registro de uso apagado.')
  assert.equal(doc.body.querySelector('.kolnd-modal'), null)

  // Sucesso com vários arquivos.
  buttonByText(panelOf(fixture, 'usage'), 'Limpar histórico').dispatch('click')
  modal = doc.body.querySelector('.kolnd-modal')
  fixture.overrides.usage_clear = () => Promise.resolve(ok({ success: true, removed: 3 }))
  buttonByText(modal, 'Limpar registro').dispatch('click')
  await flushPromises()
  assert.equal(lastToast(fixture), '3 arquivos do registro de uso apagados.')

  // Falha retornada e rejeição.
  buttonByText(panelOf(fixture, 'usage'), 'Limpar histórico').dispatch('click')
  modal = doc.body.querySelector('.kolnd-modal')
  fixture.overrides.usage_clear = () =>
    Promise.resolve(ok({ success: false, error: 'Não foi possível apagar.' }))
  buttonByText(modal, 'Limpar registro').dispatch('click')
  await flushPromises()
  assert.equal(lastToast(fixture), 'Não foi possível apagar.')

  buttonByText(panelOf(fixture, 'usage'), 'Limpar histórico').dispatch('click')
  modal = doc.body.querySelector('.kolnd-modal')
  fixture.overrides.usage_clear = () => Promise.reject(new Error('clear falhou'))
  buttonByText(modal, 'Limpar registro').dispatch('click')
  await flushPromises()
  assert.equal(lastToast(fixture), 'clear falhou')
  delete fixture.overrides.usage_clear

  // Sem resumo e sem eventos: estados vazios; 300+ eventos mostra aviso.
  fixture.overrides.usage_summary = () => Promise.resolve(ok(null))
  fixture.overrides.usage_read = () => Promise.resolve(ok([]))
  await fixture.screen.loadTab('usage')
  await flushPromises()
  panel = panelOf(fixture, 'usage')
  assert.match(panel.textContent, /Sem resumo disponível\./)
  assert.match(panel.textContent, /Nenhum evento registrado para o período\./)
  assert.match(panel.textContent, /Eventos \(0\)/)

  const manyEvents = Array.from({ length: 300 }, (_, index) => ({
    ts: '2026-12-16T12:00:00.000Z',
    type: 'page-view',
    page: 'settings',
    seq: index
  }))
  fixture.overrides.usage_summary = () =>
    Promise.resolve(
      ok({ totalSessions: 0, totalSeconds: 0, byDay: [], topApps: [], topGames: [], pageViews: {} })
    )
  fixture.overrides.usage_read = () => Promise.resolve(ok(manyEvents))
  await fixture.screen.loadTab('usage')
  await flushPromises()
  panel = panelOf(fixture, 'usage')
  assert.match(panel.textContent, /Eventos \(300\+\)/)
  assert.match(panel.textContent, /Mostrando os 300 eventos mais recentes\./)
})

test('Zona de perigo: status, badges/gates, atualizar e abrir modais do fluxo', async () => {
  const fixture = createSettingsFixture()
  await startScreen(fixture)
  clickTab(fixture, 'danger')
  await flushPromises()
  const { container, doc, screen } = fixture
  let panel = panelOf(fixture, 'danger')

  assert.match(panel.textContent, /Instalado em C:\\Program Files\\KLOUD_GAMES/)
  assert.match(panel.textContent, /Disponível no app instalado/)
  const kloudButton = buttonByText(panel, 'Desinstalar Kloud Games')
  const hubButton = buttonByText(panel, 'Desinstalar Kolnd Hub')
  assert.equal(kloudButton.disabled, false)
  assert.equal(hubButton.disabled, false)

  // Botão de atualizar status reconsulta os dois comandos.
  const statusCallsBefore = fixture.calls.filter(
    (call) => call.command.startsWith('uninstall_') && call.command.endsWith('_status')
  ).length
  buttonByText(panel, 'Atualizar status').dispatch('click')
  await flushPromises()
  const statusCallsAfter = fixture.calls.filter(
    (call) => call.command.startsWith('uninstall_') && call.command.endsWith('_status')
  ).length
  assert.equal(statusCallsAfter, statusCallsBefore + 2)

  // Kloud Games ausente: badge "Não instalado" e botão desabilitado.
  fixture.overrides.uninstall_kloud_status = () =>
    Promise.resolve(ok({ status: 'missing', exePath: null, service: 'missing', entry: null }))
  fixture.overrides.uninstall_hub_status = () =>
    Promise.resolve(ok({ available: false, uninstallerPath: null, isPackaged: false }))
  await screen.loadTab('danger')
  await flushPromises()
  panel = panelOf(fixture, 'danger')
  assert.match(panel.textContent, /Não instalado/)
  assert.match(panel.textContent, /Disponível apenas no app instalado/)
  assert.match(panel.textContent, /Disponível apenas no app instalado — a desinstalação/)
  assert.equal(buttonByText(panel, 'Desinstalar Kloud Games').disabled, true)
  assert.equal(buttonByText(panel, 'Desinstalar Kolnd Hub').disabled, true)

  // Kloud Games parcial e Hub sem desinstalador.
  fixture.overrides.uninstall_kloud_status = () =>
    Promise.resolve(
      ok({ status: 'partial', exePath: 'C:\\x\\KLOUD_GAMES.exe', service: 'missing', entry: null })
    )
  fixture.overrides.uninstall_hub_status = () =>
    Promise.resolve(ok({ available: false, uninstallerPath: null, isPackaged: true }))
  await screen.loadTab('danger')
  await flushPromises()
  panel = panelOf(fixture, 'danger')
  assert.match(panel.textContent, /Instalação quebrada/)
  assert.match(panel.textContent, /Desinstalador não encontrado/)
  assert.equal(buttonByText(panel, 'Desinstalar Kloud Games').disabled, false)
  assert.equal(buttonByText(panel, 'Desinstalar Kolnd Hub').disabled, true)

  // Status indisponível (erros): textos e botões bloqueados.
  fixture.overrides.uninstall_kloud_status = () => Promise.resolve(fail('sem kloud'))
  fixture.overrides.uninstall_hub_status = () => Promise.resolve(fail('sem hub'))
  await screen.loadTab('danger')
  await flushPromises()
  panel = panelOf(fixture, 'danger')
  assert.match(panel.textContent, /Status indisponível\./)
  assert.equal(buttonByText(panel, 'Desinstalar Kloud Games').disabled, true)
  assert.equal(buttonByText(panel, 'Desinstalar Kolnd Hub').disabled, true)

  // Volta status instalado/disponível e abre o modal do Kloud Games.
  fixture.overrides.uninstall_kloud_status = () => Promise.resolve(ok(fixtureKloud()))
  fixture.overrides.uninstall_hub_status = () => Promise.resolve(ok(fixtureHub()))
  await screen.loadTab('danger')
  await flushPromises()
  panel = panelOf(fixture, 'danger')
  buttonByText(panel, 'Desinstalar Kloud Games').dispatch('click')
  let modal = doc.body.querySelector('.kolnd-modal')
  assert.ok(modal)
  assert.match(modal.textContent, /Desinstalar Kloud Games/)
  buttonByText(modal, 'Cancelar').dispatch('click')
  await flushPromises()
  assert.equal(doc.body.querySelector('.kolnd-modal'), null)
  // onDismiss com aba danger recarrega a zona de perigo.
  assert.equal(
    panelOf(fixture, 'danger').querySelector('.kolnd-settings__danger-card') !== null,
    true
  )

  // Abre modal do Hub e cancela.
  panel = panelOf(fixture, 'danger')
  buttonByText(panel, 'Desinstalar Kolnd Hub').dispatch('click')
  modal = doc.body.querySelector('.kolnd-modal')
  assert.ok(modal)
  assert.match(modal.textContent, /Desinstalar o Kolnd Hub\?/)
  buttonByText(modal, 'Cancelar').dispatch('click')
  await flushPromises()
  assert.equal(doc.body.querySelector('.kolnd-modal'), null)
})

test('Bloqueio destrutivo via applyLocked/eventos e estado acessível', async () => {
  const fixture = createSettingsFixture()
  await startScreen(fixture)
  const { container, screen, bus } = fixture
  const root = screen.getElement()

  screen.applyLocked(true)
  assert.equal(screen.isLocked(), true)
  assert.equal(root.dataset.locked, 'true')
  assert.equal(root.getAttribute('aria-busy'), 'true')
  const banner = container.querySelector('.kolnd-settings__lock-banner')
  assert.equal(banner.hidden, false)
  assert.equal(banner.getAttribute('role'), 'status')
  assert.equal(
    buttonByText(container.querySelector('.kolnd-settings__header-actions'), 'Atualizar').disabled,
    true
  )
  assert.equal(tabButton(fixture, 'general').disabled, false)
  assert.equal(tabButton(fixture, 'shortcuts').disabled, true)
  assert.equal(container.querySelector('#kolnd-settings-theme').disabled, true)
  assert.equal(buttonByText(panelOf(fixture, 'general'), 'Salvar preferências').disabled, true)

  // Reaplicar o mesmo valor não quebra e libera a UI.
  screen.applyLocked(true)
  screen.applyLocked(false)
  assert.equal(screen.isLocked(), false)
  assert.equal(root.dataset.locked, 'false')
  assert.equal(root.getAttribute('aria-busy'), 'false')
  assert.equal(banner.hidden, true)
  assert.equal(container.querySelector('#kolnd-settings-theme').disabled, false)

  // Evento config:flow com payload booleano aplica direto; inválido consulta status.
  bus.emit('config:flow', { locked: true })
  assert.equal(screen.isLocked(), true)
  bus.emit('config:flow', null)
  await flushPromises()
  assert.equal(
    fixture.calls.filter((call) => call.command === 'config_flow_status').length >= 2,
    true
  )
  // status atual ainda locked=false no mock (evento não alterou data.locked), então
  // refreshLockStatus libera.
  assert.equal(screen.isLocked(), false)

  // uninstall:state também atualiza o status.
  const flowCalls = fixture.calls.filter((call) => call.command === 'config_flow_status').length
  bus.emit('uninstall:state', { locked: true })
  await flushPromises()
  assert.equal(
    fixture.calls.filter((call) => call.command === 'config_flow_status').length,
    flowCalls + 1
  )

  // Falha ao consultar status é defensiva e não derruba a tela.
  fixture.overrides.config_flow_status = () => Promise.reject(new Error('status falhou'))
  await screen.refreshLockStatus()
  assert.equal(screen.isLocked(), false)
  delete fixture.overrides.config_flow_status

  // Atalho/eventos de outras seções atualizam estado e renderizam conforme aba ativa.
  clickTab(fixture, 'shortcuts')
  await flushPromises()
  bus.emit('shortcuts:changed', fixtureShortcuts())
  assert.deepEqual(screen.getState().shortcuts.hud.accelerator, 'Shift+Insert')
  bus.emit('shortcuts:changed', null)
  clickTab(fixture, 'general')
  await flushPromises()
  const shortcutsPanel = panelOf(fixture, 'shortcuts')
  const countBefore = shortcutsPanel.children.length
  bus.emit('shortcuts:changed', fixtureShortcuts())
  assert.equal(shortcutsPanel.children.length, countBefore)
})

test('applyLocked em cada aba cobre renderActiveTab; guards de locked bloqueiam ações', async () => {
  const fixture = createSettingsFixture()
  await startScreen(fixture)
  const { screen } = fixture

  // Visita cada aba para popular o estado antes de alternar o lock.
  for (const tab of TABS) {
    clickTab(fixture, tab.id)
    await flushPromises()
  }

  for (const tab of TABS) {
    clickTab(fixture, tab.id)
    await flushPromises()
    // Força changed = true em cada aba para executar renderActiveTab.
    screen.applyLocked(false)
    screen.applyLocked(true)
    screen.applyLocked(false)
  }

  // Ações guardadas por locked não chamam IPC quando disparadas.
  screen.applyLocked(true)
  const callsBefore = fixture.calls.length
  const shortcuts = fixture.calls
  assert.ok(shortcuts.length > 0)
  // Dispara handlers de abas já renderizadas mesmo com botões desabilitados.
  const usagePanel = panelOf(fixture, 'usage')
  const usageButtons = findAll(usagePanel, (node) => node.tagName === 'BUTTON')
  for (const button of usageButtons) button.dispatch('click')
  const focusPanel = panelOf(fixture, 'focus')
  for (const toggle of findAll(focusPanel, (node) => node.tagName === 'INPUT')) {
    toggle.dispatch('change')
  }
  const dangerPanel = panelOf(fixture, 'danger')
  for (const button of findAll(dangerPanel, (node) => node.tagName === 'BUTTON')) {
    button.dispatch('click')
  }
  await flushPromises()
  // Nenhuma chamada mutável deve ter passado pelos guards de locked.
  const mutating = fixture.calls
    .slice(callsBefore)
    .filter((call) =>
      [
        'prefs_set_usage_log',
        'usage_export',
        'usage_clear',
        'focus_set_active',
        'focus_set_auto_exit',
        'shortcuts_set'
      ].includes(call.command)
    )
  assert.deepEqual(mutating, [])
  screen.applyLocked(false)
})

test('erro de carga mostra ErrorState com retry e destroy limpa DOM/modais/listeners', async () => {
  let failGeneral = true
  const fixture = createSettingsFixture({
    overrides: {
      config_general_get: () =>
        failGeneral
          ? Promise.resolve(fail('Backend indisponível.'))
          : Promise.resolve(ok(fixtureGeneral()))
    }
  })
  await startScreen(fixture)
  const { container, doc, screen, bus } = fixture
  const panel = panelOf(fixture, 'general')
  assert.equal(panel.getAttribute('aria-busy'), 'false')
  const alert = panel.querySelector('[role="alert"]')
  assert.ok(alert)
  assert.match(alert.textContent, /Não foi possível carregar Configurações/)
  assert.match(alert.textContent, /Backend indisponível\./)
  const retry = buttonByText(alert, 'Tentar novamente')
  assert.ok(retry)

  failGeneral = false
  retry.dispatch('click')
  await flushPromises()
  assert.equal(panel.querySelector('[role="alert"]'), null)
  assert.ok(panel.querySelector('#kolnd-settings-theme'))

  // Aba inválida e loadTab após destroy não lançam.
  await screen.loadTab('nao-existe')
  await flushPromises()

  // Captura de atalho ativa é limpa no destroy; modal aberto é destruído.
  clickTab(fixture, 'shortcuts')
  await flushPromises()
  const shortcutPanel = panelOf(fixture, 'shortcuts')
  buttonByText(shortcutPanel.querySelectorAll('.kolnd-settings__card')[0], 'Capturar').dispatch(
    'click'
  )
  assert.equal(doc.listenerCount('keydown') >= 1, true)
  clickTab(fixture, 'danger')
  await flushPromises()
  buttonByText(panelOf(fixture, 'danger'), 'Desinstalar Kolnd Hub').dispatch('click')
  assert.ok(doc.body.querySelector('.kolnd-modal'))

  // Cria erro pendente em outra aba para destroy do activeErrorState.
  fixture.overrides.focus_get = () => Promise.reject(new Error('focus quebrado'))
  await screen.loadTab('focus')
  await flushPromises()

  screen.destroy()
  screen.destroy()
  assert.equal(container.contains(screen.getElement()), false)
  assert.equal(doc.body.querySelector('.kolnd-modal'), null)
  assert.equal(fixture.toastRegion.parentNode, doc.body)
  await flushPromises()
  assert.equal(bus.count('focus:changed'), 0)
  assert.equal(bus.count('shortcuts:changed'), 0)
  assert.equal(bus.count('config:flow'), 0)
  assert.equal(bus.count('uninstall:state'), 0)
  // Operações pós-destroy são inertes.
  screen.applyLocked(true)
  screen.selectTab('usage')
  await screen.loadTab('general')
  await flushPromises()
})

test('destroy remove região de toast própria e cobre callbacks com falha', async () => {
  const fixture = createSettingsFixture({ screenOptions: { toastRegion: null } })
  // toastRegion: null faz a tela criar a própria região (opção ausente vira truthy? null é falsy).
  // Recria sem passar toastRegion para exercitar ownToastRegion.
  const doc = createFakeDocument()
  const win = createFakeWindow(doc)
  const bus = createFakeEventBus()
  attachFakeTauri(win, { invoke: fixture.invoke, bus })
  const container = doc.createElement('div')
  doc.body.append(container)
  const screen = createSettingsScreen({ doc, win, container })
  await screen.start()
  await flushPromises()
  const ownRegion = doc.body.querySelector('.kolnd-toast-region')
  assert.ok(ownRegion)
  screen.destroy()
  assert.equal(doc.body.querySelector('.kolnd-toast-region'), null)
})

test('listenTauriEvent cobre formatos síncrono/promessa, erro e cancelamento', async () => {
  let unlistened = 0
  const syncWin = {
    __TAURI__: {
      event: {
        listen() {
          return () => {
            unlistened += 1
          }
        }
      }
    }
  }
  const cancelSync = listenTauriEvent(syncWin, 'x', () => {})
  cancelSync()
  assert.equal(unlistened, 1)

  let resolvedUnlisten = 0
  const pendingWin = {
    __TAURI__: {
      event: {
        listen() {
          return Promise.resolve(() => {
            resolvedUnlisten += 1
          })
        }
      }
    }
  }
  const cancelPending = listenTauriEvent(pendingWin, 'x', () => {})
  cancelPending()
  await flushPromises()
  assert.equal(resolvedUnlisten, 1)

  const nonFunctionWin = {
    __TAURI__: { event: { listen: () => Promise.resolve('não é função') } }
  }
  listenTauriEvent(nonFunctionWin, 'x', () => {})
  await flushPromises()

  const rejectWin = {
    __TAURI__: { event: { listen: () => Promise.reject(new Error('falhou')) } }
  }
  listenTauriEvent(rejectWin, 'x', () => {})
  await flushPromises()

  const throwWin = {
    __TAURI__: {
      event: {
        listen() {
          throw new Error('sincrono')
        }
      }
    }
  }
  assert.equal(
    listenTauriEvent(throwWin, 'x', () => {}),
    null
  )
  assert.equal(
    listenTauriEvent({}, 'x', () => {}),
    null
  )

  const brokenUnlisten = {
    __TAURI__: {
      event: {
        listen() {
          return () => {
            throw new Error('unlisten quebrado')
          }
        }
      }
    }
  }
  const cancelBroken = listenTauriEvent(brokenUnlisten, 'x', () => {})
  cancelBroken()
})

test('screen sem invoke/win mostra erro de integração; doc sem documentElement é seguro', async () => {
  const doc = createFakeDocument()
  delete doc.documentElement
  const container = doc.createElement('div')
  doc.body.append(container)
  const screen = createSettingsScreen({
    doc,
    win: {},
    container,
    toastRegion: doc.createElement('div')
  })
  const panel = container.querySelector('#kolnd-settings-panel-general')
  await screen.start()
  await flushPromises()
  const alert = panel.querySelector('[role="alert"]')
  assert.ok(alert)
  assert.match(alert.textContent, /Integração com o aplicativo indisponível\./)
  await screen.loadTab('focus')
  await flushPromises()
  assert.ok(panelOf({ container }, 'focus').querySelector('[role="alert"]'))
  screen.destroy()
})
