import { ipcMain } from 'electron'
import type { GameSuspensionPrefs, GameSuspensionStatus } from '../../shared/gameSuspension'
import { setGameSuspensionPrefs } from '../store'
import { applyGameSuspensionPrefs, getGameSuspensionStatus } from '../gameSuspension'

/**
 * IPC da suspensão durante o jogo.
 *
 * O renderer não confia no main e o main não confia no renderer: `get` não
 * aceita argumentos e `set` exige exatamente um objeto com APENAS os dois
 * booleanos do contrato. Qualquer outro campo/tipo/aridade é requisito
 * inválido e não toca no store.
 */

function assertNoArguments(args: unknown[]): void {
  if (args.length > 0) throw new Error('Requisição inválida.')
}

function readPrefs(value: unknown): GameSuspensionPrefs {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Preferências da suspensão inválidas.')
  }
  const keys = Object.keys(value)
  if (
    keys.length !== 2 ||
    !keys.includes('enabled') ||
    !keys.includes('notifyOnEnter') ||
    typeof (value as Record<string, unknown>).enabled !== 'boolean' ||
    typeof (value as Record<string, unknown>).notifyOnEnter !== 'boolean'
  ) {
    throw new Error('Preferências da suspensão inválidas.')
  }
  const raw = value as Record<string, unknown>
  return { enabled: raw.enabled as boolean, notifyOnEnter: raw.notifyOnEnter as boolean }
}

export function registerGameSuspensionIpc(): void {
  ipcMain.handle('game-suspension:get', (_event, ...args: unknown[]): GameSuspensionStatus => {
    assertNoArguments(args)
    return getGameSuspensionStatus()
  })

  ipcMain.handle(
    'game-suspension:set',
    (
      _event,
      value: unknown,
      ...args: unknown[]
    ): { success: boolean; error?: string; status: GameSuspensionStatus } => {
      assertNoArguments(args)
      const prefs = readPrefs(value)
      const result = setGameSuspensionPrefs(prefs)
      if (result.success) applyGameSuspensionPrefs()
      return { ...result, status: getGameSuspensionStatus() }
    }
  )
}
