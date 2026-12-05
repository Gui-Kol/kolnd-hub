import os from 'node:os'
import { ipcMain } from 'electron'
import { getPcName, listRunningProcesses } from '../startupManager'
import type { IpcContext } from './lifecycle'

/**
 * Núcleos lógicos do PC. A compatibilidade usa o valor real para não depender
 * do histórico do benchmark; qualquer falha vira `null` (desconhecido), nunca
 * um número inventado.
 */
export function readCpuCores(): number | null {
  try {
    const count = os.cpus().length
    return Number.isInteger(count) && count > 0 ? count : null
  } catch {
    return null
  }
}

export function registerSystemIpc(_ctx: IpcContext): void {
  // ── Sistema ─────────────────────────────────────
  ipcMain.handle('system:pc-name', () => {
    return getPcName()
  })

  ipcMain.handle('system:cpu-cores', () => {
    return readCpuCores()
  })

  ipcMain.handle('system:running-processes', () => {
    // Assíncrono: a consulta roda no helper PowerShell persistente do main e
    // nunca bloqueia o event loop (o polling antigo travava o app por ~5 s).
    return listRunningProcesses()
  })
}
