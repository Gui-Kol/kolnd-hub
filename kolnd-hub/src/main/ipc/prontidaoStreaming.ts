import { ipcMain } from 'electron'
import { checkProntidao } from '../prontidaoStreaming'
import {
  comporSnapshot,
  normalizeProntidaoCheckParams,
  type ProntidaoSnapshot
} from '../../shared/prontidao-streaming'
import type { IpcContext } from './lifecycle'

function snapshotInvalido(message: string): ProntidaoSnapshot {
  return comporSnapshot({
    supported: process.platform === 'win32',
    at: null,
    itens: [],
    alvoTipo: null,
    encoder: null,
    error: message
  })
}

/**
 * Canal único da prontidão de streaming. O handler recebe `unknown`, valida o
 * parâmetro no shared (`gateway` ou IPv4 manual, sem chaves extras) e só então
 * dispara as sondagens. Parâmetro inválido e argumentos demais não executam
 * nada; nenhuma exceção atravessa o IPC.
 */
export function registerProntidaoStreamingIpc(_ctx: IpcContext): void {
  ipcMain.handle(
    'prontidao-streaming:check',
    async (_event, ...args: unknown[]): Promise<ProntidaoSnapshot> => {
      if (args.length > 1) {
        return snapshotInvalido('Parâmetro inválido: argumentos demais.')
      }

      const params = normalizeProntidaoCheckParams(args[0])
      if (!params) {
        return snapshotInvalido('Parâmetro inválido para a verificação de prontidão.')
      }

      try {
        return await checkProntidao(params)
      } catch {
        return snapshotInvalido('Não foi possível concluir a verificação de prontidão agora.')
      }
    }
  )
}
