import { ipcMain } from 'electron'
import type { IpcContext } from './ipc/lifecycle'
import { logger } from './logger'
import { getFocusModeConfig, setFocusAutoExit, setFocusModeActive } from './store'
import { DEFAULT_FOCUS_MODE, type FocusModeConfig } from '../shared/shortcuts'

/**
 * Modo foco no main: fonte única do estado (ativo + auto-saída).
 *
 * O renderer só reflete o que o main publica por `focus:changed`; o gate de
 * notificação (`shouldSuppressHubNotification`) lê o mesmo estado antes do
 * único `new Notification` do app. Persistir falhou? O estado continua na
 * sessão e o erro só é logado — nunca derruba a janela por causa do store.
 */

let active = DEFAULT_FOCUS_MODE.ativo
let exitOnGameEnd = DEFAULT_FOCUS_MODE.sairNoFimDoJogo
let context: IpcContext | null = null

function assertNoArguments(args: unknown[]): void {
  if (args.length > 0) throw new Error('Requisição inválida.')
}

/** Estado atual (IPC `focus:get` e evento `focus:changed`). */
export function getFocusModeStatus(): FocusModeConfig {
  return { ativo: active, sairNoFimDoJogo: exitOnGameEnd }
}

/** Leitura para outros módulos do main (ex.: feature 9). */
export function isFocusModeActive(): boolean {
  return active
}

/** Gate único antes da notificação nativa do Hub. */
export function shouldSuppressHubNotification(): boolean {
  return active
}

function broadcast(): void {
  const window = context?.getMainWindow()
  if (!window || window.isDestroyed()) return
  try {
    window.webContents.send('focus:changed', getFocusModeStatus())
  } catch {
    // Janela fechando entre a checagem e o envio: nada a fazer.
  }
}

/** Valida um boolean estrito do IPC: qualquer outra coisa é requisição inválida. */
function readBoolean(value: unknown): boolean {
  if (typeof value !== 'boolean') throw new Error('Requisição inválida.')
  return value
}

/** Aplica e persiste o estado ativo; falha de store só loga. */
export function applyFocusModeActive(value: unknown): FocusModeConfig {
  active = readBoolean(value)
  const saved = setFocusModeActive(active)
  if (!saved.success) {
    logger.warn('focusMode', `falha ao salvar modo foco: ${saved.error ?? 'erro desconhecido'}`)
  }
  broadcast()
  return getFocusModeStatus()
}

/** Aplica e persiste a auto-saída no fim do jogo; falha de store só loga. */
export function applyFocusAutoExit(value: unknown): FocusModeConfig {
  exitOnGameEnd = readBoolean(value)
  const saved = setFocusAutoExit(exitOnGameEnd)
  if (!saved.success) {
    logger.warn('focusMode', `falha ao salvar auto-saída do foco: ${saved.error ?? 'erro'}`)
  }
  broadcast()
  return getFocusModeStatus()
}

/** Callback do atalho global: alterna e devolve o estado novo. */
export function toggleFocusMode(): FocusModeConfig {
  return applyFocusModeActive(!active)
}

/** Registra os canais e restaura o estado persistido. */
export function registerFocusModeIpc(ctx: IpcContext): void {
  context = ctx
  const config = getFocusModeConfig()
  active = config.ativo
  exitOnGameEnd = config.sairNoFimDoJogo

  ipcMain.handle('focus:get', (_event, ...args: unknown[]): FocusModeConfig => {
    assertNoArguments(args)
    return getFocusModeStatus()
  })

  ipcMain.handle(
    'focus:set-active',
    (_event, value: unknown, ...args: unknown[]): FocusModeConfig => {
      assertNoArguments(args)
      return applyFocusModeActive(value)
    }
  )

  ipcMain.handle(
    'focus:set-auto-exit',
    (_event, value: unknown, ...args: unknown[]): FocusModeConfig => {
      assertNoArguments(args)
      return applyFocusAutoExit(value)
    }
  )
}

/** Apenas para testes: zera o estado (default desligado) entre casos. */
export function resetFocusModeForTests(): void {
  context = null
  active = DEFAULT_FOCUS_MODE.ativo
  exitOnGameEnd = DEFAULT_FOCUS_MODE.sairNoFimDoJogo
}
