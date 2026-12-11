import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { motion, AnimatePresence } from 'framer-motion'
import { entranceProps, exitProps, useReducedMotion } from '../lib/motion'
import {
  Gamepad2,
  Plus,
  ChevronDown,
  Search,
  FilePlus2,
  AlertTriangle,
  ListChecks,
  Trash2,
  Gauge
} from 'lucide-react'
import { Game, AddCustomGameResult } from '../types'
import { useGamesRunning } from '../hooks/useGamesRunning'
import { findMissingGameIds } from '../lib/games'
import { pruneSelected, toggleSelectAllVisible, toggleSelected } from '../lib/librarySelection'
import {
  nextIconRetryIds,
  pruneIconsForReload,
  requestIconsForIds,
  retryDelayForAttempt
} from '../lib/libraryIcons'
import {
  applyLibraryFilters,
  DEFAULT_LIBRARY_FILTERS,
  hasActiveLibraryFilters,
  type LibrarySort,
  type LibrarySourceFilter
} from '../lib/libraryFilter'
import {
  Badge,
  Button,
  Skeleton,
  Toast,
  EmptyState,
  ErrorState,
  LoadingState,
  SearchInput,
  Select
} from './ui'
import type { ToastKind } from './ui/Toast'
import { BibliotecaGrid } from './biblioteca/BibliotecaGrid'
import { BuscarJogosModal, BuscarJogosState } from './biblioteca/BuscarJogosModal'
import { CompatibilidadeJogoModal } from './biblioteca/CompatibilidadeJogoModal'
import { EditGameModal } from './biblioteca/EditGameModal'
import { RemoveGamesModal } from './biblioteca/RemoveGamesModal'
import { SaudeBiblioteca } from './biblioteca/SaudeBiblioteca'

interface LocalToast {
  id: number
  text: string
  // Tom do aviso: falha precisa sair como erro (ícone + role de alerta), não info.
  kind: ToastKind
}

interface BibliotecaProps {
  /**
   * Pedido do controle local para abrir o I CAN RUN? (task v1.4.5/03).
   * É um número de sequência; o componente abre uma vez e avisa o App para
   * limpar o pedido, evitando reabrir num remount.
   */
  openCanRunRequest?: number | null
  onCanRunRequestConsumed?: () => void
}

/**
 * Biblioteca de jogos do Kolnd Hub — página exclusiva para jogos instalados.
 * Os cards lançam o executável via `window.api.launchGame(id)` (spawn direto,
 * sem ProcessManager), então o contador de apps ativos do Hub não é afetado.
 * Se o jogo já estiver aberto, o launch foca a janela existente em vez de
 * abrir outra instância.
 */
export function Biblioteca({
  openCanRunRequest,
  onCanRunRequestConsumed
}: BibliotecaProps = {}): JSX.Element {
  // Movimento decorativo (entradas, menu, toast) vira fade curto com reduce.
  const reduced = useReducedMotion()
  const [games, setGames] = useState<Game[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [menuOpen, setMenuOpen] = useState(false)
  const [toast, setToast] = useState<LocalToast | null>(null)
  // Guarda contra reentrada enquanto o seletor/extração/salvamento está em curso.
  const [addingCustom, setAddingCustom] = useState(false)
  // Fluxo "Buscar jogos" (Steam + Epic Games + Minecraft Launcher): idle/importing/done.
  const [buscarJogos, setBuscarJogos] = useState<BuscarJogosState>({ phase: 'idle' })
  // Ícones por id: dataURL cacheada no estado do componente; `null` = sem ícone (fallback).
  const [icons, setIcons] = useState<Record<string, string | null>>({})
  const iconRequests = useRef<Set<string>>(new Set())
  // Retentativa com backoff: tentativas por id e timers pendentes.
  const iconRetryAttempts = useRef<Map<string, number>>(new Map())
  const iconRetryTimers = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map())
  // `true` enquanto o componente está montado. Respostas de IPC antigas NÃO
  // podem ser descartadas só porque o estado mudou (o cleanup de um efeito roda
  // a cada re-render e era o que deixava 9 de 10 ícones de fora).
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return (): void => {
      mountedRef.current = false
    }
  }, [])
  // Capas por id (T6): mesma cache em memória; `null` = sem capa (card usa ícone).
  const [covers, setCovers] = useState<Record<string, string | null>>({})
  const coverRequests = useRef<Set<string>>(new Set())
  // T9 — selo ".exe não encontrado": ids cujo executável não existe mais no disco.
  const [missingExes, setMissingExes] = useState<Set<string>>(new Set())
  // "Verificar de novo" da Saúde da biblioteca: token que refaz a checagem de exe.
  const [exeCheckToken, setExeCheckToken] = useState(0)
  const [exesChecking, setExesChecking] = useState(false)
  // Quais jogos estão com processo aberto (para habilitar o botão "Encerrar").
  const { runningIds, refresh: refreshRunning } = useGamesRunning(games)
  // T9 — jogo aberto no modal "Editar Game" (null = fechado).
  const [editing, setEditing] = useState<Game | null>(null)
  // Saúde da biblioteca: abre o modal já focado na seção de capa.
  const [editFocus, setEditFocus] = useState<'cover' | null>(null)
  // I CAN RUN? (feature 12): modal de consulta local, sem persistência.
  const [compatibilidadeOpen, setCompatibilidadeOpen] = useState(false)

  // Controle local (task v1.4.5/03): abre o mesmo modal do botão, sem clique
  // simulado. O pedido é uma sequência; consumir avisa o App para limpar.
  useEffect(() => {
    if (!openCanRunRequest) return
    // setState no effect é anti-pattern; usamos callback para evitar cascata
    const id = setTimeout(() => {
      setCompatibilidadeOpen(true)
      onCanRunRequestConsumed?.()
    }, 0)
    return () => clearTimeout(id)
  }, [openCanRunRequest, onCanRunRequestConsumed])
  // Remoção em lote: modo de seleção, ids marcados e confirmação destrutiva.
  const [selecting, setSelecting] = useState(false)
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set())
  // Alvo dedicado do painel de saúde; `null` = fluxo de seleção em lote.
  const [removeTargets, setRemoveTargets] = useState<Game[] | null>(null)
  const [removeModalOpen, setRemoveModalOpen] = useState(false)
  const [removing, setRemoving] = useState(false)
  // Filtros da Biblioteca (T3/T4) — só em memória, nunca persistidos.
  const [favoriteOnly, setFavoriteOnly] = useState(false)
  const [collectionFilter, setCollectionFilter] = useState('')
  const [collections, setCollections] = useState<string[]>([])
  const [search, setSearch] = useState('')
  const [source, setSource] = useState<LibrarySourceFilter>(DEFAULT_LIBRARY_FILTERS.source)
  const [missingOnly, setMissingOnly] = useState(false)
  const [sort, setSort] = useState<LibrarySort>(DEFAULT_LIBRARY_FILTERS.sort)

  // 6 s de auto-dismiss — o primitivo Toast cuida do timer e do fechar manual.
  const showToast = useCallback((text: string, kind: ToastKind = 'info'): void => {
    setToast({ id: Date.now(), text, kind })
  }, [])

  const loadGames = useCallback(async (): Promise<void> => {
    setLoading(true)
    setLoadError(null)
    try {
      const list = await window.api.getGames()
      setGames(list)
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Não foi possível carregar a biblioteca.')
    } finally {
      setLoading(false)
    }
  }, [])

  // Coleções existentes (chave `gameCollections`). Falha é silenciosa: os
  // filtros continuam funcionando com "Todas" e o modal ainda cria ao salvar.
  const loadCollections = useCallback(async (): Promise<void> => {
    try {
      setCollections(await window.api.getGameCollections())
    } catch {
      // Sem coleções no seletor; nada quebra.
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    const run = async (): Promise<void> => {
      await loadCollections()
      if (cancelled) return
    }
    void run()
    return (): void => {
      cancelled = true
    }
  }, [loadCollections])

  // Cancela timer e zera tentativas de um id (ícone trocado/removido).
  const clearIconRetry = useCallback((id: string): void => {
    const timer = iconRetryTimers.current.get(id)
    if (timer) clearTimeout(timer)
    iconRetryTimers.current.delete(id)
    iconRetryAttempts.current.delete(id)
  }, [])

  const clearAllIconRetries = useCallback((): void => {
    for (const timer of iconRetryTimers.current.values()) clearTimeout(timer)
    iconRetryTimers.current.clear()
    iconRetryAttempts.current.clear()
  }, [])

  // A lista aparece primeiro; o reparo/aquisição roda em segundo plano. Quando
  // termina, os `null` cacheados são descartados e re-pedidos (o main pode ter
  // materializado/extraído/adquirido o ícone nesse meio-tempo).
  const iconReloadDone = useRef(false)

  useEffect(() => {
    let cancelled = false
    const run = async (): Promise<void> => {
      await loadGames()
      if (cancelled) return
      if (!iconReloadDone.current) {
        iconReloadDone.current = true
        try {
          await window.api.reloadGameIcons()
        } catch {
          // Recarregar ícones é opcional — a lista deve abrir de qualquer jeito.
        }
        if (cancelled) return
        clearAllIconRetries()
        iconRequests.current.clear()
        // Re-pede null (sem ícone) e SVG gerado (upgrade para arte real).
        setIcons((prev) => pruneIconsForReload(prev))
      }
    }
    void run()
    return (): void => {
      cancelled = true
    }
  }, [loadGames, clearAllIconRetries])

  // T9 — verifica quais executáveis da biblioteca existem no disco e marca
  // os ids ausentes para o selo ".exe não encontrado" nos cards. O token de
  // refresh isola respostas antigas: só a requisição mais recente aplica.
  const exeCheckRequest = useRef(0)
  // Chave estável só de id + caminho: favoritar, renomear ou trocar coleção
  // não remexe o disco. Sem isso, cada `setGames` revalidava a biblioteca toda.
  const exeCheckKey = useMemo(
    () => games.map((game) => `${game.id} ${game.exePath}`).join('|'),
    [games]
  )
  // O efeito depende da chave (não do array), então precisa da lista mais
  // recente numa ref para montar o resultado sem reexecutar a checagem.
  // Declarada antes do efeito para rodar primeiro no mesmo commit.
  const gamesRef = useRef(games)
  useEffect(() => {
    gamesRef.current = games
  }, [games])
  useEffect(() => {
    let cancelled = false
    const requestId = exeCheckRequest.current + 1
    exeCheckRequest.current = requestId
    const list = gamesRef.current
    if (list.length === 0) {
      setMissingExes(new Set())
      setExesChecking(false)
      return
    }
    setExesChecking(true)
    window.api
      .checkGameExes(list.map((game) => game.exePath))
      .then((flags) => {
        if (cancelled || requestId !== exeCheckRequest.current) return
        setMissingExes(findMissingGameIds(gamesRef.current, flags))
        setExesChecking(false)
      })
      .catch(() => {
        // Sem verificação, não exibe selo nenhum — melhor do que falso positivo.
        if (cancelled || requestId !== exeCheckRequest.current) return
        setExesChecking(false)
      })
    return (): void => {
      cancelled = true
    }
  }, [exeCheckKey, exeCheckToken])

  // Descarta a dataURL cacheada de um jogo (ícone trocado/removido) e força
  // o `useEffect` de ícones a buscar a versão nova.
  const dropIconCache = useCallback(
    (id: string): void => {
      setIcons((prev) => {
        if (!(id in prev)) return prev
        const next = { ...prev }
        delete next[id]
        return next
      })
      iconRequests.current.delete(id)
      clearIconRetry(id)
    },
    [clearIconRetry]
  )

  const dropCoverCache = useCallback((id: string): void => {
    setCovers((prev) => {
      if (!(id in prev)) return prev
      const next = { ...prev }
      delete next[id]
      return next
    })
    coverRequests.current.delete(id)
  }, [])

  const openEdit = useCallback((game: Game): void => {
    setEditFocus(null)
    setEditing(game)
  }, [])

  // Mesmo modal, já focado na seção de capa ("Definir capa" do painel).
  const openCoverEdit = useCallback((game: Game): void => {
    setEditFocus('cover')
    setEditing(game)
  }, [])

  const closeEdit = useCallback((): void => {
    setEditing(null)
    setEditFocus(null)
  }, [])

  const handleRefreshExes = useCallback((): void => {
    setExeCheckToken((token) => token + 1)
  }, [])

  // Salvar/remover no modal: descarta o ícone cacheado, fecha e recarrega a grade.
  const handleSaved = useCallback(
    (id: string): void => {
      dropIconCache(id)
      dropCoverCache(id)
      setEditing(null)
      setEditFocus(null)
      void loadGames()
      // O modal também pode ter criado coleções novas.
      void loadCollections()
    },
    [dropIconCache, dropCoverCache, loadGames, loadCollections]
  )

  const handleRemoved = useCallback(
    (id: string): void => {
      dropIconCache(id)
      dropCoverCache(id)
      setEditing(null)
      setEditFocus(null)
      void loadGames()
    },
    [dropIconCache, dropCoverCache, loadGames]
  )

  // ── Remoção em lote (modo de seleção) ─────────────────────────────
  // Sai do modo e limpa a seleção (usado pelo botão "Sair da seleção").
  const exitSelectionMode = useCallback((): void => {
    setSelecting(false)
    setSelectedIds(new Set())
    setRemoveTargets(null)
    setRemoveModalOpen(false)
  }, [])

  const handleToggleSelectionMode = useCallback((): void => {
    if (selecting) exitSelectionMode()
    else setSelecting(true)
  }, [selecting, exitSelectionMode])

  // Handler estável: o card é `memo` (identidade não pode mudar a cada render).
  const handleToggleSelect = useCallback((game: Game): void => {
    setSelectedIds((prev) => toggleSelected(prev, game.id))
  }, [])

  const handleClearSelection = useCallback((): void => {
    setSelectedIds(new Set())
  }, [])

  // Alvo dedicado vindo do painel de saúde: não depende da seleção em lote e
  // sempre passa pelo mesmo modal de confirmação.
  const handlePanelRemove = useCallback((targets: Game[]): void => {
    if (targets.length === 0) return
    setRemoveTargets(targets)
    setRemoveModalOpen(true)
  }, [])

  const closeRemoveModal = useCallback((): void => {
    setRemoveModalOpen(false)
    setRemoveTargets(null)
  }, [])

  // Confirmar o modal: um único IPC remove todos. O alvo efetivo é
  // `removeTargets` (painel de saúde) ou a seleção em lote — nunca os dois.
  // Na falha o alvo/modo continuam coerentes para o usuário tentar de novo.
  const handleConfirmRemoveSelected = useCallback(async (): Promise<void> => {
    // Lote: exatamente `selectedIds` (comportamento anterior preservado).
    // Painel: exatamente o alvo confirmado no modal.
    const ids = removeTargets ? removeTargets.map((game) => game.id) : [...selectedIds]
    if (removing || ids.length === 0) return
    setRemoving(true)
    try {
      const result = await window.api.removeGames(ids)
      if (!result.success) {
        setRemoveModalOpen(false)
        setRemoveTargets(null)
        showToast(result.error ?? 'Não foi possível remover os jogos.', 'error')
        return
      }
      const removedIds = result.removed ?? ids
      for (const id of removedIds) {
        dropIconCache(id)
        dropCoverCache(id)
      }
      const removedGames = games.filter((game) => removedIds.includes(game.id))
      setRemoveModalOpen(false)
      setRemoveTargets(null)
      // Remoção vinda do painel não mexe na seleção em lote do usuário.
      if (removeTargets === null) {
        setSelecting(false)
        setSelectedIds(new Set())
      }
      void loadGames()
      // Coleções podem ter ficado sem jogos; recarrega o seletor de filtros.
      void loadCollections()
      showToast(
        removedIds.length === 1
          ? `Jogo removido: ${removedGames[0]?.name ?? 'jogo'}`
          : `${removedIds.length} jogos removidos da biblioteca`
      )
    } catch (err) {
      setRemoveModalOpen(false)
      setRemoveTargets(null)
      showToast(err instanceof Error ? err.message : 'Não foi possível remover os jogos.', 'error')
    } finally {
      setRemoving(false)
    }
  }, [
    removing,
    removeTargets,
    selectedIds,
    games,
    dropIconCache,
    dropCoverCache,
    loadGames,
    loadCollections,
    showToast
  ])

  // A lista recarregou (ex.: jogo removido em outra tela): poda ids que não
  // existem mais. `pruneSelected` devolve a mesma instância quando nada muda.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setSelectedIds((prev) =>
      pruneSelected(
        prev,
        games.map((game) => game.id)
      )
    )
  }, [games])

  // Estrela do card: patch `favorite` na whitelist do main. Handler estável —
  // o card é `memo`, então a identidade não pode mudar a cada render.
  const handleToggleFavorite = useCallback(
    async (game: Game): Promise<void> => {
      const next = game.favorite !== true
      try {
        const result = await window.api.updateGame(game.id, { favorite: next })
        if (!result.success) {
          showToast(result.error ?? 'Não foi possível atualizar o favorito.', 'error')
          return
        }
        setGames((prev) =>
          prev.map((item) => (item.id === game.id ? { ...item, favorite: next } : item))
        )
      } catch (err) {
        showToast(
          err instanceof Error ? err.message : 'Não foi possível atualizar o favorito.',
          'error'
        )
      }
    },
    [showToast]
  )

  // Busca os ícones dos jogos que ainda não têm um cacheado. Cada id é
  // solicitado no máximo uma vez por montagem (iconRequests). A aplicação da
  // resposta usa `mountedRef` — re-render nenhum descarta as respostas em voo.
  useEffect(() => {
    const pendingIds = games
      .filter((game) => !(game.id in icons) && !iconRequests.current.has(game.id))
      .map((game) => game.id)
    if (pendingIds.length === 0) return
    for (const id of pendingIds) iconRequests.current.add(id)

    void requestIconsForIds(pendingIds, {
      fetchIcon: (id) => window.api.getGameIcon(id),
      apply: (id, dataUrl) => {
        if (dataUrl) clearIconRetry(id)
        setIcons((prev) => ({ ...prev, [id]: dataUrl }))
      },
      onSettled: (id, dataUrl) => {
        // Falha/ausência: libera o id para uma nova tentativa (backoff).
        if (!dataUrl) iconRequests.current.delete(id)
      },
      isMounted: () => mountedRef.current
    })
  }, [games, icons, clearIconRetry])

  // Retentativa com backoff (1 s, 2 s, 4 s) para ids que voltaram `null`.
  const scheduleIconRetry = useCallback((id: string): void => {
    if (iconRetryTimers.current.has(id)) return
    const attempt = (iconRetryAttempts.current.get(id) ?? 0) + 1
    const delay = retryDelayForAttempt(attempt)
    if (delay === null) return
    iconRetryAttempts.current.set(id, attempt)
    const timer = setTimeout(() => {
      iconRetryTimers.current.delete(id)
      window.api
        .getGameIcon(id)
        .then((dataUrl) => {
          if (!mountedRef.current) return
          if (dataUrl) iconRetryAttempts.current.delete(id)
          setIcons((prev) => {
            if (!dataUrl) return { ...prev, [id]: null }
            return prev[id] === dataUrl ? prev : { ...prev, [id]: dataUrl }
          })
        })
        .catch(() => {
          if (!mountedRef.current) return
          setIcons((prev) => ({ ...prev, [id]: null }))
        })
    }, delay)
    iconRetryTimers.current.set(id, timer)
  }, [])

  useEffect(() => {
    if (loading) return
    const retryIds = nextIconRetryIds(
      games,
      icons,
      iconRetryAttempts.current,
      new Set(iconRetryTimers.current.keys())
    )
    for (const id of retryIds) scheduleIconRetry(id)
  }, [loading, games, icons, scheduleIconRetry])

  // Cancela todos os timers ao desmontar (sem setState depois).
  useEffect(() => () => clearAllIconRetries(), [clearAllIconRetries])

  // Capas: mesma estratégia dos ícones (mountedRef + liberação em falha).
  useEffect(() => {
    const pendingIds = games
      .filter((game) => !(game.id in covers) && !coverRequests.current.has(game.id))
      .map((game) => game.id)
    if (pendingIds.length === 0) return
    for (const id of pendingIds) coverRequests.current.add(id)

    void requestIconsForIds(pendingIds, {
      fetchIcon: (id) => window.api.getGameCover(id),
      apply: (id, dataUrl) => {
        setCovers((prev) => ({ ...prev, [id]: dataUrl }))
      },
      onSettled: (id, dataUrl) => {
        if (!dataUrl) coverRequests.current.delete(id)
      },
      // Falha de leitura = desconhecido: só `null` (sucesso sem capa) entra no
      // cache e vira "sem capa" na Saúde da biblioteca.
      keepUnknownOnError: true,
      isMounted: () => mountedRef.current
    })
  }, [games, covers])

  const handleLaunch = useCallback(
    async (game: Game): Promise<void> => {
      const result = await window.api.launchGame(game.id)
      if (!result.ok) {
        showToast(
          `Não foi possível iniciar ${game.name}: ${result.error ?? 'erro desconhecido'}`,
          'error'
        )
        return
      }
      showToast(
        result.focused
          ? `${game.name} já está aberto — trazendo a janela para frente.`
          : result.alreadyRunning
            ? `${game.name} já está em execução — aguarde a janela.`
            : `Iniciando ${game.name}…`
      )
      void refreshRunning()
    },
    [showToast, refreshRunning]
  )

  // Encerramento pelo Hub (botão só fica habilitado com o jogo aberto).
  const handleGameStopped = useCallback(
    (game: Game, result: { ok: boolean; error?: string }): void => {
      showToast(
        result.ok
          ? `Encerrando ${game.name}…`
          : `Não foi possível encerrar ${game.name}: ${result.error ?? 'erro desconhecido'}`,
        result.ok ? 'info' : 'error'
      )
      void refreshRunning()
    },
    [showToast, refreshRunning]
  )

  // "Jogo Personalizado" (T8): abre o seletor nativo filtrado para .exe,
  // o main deriva o nome/extrai o ícone/persiste via `games:add-custom`,
  // a grade recarrega e um toast confirma. Cancelar o seletor não tem efeito.
  const handleAddCustom = useCallback(async (): Promise<void> => {
    setMenuOpen(false)
    if (addingCustom) return
    setAddingCustom(true)
    try {
      const picked = await window.api.pickAppPath(
        'file',
        undefined,
        'Selecione o executável do jogo'
      )
      if (!picked.success) {
        // Cancelado pelo usuário: nada acontece (sem toast de erro).
        if (picked.error) showToast(`Não foi possível escolher o arquivo: ${picked.error}`, 'error')
        return
      }
      if (!picked.path) return
      const result: AddCustomGameResult = await window.api.addCustomGame(picked.path)
      if (!result.success) {
        showToast(result.error ?? 'Não foi possível adicionar o jogo.', 'error')
        return
      }
      await loadGames()
      showToast(
        `Jogo adicionado à sua biblioteca: ${result.name ?? 'jogo personalizado'}`,
        'success'
      )
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Não foi possível adicionar o jogo.', 'error')
    } finally {
      setAddingCustom(false)
    }
  }, [addingCustom, loadGames, showToast])

  // Busca jogos instalados em todas as fontes suportadas (Steam, Epic Games e
  // Minecraft Launcher): fecha o menu, abre o modal em "Procurando…" com
  // progresso por fonte/cancelamento e recarrega a grade ao terminar (inclusive
  // quando o usuário cancela depois de alguns jogos já terem sido importados).
  const handleFindGames = useCallback(async (): Promise<void> => {
    setMenuOpen(false)
    setBuscarJogos({ phase: 'importing', progress: null, cancelling: false })
    const unsubscribe = window.api.onImportGamesProgress((progress) => {
      setBuscarJogos((current) =>
        current.phase === 'importing' ? { ...current, progress } : current
      )
    })
    try {
      const result = await window.api.importGames()
      setBuscarJogos({ phase: 'done', result })
      if (result.ok || result.imported > 0) void loadGames()
    } catch (err) {
      setBuscarJogos({
        phase: 'done',
        result: {
          ok: false,
          sources: [],
          imported: 0,
          error: err instanceof Error ? err.message : 'Não foi possível buscar os jogos.'
        }
      })
    } finally {
      unsubscribe()
    }
  }, [loadGames])

  // Cancelamento cooperativo: o main termina a fonte atual e não inicia as
  // próximas. Falha no IPC não trava a UI — a busca simplesmente segue.
  const cancelFindGames = useCallback((): void => {
    setBuscarJogos((current) =>
      current.phase === 'importing' ? { ...current, cancelling: true } : current
    )
    void window.api.cancelImportGames().catch(() => undefined)
  }, [])

  const closeFindGames = useCallback((): void => {
    // Durante a importação o fechamento fica bloqueado; para parar, use "Cancelar".
    setBuscarJogos((current) => (current.phase === 'importing' ? current : { phase: 'idle' }))
  }, [])

  // Filtros em memória (T3/T4). A busca ignora acento/caixa; coleção compara
  // sem diferenciar caixa. "Sem executável" usa o conjunto já calculado.
  const filterState = {
    search,
    source,
    collection: collectionFilter,
    missingOnly,
    sort
  }
  const filteredByLib = applyLibraryFilters(games, filterState, missingExes)
  const visibleGames = favoriteOnly
    ? filteredByLib.filter((game) => game.favorite === true)
    : filteredByLib
  const selectedGames = games.filter((game) => selectedIds.has(game.id))
  const filtersActive = favoriteOnly || hasActiveLibraryFilters(filterState)
  const clearFilters = (): void => {
    setFavoriteOnly(false)
    setCollectionFilter('')
    setSearch('')
    setSource(DEFAULT_LIBRARY_FILTERS.source)
    setMissingOnly(false)
    setSort(DEFAULT_LIBRARY_FILTERS.sort)
  }

  return (
    <div className="max-w-7xl mx-auto space-y-6">
      {/* ── Header ─────────────────────────────────── */}
      <motion.div
        {...entranceProps(reduced, { y: -10 })}
        className="flex flex-col md:flex-row md:items-center justify-between gap-4"
      >
        <div>
          <h2 className="text-[28px] font-bold leading-9 tracking-tight text-ink-primary md:text-[32px] md:leading-10">
            Biblioteca
          </h2>
          <p className="mt-0.5 text-[13px] text-ink-secondary">
            Seus jogos instalados, num só lugar
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <Badge tone="neutral" className="px-3 py-1 text-[11px]">
            <Gamepad2 size={12} aria-hidden="true" />
            <span className="tnum">
              {games.length} {games.length === 1 ? 'jogo' : 'jogos'}
            </span>
          </Badge>

          {/* ── I CAN RUN? (feature 12; rota/testid originais) ── */}
          <Button
            variant="secondary"
            onClick={() => setCompatibilidadeOpen(true)}
            data-testid="biblioteca-compatibilidade"
          >
            <Gauge size={16} aria-hidden="true" />I CAN RUN?
          </Button>

          {/* ── Modo de seleção em lote ──────────────── */}
          <Button
            variant="secondary"
            onClick={handleToggleSelectionMode}
            aria-pressed={selecting}
            data-testid="biblioteca-select-toggle"
            disabled={loading || Boolean(loadError) || games.length === 0}
          >
            <ListChecks size={16} aria-hidden="true" />
            Selecionar
          </Button>

          {/* ── Botão "Adicionar Games" + menu ───────── */}
          <div className="relative">
            <Button
              variant="primary"
              onClick={() => setMenuOpen((open) => !open)}
              aria-haspopup="menu"
              aria-expanded={menuOpen}
            >
              <Plus size={16} aria-hidden="true" />
              Adicionar Games
              <ChevronDown
                size={14}
                aria-hidden="true"
                className={`transition-transform duration-2 ease-standard ${menuOpen ? 'rotate-180' : ''}`}
              />
            </Button>

            <AnimatePresence>
              {menuOpen && (
                <>
                  {/* Overlay para fechar ao clicar fora do menu */}
                  <button
                    type="button"
                    aria-label="Fechar menu"
                    className="fixed inset-0 z-10 cursor-default bg-transparent"
                    onClick={() => setMenuOpen(false)}
                  />
                  <motion.div
                    role="menu"
                    {...entranceProps(reduced, { y: -6, scale: 0.96 }, { duration: 0.15 })}
                    exit={exitProps(reduced, { y: -6, scale: 0.96 })}
                    className="absolute right-0 z-dropdown mt-2 w-72 overflow-hidden rounded-card border border-[var(--border-subtle)] bg-surface-1 shadow-elevation-3"
                  >
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => void handleFindGames()}
                      className="flex w-full items-center gap-3 px-4 py-3 text-left text-sm text-ink-primary transition-colors duration-1 ease-standard hover:bg-surface-2"
                    >
                      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-control border border-[var(--border-subtle)] bg-surface-2">
                        <Search size={16} aria-hidden="true" className="text-ink-secondary" />
                      </span>
                      <span className="min-w-0">
                        <span className="block font-medium">Buscar jogos</span>
                        <span className="mt-0.5 block text-[11px] text-ink-tertiary">
                          Procura jogos instalados na Steam, Epic Games e Minecraft Launcher
                        </span>
                      </span>
                    </button>
                    <div aria-hidden="true" className="h-px bg-[var(--border-subtle)]" />
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => void handleAddCustom()}
                      className="flex w-full items-center gap-3 px-4 py-3 text-left text-sm text-ink-primary transition-colors duration-1 ease-standard hover:bg-surface-2"
                    >
                      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-control border border-[var(--border-subtle)] bg-surface-2">
                        <FilePlus2 size={16} aria-hidden="true" className="text-ink-secondary" />
                      </span>
                      <span className="min-w-0">
                        <span className="block font-medium">Jogo Personalizado</span>
                        <span className="mt-0.5 block text-[11px] text-ink-tertiary">
                          Escolha um executável (.exe) no seu PC
                        </span>
                      </span>
                    </button>
                  </motion.div>
                </>
              )}
            </AnimatePresence>
          </div>
        </div>
      </motion.div>

      {/* ── Saúde da biblioteca (local, sem UAC e sem rede) ── */}
      {!loading && !loadError && games.length > 0 && (
        <SaudeBiblioteca
          games={games}
          covers={covers}
          missingExes={missingExes}
          runningIds={runningIds}
          exesChecking={exesChecking}
          onRefreshExes={handleRefreshExes}
          onEdit={openEdit}
          onDefineCover={openCoverEdit}
          onRemove={handlePanelRemove}
          onFindGames={() => void handleFindGames()}
        />
      )}

      {/* ── Filtros da Biblioteca (T3/T4) ───────────── */}
      {!loading && !loadError && games.length > 0 && (
        <div
          role="group"
          aria-label="Filtros da biblioteca"
          className="flex flex-col gap-3 rounded-card border border-[var(--border-subtle)] bg-surface-1 p-3"
        >
          <div className="flex flex-col gap-3 lg:flex-row lg:items-center">
            <div className="w-full lg:max-w-xs">
              <SearchInput
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="Buscar por nome…"
                aria-label="Buscar jogos por nome"
              />
            </div>

            <div className="flex w-fit items-center gap-1 rounded-control border border-[var(--border-subtle)] bg-surface-sunken p-1">
              {(
                [
                  { value: false, label: 'Todos' },
                  { value: true, label: 'Favoritos' }
                ] as const
              ).map((option) => (
                <button
                  key={option.label}
                  type="button"
                  aria-pressed={favoriteOnly === option.value}
                  onClick={() => setFavoriteOnly(option.value)}
                  className={`rounded-sm px-3 py-1.5 text-xs font-semibold transition-colors duration-1 ease-standard ${
                    favoriteOnly === option.value
                      ? 'bg-surface-3 text-ink-primary'
                      : 'text-ink-secondary hover:text-ink-primary'
                  }`}
                >
                  {option.label}
                </button>
              ))}
            </div>

            <div className="w-full sm:w-52">
              <Select
                aria-label="Filtrar por coleção"
                value={collectionFilter}
                onChange={(event) => setCollectionFilter(event.target.value)}
              >
                <option value="">Todas as coleções</option>
                {collections.map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </Select>
            </div>

            <div className="w-full sm:w-44">
              <Select
                aria-label="Filtrar por origem"
                value={source}
                onChange={(event) => setSource(event.target.value as LibrarySourceFilter)}
              >
                <option value="all">Todas as origens</option>
                <option value="steam">Steam</option>
                <option value="epic">Epic Games</option>
                <option value="minecraft">Minecraft</option>
                <option value="custom">Personalizado</option>
              </Select>
            </div>

            <div className="w-full sm:w-48">
              <Select
                aria-label="Ordenar jogos"
                value={sort}
                onChange={(event) => setSort(event.target.value as LibrarySort)}
              >
                <option value="name-asc">Nome A–Z</option>
                <option value="name-desc">Nome Z–A</option>
                <option value="playtime-desc">Tempo de jogo</option>
                <option value="recent">Mais recentes</option>
              </Select>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              aria-pressed={missingOnly}
              onClick={() => setMissingOnly((value) => !value)}
              className={`inline-flex items-center gap-1.5 rounded-pill border px-3 py-1.5 text-xs font-semibold transition-colors duration-1 ease-standard ${
                missingOnly
                  ? 'border-warn-border bg-warn-bg text-warn'
                  : 'border-[var(--border-subtle)] bg-surface-2 text-ink-secondary hover:border-[var(--border-strong)] hover:text-ink-primary'
              }`}
            >
              <AlertTriangle size={12} aria-hidden="true" />
              Sem executável
            </button>

            {filtersActive && (
              <Button variant="ghost" size="sm" onClick={clearFilters}>
                Limpar filtros
              </Button>
            )}

            <span className="tnum ml-auto text-[11px] text-ink-tertiary">
              {visibleGames.length} de {games.length} {games.length === 1 ? 'jogo' : 'jogos'}
            </span>
          </div>
        </div>
      )}

      {/* ── Barra de seleção em lote ────────────────── */}
      {selecting && !loading && !loadError && games.length > 0 && (
        <div
          role="region"
          aria-label="Seleção da biblioteca"
          data-testid="biblioteca-selection-bar"
          className="flex flex-col gap-3 rounded-card border border-accent-border bg-accent-muted p-3 sm:flex-row sm:items-center sm:justify-between"
        >
          <span className="text-sm font-semibold text-ink-primary">
            {selectedIds.size} {selectedIds.size === 1 ? 'selecionado' : 'selecionados'}
          </span>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="secondary"
              size="sm"
              data-testid="biblioteca-select-all"
              onClick={() =>
                setSelectedIds((prev) =>
                  toggleSelectAllVisible(
                    prev,
                    visibleGames.map((game) => game.id)
                  )
                )
              }
              disabled={visibleGames.length === 0}
            >
              <ListChecks size={14} aria-hidden="true" />
              {visibleGames.length !== games.length
                ? `Selecionar todos (${visibleGames.length} visíveis)`
                : 'Selecionar todos'}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              data-testid="biblioteca-clear-selection"
              onClick={handleClearSelection}
              disabled={selectedIds.size === 0}
            >
              Limpar seleção
            </Button>
            <Button
              variant="danger"
              size="sm"
              data-testid="biblioteca-remove-selected"
              onClick={() => {
                setRemoveTargets(null)
                setRemoveModalOpen(true)
              }}
              disabled={selectedIds.size === 0}
            >
              <Trash2 size={14} aria-hidden="true" />
              Remover selecionados
            </Button>
            <Button variant="ghost" size="sm" onClick={exitSelectionMode}>
              Sair da seleção
            </Button>
          </div>
        </div>
      )}

      {/* ── Estados ────────────────────────────────── */}
      {loading ? (
        <div aria-busy="true" className="flex flex-col gap-6">
          <LoadingState label="Carregando sua biblioteca…" className="pb-0" />
          {/* Grade fantasma — skeleton dos tiles, mesmo layout da grade real */}
          <div
            aria-hidden="true"
            className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5"
          >
            {Array.from({ length: 10 }, (_, index) => (
              <div
                key={index}
                className="flex flex-col items-center gap-3 rounded-card border border-[var(--border-subtle)] bg-surface-1 p-5 pt-6"
              >
                <Skeleton rounded="control" className="h-24 w-24" />
                <Skeleton rounded="sm" className="h-4 w-4/5" />
                <div className="flex gap-2">
                  <Skeleton rounded="pill" className="h-5 w-20" />
                  <Skeleton rounded="pill" className="h-5 w-16" />
                </div>
              </div>
            ))}
          </div>
        </div>
      ) : loadError ? (
        <ErrorState
          title="Não foi possível carregar sua biblioteca."
          message={loadError ?? 'Tente novamente em instantes.'}
          onRetry={() => void loadGames()}
        />
      ) : games.length === 0 ? (
        <EmptyState
          icon={Gamepad2}
          tone="accent"
          title="Sua biblioteca está vazia"
          hint={
            <>
              Clique em <span className="font-semibold text-ink-primary">Adicionar Games</span> para
              começar
            </>
          }
          action={
            <Button variant="primary" onClick={() => setMenuOpen(true)}>
              <Plus size={16} aria-hidden="true" />
              Adicionar Games
            </Button>
          }
          className="p-16"
        />
      ) : visibleGames.length === 0 ? (
        <EmptyState
          icon={Gamepad2}
          tone="muted"
          title="Nenhum jogo neste filtro"
          hint="Ajuste a busca/coleção ou limpe os filtros para ver a biblioteca inteira."
          action={
            <Button variant="secondary" onClick={clearFilters}>
              Limpar filtros
            </Button>
          }
        />
      ) : (
        /* ── Grade de jogos ─────────────────────────── */
        <BibliotecaGrid
          games={visibleGames}
          icons={icons}
          covers={covers}
          runningIds={runningIds}
          missingExes={missingExes}
          selectable={selecting}
          selectedIds={selectedIds}
          onToggleSelect={handleToggleSelect}
          onLaunch={handleLaunch}
          onEdit={openEdit}
          onToggleFavorite={handleToggleFavorite}
          onStopped={handleGameStopped}
        />
      )}

      {/* ── Modal "Buscar jogos" (Steam + Epic Games + Minecraft Launcher) ── */}
      <BuscarJogosModal state={buscarJogos} onClose={closeFindGames} onCancel={cancelFindGames} />

      {/* ── Modal "I CAN RUN?" (base local) ────────────────────────────── */}
      {compatibilidadeOpen && (
        <CompatibilidadeJogoModal onClose={() => setCompatibilidadeOpen(false)} />
      )}

      {/* ── Modal "Editar Game" (T9) ────────────────────── */}
      <AnimatePresence>
        {editing && (
          <EditGameModal
            key={`${editing.id}:${editing.addedAt}`}
            game={editing}
            currentIcon={icons[editing.id] ?? null}
            currentCover={covers[editing.id] ?? null}
            exeMissing={missingExes.has(editing.id)}
            initialSection={editFocus === 'cover' ? 'cover' : undefined}
            showToast={showToast}
            onClose={closeEdit}
            onSaved={handleSaved}
            onRemoved={handleRemoved}
          />
        )}
      </AnimatePresence>

      {/* ── Modal "Remover jogos" (remoção em lote) ──────── */}
      {removeModalOpen && (
        <RemoveGamesModal
          games={removeTargets ?? selectedGames}
          runningIds={runningIds}
          removing={removing}
          onCancel={closeRemoveModal}
          onConfirm={() => void handleConfirmRemoveSelected()}
        />
      )}

      {/* ── Toast local (primitivo Toast; coexiste com o toast global do App) ── */}
      {toast && (
        <Toast
          key={toast.id}
          kind={toast.kind}
          message={toast.text}
          duration={6000}
          onClose={() => setToast(null)}
        />
      )}
    </div>
  )
}
