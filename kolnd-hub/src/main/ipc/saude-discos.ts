import { ipcMain } from 'electron'
import { getSaudeDiscos, isSaudeDiscosSupported, refreshSaudeDiscos } from '../saude-discos'
import { normalizeSaudeDiscosGetParams, type SaudeDiscosSnapshot } from '../../shared/saude-discos'
import { registrarSnapshotAdmin } from '../saudeHistory'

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
  ipcMain.handle(
    'saude-discos:get',
    async (_event, ...args: unknown[]): Promise<SaudeDiscosSnapshot> => {
      if (args.length > 1) {
        return invalidSnapshot('Parâmetro inválido: argumentos demais.')
      }
      const params = normalizeSaudeDiscosGetParams(args.length === 0 ? undefined : args[0])
      if (params === null) {
        return invalidSnapshot('Parâmetro inválido: use apenas { elevated: boolean }.')
      }
      const snapshot = await getSaudeDiscos(params)
      // Captura explícita (clique em "Detalhes com administrador"): grava UMA
      // amostra com os dados recém-autorizados. Leitura básica/UAC cancelado não
      // grava; este caminho nunca abre um UAC por si só.
      if (params.elevated === true && snapshot.source === 'admin') {
        try {
          registrarSnapshotAdmin(snapshot)
        } catch {
          // Histórico é best-effort: falha não pode quebrar a leitura da UI.
        }
      }
      return snapshot
    }
  )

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
