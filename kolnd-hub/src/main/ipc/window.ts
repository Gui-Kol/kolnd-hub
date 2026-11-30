import { ipcMain } from 'electron'
import { isAnyUninstallInProgress } from '../uninstaller'
import { logger } from '../logger'
import type { IpcContext } from './lifecycle'

export function registerWindowIpc(ctx: IpcContext): void {
  // ── IPC: Window controls ────────────────────────
  ipcMain.handle('window:minimize', () => ctx.getMainWindow()?.minimize())
  ipcMain.handle('window:maximize', () => {
    const mainWindow = ctx.getMainWindow()
    if (mainWindow?.isMaximized()) {
      mainWindow.unmaximize()
    } else {
      mainWindow?.maximize()
    }
  })

  ipcMain.handle('window:close', () => {
    // Durante uma desinstalação destrutiva, fechar pelo title bar é inerte
    // (nem oculta: o fluxo precisa da janela à vista).
    if (isAnyUninstallInProgress()) return
    const mainWindow = ctx.getMainWindow()
    if (!mainWindow) return
    // X da title bar customizada: vai para a bandeja, sem diálogo. Encerrar
    // de verdade é só pelo Sair explícito (Mais → Encerrar Hub ou bandeja).
    logger.info('window', 'janela ocultada para a bandeja (X)')
    mainWindow.hide()
  })
}
