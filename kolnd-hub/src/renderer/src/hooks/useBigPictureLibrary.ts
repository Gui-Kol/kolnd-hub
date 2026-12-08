// Hook de dados do carrossel do Big Picture: jogos, ícones, capas e jogos em
// execução. A lista abre primeiro; ícones/capas chegam em segundo plano e uma
// falha de arte nunca derruba a biblioteca (`null` = fallback visual).
//
// Decisão do plano: capas NÃO são baixadas para a biblioteca inteira. O
// componente pede `ensureCovers(prefetchRange(...))` para foco ±2. Ícones são
// pequenos e necessários também como fundo/fallback, então são pedidos para a
// lista toda (mesmo padrão da Biblioteca).

import { useCallback, useEffect, useRef, useState } from 'react'
import type { Game } from '../types'
import { useGamesRunning } from './useGamesRunning'
import {
  ICON_RETRY_MAX,
  nextIconRetryIds,
  requestIconsForIds,
  retryDelayForAttempt
} from '../lib/libraryIcons'

/** Atraso da única retentativa de capa (a primeira falha pode ser transitória). */
const COVER_RETRY_DELAY_MS = 1200
/** Máximo de retentativas de capa (1 = pedido inicial + 1 nova tentativa). */
const COVER_RETRY_MAX = 1

const LOAD_ERROR_MESSAGE = 'Não foi possível carregar sua biblioteca.'

/**
 * O renderer valida o que vem do main: só um `data:` URL de imagem entra no
 * `<img>` do fundo (nenhuma URL remota chega ao renderer → CSP não muda).
 */
function isBannerDataUrl(value: unknown): value is string {
  return typeof value === 'string' && value.startsWith('data:image/')
}

export interface BigPictureLibrary {
  games: Game[]
  icons: Record<string, string | null>
  covers: Record<string, string | null>
  /** Banner online do jogo (arte da Steam por appid), quando houver. */
  banners: Record<string, string | null>
  runningIds: ReadonlySet<string>
  loading: boolean
  error: string | null
  reload: () => Promise<void>
  /** Garante (uma vez por id) o pedido do ícone. Idempotente. */
  ensureIcons: (ids: ReadonlyArray<string>) => void
  /** Garante (uma vez por id) o pedido da capa. Idempotente. */
  ensureCovers: (ids: ReadonlyArray<string>) => void
  /** Garante (uma vez por id) o pedido do banner online. Idempotente. */
  ensureBanners: (ids: ReadonlyArray<string>) => void
  /**
   * Invalida a capa de um id e refaz o pedido. Usado depois de trocar/remover o
   * banner: `ensureCovers` é idempotente e ignoraria o id já cacheado.
   */
  refreshCover: (id: string) => void
}

export function useBigPictureLibrary(): BigPictureLibrary {
  const [games, setGames] = useState<Game[]>([])
  const [icons, setIcons] = useState<Record<string, string | null>>({})
  const [covers, setCovers] = useState<Record<string, string | null>>({})
  const [banners, setBanners] = useState<Record<string, string | null>>({})
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  // Cópia síncrona dos caches: `ensure*` decide o que pedir sem depender do
  // estado do render (que pode estar defasado dentro de um callback estável).
  const iconsRef = useRef<Record<string, string | null>>({})
  const coversRef = useRef<Record<string, string | null>>({})
  const bannersRef = useRef<Record<string, string | null>>({})

  // Pedidos em voo, tentativas e timers — por id, para nunca duplicar.
  const iconRequests = useRef<Set<string>>(new Set())
  const iconAttempts = useRef<Map<string, number>>(new Map())
  const iconTimers = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map())
  const coverRequests = useRef<Set<string>>(new Set())
  const coverAttempts = useRef<Map<string, number>>(new Map())
  const coverTimers = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map())
  const bannerRequests = useRef<Set<string>>(new Set())
  const bannerAttempts = useRef<Map<string, number>>(new Map())
  const bannerTimers = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map())

  // Época por id: `refreshCover` invalida as respostas de capa que já estavam
  // em voo (elas podem ter lido o arquivo ANTIGO). Sem isto, uma resposta velha
  // chegando por último devolveria o fundo para a capa anterior.
  const coverEpoch = useRef<Map<string, number>>(new Map())

  const bumpCoverEpoch = useCallback((id: string): number => {
    const next = (coverEpoch.current.get(id) ?? 0) + 1
    coverEpoch.current.set(id, next)
    return next
  }, [])

  // `true` enquanto o hook está montado. Respostas assíncronas antigas são
  // ignoradas no unmount, mas NUNCA descartadas por re-render (era a corrida
  // que deixava ícones de fora quando o efeito era recriado).
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    // Captura os maps na montagem: os refs não são reatribuídos, só mutados.
    const iconTimerMap = iconTimers.current
    const coverTimerMap = coverTimers.current
    const bannerTimerMap = bannerTimers.current
    return (): void => {
      mountedRef.current = false
      for (const timer of iconTimerMap.values()) clearTimeout(timer)
      iconTimerMap.clear()
      for (const timer of coverTimerMap.values()) clearTimeout(timer)
      coverTimerMap.clear()
      for (const timer of bannerTimerMap.values()) clearTimeout(timer)
      bannerTimerMap.clear()
    }
  }, [])

  const applyIcon = useCallback((id: string, value: string | null): void => {
    if (!mountedRef.current) return
    if (value) iconAttempts.current.delete(id)
    const next = { ...iconsRef.current, [id]: value }
    iconsRef.current = next
    setIcons(next)
  }, [])

  const applyCover = useCallback((id: string, value: string | null): void => {
    if (!mountedRef.current) return
    if (value) coverAttempts.current.delete(id)
    const next = { ...coversRef.current, [id]: value }
    coversRef.current = next
    setCovers(next)
  }, [])

  // O banner só entra no estado se for um `data:` URL de imagem — o renderer
  // nunca confia no que o main devolveu sem conferir.
  const applyBanner = useCallback((id: string, value: string | null): void => {
    if (!mountedRef.current) return
    const safe = isBannerDataUrl(value) ? value : null
    if (safe) bannerAttempts.current.delete(id)
    const next = { ...bannersRef.current, [id]: safe }
    bannersRef.current = next
    setBanners(next)
  }, [])

  const scheduleIconRetry = useCallback(
    (id: string): void => {
      if (!mountedRef.current) return
      if (iconTimers.current.has(id) || iconRequests.current.has(id)) return
      if (iconsRef.current[id]) return
      const attempt = (iconAttempts.current.get(id) ?? 0) + 1
      const delay = retryDelayForAttempt(attempt)
      if (delay === null) return
      iconAttempts.current.set(id, attempt)
      const timer = setTimeout(() => {
        iconTimers.current.delete(id)
        if (!mountedRef.current || iconsRef.current[id]) return
        iconRequests.current.add(id)
        void requestIconsForIds([id], {
          fetchIcon: (gameId) => window.api.getGameIcon(gameId),
          apply: applyIcon,
          onSettled: (gameId) => {
            iconRequests.current.delete(gameId)
          },
          isMounted: () => mountedRef.current
        })
      }, delay)
      iconTimers.current.set(id, timer)
    },
    [applyIcon]
  )

  /**
   * Pede os ícones que ainda não estão no cache nem em voo. Um `null` já
   * resolvido fica de fora: quem tenta de novo é o efeito de backoff abaixo.
   */
  const ensureIcons = useCallback(
    (ids: ReadonlyArray<string>): void => {
      if (!mountedRef.current) return
      const seen = new Set<string>()
      const pending = ids.filter((id) => {
        if (!id || seen.has(id)) return false
        seen.add(id)
        if (id in iconsRef.current) return false
        if (iconRequests.current.has(id) || iconTimers.current.has(id)) return false
        if ((iconAttempts.current.get(id) ?? 0) >= ICON_RETRY_MAX) return false
        return true
      })
      if (pending.length === 0) return
      for (const id of pending) iconRequests.current.add(id)
      void requestIconsForIds(pending, {
        fetchIcon: (id) => window.api.getGameIcon(id),
        apply: applyIcon,
        onSettled: (id) => {
          iconRequests.current.delete(id)
        },
        isMounted: () => mountedRef.current
      })
    },
    [applyIcon]
  )

  /**
   * Pede as capas em voo. O `onSettled` agenda no máximo 1 retentativa; depois
   * disso o `null` é definitivo e o card usa o ícone/iniciais.
   */
  const fetchCovers = useCallback(
    (ids: ReadonlyArray<string>, retryAllowed: boolean): void => {
      if (!mountedRef.current || ids.length === 0) return
      const epochs = new Map<string, number>()
      for (const id of ids) {
        epochs.set(id, bumpCoverEpoch(id))
        coverRequests.current.add(id)
      }
      const isCurrent = (id: string): boolean => epochs.get(id) === coverEpoch.current.get(id)
      void requestIconsForIds(ids, {
        fetchIcon: (id) => window.api.getGameCover(id),
        apply: (id, value) => {
          if (isCurrent(id)) applyCover(id, value)
        },
        onSettled: (id, value) => {
          if (!isCurrent(id)) return
          coverRequests.current.delete(id)
          if (value || !retryAllowed || !mountedRef.current) return
          if ((coverAttempts.current.get(id) ?? 0) >= COVER_RETRY_MAX) return
          coverAttempts.current.set(id, 1)
          const timer = setTimeout(() => {
            coverTimers.current.delete(id)
            if (!mountedRef.current || !isCurrent(id)) return
            const retryEpoch = bumpCoverEpoch(id)
            coverRequests.current.add(id)
            void requestIconsForIds([id], {
              fetchIcon: (gameId) => window.api.getGameCover(gameId),
              apply: (gameId, retryValue) => {
                if (retryEpoch === coverEpoch.current.get(gameId)) {
                  applyCover(gameId, retryValue)
                }
              },
              onSettled: (gameId) => {
                coverRequests.current.delete(gameId)
              },
              isMounted: () => mountedRef.current
            })
          }, COVER_RETRY_DELAY_MS)
          coverTimers.current.set(id, timer)
        },
        isMounted: () => mountedRef.current
      })
    },
    [applyCover, bumpCoverEpoch]
  )

  /** Idempotente: um id já cacheado, em voo ou com retentativa agendada é ignorado. */
  const ensureCovers = useCallback(
    (ids: ReadonlyArray<string>): void => {
      if (!mountedRef.current) return
      const seen = new Set<string>()
      const pending = ids.filter((id) => {
        if (!id || seen.has(id)) return false
        seen.add(id)
        if (id in coversRef.current) return false
        if (coverRequests.current.has(id) || coverTimers.current.has(id)) return false
        return true
      })
      fetchCovers(pending, true)
    },
    [fetchCovers]
  )

  /**
   * Descarta o que o hook sabe sobre a capa de um id (cache, tentativa e timer)
   * e refaz o pedido. A época nova faz a resposta que já estava em voo — e que
   * pode ter lido o arquivo antigo — ser ignorada, então o fundo troca na hora.
   */
  const refreshCover = useCallback(
    (id: string): void => {
      if (!mountedRef.current || !id) return
      const timer = coverTimers.current.get(id)
      if (timer) {
        clearTimeout(timer)
        coverTimers.current.delete(id)
      }
      coverAttempts.current.delete(id)
      bumpCoverEpoch(id)
      coverRequests.current.delete(id)
      const next = { ...coversRef.current }
      delete next[id]
      coversRef.current = next
      setCovers(next)
      fetchCovers([id], true)
    },
    [bumpCoverEpoch, fetchCovers]
  )

  /**
   * Pede os banners online em voo. Mesma política das capas: no máximo 1
   * retentativa e depois o `null` é definitivo (o fundo cai no ícone).
   */
  const fetchBanners = useCallback(
    (ids: ReadonlyArray<string>, retryAllowed: boolean): void => {
      if (!mountedRef.current || ids.length === 0) return
      for (const id of ids) bannerRequests.current.add(id)
      void requestIconsForIds(ids, {
        fetchIcon: (id) => window.api.getGameBanner(id),
        apply: applyBanner,
        onSettled: (id, value) => {
          bannerRequests.current.delete(id)
          if (value || !retryAllowed || !mountedRef.current) return
          if ((bannerAttempts.current.get(id) ?? 0) >= COVER_RETRY_MAX) return
          bannerAttempts.current.set(id, 1)
          const timer = setTimeout(() => {
            bannerTimers.current.delete(id)
            if (!mountedRef.current) return
            bannerRequests.current.add(id)
            void requestIconsForIds([id], {
              fetchIcon: (gameId) => window.api.getGameBanner(gameId),
              apply: applyBanner,
              onSettled: (gameId) => {
                bannerRequests.current.delete(gameId)
              },
              isMounted: () => mountedRef.current
            })
          }, COVER_RETRY_DELAY_MS)
          bannerTimers.current.set(id, timer)
        },
        isMounted: () => mountedRef.current
      })
    },
    [applyBanner]
  )

  /** Idempotente: um id já cacheado, em voo ou com retentativa agendada é ignorado. */
  const ensureBanners = useCallback(
    (ids: ReadonlyArray<string>): void => {
      if (!mountedRef.current) return
      const seen = new Set<string>()
      const pending = ids.filter((id) => {
        if (!id || seen.has(id)) return false
        seen.add(id)
        if (id in bannersRef.current) return false
        if (bannerRequests.current.has(id) || bannerTimers.current.has(id)) return false
        return true
      })
      fetchBanners(pending, true)
    },
    [fetchBanners]
  )

  const loadGames = useCallback(async (): Promise<void> => {
    if (!mountedRef.current) return
    setLoading(true)
    setError(null)
    try {
      const list = await window.api.getGames()
      if (!mountedRef.current) return
      setGames(list)
      // A lista aparece primeiro; os ícones entram assim que possível.
      ensureIcons(list.map((game) => game.id))
    } catch {
      if (!mountedRef.current) return
      setGames([])
      setError(LOAD_ERROR_MESSAGE)
    } finally {
      if (mountedRef.current) setLoading(false)
    }
  }, [ensureIcons])

  useEffect(() => {
    // Adia para um microtask: `loadGames` seta `loading` de forma síncrona e o
    // corpo do efeito não pode disparar setState direto. `loading` já nasce
    // `true`, e o `mountedRef` protege contra o unmount antes do microtask.
    void Promise.resolve().then(() => loadGames())
  }, [loadGames])

  // Backoff 1 s / 2 s / 4 s para ícones que voltaram `null` (máx. 3 no total).
  // Roda depois de cada resposta; tentativas e timers vêm de refs, então um
  // re-render qualquer não duplica nem perde o agendamento.
  useEffect(() => {
    if (loading || games.length === 0) return
    const retryIds = nextIconRetryIds(
      games,
      icons,
      iconAttempts.current,
      new Set(iconTimers.current.keys())
    )
    for (const id of retryIds) scheduleIconRetry(id)
  }, [loading, games, icons, scheduleIconRetry])

  const { runningIds } = useGamesRunning(games)

  return {
    games,
    icons,
    covers,
    banners,
    runningIds,
    loading,
    error,
    reload: loadGames,
    ensureIcons,
    ensureCovers,
    ensureBanners,
    refreshCover
  }
}
