// Helpers puros do carrossel do Big Picture: índice/limites, passo sem
// wrap-around, janela de prefetch e rótulos. Sem React/DOM — o componente e o
// hook só orquestram; toda a aritmética testável mora aqui.

import type { Game } from '../types'
import { formatPlaytime } from './gameStats'

const ORIGIN_LABELS: Record<Game['origin'], string> = {
  steam: 'Steam',
  epic: 'Epic Games',
  minecraft: 'Minecraft',
  custom: 'Personalizado'
}

/**
 * Prende o índice ao intervalo válido `0..length-1`. Lista vazia (ou tamanho
 * inválido) devolve `0` — o carrossel não tem foco, mas o chamador pode usar o
 * valor sem checar antes.
 */
export function clampIndex(index: number, length: number): number {
  const size = Number.isFinite(length) ? Math.max(0, Math.floor(length)) : 0
  if (size === 0) return 0
  if (!Number.isFinite(index)) return 0
  return Math.min(Math.max(Math.trunc(index), 0), size - 1)
}

/**
 * Passo de navegação **sem wrap-around**: para no início/fim em vez de voltar
 * para o outro lado. `delta` pode ser ±1, ±5 (LB/RB) ou qualquer inteiro.
 */
export function stepIndex(index: number, delta: number, length: number): number {
  const size = Number.isFinite(length) ? Math.max(0, Math.floor(length)) : 0
  if (size === 0) return 0
  const from = clampIndex(index, size)
  const step = Number.isFinite(delta) ? Math.trunc(delta) : 0
  return clampIndex(from + step, size)
}

/**
 * Índices válidos ao redor do foco (inclusive ele), em ordem crescente. É a
 * janela de prefetch de ícones/capas: com raio 2 e foco 5, devolve
 * `[3, 4, 5, 6, 7]`. Nunca sai dos limites da lista.
 */
export function prefetchRange(index: number, length: number, radius: number): number[] {
  const size = Number.isFinite(length) ? Math.max(0, Math.floor(length)) : 0
  if (size === 0) return []
  const focus = clampIndex(index, size)
  const reach = Number.isFinite(radius) ? Math.max(0, Math.floor(radius)) : 0
  const start = Math.max(0, focus - reach)
  const end = Math.min(size - 1, focus + reach)
  const indices: number[] = []
  for (let current = start; current <= end; current += 1) indices.push(current)
  return indices
}

/**
 * Linhas de metadados do foco, na ordem origem · tempo · última vez.
 * Nada é inventado: sem `playtimeSeconds` positivo e sem `lastPlayedAt` válido,
 * a linha correspondente simplesmente não aparece.
 */
export function formatGameMeta(game: Game): string[] {
  const meta: string[] = [ORIGIN_LABELS[game.origin] ?? ORIGIN_LABELS.custom]

  if (typeof game.playtimeSeconds === 'number' && game.playtimeSeconds > 0) {
    meta.push(`${formatPlaytime(game.playtimeSeconds)} no total`)
  }

  if (game.lastPlayedAt) {
    const at = Date.parse(game.lastPlayedAt)
    if (!Number.isNaN(at)) {
      meta.push(`Jogado em ${new Date(at).toLocaleDateString('pt-BR')}`)
    }
  }

  return meta
}

/**
 * Iniciais para o fallback visual quando o jogo não tem ícone. Uma palavra
 * rende até 2 letras ("Hades" → "HA"); várias rendem a inicial da primeira e
 * da última ("Grand Theft Auto V" → "GV"). Nome vazio devolve ''.
 */
export function gameInitials(name: string): string {
  const tokens = name.match(/[\p{L}\p{N}]+/gu) ?? []
  if (tokens.length === 0) return ''
  const symbols = tokens.map((token) => Array.from(token))
  const letters =
    symbols.length === 1 ? symbols[0].slice(0, 2) : [symbols[0][0], symbols[symbols.length - 1][0]]
  return letters.join('').toLocaleUpperCase('pt-BR')
}
