import { ipcMain } from 'electron'
import type {
  GameImportCancelResult,
  GameImportProgress,
  GameImportReport,
  GameImportSourceId,
  GameSourceImportReport
} from '../shared/gameImport'
import { scanSteamGames } from './steamScanner'
import { scanEpicGames } from './epicScanner'
import { scanMinecraftLauncher } from './minecraftScanner'
import { logger } from './logger'

/**
 * Orquestrador da busca de jogos instalados ("Buscar jogos").
 *
 * Cada fonte roda em sequência e devolve seu próprio `GameSourceImportReport`;
 * uma falha inesperada em uma fonte NÃO aborta as demais — o erro fica isolado
 * no relatório daquela fonte. O `imported` do relatório geral é a soma.
 *
 * A lista de fontes é injetável para testes; em produção inclui Steam, Epic
 * Games e Minecraft Launcher.
 */

/** Uma fonte de jogos: identidade fixa + varredura (que já trata erros por jogo). */
export interface GameImportSource {
  id: GameImportSourceId
  label: string
  scan: () => Promise<GameSourceImportReport>
}

/** Fontes habilitadas no app. */
const DEFAULT_SOURCES: GameImportSource[] = [
  { id: 'steam', label: 'Steam', scan: scanSteamGames },
  { id: 'epic', label: 'Epic Games', scan: scanEpicGames },
  { id: 'minecraft', label: 'Minecraft Launcher', scan: scanMinecraftLauncher }
]

/** Ganchos do orquestrador: progresso por fonte e consulta de cancelamento. */
export interface GameImportHooks {
  /** Chamado ao iniciar cada fonte, com a posição 1-based da lista. */
  onProgress?: (progress: GameImportProgress) => void
  /** Consultada antes de cada fonte. true = parar sem iniciar a próxima. */
  isCancelled?: () => boolean
}

/** Relatório de uma fonte que lançou: mantém a identidade e isola a falha. */
function failedSourceReport(source: GameImportSource, error: unknown): GameSourceImportReport {
  const message =
    error instanceof Error && error.message
      ? error.message
      : 'Ocorreu um erro inesperado ao procurar os jogos.'
  return {
    source: source.id,
    label: source.label,
    // detected continua true: a fonte existe, mas a varredura falhou (não é "não encontrado").
    detected: true,
    imported: 0,
    alreadyInLibrary: 0,
    ignored: 0,
    noExe: 0,
    errors: [message],
    message: `Não foi possível buscar os jogos de ${source.label}.`
  }
}

/** Executa todas as fontes em sequência e devolve o relatório agregado. */
export async function importGamesFromAllSources(
  sources: GameImportSource[] = DEFAULT_SOURCES,
  hooks: GameImportHooks = {}
): Promise<GameImportReport> {
  const reports: GameSourceImportReport[] = []
  const imported = (): number => reports.reduce((total, report) => total + report.imported, 0)

  // Cancelamento é cooperativo: a varredura de uma fonte em andamento termina,
  // mas as seguintes não começam. Os jogos já importados permanecem na biblioteca.
  const cancelledReport = (): GameImportReport => {
    logger.info('game-import', `Busca cancelada pelo usuário após ${reports.length} fonte(s)`)
    return {
      ok: false,
      cancelled: true,
      sources: reports,
      imported: imported(),
      error: 'Cancelado pelo usuário'
    }
  }

  for (let index = 0; index < sources.length; index += 1) {
    if (hooks.isCancelled?.()) return cancelledReport()

    const source = sources[index]
    hooks.onProgress?.({
      source: source.id,
      label: source.label,
      index: index + 1,
      total: sources.length
    })

    try {
      reports.push(await source.scan())
    } catch (err) {
      // Uma fonte quebrada nunca impede as próximas de rodar.
      logger.error('game-import', `Falha ao buscar jogos de ${source.label}:`, err)
      reports.push(failedSourceReport(source, err))
    }
  }

  logger.info(
    'game-import',
    `Busca concluída: ${imported()} jogo(s) adicionado(s) em ${reports.length} fonte(s)`
  )

  return { ok: true, sources: reports, imported: imported() }
}

/** Dependências injetáveis do registro IPC (testes usam fontes sintéticas). */
export interface GameImportIpcDeps {
  sources?: GameImportSource[]
}

/** Registra os canais da busca ("Buscar jogos" + cancelamento). */
export function registerGameImportIpc(deps: GameImportIpcDeps = {}): void {
  const sources = deps.sources ?? DEFAULT_SOURCES
  // Só uma busca por vez: o token é a única forma de o cancelar alcançar o loop.
  let activeToken: { cancelled: boolean } | null = null

  ipcMain.handle(
    'games:import-all',
    async (event, ...args: unknown[]): Promise<GameImportReport> => {
      if (args.length > 0) {
        return {
          ok: false,
          sources: [],
          imported: 0,
          error: 'Parâmetro inválido: o canal não aceita argumentos.'
        }
      }
      if (activeToken) {
        return {
          ok: false,
          sources: [],
          imported: 0,
          error: 'Já existe uma busca em andamento. Aguarde ou cancele a busca atual.'
        }
      }

      const token = { cancelled: false }
      activeToken = token
      try {
        return await importGamesFromAllSources(sources, {
          isCancelled: () => token.cancelled,
          onProgress: (progress) => {
            if (event.sender.isDestroyed()) return
            try {
              event.sender.send('games:import-progress', progress)
            } catch {
              // Janela destruída entre isDestroyed() e send — progresso é informativo.
            }
          }
        })
      } finally {
        if (activeToken === token) activeToken = null
      }
    }
  )

  ipcMain.handle('games:import-cancel', (_event, ...args: unknown[]): GameImportCancelResult => {
    if (args.length > 0) return { ok: false, cancelled: false }
    if (!activeToken) return { ok: true, cancelled: false }
    activeToken.cancelled = true
    return { ok: true, cancelled: true }
  })
}
