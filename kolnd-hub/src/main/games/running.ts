import { exeBaseName, runningBaseNames, type PlaytimeProcess } from './playtime'

/**
 * Resolvedor puro de "quais jogos da Biblioteca estão abertos?".
 *
 * Uma única listagem de processos vira um conjunto de nomes/caminhos; o
 * casamento por base name do exe é o MESMO da Biblioteca e do tempo de jogo
 * (não duplicar a regra). Usado por `runningGamesMap` (IPC da Biblioteca) e
 * pelo detector de suspensão no main — quem abriu o jogo não importa.
 */

/** Jogo candidato: só o id e o caminho do executável entram no casamento. */
export interface RunningGameCandidate {
  id: string
  exePath: string
}

/**
 * Mapa id → está aberto para os jogos cujos ids estão em `ids`.
 * Ids desconhecidos (ou sem jogo correspondente) simplesmente não aparecem.
 */
export function buildRunningGamesMap(
  processes: PlaytimeProcess[],
  games: readonly RunningGameCandidate[],
  ids: ReadonlySet<string>
): Record<string, boolean> {
  const running: Record<string, boolean> = {}
  if (ids.size === 0) return running

  const bases = runningBaseNames(processes)
  for (const game of games) {
    if (!ids.has(game.id)) continue
    running[game.id] = bases.has(exeBaseName(game.exePath))
  }
  return running
}
