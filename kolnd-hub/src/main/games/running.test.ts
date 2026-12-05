import { describe, expect, it } from 'vitest'
import { buildRunningGamesMap, type RunningGameCandidate } from './running'
import type { PlaytimeProcess } from './playtime'

const GAMES: RunningGameCandidate[] = [
  { id: 'steam-game', exePath: 'C:\\Program Files\\Steam\\jogo.exe' },
  { id: 'epic-game', exePath: 'D:\\Epic\\OutroJogo.exe' },
  { id: 'custom-game', exePath: 'E:\\Meus Jogos\\Terceiro.exe' }
]

function ids(...values: string[]): ReadonlySet<string> {
  return new Set(values)
}

describe('buildRunningGamesMap', () => {
  it('casa pelo nome do processo (sem extensão, minúsculo)', () => {
    const processes: PlaytimeProcess[] = [{ name: 'JOGO', id: 1, path: 'C:\\outro\\jogo.exe' }]
    expect(buildRunningGamesMap(processes, GAMES, ids('steam-game', 'epic-game'))).toEqual({
      'steam-game': true,
      'epic-game': false
    })
  })

  it('casa pelo caminho quando o nome do processo não é o base name do exe', () => {
    const processes: PlaytimeProcess[] = [
      { name: 'launcher', id: 2, path: 'D:\\Epic\\OutroJogo.exe' }
    ]
    expect(buildRunningGamesMap(processes, GAMES, ids('epic-game'))).toEqual({
      'epic-game': true
    })
  })

  it('não diferencia maiúsculas/minúsculas em nome nem caminho', () => {
    const processes: PlaytimeProcess[] = [
      { name: 'TERCEIRO', id: 3, path: 'E:\\MEUS JOGOS\\TERCEIRO.EXE' }
    ]
    expect(buildRunningGamesMap(processes, GAMES, ids('custom-game'))).toEqual({
      'custom-game': true
    })
  })

  it('ids vazios/desconhecidos ficam fora do mapa', () => {
    const processes: PlaytimeProcess[] = [{ name: 'jogo', id: 1, path: 'C:\\jogo.exe' }]
    expect(buildRunningGamesMap(processes, GAMES, new Set())).toEqual({})
    expect(buildRunningGamesMap(processes, GAMES, ids('nao-existe'))).toEqual({})
  })

  it('lista de processos vazia marca todos os ids como fechados', () => {
    expect(buildRunningGamesMap([], GAMES, ids('steam-game', 'custom-game'))).toEqual({
      'steam-game': false,
      'custom-game': false
    })
  })
})
