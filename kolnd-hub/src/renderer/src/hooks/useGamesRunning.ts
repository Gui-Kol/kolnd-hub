// useGamesRunning — "quais jogos estão abertos?" para a Biblioteca.
//
// Assina o agendador único do main (`process-watch`, 10 s): cada push dispara
// `games:running-map`, que aproveita o cache de 5 s da consulta de processos.
// Antes o hook tinha um timer próprio de 4 s que furava esse cache. O estado é
// atualizado de forma otimizada: só re-renderiza quando a composição muda.
//
// Também expõe `refresh()` para reconsultar imediatamente após lançar ou
// encerrar um jogo pelo Hub (sensação de resposta instantânea).

import { useCallback, useEffect, useRef, useState } from 'react'
import type { Game } from '../types'

const POLL_INTERVAL_MS = 10000
const CONSUMER_ID = 'games:running'

export interface UseGamesRunningOptions {
  /** Consumidor do agendador único (default `games:running`, da Biblioteca). */
  consumerId?: string
  /** `false` desliga assinatura/consultas e mantém o conjunto vazio. */
  enabled?: boolean
}

export interface UseGamesRunningResult {
  /** Ids dos jogos abertos no momento (fonte: processos do sistema). */
  runningIds: ReadonlySet<string>
  /** Reconsulta o estado agora (após lançar/encerrar um jogo). */
  refresh: () => Promise<void>
}

export function useGamesRunning(
  games: Game[],
  options: UseGamesRunningOptions = {}
): UseGamesRunningResult {
  const consumerId = options.consumerId ?? CONSUMER_ID
  const enabled = options.enabled ?? true
  const [runningIds, setRunningIds] = useState<ReadonlySet<string>>(new Set())
  const gamesRef = useRef(games)
  const enabledRef = useRef(enabled)
  useEffect(() => {
    gamesRef.current = games
  }, [games])
  useEffect(() => {
    enabledRef.current = enabled
  }, [enabled])
  // Chave estável da lista: muda somente quando os jogos/paths mudam.
  const gamesKey = games.map((g) => `${g.id} ${g.exePath}`).join('|')

  const refresh = useCallback(async (): Promise<void> => {
    if (!enabledRef.current) {
      // Microtask: o efeito que desliga o hook não chama setState direto.
      await Promise.resolve()
      setRunningIds((prev) => (prev.size === 0 ? prev : new Set()))
      return
    }
    const list = gamesRef.current
    if (list.length === 0) {
      setRunningIds((prev) => (prev.size === 0 ? prev : new Set()))
      return
    }
    try {
      const result = await window.api.getRunningGames(list.map((g) => g.id))
      const next = new Set<string>()
      if (result.ok && result.running) {
        for (const [id, isRunning] of Object.entries(result.running)) {
          if (isRunning) next.add(id)
        }
      }
      setRunningIds((prev) => {
        if (prev.size === next.size && [...next].every((id) => prev.has(id))) {
          return prev
        }
        return next
      })
    } catch {
      // Falha na listagem: mantém o último estado conhecido (botões ficam
      // como estavam — nunca travar a UI por causa da sondagem).
    }
  }, [])

  useEffect(() => {
    if (!enabled) {
      // Limpa o conjunto fora do corpo síncrono do efeito (um timer curto,
      // não polling: o hook fica sem assinatura enquanto desligado).
      const timer = window.setTimeout(() => void refresh(), 0)
      return (): void => window.clearTimeout(timer)
    }
    let active = true
    // `gamesKey` reexecuta a assinatura quando a lista de jogos muda; o main
    // mantém um único timer no menor intervalo pedido por todos os consumidores.
    const unsubscribe = window.api.onProcessWatchUpdate(() => {
      if (active) void refresh()
    })
    const initial = window.setTimeout(() => void refresh(), 0)
    void window.api.startProcessWatch(consumerId, POLL_INTERVAL_MS).catch(() => {
      // Sem main: mantém o último estado conhecido; o refresh manual continua.
    })
    return (): void => {
      active = false
      window.clearTimeout(initial)
      unsubscribe()
      void window.api.stopProcessWatch(consumerId).catch(() => undefined)
    }
  }, [refresh, gamesKey, enabled, consumerId])

  return { runningIds, refresh }
}
