// Testes de lógica pura do fluxo de desinstalação (Task 16).

import test from 'node:test'
import assert from 'node:assert/strict'
import {
  HUB_STEP_LABELS,
  HUB_STEP_ORDER,
  HUB_UNINSTALL_PHRASE,
  buildBackupPayload,
  buildHubUninstallArgs,
  canUninstallHub,
  getHubGateMessage,
  matchesConfirmationPhrase,
  normalizeHubOutcome,
  normalizeProgressEvent
} from './uninstallFlow.mjs'

test('constantes de confirmação e passos seguem o contrato do backend', () => {
  assert.equal(HUB_UNINSTALL_PHRASE, 'Kolnd Hub')
  assert.deepEqual(HUB_STEP_ORDER, ['backup', 'spawn', 'wipe', 'done'])
  assert.equal(HUB_STEP_LABELS.spawn, 'Iniciando o desinstalador do Kolnd Hub…')
  assert.equal(HUB_STEP_LABELS.backup, 'Verificando o backup dos seus dados…')
})

test('matchesConfirmationPhrase ignora caixa e espaços nas pontas', () => {
  assert.equal(matchesConfirmationPhrase('kolnd hub', 'Kolnd Hub'), true)
  assert.equal(matchesConfirmationPhrase('KOLND HUB', 'Kolnd Hub'), true)
  assert.equal(matchesConfirmationPhrase('  KoLnD hUb  ', 'Kolnd Hub'), true)
  assert.equal(matchesConfirmationPhrase('Kolnd', 'Kolnd Hub'), false)
  assert.equal(matchesConfirmationPhrase('Outro App', 'Kolnd Hub'), false)
  assert.equal(matchesConfirmationPhrase('', 'Kolnd Hub'), false)
  assert.equal(matchesConfirmationPhrase(null, 'Kolnd Hub'), false)
  assert.equal(matchesConfirmationPhrase('Kolnd Hub', null), false)
})

test('habilitação do botão e mensagem de bloqueio do Hub', () => {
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
      backupPath: 'C:\\Backups'
    }
  )
  assert.deepEqual(buildHubUninstallArgs({ wipeUserData: 1, backupPath: '   ' }), {
    confirmation: '',
    wipeUserData: false,
    backupPath: null
  })
})

test('buildBackupPayload devolve null ou targetDir aparado', () => {
  assert.equal(buildBackupPayload(''), null)
  assert.equal(buildBackupPayload('   '), null)
  assert.equal(buildBackupPayload(null), null)
  assert.deepEqual(buildBackupPayload('  C:\\Backups\\Hub  '), { targetDir: 'C:\\Backups\\Hub' })
})

test('normalizeProgressEvent aplica defaults e limita 0–100', () => {
  assert.deepEqual(normalizeProgressEvent({ stepId: 'spawn', status: 'done', progress: 150 }), {
    stepId: 'spawn',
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
    error: null,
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
      kloudError: 'ignorado',
      stage: 'spawn',
      wipeErrors: ['config.json: negado', 7, null],
      logPath: 'C:\\logs\\uninstall.log'
    }),
    {
      success: true,
      spawned: true,
      error: null,
      stage: 'spawn',
      wipeErrors: ['config.json: negado'],
      logPath: 'C:\\logs\\uninstall.log'
    }
  )
  const failed = normalizeHubOutcome({ success: false, error: 'UAC recusado' })
  assert.equal(failed.success, false)
  assert.equal(failed.error, 'UAC recusado')
})
