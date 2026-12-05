import { ipcMain } from 'electron'
import {
  cancelSaudeWindows,
  getSaudeWindowsStatus,
  setSaudeWindowsProgressEmitter,
  startSaudeWindows
} from '../saude-windows'
import type { SaudeWindowsCancelResult, SaudeWindowsStartResult } from '../../shared/saude-windows'
import type { IpcContext } from './lifecycle'

/**
 * Canais IPC da aba "Saúde do Windows".
 *
 * O progresso sai por `saude-windows:progress` (push do main). Os três canais
 * de comando não aceitam argumentos: qualquer payload extra é recusado antes
 * de tocar no fluxo administrativo.
 */
export function registerSaudeWindowsIpc(ctx: IpcContext): void {
  setSaudeWindowsProgressEmitter((progress) => {
    const win = ctx.getMainWindow()
    if (win && !win.isDestroyed()) win.webContents.send('saude-windows:progress', progress)
  })

  ipcMain.handle('saude-windows:status', (_event, ...rest: unknown[]) => {
    if (rest.length > 0) {
      return { ...getSaudeWindowsStatus(), error: 'Parâmetro inválido: argumentos demais.' }
    }
    return getSaudeWindowsStatus()
  })

  ipcMain.handle('saude-windows:start', (_event, ...rest: unknown[]): SaudeWindowsStartResult => {
    if (rest.length > 0) {
      return { supported: true, ok: false, error: 'Parâmetro inválido: argumentos demais.' }
    }
    return startSaudeWindows()
  })

  ipcMain.handle(
    'saude-windows:cancel',
    (_event, ...rest: unknown[]): Promise<SaudeWindowsCancelResult> => {
      if (rest.length > 0) {
        return Promise.resolve({ ok: false, error: 'Parâmetro inválido: argumentos demais.' })
      }
      return cancelSaudeWindows()
    }
  )
}
