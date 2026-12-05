import { Notification } from 'electron'
import type { BrowserWindow } from 'electron'
import {
  defaultGameSuspensionSkipped,
  normalizeGameSuspensionPrefs,
  type GameSuspensionPrefs,
  type GameSuspensionSession,
  type GameSuspensionSkippedCounts,
  type GameSuspensionSkippedKind,
  type GameSuspensionStatus
} from '../shared/gameSuspension'
import { getGameSuspensionPrefs, getStoredGames } from './store'
import { logger } from './logger'
import { buildRunningGamesMap, type RunningGameCandidate } from './games/running'
import type { PlaytimeProcess } from './games/playtime'
import {
  registerProcessConsumer,
  subscribeProcessWatch,
  subscribeProcessWatchErrors
} from './processWatch'
import { isAnyUninstallInProgress } from './uninstall/shared'
import { shouldSuppressHubNotification } from './focusMode'

/**
 * Motor da suspensão de tarefas automáticas durante o jogo.
 *
 * A fonte de "jogo rodando" é o MESMO snapshot do `processWatch` (sem segundo
 * timer e sem segundo polling): quando a preferência está ligada, o main
 * registra um consumidor próprio de 30 s e assina os snapshots. Entrar/sair é
 * por borda; snapshots repetidos não emitem nada. Nenhum trabalho em andamento
 * é abortado — os jobs reais só consultam `isGameSuspended()`/recordSkippedWork
 * e deixam de iniciar novos ciclos.
 */

export const GAME_SUSPENSION_POLL_MS = 30_000
export const GAME_SUSPENSION_MAX_LIST_FAILURES = 3
const CONSUMER_ID = 'game-suspension'

export interface GameSuspensionDeps {
  getPrefs: () => GameSuspensionPrefs
  getGames: () => readonly RunningGameCandidate[]
  now: () => number
  onEnter?: (status: GameSuspensionStatus) => void
  onExit?: (status: GameSuspensionStatus) => void
  notify?: () => void
  emit?: (status: GameSuspensionStatus) => void
  isUninstallInProgress: () => boolean
  recordSkipped?: (kind: GameSuspensionSkippedKind) => void
}

export interface GameSuspension {
  handleProcesses: (processes: PlaytimeProcess[]) => void
  handleListError: (error: unknown) => void
  applyPrefs: () => void
  getStatus: () => GameSuspensionStatus
  isSuspended: () => boolean
  recordSkipped: (kind: GameSuspensionSkippedKind) => void
  stop: () => void
}

function copySkipped(counts: GameSuspensionSkippedCounts): GameSuspensionSkippedCounts {
  return { 'ram-auto': counts['ram-auto'], saude: counts.saude }
}

export function createGameSuspension(deps: GameSuspensionDeps): GameSuspension {
  let suspended = false
  let since: string | null = null
  let gameCount = 0
  let skipped = defaultGameSuspensionSkipped()
  let lastSession: GameSuspensionSession | null = null
  let consecutiveListFailures = 0

  function prefs(): GameSuspensionPrefs {
    return normalizeGameSuspensionPrefs(deps.getPrefs())
  }

  function getStatus(): GameSuspensionStatus {
    return {
      prefs: prefs(),
      suspended,
      since,
      gameCount,
      skipped: copySkipped(skipped),
      lastSession
    }
  }

  function enter(countNow: number): void {
    suspended = true
    since = new Date(deps.now()).toISOString()
    gameCount = countNow
    consecutiveListFailures = 0
    skipped = defaultGameSuspensionSkipped()
    logger.info(
      'gameSuspension',
      `Suspensão de tarefas iniciada durante o jogo (${countNow} jogo(s) em execução).`
    )
    if (prefs().notifyOnEnter && !deps.isUninstallInProgress()) deps.notify?.()
    const status = getStatus()
    deps.onEnter?.(status)
    deps.emit?.(status)
  }

  function exit(): void {
    if (!suspended) return
    const now = deps.now()
    const endedAt = new Date(now).toISOString()
    const startedAt = since ?? endedAt
    const durationMinutes = Math.max(0, Math.round((now - Date.parse(startedAt)) / 60_000) || 0)
    const session: GameSuspensionSession = {
      startedAt,
      endedAt,
      skipped: copySkipped(skipped)
    }
    lastSession = session
    suspended = false
    since = null
    gameCount = 0
    skipped = defaultGameSuspensionSkipped()
    logger.info(
      'gameSuspension',
      `Suspensão encerrada após ${durationMinutes} min (${session.skipped['ram-auto']} limpeza(s) de RAM evitada(s), ${session.skipped.saude} amostra(s) de saúde adiada(s)).`
    )
    const status = getStatus()
    deps.onExit?.(status)
    deps.emit?.(status)
  }

  return {
    handleProcesses(processes: PlaytimeProcess[]): void {
      if (!prefs().enabled) {
        // Desligado: encerra uma suspensão ativa, zera a contagem e NEM calcula
        // o mapa de jogos (economia de trabalho quando a feature está off).
        gameCount = 0
        if (suspended) exit()
        consecutiveListFailures = 0
        return
      }

      consecutiveListFailures = 0
      // Desinstalação em andamento: nunca suspende e encerra uma suspensão
      // ativa antes de tocar em qualquer job (o fluxo destrutivo manda).
      if (suspended && deps.isUninstallInProgress()) {
        exit()
        return
      }
      const games = deps.getGames()
      const ids = new Set(games.map((game) => game.id))
      const running = buildRunningGamesMap(processes, games, ids)
      const countNow = Object.values(running).filter(Boolean).length
      gameCount = countNow

      if (countNow > 0) {
        if (!suspended && !deps.isUninstallInProgress()) enter(countNow)
        return
      }
      if (suspended) exit()
    },

    handleListError(_error: unknown): void {
      consecutiveListFailures += 1
      if (consecutiveListFailures < GAME_SUSPENSION_MAX_LIST_FAILURES) return
      consecutiveListFailures = 0
      if (!suspended) return
      logger.warn(
        'gameSuspension',
        'não foi possível confirmar o fim do jogo; encerrando a suspensão por segurança'
      )
      exit()
    },

    applyPrefs(): void {
      if (prefs().enabled) return
      gameCount = 0
      if (suspended) exit()
    },

    getStatus,

    isSuspended(): boolean {
      return suspended
    },

    recordSkipped(kind: GameSuspensionSkippedKind): void {
      if (!suspended) return
      skipped[kind] += 1
      deps.recordSkipped?.(kind)
    },

    stop(): void {
      // Saída do app: desmonta sem emitir "retomada" para a UI.
      suspended = false
      since = null
      gameCount = 0
      skipped = defaultGameSuspensionSkipped()
      lastSession = null
      consecutiveListFailures = 0
    }
  }
}

/* ── Instância de produção (uma por processo main) ───────────────── */

interface GameSuspensionContext {
  getMainWindow: () => BrowserWindow | null
}

let engine: GameSuspension | null = null
let context: GameSuspensionContext | null = null
let unsubscribeSnapshots: (() => void) | null = null
let unsubscribeErrors: (() => void) | null = null
let unsubscribeConsumer: (() => void) | null = null
const changeListeners = new Set<(status: GameSuspensionStatus) => void>()

function broadcast(status: GameSuspensionStatus): void {
  for (const listener of [...changeListeners]) {
    try {
      listener(status)
    } catch (error) {
      logger.warn('gameSuspension', 'listener de mudança falhou', error)
    }
  }
  const window = context?.getMainWindow()
  if (!window || window.isDestroyed()) return
  try {
    window.webContents.send('game-suspension:change', status)
  } catch {
    // Janela fechando entre a checagem e o envio: nada a fazer.
  }
}

/** Notificação opt-in, silenciosa e uma vez por sessão (suprimida em uninstall/foco). */
function notifyEntry(): void {
  if (isAnyUninstallInProgress()) return
  if (shouldSuppressHubNotification()) return
  try {
    if (!Notification.isSupported()) return
    new Notification({
      title: 'Kolnd Hub',
      body: 'Tarefas automáticas pausadas durante o jogo. O Hub retoma ao fechar o jogo.',
      silent: true
    }).show()
  } catch (error) {
    logger.warn('gameSuspension', 'falha ao notificar início da suspensão', error)
  }
}

/** Liga o motor ao agendador único. Falha de assinatura só loga (não derruba o app). */
export function startGameSuspension(ctx: GameSuspensionContext): void {
  if (engine) return
  context = ctx
  engine = createGameSuspension({
    getPrefs: getGameSuspensionPrefs,
    getGames: () => getStoredGames(),
    now: () => Date.now(),
    notify: notifyEntry,
    emit: broadcast,
    isUninstallInProgress: isAnyUninstallInProgress
  })

  try {
    unsubscribeSnapshots = subscribeProcessWatch((processes) => {
      engine?.handleProcesses(processes)
    })
    unsubscribeErrors = subscribeProcessWatchErrors((error) => {
      engine?.handleListError(error)
    })
  } catch (error) {
    logger.warn(
      'gameSuspension',
      'agendador de processos indisponível; seguindo sem detecção',
      error
    )
  }

  applyGameSuspensionPrefs()
}

/**
 * Aplica a preferência no consumidor do `processWatch`.
 *
 * Ligado: registra o consumidor de 30 s UMA vez (idempotente). Desligado:
 * desregistra e encerra uma suspensão ativa. O agendador já está iniciado
 * neste ponto; se não estiver, só loga e segue.
 */
export function applyGameSuspensionPrefs(): void {
  if (!engine) return
  const prefs = getGameSuspensionPrefs()

  if (prefs.enabled && !unsubscribeConsumer) {
    try {
      unsubscribeConsumer = registerProcessConsumer(CONSUMER_ID, GAME_SUSPENSION_POLL_MS)
    } catch (error) {
      unsubscribeConsumer = null
      logger.warn(
        'gameSuspension',
        'não foi possível registrar o consumidor; seguindo sem detecção',
        error
      )
    }
  } else if (!prefs.enabled && unsubscribeConsumer) {
    unsubscribeConsumer()
    unsubscribeConsumer = null
  }

  engine.applyPrefs()
}

/** Desmonta o motor no `before-quit` — sem emitir retomada. */
export function stopGameSuspension(): void {
  unsubscribeSnapshots?.()
  unsubscribeSnapshots = null
  unsubscribeErrors?.()
  unsubscribeErrors = null
  unsubscribeConsumer?.()
  unsubscribeConsumer = null
  engine?.stop()
  engine = null
  context = null
  changeListeners.clear()
}

/** Gate único consultado pelos jobs automáticos (ex.: amostrador de saúde). */
export function isGameSuspended(): boolean {
  return engine?.isSuspended() ?? false
}

/** Status atual (IPC/evento); com o motor parado cai no default da preferência. */
export function getGameSuspensionStatus(): GameSuspensionStatus {
  if (engine) return engine.getStatus()
  return {
    prefs: getGameSuspensionPrefs(),
    suspended: false,
    since: null,
    gameCount: 0,
    skipped: defaultGameSuspensionSkipped(),
    lastSession: null
  }
}

/** Registra um observador de transição no main (RAM auto, playtime). */
export function onGameSuspensionChange(
  listener: (status: GameSuspensionStatus) => void
): () => void {
  changeListeners.add(listener)
  return () => {
    changeListeners.delete(listener)
  }
}

/** Conta um trabalho evitado (só incrementa suspenso). */
export function recordSkippedWork(kind: GameSuspensionSkippedKind): void {
  engine?.recordSkipped(kind)
}

/** Apenas para testes: desmonta o singleton. */
export function resetGameSuspensionForTests(): void {
  stopGameSuspension()
}
