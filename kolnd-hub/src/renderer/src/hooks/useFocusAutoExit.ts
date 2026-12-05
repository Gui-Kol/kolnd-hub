// Auto-saída do modo foco quando o jogo termina (sem polling novo).
//
// Reaproveita `useGamesRunning`/`process-watch` (10 s) e só acrescenta UMA
// confirmação pontual de 10 s: só desliga depois de ter visto um jogo em
// execução, espera um ciclo e reconfere `games:running-map`; se outro jogo
// apareceu nesse intervalo, cancela.

import { useCallback, useEffect, useRef, useState } from 'react'
import type { Game } from '../types'
import { useGamesRunning } from './useGamesRunning'

const CONFIRM_DELAY_MS = 10_000
const CONSUMER_ID = 'focus:auto-exit'

export interface UseFocusAutoExitOptions {
  /** Modo foco ativo no main. */
  ativo: boolean
  /** Preferência "sair quando o jogo terminar". */
  sairNoFimDoJogo: boolean
  /** Chamado uma única vez quando a saída é confirmada. */
  onExit: () => void
}

/**
 * Efeito sem retorno visual: monta a lista de jogos uma vez por ativação,
 * assina o agendador existente e gerencia o timer de confirmação.
 */
export function useFocusAutoExit({
  ativo,
  sairNoFimDoJogo,
  onExit
}: UseFocusAutoExitOptions): void {
  const enabled = ativo && sairNoFimDoJogo
  const [games, setGames] = useState<Game[]>([])
  const hadGameRef = useRef(false)
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const clearTimer = useCallback((): void => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current)
      timerRef.current = null
    }
  }, [])

  // Lista de jogos: uma leitura por ativação do foco (não é polling).
  useEffect(() => {
    if (!enabled) return
    let mounted = true
    window.api
      .getGames()
      .then((list) => {
        if (mounted) setGames(list)
      })
      .catch(() => undefined)
    return (): void => {
      mounted = false
    }
  }, [enabled])

  // Foco desligado: zera o estado e qualquer confirmação pendente.
  useEffect(() => {
    if (ativo) return
    hadGameRef.current = false
    clearTimer()
  }, [ativo, clearTimer])

  const { runningIds } = useGamesRunning(games, { consumerId: CONSUMER_ID, enabled })

  useEffect(() => {
    if (!enabled) {
      hadGameRef.current = false
      clearTimer()
      return
    }
    if (runningIds.size > 0) {
      hadGameRef.current = true
      clearTimer()
      return
    }
    if (!hadGameRef.current) return
    if (timerRef.current !== null) return

    timerRef.current = setTimeout(() => {
      timerRef.current = null
      const ids = games.map((game) => game.id)
      if (ids.length === 0) return
      void window.api
        .getRunningGames(ids)
        .then((result) => {
          const stillRunning = result.ok && Object.values(result.running).some(Boolean)
          if (!stillRunning) onExit()
        })
        .catch(() => undefined)
    }, CONFIRM_DELAY_MS)
  }, [enabled, runningIds, games, onExit, clearTimer])

  useEffect(() => (): void => clearTimer(), [clearTimer])
}
