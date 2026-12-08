import { ipcMain } from 'electron'
import { cancelSpeedTest, setSpeedTestProgressEmitter, startSpeedTest } from '../speedTest'
import type { SpeedTestCancelResult, SpeedTestResult } from '../../shared/speedTest'
import type { IpcContext } from './lifecycle'

/**
 * Canais IPC do teste de velocidade (Meu PC → Saúde → Rede e DNS).
 *
 * `speedtest:start` não aceita argumentos e só começa por ação explícita do
 * renderer; o progresso sai pelo evento `speedtest:progress`. `cancel` também
 * não aceita payload. Qualquer argumento extra é recusado antes de tocar em
 * qualquer requisição de rede.
 */
function resultadoInvalido(message: string): SpeedTestResult {
  return {
    ok: false,
    at: null,
    downloadMbps: null,
    uploadMbps: null,
    downloadBytes: 0,
    uploadBytes: 0,
    downloadMs: null,
    uploadMs: null,
    latencyMs: null,
    jitterMs: null,
    error: message
  }
}

export function registerSpeedTestIpc(ctx: IpcContext): void {
  setSpeedTestProgressEmitter((progress) => {
    const win = ctx.getMainWindow()
    if (win && !win.isDestroyed()) win.webContents.send('speedtest:progress', progress)
  })

  ipcMain.handle('speedtest:start', (_event, ...args: unknown[]): Promise<SpeedTestResult> => {
    if (args.length > 0) {
      return Promise.resolve(resultadoInvalido('Parâmetro inválido: argumentos demais.'))
    }
    return startSpeedTest()
  })

  ipcMain.handle(
    'speedtest:cancel',
    (_event, ...args: unknown[]): Promise<SpeedTestCancelResult> => {
      if (args.length > 0) {
        return Promise.resolve({ ok: false, error: 'Parâmetro inválido: argumentos demais.' })
      }
      return Promise.resolve(cancelSpeedTest())
    }
  )
}
