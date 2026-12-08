import { ipcMain } from 'electron'
import { checkPreJogo, openPreJogoSettings } from '../pre-jogo'
import {
  isPreJogoSettingsKey,
  normalizePreJogoCheckParams,
  type PreJogoSnapshot
} from '../../shared/pre-jogo'

/**
 * Canais IPC do checklist pré-jogo (Dashboard).
 *
 * `check` aceita no máximo um payload `{ force?: boolean, gameId?: string }`;
 * `open-settings` aceita exatamente uma chave fixa da whitelist. Qualquer coisa
 * fora disso é recusada ANTES de qualquer probe ou abertura de tela.
 */
function invalidSnapshot(message: string): PreJogoSnapshot {
  return {
    supported: process.platform === 'win32',
    at: null,
    items: [],
    error: message
  }
}

export function registerPreJogoIpc(): void {
  ipcMain.handle('pre-jogo:check', (_event, ...args: unknown[]): Promise<PreJogoSnapshot> => {
    if (args.length > 1) {
      return Promise.resolve(invalidSnapshot('Parâmetro inválido: argumentos demais.'))
    }
    const params = normalizePreJogoCheckParams(args.length === 0 ? undefined : args[0])
    if (params === null) {
      return Promise.resolve(
        invalidSnapshot('Parâmetro inválido: use apenas { force: boolean, gameId: string }.')
      )
    }
    return checkPreJogo(params)
  })

  ipcMain.handle(
    'pre-jogo:open-settings',
    async (_event, ...args: unknown[]): Promise<{ ok: boolean }> => {
      if (args.length !== 1) return { ok: false }
      const key = args[0]
      if (!isPreJogoSettingsKey(key)) return { ok: false }
      return { ok: await openPreJogoSettings(key) }
    }
  )
}
