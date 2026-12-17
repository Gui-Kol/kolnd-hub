// Testes de lógica pura da tela Configurações (Task 14).

import test from 'node:test'
import assert from 'node:assert/strict'
import {
  TABS,
  THEMES,
  LANGUAGES,
  USAGE_RETENTION_OPTIONS,
  acceleratorFromKeyEvent,
  buildUsageFilters,
  conflictMessage,
  createTauriInvoke,
  describeUsageEvent,
  findShortcutConflict,
  formatAcceleratorLabel,
  formatUsageDuration,
  formatUsageTimestamp,
  isDateKey,
  isUninstallActionEnabled,
  matchesUninstallPhrase,
  normalizeAccelerator,
  parseShortcutInput,
  shortcutStatusBadge,
  unwrapIpcResponse,
  validateGeneralPreferences,
  validateUsageLogForm
} from './settingsScreen.mjs'

test('constantes da tela seguem as allowlists do backend', () => {
  assert.deepEqual(
    TABS.map((tab) => tab.id),
    ['general', 'shortcuts', 'usage', 'danger']
  )
  assert.deepEqual(THEMES, ['dark'])
  assert.deepEqual(LANGUAGES, ['pt-BR'])
  assert.deepEqual(USAGE_RETENTION_OPTIONS, [7, 30, 90])
})

test('normalizeAccelerator e formatAcceleratorLabel', () => {
  assert.equal(normalizeAccelerator('ctrl+alt+k'), 'Control+Alt+K')
  assert.equal(normalizeAccelerator(' Meta + Shift + F9 '), 'Shift+Super+F9')
  assert.equal(normalizeAccelerator('Shift+Insert'), 'Shift+Insert')
  assert.equal(normalizeAccelerator('sem-modificador'), null)
  assert.equal(normalizeAccelerator('Control+Control+K'), null)
  assert.equal(normalizeAccelerator('Control+Alt+K+J'), null)
  assert.equal(normalizeAccelerator(null), null)
  assert.equal(normalizeAccelerator(123), null)

  assert.equal(formatAcceleratorLabel('Control+Alt+M'), 'Ctrl + Alt + M')
  assert.equal(formatAcceleratorLabel('Shift+Super+F9'), 'Shift + Win + F9')
  assert.equal(formatAcceleratorLabel(''), '')
})

test('acceleratorFromKeyEvent exige modificador e tecla válida', () => {
  assert.equal(acceleratorFromKeyEvent({ key: 'k', ctrlKey: true, altKey: true }), 'Control+Alt+K')
  assert.equal(
    acceleratorFromKeyEvent({ key: 'F9', metaKey: true, shiftKey: true }),
    'Shift+Super+F9'
  )
  assert.equal(acceleratorFromKeyEvent({ key: 'k' }), null)
  assert.equal(acceleratorFromKeyEvent({ key: 'Control', ctrlKey: true }), null)
})

test('parseShortcutInput separa desativar de entrada inválida', () => {
  assert.deepEqual(parseShortcutInput(null), { ok: true, value: null })
  assert.deepEqual(parseShortcutInput(''), { ok: true, value: null })
  assert.deepEqual(parseShortcutInput('   '), { ok: true, value: null })
  assert.deepEqual(parseShortcutInput('ctrl+alt+k'), {
    ok: true,
    value: 'Control+Alt+K'
  })
  const invalid = parseShortcutInput('lixo')
  assert.equal(invalid.ok, false)
  assert.match(invalid.error, /Atalho inválido/)
  assert.equal(parseShortcutInput(42).ok, false)
})

test('findShortcutConflict compara forma canônica e ignora a própria ação', () => {
  const status = {
    hud: { accelerator: 'Control+Alt+H', registered: true },
    bigPicture: { accelerator: 'Control+Alt+B', registered: true }
  }
  assert.equal(findShortcutConflict('ctrl+alt+b', status, 'hud'), 'bigPicture')
  assert.equal(findShortcutConflict('ctrl+alt+h', status, 'bigPicture'), 'hud')
  assert.equal(findShortcutConflict('Control+Alt+H', status, 'hud'), null)
  assert.equal(findShortcutConflict('Shift+Super+F9', status, 'bigPicture'), null)
  assert.equal(findShortcutConflict('lixo', status, 'hud'), null)
  assert.equal(conflictMessage('bigPicture'), 'Este atalho já está em uso por Big Picture.')
  assert.equal(conflictMessage('hud'), 'Este atalho já está em uso por HUD.')
  assert.equal(conflictMessage('desconhecida'), 'Este atalho já está em uso por desconhecida.')
})

test('shortcutStatusBadge cobre desativado, erro, registrado e inativo', () => {
  assert.deepEqual(shortcutStatusBadge(null), { label: 'Desativado', tone: 'neutral' })
  assert.deepEqual(shortcutStatusBadge({ accelerator: null, registered: false }), {
    label: 'Desativado',
    tone: 'neutral'
  })
  assert.deepEqual(
    shortcutStatusBadge({
      accelerator: 'Control+Alt+B',
      registered: false,
      error: 'em uso'
    }),
    { label: 'Falha no registro', tone: 'warning' }
  )
  assert.deepEqual(shortcutStatusBadge({ accelerator: 'Control+Alt+B', registered: true }), {
    label: 'Registrado',
    tone: 'success'
  })
  assert.deepEqual(shortcutStatusBadge({ accelerator: 'Control+Alt+B', registered: false }), {
    label: 'Inativo',
    tone: 'warning'
  })
})

test('validateGeneralPreferences espelha allowlists e booleanos estritos', () => {
  const ok = validateGeneralPreferences({
    theme: 'dark',
    language: 'pt-BR',
    notifyOnCrash: true,
    startWithWindows: false,
    // Chave legada do Kloud Games não é exposta nem validada.
    launchKloudOnStart: true
  })
  assert.equal(ok.ok, true)
  assert.deepEqual(ok.values, {
    theme: 'dark',
    language: 'pt-BR',
    notifyOnCrash: true,
    startWithWindows: false
  })

  const bad = validateGeneralPreferences({
    theme: 'claro',
    language: 'en-US',
    notifyOnCrash: 'sim',
    startWithWindows: 1
  })
  assert.equal(bad.ok, false)
  assert.ok(bad.errors.theme)
  assert.ok(bad.errors.language)
  assert.ok(bad.errors.notifyOnCrash)
  assert.ok(bad.errors.startWithWindows)
  assert.equal(bad.errors.launchKloudOnStart, undefined)
  assert.equal(bad.errors.focus, undefined)
})

test('validateUsageLogForm aceita só retenção 7, 30 ou 90', () => {
  for (const days of [7, 30, 90]) {
    const valid = validateUsageLogForm({ enabled: true, retentionDays: days })
    assert.equal(valid.ok, true)
    assert.deepEqual(valid.values, { enabled: true, retentionDays: days })
  }
  assert.deepEqual(validateUsageLogForm({ enabled: false, retentionDays: 30 }).values, {
    enabled: false,
    retentionDays: 30
  })
  const invalidRetention = validateUsageLogForm({ enabled: true, retentionDays: 14 })
  assert.equal(invalidRetention.ok, false)
  assert.match(invalidRetention.errors.retentionDays, /7, 30 ou 90/)
  assert.equal(validateUsageLogForm({ enabled: 'sim', retentionDays: 30 }).ok, false)
})

test('confirmação da zona de perigo é Kolnd Hub case-insensitive', () => {
  assert.equal(matchesUninstallPhrase('Kolnd Hub'), true)
  assert.equal(matchesUninstallPhrase('kolnd hub'), true)
  assert.equal(matchesUninstallPhrase('KOLND HUB'), true)
  assert.equal(matchesUninstallPhrase('  KoLnD hUb  '), true)
  assert.equal(matchesUninstallPhrase('Kolnd'), false)
  assert.equal(matchesUninstallPhrase('Outro App'), false)
  assert.equal(matchesUninstallPhrase(null), false)

  assert.equal(isUninstallActionEnabled({ phrase: 'Kolnd Hub' }), true)
  assert.equal(isUninstallActionEnabled({ phrase: 'Kolnd Hub', locked: true }), false)
  assert.equal(isUninstallActionEnabled({ phrase: 'Kolnd Hub', busy: true }), false)
  assert.equal(isUninstallActionEnabled({ phrase: 'errado' }), false)
})

test('formatUsageDuration e formatUsageTimestamp', () => {
  assert.equal(formatUsageDuration(0), '0 s')
  assert.equal(formatUsageDuration(-5), '0 s')
  assert.equal(formatUsageDuration(45), '45 s')
  assert.equal(formatUsageDuration(60), '1 min')
  assert.equal(formatUsageDuration(3599), '59 min')
  assert.equal(formatUsageDuration(3600), '1 h')
  assert.equal(formatUsageDuration(5400), '1 h 30 min')
  assert.equal(formatUsageTimestamp('2026-11-25T12:34:56.789Z'), '2026-11-25 12:34:56')
  assert.equal(formatUsageTimestamp('qualquer'), 'qualquer')
})

test('describeUsageEvent descreve cada tipo sem dado sensível', () => {
  assert.equal(
    describeUsageEvent({ type: 'page-view', page: 'settings' }),
    'Página aberta: Configurações'
  )
  assert.equal(
    describeUsageEvent({ type: 'session-start', version: '1.5.0' }),
    'Sessão iniciada (v1.5.0)'
  )
  assert.equal(
    describeUsageEvent({ type: 'session-end', durationSeconds: 125 }),
    'Sessão encerrada (2 min)'
  )
  assert.equal(
    describeUsageEvent({ type: 'app-launch', appId: 'a1', name: 'App Um' }),
    'App aberto: App Um'
  )
  assert.equal(describeUsageEvent({ type: 'app-stop', appId: 'a1' }), 'App fechado: a1')
  assert.equal(
    describeUsageEvent({ type: 'game-launch', gameId: 'g1', name: 'Jogo' }),
    'Jogo iniciado: Jogo'
  )
  assert.equal(
    describeUsageEvent({ type: 'action', action: 'config-export' }),
    'Ação: Exportar configuração'
  )
  assert.equal(describeUsageEvent(null), 'Evento inválido')
})

test('isDateKey e buildUsageFilters validam período, tipo e página', () => {
  assert.equal(isDateKey('2026-11-25'), true)
  assert.equal(isDateKey('2026-02-30'), false)
  assert.equal(isDateKey('25-11-2026'), false)
  assert.equal(isDateKey(''), false)

  const ok = buildUsageFilters({
    from: '2026-11-01',
    to: '2026-11-25',
    type: 'page-view',
    page: 'settings'
  })
  assert.equal(ok.ok, true)
  assert.deepEqual(ok.payload, {
    from: '2026-11-01',
    to: '2026-11-25',
    type: 'page-view',
    page: 'settings'
  })

  const empty = buildUsageFilters({ from: '', to: '', type: '', page: '' })
  assert.equal(empty.ok, true)
  assert.deepEqual(empty.payload, {})

  const reversed = buildUsageFilters({ from: '2026-11-25', to: '2026-11-01' })
  assert.equal(reversed.ok, false)
  assert.ok(reversed.errors.to)

  const invalid = buildUsageFilters({
    from: '25-11-2026',
    to: 'x',
    type: 'wipe',
    page: 'admin'
  })
  assert.equal(invalid.ok, false)
  assert.ok(invalid.errors.from)
  assert.ok(invalid.errors.to)
  assert.ok(invalid.errors.type)
  assert.ok(invalid.errors.page)
})

test('unwrapIpcResponse devolve data ou lança mensagem do backend', () => {
  assert.equal(unwrapIpcResponse({ success: true, data: 7 }), 7)
  assert.throws(
    () =>
      unwrapIpcResponse({
        success: false,
        error: { code: 'invalid_argument', message: 'valor inválido' }
      }),
    /valor inválido/
  )
  assert.throws(() => unwrapIpcResponse({ success: false }), /Não foi possível concluir/)
  assert.throws(() => unwrapIpcResponse(null), /Resposta inválida/)
})

test('createTauriInvoke encontra os dois formatos do Tauri 2', async () => {
  const calls = []
  const invokeA = createTauriInvoke({
    __TAURI__: {
      core: {
        invoke: async (command, args) => {
          calls.push([command, args])
          return { success: true, data: 'ok' }
        }
      }
    }
  })
  assert.deepEqual(await invokeA('shortcuts_get'), { success: true, data: 'ok' })
  assert.deepEqual(calls, [['shortcuts_get', undefined]])

  const invokeB = createTauriInvoke({
    __TAURI_INTERNALS__: { invoke: async () => 'interno' }
  })
  assert.equal(await invokeB('config_general_get'), 'interno')
  assert.equal(createTauriInvoke({}), null)
})
