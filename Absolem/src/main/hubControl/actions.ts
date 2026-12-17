import {
  isControlAction,
  isControlPage,
  isSettingsSectionId,
  type ControlAction,
  type HubControlToolResult
} from '../../shared/hubControl'
import { HUB_CONTROL_UNAVAILABLE_MESSAGE } from './client'

/**
 * Validação e humanização das chamadas `hub_control` (task v1.4.5/03).
 *
 * O modelo nunca escolhe nome de IPC, comando ou caminho: escolhe uma ação do
 * catálogo fechado e, no máximo, ids/opções dos enums do contrato. Este módulo
 * converte os campos planos da ferramenta no `params` exato que o Hub espera e
 * recusa qualquer chave fora da ação pedida antes de abrir a conexão.
 */

export interface HubControlEnv {
  available: () => boolean
  execute: (
    action: ControlAction,
    params?: Record<string, unknown>
  ) => Promise<HubControlToolResult>
}

const FLAT_KEYS = [
  'action',
  'appId',
  'gameId',
  'page',
  'section',
  'displayId',
  'visible',
  'ativo',
  'sairNoFimDoJogo',
  'minutos',
  'releaseId',
  'width',
  'height',
  'refreshHz',
  'percent',
  'mode',
  'payload'
] as const

/** Parâmetros aceitos por ação; vazio significa "nenhum parâmetro". */
const ACTION_KEYS: Record<ControlAction, readonly string[]> = {
  'hub.status': [],
  'app.list': [],
  'app.launch': ['appId'],
  'app.stop': ['appId'],
  'page.open': ['page'],
  'settings.open': ['section'],
  'bigPicture.enter': [],
  'bigPicture.exit': [],
  'bigPicture.status': [],
  'hud.get': [],
  'hud.toggle': [],
  'hud.setVisible': ['visible'],
  'focus.get': [],
  'focus.set': ['ativo', 'sairNoFimDoJogo'],
  'ram.info': [],
  'ram.optimize': ['mode'],
  'library.canRun': [],
  'games.list': [],
  'games.launch': ['gameId'],
  'games.stop': ['gameId'],
  'power.scheduleShutdown': ['minutos'],
  'power.cancel': [],
  'power.shutdownNow': [],
  'updates.check': [],
  'updates.install': ['releaseId'],
  'display.get': [],
  'display.set': ['mode', 'displayId', 'width', 'height', 'refreshHz', 'percent'],
  'hwmon.get': [],
  'organizer.get': ['payload'],
  'organizer.task.create': ['payload'],
  'organizer.task.update': ['payload'],
  'organizer.task.move': ['payload'],
  'organizer.task.remove': ['payload'],
  'organizer.frente.create': ['payload'],
  'organizer.frente.update': ['payload'],
  'organizer.frente.remove': ['payload'],
  'organizer.milestone.create': ['payload'],
  'organizer.milestone.update': ['payload'],
  'organizer.milestone.remove': ['payload'],
  'organizer.plan.save': ['payload'],
  'organizer.review.daily': ['payload'],
  'organizer.review.weekly': ['payload']
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function isString(value: unknown, maxLength = 200): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= maxLength
}

function isInteger(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max
}

function reject(message: string): never {
  throw new Error(message)
}

/** Converte a chamada plana da ferramenta no `params` fechado da ação. */
export function parseHubControlArgs(
  args: Record<string, unknown>,
  allowed: readonly ControlAction[]
): { action: ControlAction; params?: Record<string, unknown> } {
  const action = args.action
  if (!isControlAction(action)) reject('Ação do Hub inválida.')
  if (!allowed.includes(action)) reject('Esta ação precisa da ferramenta de confirmação do Hub.')

  const allowedKeys = ACTION_KEYS[action]
  for (const key of Object.keys(args)) {
    if (!(FLAT_KEYS as readonly string[]).includes(key)) reject(`Parâmetro não suportado: ${key}.`)
    if (key !== 'action' && !allowedKeys.includes(key)) {
      reject(`A ação ${action} não aceita o parâmetro ${key}.`)
    }
  }

  if (allowedKeys.length === 0) return { action }

  if (allowedKeys.includes('payload')) {
    if (action === 'organizer.get' && args.payload === undefined) {
      return { action }
    }
    if (!isRecord(args.payload)) reject('Informe payload como objeto.')
    return { action, params: args.payload }
  }

  const params: Record<string, unknown> = {}
  switch (action) {
    case 'app.launch':
    case 'app.stop':
      if (!isString(args.appId, 100)) reject('Informe appId.')
      params.appId = args.appId.trim()
      break
    case 'games.launch':
    case 'games.stop':
      if (!isString(args.gameId, 100)) reject('Informe gameId.')
      params.gameId = args.gameId.trim()
      break
    case 'page.open':
      if (!isControlPage(args.page)) reject('Página inválida.')
      params.page = args.page
      break
    case 'settings.open':
      if (!isSettingsSectionId(args.section)) reject('Seção inválida.')
      params.section = args.section
      break
    case 'hud.setVisible':
      if (typeof args.visible !== 'boolean') reject('Informe visible como booleano.')
      params.visible = args.visible
      break
    case 'focus.set':
      if (typeof args.ativo !== 'boolean') reject('Informe ativo como booleano.')
      params.ativo = args.ativo
      if (args.sairNoFimDoJogo !== undefined) {
        if (typeof args.sairNoFimDoJogo !== 'boolean') {
          reject('Informe sairNoFimDoJogo como booleano.')
        }
        params.sairNoFimDoJogo = args.sairNoFimDoJogo
      }
      break
    case 'ram.optimize':
      if (args.mode !== 'trim' && args.mode !== 'purge') reject('Modo inválido para a RAM.')
      params.mode = args.mode
      break
    case 'power.scheduleShutdown':
      if (!isInteger(args.minutos, 1, 7 * 24 * 60)) reject('Informe minutos como inteiro.')
      params.minutos = args.minutos
      break
    case 'updates.install':
      if (args.releaseId !== undefined) {
        if (!isInteger(args.releaseId, 1, Number.MAX_SAFE_INTEGER)) {
          reject('releaseId inválido.')
        }
        params.releaseId = args.releaseId
      }
      break
    case 'display.set':
      if (!isString(args.displayId, 100)) reject('Informe displayId.')
      params.displayId = args.displayId.trim()
      if (args.mode === 'resolution') {
        if (!isInteger(args.width, 1, 100_000) || !isInteger(args.height, 1, 100_000)) {
          reject('Informe largura e altura válidas.')
        }
        if (!isInteger(args.refreshHz, 1, 1_000)) reject('Informe refreshHz válido.')
        params.mode = 'resolution'
        params.width = args.width
        params.height = args.height
        params.refreshHz = args.refreshHz
      } else if (args.mode === 'scale') {
        if (!isInteger(args.percent, 100, 500)) reject('Informe percent entre 100 e 500.')
        params.mode = 'scale'
        params.percent = args.percent
      } else {
        reject('Modo de exibição inválido.')
      }
      break
    default:
      reject('Ação sem validação de parâmetros.')
  }
  return { action, params }
}

function dataRecord(data: unknown): Record<string, unknown> {
  return isRecord(data) ? data : {}
}

function numberText(value: unknown): string | null {
  return typeof value === 'number' && Number.isFinite(value) ? String(Math.round(value)) : null
}

/** Mensagem curta em pt-BR para o modelo confirmar o que realmente ocorreu. */
export function hubResultMessage(action: ControlAction, data: unknown): string {
  const record = dataRecord(data)
  switch (action) {
    case 'app.launch':
      return `Iniciei ${typeof record.name === 'string' ? record.name : 'o programa'}.`
    case 'app.stop':
      return `Encerrei ${typeof record.name === 'string' ? record.name : 'o programa'}.`
    case 'page.open':
      return `Abri a página ${typeof record.page === 'string' ? record.page : 'pedida'}.`
    case 'settings.open':
      return `Abri as Configurações na seção ${typeof record.section === 'string' ? record.section : 'pedida'}.`
    case 'library.canRun':
      return 'Abri o I CAN RUN? na Biblioteca.'
    case 'bigPicture.enter':
      return 'Entrei no Big Picture.'
    case 'bigPicture.exit':
      return 'Saí do Big Picture.'
    case 'hud.toggle':
    case 'hud.setVisible':
      return 'Atualizei a sobreposição do HUD.'
    case 'focus.set':
      return record.ativo === false ? 'Desliguei o modo foco.' : 'Liguei o modo foco.'
    case 'ram.optimize': {
      const freed = numberText(record.freedMb)
      return freed === null ? 'Otimizei a memória.' : `Liberei ${freed} MB de memória.`
    }
    case 'games.launch':
      return 'Iniciei o jogo.'
    case 'games.stop':
      return 'Encerrei o jogo.'
    case 'power.scheduleShutdown': {
      const minutes = numberText(record.minutos)
      return minutes === null
        ? 'Agendei o desligamento.'
        : `Agendei o desligamento em ${minutes} minutos.`
    }
    case 'power.cancel':
      return 'Cancelei o desligamento agendado.'
    case 'power.shutdownNow':
      return 'Iniciei o desligamento do PC.'
    case 'updates.check':
      return record.updateAvailable === true
        ? 'Há uma atualização disponível para o Hub.'
        : 'O Hub já está na versão mais recente.'
    case 'updates.install':
      return 'Iniciei a instalação da atualização.'
    case 'display.get':
      return 'Consultei as configurações de tela.'
    case 'hwmon.get':
      return 'Consultei os sensores de hardware (CPU/GPU e temperaturas).'
    case 'display.set':
      return 'Alterei a configuração de tela.'
    case 'hub.status':
      return 'Consultei o status do Kolnd Hub.'
    case 'app.list':
      return 'Listei os programas gerenciados pelo Kolnd Hub.'
    case 'bigPicture.status':
      return 'Consultei o status do Big Picture.'
    case 'hud.get':
      return 'Consultei o status do HUD.'
    case 'focus.get':
      return 'Consultei o status do modo foco.'
    case 'ram.info':
      return 'Consultei o uso de memória RAM.'
    case 'games.list':
      return 'Listei os jogos da Biblioteca.'
    case 'organizer.get': {
      const frentes = Array.isArray(record.frentes) ? record.frentes.length : null
      const tarefas = Array.isArray(record.tarefas) ? record.tarefas.length : null
      return frentes !== null && tarefas !== null
        ? `Consultei o Organizador (${frentes} frentes, ${tarefas} tarefas).`
        : 'Consultei o estado do Organizador.'
    }
    case 'organizer.task.create':
      return 'Criei a tarefa no Organizador.'
    case 'organizer.task.update':
      return 'Atualizei a tarefa no Organizador.'
    case 'organizer.task.move':
      return 'Movi a tarefa no Organizador.'
    case 'organizer.task.remove':
      return 'Removi a tarefa do Organizador.'
    case 'organizer.frente.create':
      return 'Criei a frente no Organizador.'
    case 'organizer.frente.update':
      return 'Atualizei a frente no Organizador.'
    case 'organizer.frente.remove':
      return 'Removi a frente do Organizador.'
    case 'organizer.milestone.create':
      return 'Criei o marco no Organizador.'
    case 'organizer.milestone.update':
      return 'Atualizei o marco no Organizador.'
    case 'organizer.milestone.remove':
      return 'Removi o marco do Organizador.'
    case 'organizer.plan.save':
      return 'Salvei o plano diário no Organizador.'
    case 'organizer.review.daily':
      return 'Salvei a revisão diária no Organizador.'
    case 'organizer.review.weekly':
      return 'Salvei a revisão semanal no Organizador.'
    default:
      return 'Ação concluída no Kolnd Hub.'
  }
}

/**
 * Executa uma ação validada. Nunca lança para o modelo: falha vira
 * `{ ok:false, code, message }` em pt-BR, como o resto do catálogo.
 */
export async function executeHubControl(
  env: HubControlEnv,
  args: Record<string, unknown>,
  allowed: readonly ControlAction[]
): Promise<HubControlToolResult> {
  let parsed: { action: ControlAction; params?: Record<string, unknown> }
  try {
    parsed = parseHubControlArgs(args, allowed)
  } catch (error) {
    const action = isControlAction(args.action) ? args.action : 'hub.status'
    return {
      ok: false,
      action,
      code: 'invalid_params',
      message: error instanceof Error ? error.message : 'Parâmetros inválidos.'
    }
  }

  if (!env.available()) {
    return {
      ok: false,
      action: parsed.action,
      code: 'unavailable',
      message: HUB_CONTROL_UNAVAILABLE_MESSAGE
    }
  }

  const result = await env.execute(parsed.action, parsed.params)
  if (!result.ok) return result
  return {
    ...result,
    message: result.message || hubResultMessage(parsed.action, result.data)
  }
}
