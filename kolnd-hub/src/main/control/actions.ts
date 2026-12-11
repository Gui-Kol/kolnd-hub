import { checkForUpdate, installUpdate } from '../appUpdates'
import { launchApp, stopApp } from '../appLifecycle'
import { enterBigPicture, exitBigPicture, getBigPictureStatus } from '../bigPicture'
import {
  confirmDisplayChange,
  readDisplayInfo,
  setDisplayResolution,
  setDisplayScale
} from '../displaySettings'
import { applyFocusAutoExit, applyFocusModeActive, getFocusModeStatus } from '../focusMode'
import { getGames, launchGame, stopGame } from '../games'
import { getHudStatus, setHudVisibleFromControl, toggleHudFromControl } from '../hud'
import { collectHwSnapshot } from '../hwmon'
import { createOrganizadorIpcDomain } from '../ipc/organizador'
import {
  readDailyReviewPayload,
  readFrenteCreatePayload,
  readFrenteUpdatePayload,
  readMilestoneCreatePayload,
  readMilestoneUpdatePayload,
  readPlanSavePayload,
  readRemovePayload,
  readTaskCreatePayload,
  readTaskMovePayload,
  readTaskUpdatePayload,
  readWeeklyReviewPayload
} from '../ipc/organizadorPayload'
import type { IpcContext } from '../ipc/lifecycle'
import { buildAbsolemLaunchEnv } from './launchEnv'
import { logger } from '../logger'
import { cancelShutdown, scheduleShutdown, shutdownNow } from '../powerSchedule'
import { collectRamSnapshot } from '../ramMonitor'
import { purgeStandbyMemory, trimWorkingSets } from '../ramOptimizer'
import { getConfigSnapshot, isStoreAvailable } from '../store'
import { isAnyUninstallInProgress } from '../uninstaller'
import { MAX_SHUTDOWN_MINUTES, MIN_SHUTDOWN_MINUTES } from '../../shared/power'
import { ORGANIZER_LIMITS, isOrganizerList, isOrganizerPriority } from '../../shared/organizador'
import {
  HUB_UI_COMMAND_EVENT,
  isControlPage,
  isSettingsSectionId,
  type ControlAction,
  type HubUiCommand,
  type SettingsSectionId
} from '../../shared/hubControl'
import { sendUiCommandToAbsolem } from './uiCommandClient'
import type { UsagePage } from '../../shared/usage'
import { ControlActionError } from './server'

/**
 * Catálogo fechado de ações do controle local (task v1.4.5/03).
 *
 * Cada ação valida os próprios parâmetros e chama a MESMA função usada pelo
 * IPC do renderer (ou uma função exportada do módulo dono da lógica). O modelo
 * nunca fornece comando, caminho, URL ou nome de canal: só ids/opções do enum.
 */

export interface ControlActionOptions {
  version: string
  getCurrentPage: () => UsagePage
  /** Env atual (não-rotacionante) para comandos de UI ao Absolem. */
  getAbsolemEnv?: () => Record<string, string> | null
  /** Rotaciona os tokens ao lançar o Absolem do zero (`app.launch`). */
  rotateAbsolemEnv?: () => Record<string, string> | null
}

export interface ControlActions {
  execute: (action: ControlAction, params?: Record<string, unknown>) => Promise<unknown>
}

function invalid(message: string): never {
  throw new ControlActionError(message, 'invalid_params')
}

function ensureNoParams(params: Record<string, unknown>): void {
  if (Object.keys(params).length > 0) invalid('Esta ação não aceita parâmetros.')
}

function ensureKeys(params: Record<string, unknown>, allowed: readonly string[]): void {
  for (const key of Object.keys(params)) {
    if (!allowed.includes(key)) invalid(`Parâmetro não suportado: ${key}.`)
  }
}

function readString(params: Record<string, unknown>, key: string, maxLength = 200): string {
  const value = params[key]
  if (typeof value !== 'string') invalid(`Parâmetro ${key} inválido.`)
  const trimmed = value.trim()
  if (!trimmed || trimmed.length > maxLength) invalid(`Parâmetro ${key} inválido.`)
  return trimmed
}

function readBoolean(params: Record<string, unknown>, key: string): boolean {
  const value = params[key]
  if (typeof value !== 'boolean') invalid(`Parâmetro ${key} inválido.`)
  return value
}

function readInteger(
  params: Record<string, unknown>,
  key: string,
  min: number,
  max: number
): number {
  const value = params[key]
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) {
    invalid(`Parâmetro ${key} inválido.`)
  }
  return value
}

function requireOk(result: { ok: boolean; error?: string }, fallback: string): void {
  if (!result.ok) throw new ControlActionError(result.error ?? fallback)
}

function requireSuccess(result: { success: boolean; error?: string }, fallback: string): void {
  if (!result.success) throw new ControlActionError(result.error ?? fallback)
}

function readOrganizerPayload<T>(reader: (value: unknown) => T, payload: unknown): T {
  try {
    return reader(payload)
  } catch (error) {
    throw new ControlActionError(
      error instanceof Error && error.message
        ? error.message.slice(0, 300)
        : 'Parâmetros inválidos.',
      'invalid_params'
    )
  }
}

function configuredApps(): NonNullable<ReturnType<typeof getConfigSnapshot>['apps']> {
  return getConfigSnapshot().apps ?? []
}

export function createControlActions(
  ctx: IpcContext,
  options: ControlActionOptions
): ControlActions {
  const organizer = createOrganizadorIpcDomain(ctx)

  async function sendUiCommand(command: HubUiCommand): Promise<void> {
    // Tenta enviar via named pipe para o Absolem (quando rodando sob controle do Hub)
    const absolemEnv = options.getAbsolemEnv?.()
    if (absolemEnv) {
      const result = await sendUiCommandToAbsolem(command, absolemEnv)
      if (result.ok) return
      // Se falhou, loga mas continua para tentar fallback
      logger.warn('control', `Falha ao enviar comando UI para Absolem via pipe: ${result.error}`)
    }

    // Fallback: envia para a janela do Hub (comportamento original)
    const window = ctx.getMainWindow()
    if (!window || window.isDestroyed() || window.webContents.isDestroyed()) {
      throw new ControlActionError('A janela do Hub não está disponível.', 'unavailable')
    }
    window.webContents.send(HUB_UI_COMMAND_EVENT, command)
  }

  async function dispatch(
    action: ControlAction,
    params: Record<string, unknown>
  ): Promise<unknown> {
    switch (action) {
      case 'hub.status': {
        ensureNoParams(params)
        const running = Object.entries(ctx.processManager.getAllStatus())
          .filter(([, status]) => status.status === 'running')
          .map(([appId]) => appId)
        return {
          version: options.version,
          page: options.getCurrentPage(),
          runningApps: running,
          bigPicture: getBigPictureStatus(),
          focus: getFocusModeStatus(),
          hudVisible: getHudStatus().config.visible
        }
      }

      case 'app.list': {
        ensureNoParams(params)
        return {
          storeAvailable: isStoreAvailable(),
          apps: configuredApps().map((app) => ({
            id: app.id,
            name: app.name,
            status: ctx.processManager.getStatus(app.id).status
          }))
        }
      }

      case 'app.launch': {
        ensureKeys(params, ['appId'])
        const appId = readString(params, 'appId', 100)
        const app = configuredApps().find((entry) => entry.id === appId)
        if (!app) throw new ControlActionError('App não configurado no Hub.', 'invalid_params')
        // Rotaciona os tokens só quando o Absolem não está rodando: relançar um
        // processo vivo invalidaria a conexão que ele já usa.
        const absolemEnv = buildAbsolemLaunchEnv(
          appId,
          ctx.processManager.getStatus(appId).status === 'running',
          options.rotateAbsolemEnv ?? options.getAbsolemEnv ?? (() => null)
        )
        const result = launchApp(ctx, {
          appId,
          command: app.command,
          cwd: app.cwd,
          useShell: app.useShell,
          env: absolemEnv
        })
        requireSuccess(result, 'Não foi possível iniciar o app.')
        return { appId, name: app.name }
      }

      case 'app.stop': {
        ensureKeys(params, ['appId'])
        const appId = readString(params, 'appId', 100)
        const app = configuredApps().find((entry) => entry.id === appId)
        const result = await stopApp(ctx, appId, app?.command)
        requireSuccess(result, 'Não foi possível encerrar o app.')
        return { appId, name: app?.name ?? appId }
      }

      case 'page.open': {
        ensureKeys(params, ['page'])
        const page = params.page
        if (!isControlPage(page)) invalid('Página inválida.')
        await sendUiCommand({ kind: 'page.open', page })
        return { page }
      }

      case 'settings.open': {
        ensureKeys(params, ['section'])
        const section = params.section
        if (!isSettingsSectionId(section)) invalid('Seção inválida.')
        await sendUiCommand({
          kind: 'settings.open',
          section: section as SettingsSectionId
        })
        return { section }
      }

      case 'bigPicture.enter': {
        ensureNoParams(params)
        const result = await enterBigPicture(ctx)
        if (!result.ok)
          throw new ControlActionError(result.error ?? 'Não foi possível entrar no Big Picture.')
        return { ok: true, monitorId: result.monitorId ?? null }
      }

      case 'bigPicture.exit': {
        ensureNoParams(params)
        return exitBigPicture(ctx)
      }

      case 'bigPicture.status': {
        ensureNoParams(params)
        return getBigPictureStatus()
      }

      case 'hud.get': {
        ensureNoParams(params)
        return getHudStatus()
      }

      case 'hud.toggle': {
        ensureNoParams(params)
        return toggleHudFromControl()
      }

      case 'hud.setVisible': {
        ensureKeys(params, ['visible'])
        return setHudVisibleFromControl(readBoolean(params, 'visible'))
      }

      case 'focus.get': {
        ensureNoParams(params)
        return getFocusModeStatus()
      }

      case 'focus.set': {
        ensureKeys(params, ['ativo', 'sairNoFimDoJogo'])
        const ativo = readBoolean(params, 'ativo')
        const next = applyFocusModeActive(ativo)
        if (params.sairNoFimDoJogo !== undefined) {
          return applyFocusAutoExit(readBoolean(params, 'sairNoFimDoJogo'))
        }
        return next
      }

      case 'ram.info': {
        ensureNoParams(params)
        return collectRamSnapshot()
      }

      case 'ram.optimize': {
        ensureKeys(params, ['mode'])
        const mode = params.mode
        if (mode !== 'trim' && mode !== 'purge') invalid('Modo de otimização inválido.')
        const result = mode === 'trim' ? await trimWorkingSets() : await purgeStandbyMemory()
        if (!result.ok) {
          throw new ControlActionError(
            result.error ?? 'Não foi possível liberar memória.',
            result.cancelled ? 'denied' : 'failed'
          )
        }
        return {
          mode: result.mode,
          freedBytes: result.freedBytes,
          freedMb: Math.round((result.freedBytes / (1024 * 1024)) * 10) / 10,
          beforeAvailableBytes: result.beforeAvailableBytes,
          afterAvailableBytes: result.afterAvailableBytes,
          ...(result.trimmedProcesses !== undefined
            ? { trimmedProcesses: result.trimmedProcesses }
            : {}),
          ...(result.skipped !== undefined ? { skipped: result.skipped } : {}),
          ...(result.errors !== undefined ? { errors: result.errors } : {})
        }
      }

      case 'hwmon.get': {
        ensureNoParams(params)
        return collectHwSnapshot()
      }

      case 'library.canRun': {
        ensureNoParams(params)
        await sendUiCommand({ kind: 'library.canRun' })
        return { ok: true }
      }

      case 'games.list': {
        ensureNoParams(params)
        return {
          games: getGames().map((game) => ({
            id: game.id,
            name: game.name,
            favorite: game.favorite === true,
            origin: game.origin,
            lastPlayedAt: game.lastPlayedAt ?? null,
            playtimeSeconds: game.playtimeSeconds ?? 0,
            collections: game.collections ?? []
          }))
        }
      }

      case 'games.launch': {
        ensureKeys(params, ['gameId'])
        const gameId = readString(params, 'gameId', 100)
        const result = await launchGame(gameId)
        if (!result.ok)
          throw new ControlActionError(result.error ?? 'Não foi possível iniciar o jogo.')
        return {
          gameId,
          focused: result.focused === true,
          alreadyRunning: result.alreadyRunning === true
        }
      }

      case 'games.stop': {
        ensureKeys(params, ['gameId'])
        const gameId = readString(params, 'gameId', 100)
        const result = await stopGame(gameId)
        if (!result.ok)
          throw new ControlActionError(result.error ?? 'Não foi possível encerrar o jogo.')
        return { gameId, killed: result.killed ?? 0 }
      }

      case 'power.scheduleShutdown': {
        ensureKeys(params, ['minutos'])
        const minutos = readInteger(params, 'minutos', MIN_SHUTDOWN_MINUTES, MAX_SHUTDOWN_MINUTES)
        const result = await scheduleShutdown(minutos)
        requireOk(result, 'Não foi possível agendar o desligamento.')
        return result
      }

      case 'power.cancel': {
        ensureNoParams(params)
        const result = await cancelShutdown()
        requireOk(result, 'Não foi possível cancelar o desligamento.')
        return result
      }

      case 'power.shutdownNow': {
        ensureNoParams(params)
        const result = await shutdownNow()
        requireOk(result, 'Não foi possível desligar o PC.')
        return result
      }

      case 'updates.check': {
        ensureNoParams(params)
        const result = await checkForUpdate()
        if (!result.ok)
          throw new ControlActionError(result.error ?? 'Não foi possível consultar atualizações.')
        return {
          updateAvailable: result.updateAvailable,
          canAutoInstall: result.canAutoInstall,
          version: result.release?.tag ?? null,
          notes: result.release?.notes ?? ''
        }
      }

      case 'updates.install': {
        ensureKeys(params, ['releaseId'])
        let releaseId: number | undefined
        if (params.releaseId !== undefined) {
          releaseId = readInteger(params, 'releaseId', 1, Number.MAX_SAFE_INTEGER)
        }
        if (releaseId === undefined) {
          const check = await checkForUpdate()
          if (!check.ok)
            throw new ControlActionError(check.error ?? 'Não foi possível consultar atualizações.')
          if (!check.updateAvailable || !check.release) {
            return { installed: false, message: 'O Hub já está na versão mais recente.' }
          }
          releaseId = check.release.id
        }
        const result = await installUpdate(ctx, releaseId)
        if (!result.ok)
          throw new ControlActionError(result.error ?? 'Não foi possível instalar a atualização.')
        return result
      }

      case 'display.get': {
        ensureNoParams(params)
        const result = await readDisplayInfo()
        if (!result.ok)
          throw new ControlActionError(result.error ?? 'Não foi possível ler as telas.')
        return result
      }

      case 'display.set': {
        ensureKeys(params, ['mode', 'displayId', 'width', 'height', 'refreshHz', 'percent'])
        const mode = params.mode
        const displayId = readString(params, 'displayId', 100)
        if (mode === 'resolution') {
          const width = readInteger(params, 'width', 1, 100_000)
          const height = readInteger(params, 'height', 1, 100_000)
          const refreshHz = readInteger(params, 'refreshHz', 1, 1_000)
          const result = await setDisplayResolution(displayId, width, height, refreshHz)
          requireOk(result, 'Não foi possível alterar a resolução.')
          const confirmed = await confirmDisplayChange()
          if (!confirmed.confirmed) {
            throw new ControlActionError('A alteração de tela não foi confirmada.', 'failed')
          }
          return { mode, displayId, width, height, refreshHz }
        }
        if (mode === 'scale') {
          const percent = readInteger(params, 'percent', 100, 500)
          const result = await setDisplayScale(displayId, percent)
          requireOk(result, 'Não foi possível alterar a escala.')
          const confirmed = await confirmDisplayChange()
          if (!confirmed.confirmed) {
            throw new ControlActionError('A alteração de escala não foi confirmada.', 'failed')
          }
          return { mode, displayId, percent }
        }
        throw new ControlActionError('Modo de exibição inválido.', 'invalid_params')
      }

      case 'organizer.get': {
        if (Object.keys(params).length === 0) {
          return organizer.getState()
        }
        ensureKeys(params, [
          'frenteId',
          'lista',
          'milestoneId',
          'prioridade',
          'includeArchived',
          'limit',
          'offset',
          'compact'
        ])
        const frenteId =
          params.frenteId !== undefined
            ? readString(params, 'frenteId', ORGANIZER_LIMITS.id)
            : undefined
        if (params.lista !== undefined && !isOrganizerList(params.lista)) {
          invalid('Parâmetro lista inválido.')
        }
        const lista = params.lista
        const milestoneId =
          params.milestoneId !== undefined
            ? readString(params, 'milestoneId', ORGANIZER_LIMITS.id)
            : undefined
        if (params.prioridade !== undefined && !isOrganizerPriority(params.prioridade)) {
          invalid('Parâmetro prioridade inválido.')
        }
        const prioridade = params.prioridade
        const includeArchived =
          params.includeArchived !== undefined ? readBoolean(params, 'includeArchived') : true
        const offset =
          params.offset !== undefined
            ? readInteger(params, 'offset', 0, ORGANIZER_LIMITS.tarefas)
            : 0
        const limit =
          params.limit !== undefined
            ? readInteger(params, 'limit', 1, ORGANIZER_LIMITS.tarefas)
            : undefined
        const compact = params.compact !== undefined ? readBoolean(params, 'compact') : false

        const state = organizer.getState()
        const filteredTasks = state.tarefas.filter((task) => {
          if (frenteId !== undefined && task.frenteId !== frenteId) return false
          if (lista !== undefined && task.lista !== lista) return false
          if (milestoneId !== undefined && task.milestoneId !== milestoneId) return false
          if (prioridade !== undefined && task.prioridade !== prioridade) return false
          if (!includeArchived && task.lista === 'finalizado') return false
          return true
        })

        const totalTarefas = filteredTasks.length
        const slicedTasks =
          limit !== undefined
            ? filteredTasks.slice(offset, offset + limit)
            : filteredTasks.slice(offset)
        const tarefas = compact
          ? slicedTasks.map((task) => ({ ...task, descricao: '' }))
          : slicedTasks

        return {
          ...state,
          tarefas,
          ...(compact ? { planos: [], revisoesDiarias: [], revisoesSemanais: [] } : {}),
          totalTarefas,
          hasMore: offset + tarefas.length < totalTarefas
        }
      }

      case 'organizer.task.create': {
        return organizer.createTask(readOrganizerPayload(readTaskCreatePayload, params))
      }

      case 'organizer.task.update': {
        const data = readOrganizerPayload(readTaskUpdatePayload, params)
        return organizer.updateTask(data.id, data.patch, data.versaoEsperada)
      }

      case 'organizer.task.move': {
        const data = readOrganizerPayload(readTaskMovePayload, params)
        return organizer.moveTask(data.id, data.lista, data.indice, data.versaoEsperada)
      }

      case 'organizer.task.remove': {
        const data = readOrganizerPayload(
          (value) => readRemovePayload(value, 'Confirmação da remoção inválida.'),
          params
        )
        return organizer.removeTask(data.id, data.confirmado)
      }

      case 'organizer.frente.create': {
        return organizer.createFrente(readOrganizerPayload(readFrenteCreatePayload, params))
      }

      case 'organizer.frente.update': {
        const data = readOrganizerPayload(readFrenteUpdatePayload, params)
        return organizer.updateFrente(data.id, data.patch)
      }

      case 'organizer.frente.remove': {
        const data = readOrganizerPayload(
          (value) => readRemovePayload(value, 'Confirmação da remoção inválida.'),
          params
        )
        return organizer.removeFrente(data.id, data.confirmado)
      }

      case 'organizer.milestone.create': {
        return organizer.createMilestone(readOrganizerPayload(readMilestoneCreatePayload, params))
      }

      case 'organizer.milestone.update': {
        const data = readOrganizerPayload(readMilestoneUpdatePayload, params)
        return organizer.updateMilestone(data.id, data.patch, data.confirmado)
      }

      case 'organizer.milestone.remove': {
        const data = readOrganizerPayload(
          (value) => readRemovePayload(value, 'Confirmação da remoção inválida.'),
          params
        )
        return organizer.removeMilestone(data.id, data.confirmado)
      }

      case 'organizer.plan.save': {
        return organizer.savePlan(readOrganizerPayload(readPlanSavePayload, params))
      }

      case 'organizer.review.daily': {
        return organizer.saveDailyReview(readOrganizerPayload(readDailyReviewPayload, params))
      }

      case 'organizer.review.weekly': {
        return organizer.saveWeeklyReview(readOrganizerPayload(readWeeklyReviewPayload, params))
      }

      default:
        throw new ControlActionError('Ação não implementada.', 'unknown_action')
    }
  }

  return {
    execute: async (action, params) => {
      if (isAnyUninstallInProgress()) {
        throw new ControlActionError(
          'O Hub está em desinstalação; o controle fica indisponível até o fim.',
          'denied'
        )
      }
      try {
        return await dispatch(action, params ?? {})
      } catch (error) {
        if (error instanceof ControlActionError) throw error
        if (error instanceof Error && error.message) {
          throw new ControlActionError(error.message.slice(0, 300))
        }
        throw new ControlActionError('Falha ao executar a ação no Hub.')
      }
    }
  }
}
