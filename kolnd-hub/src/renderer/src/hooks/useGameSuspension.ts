import { useCallback, useEffect, useState } from 'react'
import {
  defaultGameSuspensionPrefs,
  isGameSuspensionStatus,
  type GameSuspensionPrefs,
  type GameSuspensionStatus
} from '../../../shared/gameSuspension'

/**
 * Estado da suspensão durante o jogo no renderer.
 *
 * Fonte única é o main: busca uma vez no mount e acompanha
 * `game-suspension:change`. O status recebido é validado antes de entrar no
 * state (o renderer não confia no IPC). Sem a API (build antigo/testes), o hook
 * termina `loading` em `false` e o resto do app se comporta como hoje.
 */

export interface UseGameSuspensionResult {
  status: GameSuspensionStatus | null
  suspended: boolean
  loading: boolean
  error: string | null
  refresh: () => Promise<void>
  /** Salva as preferências; devolve `true` quando o main confirmou. */
  setPrefs: (prefs: GameSuspensionPrefs) => Promise<boolean>
}

type GameSuspensionApi = {
  getGameSuspension?: () => Promise<GameSuspensionStatus>
  setGameSuspension?: (
    prefs: GameSuspensionPrefs
  ) => Promise<{ success: boolean; error?: string; status: GameSuspensionStatus }>
  onGameSuspensionChange?: (callback: (status: GameSuspensionStatus) => void) => () => void
}

function getApi(): GameSuspensionApi | undefined {
  return (window as unknown as { api?: GameSuspensionApi }).api
}

export function fallbackGameSuspensionStatus(): GameSuspensionStatus {
  return {
    prefs: defaultGameSuspensionPrefs(),
    suspended: false,
    since: null,
    gameCount: 0,
    skipped: { 'ram-auto': 0, saude: 0 },
    lastSession: null
  }
}

export function useGameSuspension(): UseGameSuspensionResult {
  const [status, setStatus] = useState<GameSuspensionStatus | null>(null)
  // Sem a API (testes/build antigo) já nasce "pronto": não segura a UI/card em
  // "carregando" nem chama setState síncrono dentro do efeito.
  const [loading, setLoading] = useState<boolean>(() => Boolean(getApi()?.getGameSuspension))
  const [error, setError] = useState<string | null>(null)

  const refresh = useCallback(async (): Promise<void> => {
    const api = getApi()
    if (!api?.getGameSuspension) return
    try {
      const value = await api.getGameSuspension()
      if (isGameSuspensionStatus(value)) {
        setStatus(value)
        setError(null)
      } else {
        setError('O Hub enviou um estado de suspensão inválido.')
      }
    } catch {
      setError('Não foi possível ler o estado da suspensão.')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    let active = true
    const api = getApi()

    if (!api?.getGameSuspension || !api.onGameSuspensionChange) {
      // API ausente (testes/build antigo): o estado inicial já é `loading: false`.
      return
    }

    const unsubscribe = api.onGameSuspensionChange((value) => {
      if (!active) return
      if (!isGameSuspensionStatus(value)) {
        setError('O Hub enviou um estado de suspensão inválido.')
        return
      }
      setStatus(value)
      setError(null)
      setLoading(false)
    })

    // Fora do corpo síncrono do efeito (evita setState em cascata no mount).
    const initial = window.setTimeout(() => void refresh(), 0)

    return (): void => {
      active = false
      window.clearTimeout(initial)
      unsubscribe()
    }
  }, [refresh])

  const setPrefs = useCallback(async (prefs: GameSuspensionPrefs): Promise<boolean> => {
    const api = getApi()
    if (!api?.setGameSuspension) {
      setError('Suspensão indisponível nesta versão do Hub.')
      return false
    }
    try {
      const result = await api.setGameSuspension(prefs)
      if (!result?.success) {
        setError(result?.error ?? 'Não foi possível salvar. Tente de novo.')
        return false
      }
      if (isGameSuspensionStatus(result.status)) setStatus(result.status)
      setError(null)
      return true
    } catch {
      setError('Não foi possível salvar. Tente de novo.')
      return false
    }
  }, [])

  return {
    status,
    suspended: status?.suspended ?? false,
    loading,
    error,
    refresh,
    setPrefs
  }
}
