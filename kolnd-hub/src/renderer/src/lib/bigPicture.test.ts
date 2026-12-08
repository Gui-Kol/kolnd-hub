import { describe, expect, it } from 'vitest'
import type { Game } from '../types'
import {
  BIG_PICTURE_FAR_SCALE,
  BIG_PICTURE_FAR_Y,
  BIG_PICTURE_FOCUS_SIZE,
  BIG_PICTURE_NEIGHBOR_SCALE,
  BIG_PICTURE_NEIGHBOR_Y,
  BIG_PICTURE_SLOT_WIDTH,
  clampIndex,
  formatGameMeta,
  gameInitials,
  prefetchRange,
  stepIndex
} from './bigPicture'

function game(overrides: Partial<Game> = {}): Game {
  return {
    id: 'game-1',
    name: 'Jogo',
    exePath: 'C:\\jogos\\jogo.exe',
    iconPath: null,
    origin: 'custom',
    addedAt: '2026-01-01T00:00:00.000Z',
    ...overrides
  }
}

describe('geometria compartilhada do Big Picture', () => {
  it('mantém os valores que o carrossel e a transição dividem', () => {
    expect(BIG_PICTURE_FOCUS_SIZE).toBe(264)
    expect(BIG_PICTURE_SLOT_WIDTH).toBe(356)
    expect(BIG_PICTURE_NEIGHBOR_SCALE).toBe(0.625)
    expect(BIG_PICTURE_NEIGHBOR_Y).toBe(18)
    expect(BIG_PICTURE_FAR_SCALE).toBe(0.5)
    expect(BIG_PICTURE_FAR_Y).toBe(24)
  })

  it('mantém a distância entre centros em ~1,35× o foco', () => {
    const ratio = BIG_PICTURE_SLOT_WIDTH / BIG_PICTURE_FOCUS_SIZE
    expect(ratio).toBeGreaterThan(1.34)
    expect(ratio).toBeLessThan(1.36)
    // O vizinho em 62,5% do foco continua sem encostar no item central.
    const gap = BIG_PICTURE_SLOT_WIDTH - BIG_PICTURE_FOCUS_SIZE / 2
    expect(gap - (BIG_PICTURE_FOCUS_SIZE * BIG_PICTURE_NEIGHBOR_SCALE) / 2).toBeGreaterThan(0)
  })
})

describe('clampIndex', () => {
  it('devolve 0 para lista vazia', () => {
    expect(clampIndex(0, 0)).toBe(0)
    expect(clampIndex(5, 0)).toBe(0)
    expect(clampIndex(5, -3)).toBe(0)
  })

  it('prende ao intervalo 0..length-1', () => {
    expect(clampIndex(-4, 3)).toBe(0)
    expect(clampIndex(5, 3)).toBe(2)
    expect(clampIndex(1.9, 3)).toBe(1)
    expect(clampIndex(2, 1)).toBe(0)
  })

  it('não propaga índice/tamanho inválidos', () => {
    expect(clampIndex(Number.NaN, 3)).toBe(0)
    expect(clampIndex(2, Number.NaN)).toBe(0)
  })
})

describe('stepIndex', () => {
  it('anda um passo e para no início/fim (sem wrap)', () => {
    expect(stepIndex(0, 1, 5)).toBe(1)
    expect(stepIndex(2, -1, 5)).toBe(1)
    expect(stepIndex(0, -1, 5)).toBe(0)
    expect(stepIndex(4, 1, 5)).toBe(4)
  })

  it('aceita passos de ±5 usados por LB/RB, também limitados', () => {
    expect(stepIndex(2, 5, 10)).toBe(7)
    expect(stepIndex(8, 5, 10)).toBe(9)
    expect(stepIndex(4, -5, 10)).toBe(0)
  })

  it('lista vazia sempre devolve 0', () => {
    expect(stepIndex(3, 1, 0)).toBe(0)
    expect(stepIndex(0, -5, 0)).toBe(0)
  })
})

describe('prefetchRange', () => {
  it('devolve o foco e os vizinhos dentro do raio, em ordem', () => {
    expect(prefetchRange(5, 10, 2)).toEqual([3, 4, 5, 6, 7])
  })

  it('corta nas bordas da lista', () => {
    expect(prefetchRange(0, 10, 2)).toEqual([0, 1, 2])
    expect(prefetchRange(9, 10, 2)).toEqual([7, 8, 9])
  })

  it('lista vazia devolve [] e raio 0 devolve só o foco', () => {
    expect(prefetchRange(0, 0, 2)).toEqual([])
    expect(prefetchRange(5, 10, 0)).toEqual([5])
    expect(prefetchRange(5, 10, -1)).toEqual([5])
  })
})

describe('formatGameMeta', () => {
  it('mostra só a origem quando não há dados de uso', () => {
    expect(formatGameMeta(game())).toEqual(['Personalizado'])
    expect(formatGameMeta(game({ origin: 'steam' }))).toEqual(['Steam'])
    expect(formatGameMeta(game({ origin: 'epic' }))).toEqual(['Epic Games'])
    expect(formatGameMeta(game({ origin: 'minecraft' }))).toEqual(['Minecraft'])
  })

  it('inclui tempo jogado apenas quando positivo', () => {
    expect(formatGameMeta(game({ origin: 'steam', playtimeSeconds: 5400 }))).toEqual([
      'Steam',
      '1 h 30 min no total'
    ])
    expect(formatGameMeta(game({ playtimeSeconds: 0 }))).toEqual(['Personalizado'])
  })

  it('acrescenta a última vez quando a data é válida', () => {
    const lastPlayedAt = new Date(2026, 11, 3, 12, 0, 0).toISOString()
    expect(formatGameMeta(game({ origin: 'epic', lastPlayedAt }))).toEqual([
      'Epic Games',
      'Jogado em 03/12/2026'
    ])
  })

  it('ignora última vez inválida em vez de inventar', () => {
    expect(formatGameMeta(game({ lastPlayedAt: 'não-é-data' }))).toEqual(['Personalizado'])
  })
})

describe('gameInitials', () => {
  it('usa duas letras de uma palavra e as iniciais de várias', () => {
    expect(gameInitials('Hades')).toBe('HA')
    expect(gameInitials('Grand Theft Auto V')).toBe('GV')
    expect(gameInitials('Portal 2')).toBe('P2')
  })

  it('lida com acentos, hífen e nome vazio', () => {
    expect(gameInitials('Évora')).toBe('ÉV')
    expect(gameInitials('half-life')).toBe('HL')
    expect(gameInitials('X')).toBe('X')
    expect(gameInitials('   ')).toBe('')
  })
})
