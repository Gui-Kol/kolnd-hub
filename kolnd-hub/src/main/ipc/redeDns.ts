import { ipcMain } from 'electron'
import {
  aplicarRedeDns,
  desfazerRedeDns,
  getRedeDnsStatus,
  isRedeDnsSupported,
  testarRedeDns
} from '../redeDns'
import {
  normalizeRedeDnsApplyParams,
  type RedeDnsAcaoResultado,
  type RedeDnsStatus,
  type RedeDnsTeste
} from '../../shared/redeDns'

/**
 * Canais IPC da aba "Rede e DNS" (Meu PC).
 *
 * `test`, `undo` e `status` não aceitam argumentos; `apply` aceita SOMENTE
 * `{ adapterIndex: number, servers: string[] }` (validado no shared) antes de
 * qualquer spawn/UAC. Qualquer coisa fora disso é recusada aqui.
 */
function testeInvalido(message: string): RedeDnsTeste {
  return {
    supported: isRedeDnsSupported(),
    at: null,
    adapters: [],
    principal: null,
    conexao: null,
    ranking: [],
    melhor: null,
    error: message
  }
}

function statusInvalido(message: string): RedeDnsStatus {
  return {
    supported: isRedeDnsSupported(),
    at: null,
    adapters: [],
    backup: null,
    error: message
  }
}

function acaoInvalida(message: string): RedeDnsAcaoResultado {
  return { success: false, error: message }
}

export function registerRedeDnsIpc(): void {
  ipcMain.handle('rede-dns:test', (_event, ...args: unknown[]): Promise<RedeDnsTeste> => {
    if (args.length > 0) {
      return Promise.resolve(testeInvalido('Parâmetro inválido: argumentos demais.'))
    }
    return testarRedeDns()
  })

  ipcMain.handle('rede-dns:apply', (_event, ...args: unknown[]): Promise<RedeDnsAcaoResultado> => {
    if (args.length !== 1) {
      return Promise.resolve(acaoInvalida('Parâmetro inválido: informe o adaptador e os IPs.'))
    }
    const params = normalizeRedeDnsApplyParams(args[0])
    if (!params) {
      return Promise.resolve(
        acaoInvalida('Parâmetro inválido: use { adapterIndex: número inteiro, servers: IPs IPv4 }.')
      )
    }
    return aplicarRedeDns(params)
  })

  ipcMain.handle('rede-dns:undo', (_event, ...args: unknown[]): Promise<RedeDnsAcaoResultado> => {
    if (args.length > 0) {
      return Promise.resolve(acaoInvalida('Parâmetro inválido: argumentos demais.'))
    }
    return desfazerRedeDns()
  })

  ipcMain.handle('rede-dns:status', (_event, ...args: unknown[]): Promise<RedeDnsStatus> => {
    if (args.length > 0) {
      return Promise.resolve(statusInvalido('Parâmetro inválido: argumentos demais.'))
    }
    return getRedeDnsStatus()
  })
}
