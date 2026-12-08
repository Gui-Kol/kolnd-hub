import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GameSuspensionPrefs } from '../shared/gameSuspension'

const mocks = vi.hoisted(() => ({
  getPrefs: vi.fn(),
  getGames: vi.fn(),
  registerConsumer: vi.fn(),
  subscribeSnapshots: vi.fn(),
  subscribeErrors: vi.fn(),
  isUninstall: vi.fn()
}))

vi.mock('electron', () => ({
  Notification: class {
    static isSupported = vi.fn(() => true)
    show = vi.fn()
  }
}))
vi.mock('./store', () => ({
  getGameSuspensionPrefs: mocks.getPrefs,
  getStoredGames: mocks.getGames
}))
vi.mock('./processWatch', () => ({
  registerProcessConsumer: mocks.registerConsumer,
  subscribeProcessWatch: mocks.subscribeSnapshots,
  subscribeProcessWatchErrors: mocks.subscribeErrors
}))
vi.mock('./uninstall/shared', () => ({
  isAnyUninstallInProgress: mocks.isUninstall
}))
vi.mock('./focusMode', () => ({
  shouldSuppressHubNotification: () => false
}))

import {
  applyGameSuspensionPrefs,
  createGameSuspension,
  GAME_SUSPENSION_POLL_MS,
  isGameSuspended,
  onGameSuspensionChange,
  resetGameSuspensionForTests,
  startGameSuspension,
  stopGameSuspension,
  type GameSuspensionDeps
} from './gameSuspension'

const GAMES = [
  { id: 'jogo', exePath: 'C:\\Jogo.exe' },
  { id: 'outro', exePath: 'D:\\Outro.exe' }
]
const RUNNING = [{ name: 'jogo', id: 1, path: 'C:\\Jogo.exe' }]
const EMPTY = [{ name: 'explorer', id: 2, path: 'C:\\Windows\\explorer.exe' }]

function prefs(enabled: boolean, notifyOnEnter = false): GameSuspensionPrefs {
  return { enabled, notifyOnEnter }
}

function makeDeps(overrides: Partial<GameSuspensionDeps> = {}): {
  deps: GameSuspensionDeps
  emit: ReturnType<typeof vi.fn>
  notify: ReturnType<typeof vi.fn>
  onEnter: ReturnType<typeof vi.fn>
  onExit: ReturnType<typeof vi.fn>
  recordSkipped: ReturnType<typeof vi.fn>
} {
  const emit = vi.fn()
  const notify = vi.fn()
  const onEnter = vi.fn()
  const onExit = vi.fn()
  const recordSkipped = vi.fn()
  const deps: GameSuspensionDeps = {
    getPrefs: () => prefs(true),
    getGames: () => GAMES,
    now: () => Date.parse('2026-12-04T12:00:00.000Z'),
    emit,
    notify,
    onEnter,
    onExit,
    recordSkipped,
    isUninstallInProgress: () => false,
    ...overrides
  }
  return { deps, emit, notify, onEnter, onExit, recordSkipped }
}

beforeEach(() => {
  mocks.getPrefs.mockReset()
  mocks.getGames.mockReset()
  mocks.registerConsumer.mockReset()
  mocks.subscribeSnapshots.mockReset()
  mocks.subscribeErrors.mockReset()
  mocks.isUninstall.mockReset()

  mocks.getPrefs.mockReturnValue(prefs(true))
  mocks.getGames.mockReturnValue(GAMES)
  mocks.registerConsumer.mockReturnValue(vi.fn())
  mocks.subscribeSnapshots.mockReturnValue(vi.fn())
  mocks.subscribeErrors.mockReturnValue(vi.fn())
  mocks.isUninstall.mockReturnValue(false)
})

afterEach(() => {
  resetGameSuspensionForTests()
})

describe('createGameSuspension — borda e idempotência', () => {
  it('entra ao ver jogo aberto e não repete com snapshot igual', () => {
    const { deps, emit, notify } = makeDeps({ notify: undefined })
    const engine = createGameSuspension(deps)

    engine.handleProcesses(RUNNING)
    expect(engine.getStatus()).toMatchObject({
      suspended: true,
      since: '2026-12-04T12:00:00.000Z',
      gameCount: 1,
      skipped: { 'ram-auto': 0, saude: 0 }
    })
    expect(emit).toHaveBeenCalledTimes(1)
    expect(notify).not.toHaveBeenCalled()

    engine.handleProcesses(RUNNING)
    expect(emit).toHaveBeenCalledTimes(1)
  })

  it('sai ao esvaziar, grava a última sessão e zera a contagem', () => {
    let now = Date.parse('2026-12-04T12:00:00.000Z')
    const { deps, emit, onExit } = makeDeps({ now: () => now })
    const engine = createGameSuspension(deps)

    engine.handleProcesses(RUNNING)
    engine.recordSkipped('ram-auto')
    now = Date.parse('2026-12-04T12:25:00.000Z')
    engine.handleProcesses(EMPTY)

    const status = engine.getStatus()
    expect(status).toMatchObject({
      suspended: false,
      since: null,
      gameCount: 0,
      skipped: { 'ram-auto': 0, saude: 0 },
      lastSession: {
        startedAt: '2026-12-04T12:00:00.000Z',
        endedAt: '2026-12-04T12:25:00.000Z',
        skipped: { 'ram-auto': 1, saude: 0 }
      }
    })
    expect(emit).toHaveBeenCalledTimes(2)
    expect(onExit).toHaveBeenCalledTimes(1)
  })

  it('preferência desligada não suspende e nem calcula o mapa de jogos', () => {
    const getGames = vi.fn(() => GAMES)
    const { deps, emit } = makeDeps({ getPrefs: () => prefs(false), getGames })
    const engine = createGameSuspension(deps)

    engine.handleProcesses(RUNNING)
    expect(engine.getStatus().suspended).toBe(false)
    expect(getGames).not.toHaveBeenCalled()
    expect(emit).not.toHaveBeenCalled()
  })

  it('ligar com jogo aberto suspende no próximo snapshot; desligar encerra', () => {
    let enabled = false
    const { deps } = makeDeps({ getPrefs: () => prefs(enabled) })
    const engine = createGameSuspension(deps)

    engine.handleProcesses(RUNNING)
    expect(engine.getStatus().suspended).toBe(false)

    enabled = true
    engine.applyPrefs()
    engine.handleProcesses(RUNNING)
    expect(engine.getStatus().suspended).toBe(true)

    enabled = false
    engine.applyPrefs()
    expect(engine.getStatus().suspended).toBe(false)
    expect(engine.getStatus().gameCount).toBe(0)
  })

  it('uninstall em andamento bloqueia a entrada e encerra uma suspensão ativa', () => {
    let uninstalling = false
    const { deps, notify, emit } = makeDeps({
      getPrefs: () => prefs(true, true),
      isUninstallInProgress: () => uninstalling
    })
    const engine = createGameSuspension(deps)

    uninstalling = true
    engine.handleProcesses(RUNNING)
    expect(engine.getStatus().suspended).toBe(false)
    expect(notify).not.toHaveBeenCalled()
    expect(emit).not.toHaveBeenCalled()

    uninstalling = false
    engine.handleProcesses(RUNNING)
    expect(engine.getStatus().suspended).toBe(true)
    expect(notify).toHaveBeenCalledTimes(1)

    uninstalling = true
    engine.handleProcesses(RUNNING)
    expect(engine.getStatus().suspended).toBe(false)
  })

  it('notifyOnEnter dispara uma única vez por sessão', () => {
    const { deps, notify } = makeDeps({ getPrefs: () => prefs(true, true) })
    const engine = createGameSuspension(deps)

    engine.handleProcesses(RUNNING)
    engine.handleProcesses(RUNNING)
    expect(notify).toHaveBeenCalledTimes(1)

    engine.handleProcesses(EMPTY)
    engine.handleProcesses(RUNNING)
    expect(notify).toHaveBeenCalledTimes(2)
  })

  it('contadores só incrementam enquanto suspenso e alimentam a última sessão', () => {
    const { deps, recordSkipped } = makeDeps()
    const engine = createGameSuspension(deps)

    // Fora da suspensão não conta.
    engine.recordSkipped('ram-auto')
    expect(engine.getStatus().skipped['ram-auto']).toBe(0)

    engine.handleProcesses(RUNNING)
    engine.recordSkipped('ram-auto')
    engine.recordSkipped('ram-auto')
    engine.recordSkipped('saude')
    expect(engine.getStatus().skipped).toEqual({ 'ram-auto': 2, saude: 1 })
    expect(recordSkipped).toHaveBeenCalledTimes(3)

    engine.handleProcesses(EMPTY)
    expect(engine.getStatus().lastSession?.skipped).toEqual({ 'ram-auto': 2, saude: 1 })
  })

  it('3 falhas consecutivas terminam a suspensão; um sucesso zera o contador', () => {
    const { deps } = makeDeps()
    const engine = createGameSuspension(deps)
    engine.handleProcesses(RUNNING)

    engine.handleListError(new Error('1'))
    engine.handleListError(new Error('2'))
    // Um sucesso no meio zera a sequência.
    engine.handleProcesses(RUNNING)
    engine.handleListError(new Error('3'))
    engine.handleListError(new Error('4'))
    expect(engine.getStatus().suspended).toBe(true)

    engine.handleListError(new Error('5'))
    expect(engine.getStatus().suspended).toBe(false)
  })

  it('stop desmonta sem emitir retomada', () => {
    const { deps, emit } = makeDeps()
    const engine = createGameSuspension(deps)
    engine.handleProcesses(RUNNING)
    emit.mockClear()

    engine.stop()
    expect(engine.getStatus()).toMatchObject({ suspended: false, lastSession: null })
    expect(emit).not.toHaveBeenCalled()
  })
})

describe('singleton de produção', () => {
  it('start assina o snapshot e registra o consumidor uma única vez', () => {
    applyGameSuspensionPrefs()
    expect(mocks.registerConsumer).not.toHaveBeenCalled()

    startGameSuspension({ getMainWindow: () => null })
    expect(mocks.subscribeSnapshots).toHaveBeenCalledTimes(1)
    expect(mocks.subscribeErrors).toHaveBeenCalledTimes(1)
    expect(mocks.registerConsumer).toHaveBeenCalledTimes(1)
    expect(mocks.registerConsumer).toHaveBeenCalledWith('game-suspension', GAME_SUSPENSION_POLL_MS)

    // start idempotente + aplicar de novo com a mesma preferência não duplica.
    startGameSuspension({ getMainWindow: () => null })
    applyGameSuspensionPrefs()
    expect(mocks.registerConsumer).toHaveBeenCalledTimes(1)
  })

  it('desligar desregistra o consumidor e encerra a suspensão', () => {
    const unsubscribeConsumer = vi.fn()
    mocks.registerConsumer.mockReturnValue(unsubscribeConsumer)
    startGameSuspension({ getMainWindow: () => null })
    expect(isGameSuspended()).toBe(false)

    mocks.getPrefs.mockReturnValue(prefs(false))
    applyGameSuspensionPrefs()
    expect(unsubscribeConsumer).toHaveBeenCalledTimes(1)
    expect(mocks.registerConsumer).toHaveBeenCalledTimes(1)

    // Já desligado: não tenta desregistrar de novo.
    applyGameSuspensionPrefs()
    expect(unsubscribeConsumer).toHaveBeenCalledTimes(1)
  })

  it('stop desassina tudo e o gate volta a false', () => {
    const offSnapshots = vi.fn()
    const offErrors = vi.fn()
    const offConsumer = vi.fn()
    mocks.subscribeSnapshots.mockReturnValue(offSnapshots)
    mocks.subscribeErrors.mockReturnValue(offErrors)
    mocks.registerConsumer.mockReturnValue(offConsumer)

    startGameSuspension({ getMainWindow: () => null })
    stopGameSuspension()

    expect(offSnapshots).toHaveBeenCalledTimes(1)
    expect(offErrors).toHaveBeenCalledTimes(1)
    expect(offConsumer).toHaveBeenCalledTimes(1)
    expect(isGameSuspended()).toBe(false)
  })

  it('onGameSuspensionChange recebe as transições via emit', () => {
    const listener = vi.fn()
    const unsubscribe = onGameSuspensionChange(listener)
    startGameSuspension({ getMainWindow: () => null })

    const onProcesses = mocks.subscribeSnapshots.mock.calls[0][0] as (
      processes: Array<{ name: string; id: number; path: string }>
    ) => void
    onProcesses(RUNNING)
    expect(listener).toHaveBeenCalledTimes(1)
    expect(listener.mock.calls[0][0]).toMatchObject({ suspended: true })

    unsubscribe()
    onProcesses(EMPTY)
    expect(listener).toHaveBeenCalledTimes(1)
  })

  it('falha ao assinar o agendador não lança', () => {
    mocks.subscribeSnapshots.mockImplementation(() => {
      throw new Error('sem agendador')
    })
    expect(() => startGameSuspension({ getMainWindow: () => null })).not.toThrow()
    expect(isGameSuspended()).toBe(false)
  })
})
