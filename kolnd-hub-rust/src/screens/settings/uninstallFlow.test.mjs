// Testes de lógica pura do fluxo de desinstalação (Task 16).

import test from 'node:test'
import assert from 'node:assert/strict'
import {
  HUB_STEP_LABELS,
  HUB_STEP_ORDER,
  HUB_UNINSTALL_PHRASE,
  KLOUD_STEP_LABELS,
  KLOUD_STEP_ORDER,
  KLOUD_UNINSTALL_PHRASE,
  buildBackupPayload,
  buildHubUninstallArgs,
  canUninstallHub,
  canUninstallKloud,
  describeKloudDetection,
  describeKloudPartialKind,
  getHubGateMessage,
  getKloudPartialKind,
  kloudReportChecks,
  matchesConfirmationPhrase,
  normalizeHubOutcome,
  normalizeKloudReport,
  normalizeProgressEvent
} from './uninstallFlow.mjs'

test('constantes de confirmação e passos seguem o contrato do backend', () => {
  assert.equal(KLOUD_UNINSTALL_PHRASE, 'KLOUD_GAMES')
  assert.equal(HUB_UNINSTALL_PHRASE, 'Kolnd Hub')
  assert.deepEqual(KLOUD_STEP_ORDER, ['check', 'kill', 'msiexec', 'verify', 'cleanup', 'done'])
  assert.deepEqual(HUB_STEP_ORDER, ['kloud', 'backup', 'spawn', 'wipe', 'done'])
  assert.equal(KLOUD_STEP_LABELS.msiexec, 'Desinstalando o Kloud Games…')
  assert.equal(HUB_STEP_LABELS.spawn, 'Iniciando o desinstalador do Kolnd Hub…')
})

test('matchesConfirmationPhrase ignora caixa e espaços nas pontas', () => {
  assert.equal(matchesConfirmationPhrase('KLOUD_GAMES', 'KLOUD_GAMES'), true)
  assert.equal(matchesConfirmationPhrase('  kloud_games  ', 'KLOUD_GAMES'), true)
  assert.equal(matchesConfirmationPhrase('kolnd hub', 'Kolnd Hub'), true)
  assert.equal(matchesConfirmationPhrase('KOLND HUB', 'Kolnd Hub'), true)
  assert.equal(matchesConfirmationPhrase('Kolnd', 'Kolnd Hub'), false)
  assert.equal(matchesConfirmationPhrase('', 'Kolnd Hub'), false)
  assert.equal(matchesConfirmationPhrase(null, 'Kolnd Hub'), false)
  assert.equal(matchesConfirmationPhrase('Kolnd Hub', null), false)
})

test('getKloudPartialKind classifica órfãos e ignora não-parciais', () => {
  assert.equal(
    getKloudPartialKind({ status: 'partial', exePath: 'C:\\x\\KLOUD_GAMES.exe' }),
    'exe-orphan'
  )
  assert.equal(
    getKloudPartialKind({ status: 'partial', exePath: null, entry: { productCode: '{x}' } }),
    'registry-orphan'
  )
  assert.equal(
    getKloudPartialKind({ status: 'partial', exePath: null, entry: null, service: 'stopped' }),
    'service-orphan'
  )
  assert.equal(getKloudPartialKind({ status: 'installed' }), null)
  assert.equal(getKloudPartialKind({ status: 'missing' }), null)
  assert.equal(getKloudPartialKind(null), null)
})

test('describeKloudDetection cobre instalado, parcial, ausente e inválido', () => {
  const installed = describeKloudDetection({
    status: 'installed',
    service: 'running',
    entry: { installLocation: 'C:\\Apps\\KLOUD_GAMES', displayVersion: '2.1' }
  })
  assert.match(installed, /Instalado em C:\\Apps\\KLOUD_GAMES/)
  assert.match(installed, /versão 2\.1/)
  assert.match(installed, /serviço KLOUD_GAMESsvc: rodando/)

  const defaults = describeKloudDetection({ status: 'installed', service: 'stopped' })
  assert.match(defaults, /C:\\Program Files\\KLOUD_GAMES/)
  assert.match(defaults, /versão —/)
  assert.match(defaults, /parado/)

  assert.equal(
    describeKloudDetection({ status: 'partial', exePath: 'x', service: 'missing' }),
    describeKloudPartialKind('exe-orphan')
  )
  assert.equal(describeKloudDetection({ status: 'missing' }), 'Não instalado.')
  assert.equal(describeKloudDetection(null), 'Status indisponível.')
  assert.equal(describeKloudDetection({ status: 'estranho' }), 'Status indisponível.')
  assert.match(describeKloudPartialKind('registry-orphan'), /registro/)
  assert.match(describeKloudPartialKind('service-orphan'), /serviço/)
  assert.match(describeKloudPartialKind(null), /parcial/i)
})

test('habilitação dos botões e mensagem de bloqueio do Hub', () => {
  assert.equal(canUninstallKloud({ status: 'installed' }), true)
  assert.equal(canUninstallKloud({ status: 'partial' }), true)
  assert.equal(canUninstallKloud({ status: 'missing' }), false)
  assert.equal(canUninstallKloud(null), false)

  assert.equal(canUninstallHub({ isPackaged: true, available: true }), true)
  assert.equal(canUninstallHub({ isPackaged: true, available: false }), false)
  assert.equal(canUninstallHub({ isPackaged: false, available: true }), false)
  assert.equal(canUninstallHub(null), false)

  assert.equal(getHubGateMessage({ isPackaged: true, available: true }), '')
  assert.match(getHubGateMessage({ isPackaged: false, available: true }), /apenas no app instalado/)
  assert.match(getHubGateMessage({ isPackaged: true, available: false }), /não encontrado/)
  assert.match(getHubGateMessage(null), /indisponível/)
  assert.match(getHubGateMessage(null, true), /Carregando/)
})

test('buildHubUninstallArgs normaliza e não envia campos extras', () => {
  assert.deepEqual(buildHubUninstallArgs(), {
    confirmation: '',
    wipeUserData: false,
    skipKloud: false,
    backupPath: null
  })
  assert.deepEqual(
    buildHubUninstallArgs({
      confirmation: '  Kolnd Hub  ',
      wipeUserData: true,
      skipKloud: true,
      backupPath: '  C:\\Backups  ',
      extra: 'ignorado'
    }),
    {
      confirmation: 'Kolnd Hub',
      wipeUserData: true,
      skipKloud: true,
      backupPath: 'C:\\Backups'
    }
  )
  assert.deepEqual(
    buildHubUninstallArgs({ wipeUserData: 1, skipKloud: 'sim', backupPath: '   ' }),
    {
      confirmation: '',
      wipeUserData: false,
      skipKloud: false,
      backupPath: null
    }
  )
})

test('buildBackupPayload devolve null ou targetDir aparado', () => {
  assert.equal(buildBackupPayload(''), null)
  assert.equal(buildBackupPayload('   '), null)
  assert.equal(buildBackupPayload(null), null)
  assert.deepEqual(buildBackupPayload('  C:\\Backups\\Hub  '), { targetDir: 'C:\\Backups\\Hub' })
})

test('normalizeProgressEvent aplica defaults e limita 0–100', () => {
  assert.deepEqual(normalizeProgressEvent({ stepId: 'kloud', status: 'done', progress: 150 }), {
    stepId: 'kloud',
    status: 'done',
    progress: 100,
    message: null
  })
  assert.deepEqual(normalizeProgressEvent({ progress: -20 }), {
    stepId: '',
    status: 'running',
    progress: 0,
    message: null
  })
  assert.deepEqual(normalizeProgressEvent(null), {
    stepId: '',
    status: 'running',
    progress: 0,
    message: null
  })
  assert.equal(normalizeProgressEvent({ message: 'Apagando…', progress: '42' }).progress, 42)
})

test('normalizeHubOutcome valida campos e filtra wipeErrors', () => {
  assert.deepEqual(normalizeHubOutcome(null), {
    success: false,
    spawned: false,
    paused: false,
    error: null,
    kloudError: null,
    stage: null,
    wipeErrors: [],
    logPath: null
  })
  assert.deepEqual(
    normalizeHubOutcome({
      success: true,
      spawned: true,
      paused: 'não',
      error: 42,
      stage: 'spawn',
      wipeErrors: ['config.json: negado', 7, null],
      logPath: 'C:\\logs\\uninstall.log'
    }),
    {
      success: true,
      spawned: true,
      paused: false,
      error: null,
      kloudError: null,
      stage: 'spawn',
      wipeErrors: ['config.json: negado'],
      logPath: 'C:\\logs\\uninstall.log'
    }
  )
  const paused = normalizeHubOutcome({ paused: true, kloudError: 'UAC recusado' })
  assert.equal(paused.paused, true)
  assert.equal(paused.kloudError, 'UAC recusado')
})

test('normalizeKloudReport extrai laudo e filtra listas', () => {
  const report = normalizeKloudReport({
    success: true,
    needsReboot: true,
    remaining: ['aviso 1', 3],
    report: {
      exeGone: true,
      serviceGone: true,
      registryGone: true,
      shortcutsGone: false,
      tempCleaned: true,
      configGone: true,
      remaining: ['atalho restou'],
      logPath: 'C:\\logs\\kloud.log'
    }
  })
  assert.equal(report.success, true)
  assert.equal(report.needsReboot, true)
  assert.deepEqual(report.remaining, ['aviso 1'])
  assert.equal(report.report.exeGone, true)
  assert.equal(report.report.shortcutsGone, false)
  assert.deepEqual(report.report.remaining, ['atalho restou'])
  assert.equal(report.report.logPath, 'C:\\logs\\kloud.log')
  assert.equal(report.error, null)
  assert.equal(report.msiexecKind, null)

  const empty = normalizeKloudReport(null)
  assert.equal(empty.success, false)
  assert.equal(empty.report, null)
  assert.deepEqual(empty.remaining, [])
})

test('kloudReportChecks lista as seis verificações do laudo', () => {
  const checks = kloudReportChecks({
    exeGone: true,
    serviceGone: true,
    registryGone: false,
    shortcutsGone: true,
    tempCleaned: false,
    configGone: true
  })
  assert.equal(checks.length, 6)
  assert.equal(checks[0].label, 'Executável KLOUD_GAMES.exe')
  assert.equal(checks[0].ok, true)
  assert.equal(checks[2].ok, false)
  assert.equal(checks[4].ok, false)
  assert.match(checks[5].label, /config\\/)
  const empty = kloudReportChecks(null)
  assert.equal(
    empty.every((check) => check.ok === false),
    true
  )
})
