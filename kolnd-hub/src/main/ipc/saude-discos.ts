import { ipcMain } from 'electron'
import { getSaudeDiscos, isSaudeDiscosSupported, refreshSaudeDiscos } from '../saude-discos'
import { normalizeSaudeDiscosGetParams, type SaudeDiscosSnapshot } from '../../shared/saude-discos'

/**
 * Canais IPC da aba "Saúde dos discos" (Meu PC).
 *
 * `get` aceita no máximo um payload `{ elevated?: boolean }`; `refresh` não
 * aceita argumentos. Qualquer coisa fora disso é recusada ANTES de qualquer
 * spawn de PowerShell.
 */
function invalidSnapshot(message: string): SaudeDiscosSnapshot {
  return {
    supported: isSaudeDiscosSupported(),
    at: null,
    source: 'basic',
    disks: [],
    error: message
  }
}

export function registerSaudeDiscosIpc(): void {
  ipcMain.handle('saude-discos:get', (_event, ...args: unknown[]): Promise<SaudeDiscosSnapshot> => {
    if (args.length > 1) {
      return Promise.resolve(invalidSnapshot('Parâmetro inválido: argumentos demais.'))
    }
    const params = normalizeSaudeDiscosGetParams(args.length === 0 ? undefined : args[0])
    if (params === null) {
      return Promise.resolve(
        invalidSnapshot('Parâmetro inválido: use apenas { elevated: boolean }.')
      )
    }
    return getSaudeDiscos(params)
  })

  ipcMain.handle(
    'saude-discos:refresh',
    (_event, ...args: unknown[]): Promise<SaudeDiscosSnapshot> => {
      if (args.length > 0) {
        return Promise.resolve(invalidSnapshot('Parâmetro inválido: argumentos demais.'))
      }
      return refreshSaudeDiscos()
    }
  )
}
