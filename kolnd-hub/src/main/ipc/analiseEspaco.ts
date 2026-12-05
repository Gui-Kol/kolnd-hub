// Canais IPC da "Análise de espaço" (Meu PC → Saúde → Discos).
//
// Contrato:
//   analise-espaco:start     → { path, confirmarVolumeEspecial? }
//   analise-espaco:cancel    → sem argumentos (cancela o único job ativo)
//   analise-espaco:open-path → { path } estrito, só sob a raiz da última análise
//   analise-espaco:progress  → evento enviado ao renderer que iniciou o start
//
// O `open-path` existe porque `shell:openPath` aceita qualquer string. Aqui a
// raiz fica guardada em memória (nunca em disco) e o caminho é revalidado com
// prefixo normalizado + `lstat`: pasta → `shell.openPath`; arquivo →
// `shell.showItemInFolder` (revela, nunca executa). Symlink/inexistente/fora da
// raiz é recusado sem revelar detalhes. Nenhum caminho vai para o log.

import { ipcMain, shell } from 'electron'
import { lstat } from 'fs/promises'
import {
  isCaminhoDentroDaRaiz,
  normalizeAnaliseEspacoParams,
  type AnaliseEspacoCancelResult,
  type AnaliseEspacoOpenPathResult,
  type AnaliseEspacoProgress,
  type AnaliseEspacoStartResult
} from '../../shared/analiseEspaco'
import { createAnaliseEspaco, type AnaliseEspaco, type AnaliseEspacoStat } from '../analiseEspaco'
import { logger } from '../logger'

export interface AnaliseEspacoIpcDeps {
  /** Injetável nos testes; produção usa o scanner real (um por registro). */
  criarAnalise?: () => AnaliseEspaco
  lstat?: (caminho: string) => Promise<AnaliseEspacoStat>
  openPath?: (caminho: string) => Promise<string>
  revealItem?: (caminho: string) => void
}

function codigoErro(err: unknown): string {
  if (err && typeof err === 'object' && 'code' in err) {
    const codigo = (err as { code?: unknown }).code
    if (typeof codigo === 'string' && codigo) return codigo
  }
  return 'desconhecido'
}

function recusaOpenPath(mensagem: string): AnaliseEspacoOpenPathResult {
  return { ok: false, error: mensagem }
}

/**
 * Registra os canais da análise. Sem `ctx`: o progresso vai para o `sender` que
 * pediu a análise, como em `programas:progress`.
 */
export function registerAnaliseEspacoIpc(deps: AnaliseEspacoIpcDeps = {}): void {
  const analise = deps.criarAnalise?.() ?? createAnaliseEspaco()
  const stat = deps.lstat ?? lstat
  const openPath = deps.openPath ?? ((caminho: string) => shell.openPath(caminho))
  const revealItem = deps.revealItem ?? ((caminho: string) => shell.showItemInFolder(caminho))

  // A raiz só vive na memória desta sessão; fechar o app esquece tudo.
  let ultimaRaizAnalisada: string | null = null

  ipcMain.handle(
    'analise-espaco:start',
    async (event, payload?: unknown, ...rest: unknown[]): Promise<AnaliseEspacoStartResult> => {
      if (rest.length > 0) {
        return { ok: false, error: 'Parâmetro inválido: argumentos demais.' }
      }
      const params = normalizeAnaliseEspacoParams(payload)
      if (!params) {
        return {
          ok: false,
          error:
            'Parâmetro inválido: use { path, confirmarVolumeEspecial? } com um caminho absoluto.'
        }
      }
      if (analise.estaAtivo()) {
        return {
          ok: false,
          error: 'Já existe uma análise em andamento. Aguarde ou cancele a atual e tente de novo.'
        }
      }

      const emit = (progress: AnaliseEspacoProgress): void => {
        if (event.sender.isDestroyed()) return
        try {
          event.sender.send('analise-espaco:progress', progress)
        } catch {
          // Janela destruída entre isDestroyed() e send — progresso é informativo.
        }
      }

      const resultado = await analise.executar(params, emit)
      if (resultado.error) return { ok: false, error: resultado.error }
      if (resultado.requerConfirmacao) return { ok: true, requerConfirmacao: true }

      ultimaRaizAnalisada = resultado.raiz
      return { ok: true, resultado }
    }
  )

  ipcMain.handle(
    'analise-espaco:cancel',
    (_event, ...args: unknown[]): AnaliseEspacoCancelResult => {
      if (args.length > 0) return { ok: false, cancelado: false }
      return analise.cancelar()
    }
  )

  ipcMain.handle(
    'analise-espaco:open-path',
    async (_event, payload?: unknown, ...rest: unknown[]): Promise<AnaliseEspacoOpenPathResult> => {
      if (rest.length > 0) {
        return recusaOpenPath('Parâmetro inválido: argumentos demais.')
      }
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
        return recusaOpenPath('Parâmetro inválido: use { path }.')
      }
      const chaves = Object.keys(payload as Record<string, unknown>)
      if (chaves.length !== 1 || chaves[0] !== 'path') {
        return recusaOpenPath('Parâmetro inválido: use apenas { path }.')
      }
      const params = normalizeAnaliseEspacoParams(payload)
      if (!params) {
        return recusaOpenPath('Parâmetro inválido: caminho fora do formato aceito.')
      }

      if (!ultimaRaizAnalisada) {
        return recusaOpenPath('Nenhuma análise foi concluída nesta sessão.')
      }
      if (!isCaminhoDentroDaRaiz(params.path, ultimaRaizAnalisada)) {
        logger.warn('analise-espaco', 'open-path recusado: caminho fora da raiz analisada')
        return recusaOpenPath('Este caminho não pertence à análise atual.')
      }

      let info: AnaliseEspacoStat
      try {
        info = await stat(params.path)
      } catch (err) {
        logger.warn('analise-espaco', 'open-path recusado: item inacessível', {
          codigo: codigoErro(err)
        })
        return recusaOpenPath('O item não existe mais ou não pôde ser acessado.')
      }

      if (info.isSymbolicLink()) {
        logger.warn('analise-espaco', 'open-path recusado: link simbólico')
        return recusaOpenPath('Atalhos e links não são abertos por aqui.')
      }

      try {
        if (info.isDirectory()) {
          const erro = await openPath(params.path)
          if (erro) return recusaOpenPath('Não foi possível abrir a pasta no Explorer.')
        } else if (info.isFile()) {
          // Arquivo é apenas REVELADO — nunca executado.
          revealItem(params.path)
        } else {
          return recusaOpenPath('Este item não é uma pasta nem um arquivo.')
        }
      } catch (err) {
        logger.warn('analise-espaco', 'falha ao abrir item no Explorer', {
          codigo: codigoErro(err)
        })
        return recusaOpenPath('Não foi possível abrir o item no Explorer agora.')
      }

      return { ok: true }
    }
  )
}
