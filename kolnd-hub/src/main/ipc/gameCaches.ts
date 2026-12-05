// Canais IPC da limpeza de caches de jogos (Meu PC → Saúde → Limpeza).
//
// Contrato:
//   game-caches:preview → sem argumentos
//   game-caches:clean   → { alvos: GameCacheTargetId[] } (1–5 ids da allowlist)
//
// O renderer nunca envia caminho, raiz ou appid; o main resolve tudo.
import { ipcMain } from 'electron'
import type { GameCacheCleanResult, GameCachePreviewResult } from '../../shared/gameCaches'
import { cleanGameCaches, previewGameCaches } from '../gameCaches'
import { logger } from '../logger'

/** Registra os canais de caches de jogos. */
export function registerGameCachesIpc(): void {
  ipcMain.handle(
    'game-caches:preview',
    async (_event, ...args: unknown[]): Promise<GameCachePreviewResult> => {
      if (args.length > 0) {
        return {
          ok: false,
          targets: [],
          error: 'Parâmetro inválido: game-caches:preview não aceita argumentos.'
        }
      }
      return previewGameCaches()
    }
  )

  ipcMain.handle(
    'game-caches:clean',
    async (_event, payload?: unknown, ...rest: unknown[]): Promise<GameCacheCleanResult> => {
      if (rest.length > 0) {
        return {
          ok: false,
          targets: [],
          bytes: 0,
          arquivos: 0,
          pulados: 0,
          erros: 0,
          error: 'Parâmetro inválido: argumentos demais.'
        }
      }
      // `payload` é validado por `cleanGameCaches` (unknown → allowlist por ID).
      // Não logar o valor recusado: ele pode conter caminho ou segredo.
      if (payload === undefined) {
        logger.warn('game-caches', 'game-caches:clean chamado sem parâmetro válido')
      }
      return cleanGameCaches(payload)
    }
  )
}
