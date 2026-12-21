import { ipcMain } from 'electron'
import { IPC } from '../../shared/ipc'
import type { IpcError } from '../../shared/ipc'
import {
  checkPayloadLimits,
  isAllowedIpcChannel,
  isTrustedSender,
  sanitizeIpcError
} from '../security/ipcGuard'
import type { IpcEventLike } from '../security/ipcGuard'
import { logger } from '../logger'

/**
 * Registro central dos canais renderer -> main.
 *
 * Todo `ipcMain.handle`/`ipcMain.on` dos módulos de `src/main/ipc` passa por
 * aqui. O wrapper aplica, antes de chamar o handler:
 *
 * - allowlist fechada (`IPC` em `src/shared/ipc.ts`);
 * - remetente confiável, fail-closed (`isTrustedSender`): sem `senderFrame` do
 *   app a chamada é recusada;
 * - limite de payload em todos os argumentos (texto e binário);
 * - `try/catch` com erro sanitizado (`sanitizeIpcError`): stack, chave e
 *   caminho pessoal não vazam para o renderer; o detalhe fica no log do main.
 *
 * Canais `on` são fire-and-forget: a mesma validação vale, mas o erro só vai
 * para o log. O sentido main -> renderer (`webContents.send`) não passa aqui e
 * não é bloqueado.
 */

export type IpcHandler = (event: IpcEventLike, payload: unknown) => unknown

export type IpcEventListener = (event: IpcEventLike, payload: unknown) => void

/** Canais que só existem no sentido main -> renderer; não têm handler. */
export const MAIN_TO_RENDERER_CHANNELS: ReadonlySet<string> = new Set([
  IPC.overlayStatusChanged,
  IPC.avatarApply,
  IPC.themeChanged,
  IPC.geminiUsageWarning,
  IPC.chatDelta,
  IPC.chatDone,
  IPC.chatError,
  IPC.voiceState,
  IPC.voiceAudio,
  IPC.voiceTranscript,
  IPC.captureRequest,
  IPC.captureIndicator,
  IPC.searchIndicator,
  IPC.hubUiCommand
])

const registeredHandles = new Set<string>()
const registeredEvents = new Set<string>()

/** Canais `handle` registrados pelo wrapper (usado pelo teste de cobertura). */
export function getRegisteredChannels(): string[] {
  return [...registeredHandles]
}

/** Canais `on` registrados pelo wrapper (usado pelo teste de cobertura). */
export function getRegisteredEventChannels(): string[] {
  return [...registeredEvents]
}

/** Hook exclusivo de teste: limpa o registro entre casos. */
export function resetRegisteredChannelsForTests(): void {
  registeredHandles.clear()
  registeredEvents.clear()
}

function failure(error: string): IpcError {
  return { ok: false, error }
}

function isThenable(value: unknown): value is PromiseLike<unknown> {
  return (
    Boolean(value) &&
    (typeof value === 'object' || typeof value === 'function') &&
    typeof (value as { then?: unknown }).then === 'function'
  )
}

/** Log detalhado só no main; o renderer recebe a mensagem sanitizada. */
function fromError(channel: string, error: unknown): IpcError {
  logger.error('ipc', `falha ao executar ${channel}`, error)
  return failure(sanitizeIpcError(error))
}

/**
 * Handlers antigos devolvem `{ ok:false, error }` com a mensagem crua do erro
 * capturado internamente. O wrapper sanitiza esse campo também; o formato e os
 * demais campos do contrato continuam iguais.
 */
function sanitizeResult<T>(result: T): T {
  if (!result || typeof result !== 'object') return result
  const record = result as Record<string, unknown>
  if (record.ok !== false || typeof record.error !== 'string') return result
  return { ...record, error: sanitizeIpcError(record.error, record.error) } as T
}

type Validation = { ok: true } | { ok: false; error: string }

function validate(channel: string, event: IpcEventLike | undefined, args: unknown[]): Validation {
  if (!isTrustedSender(event)) {
    logger.warn('ipc', `remetente não autorizado em ${channel}`)
    return failure('Remetente não autorizado.')
  }
  for (const arg of args) {
    const limits = checkPayloadLimits(arg)
    if (!limits.ok) {
      logger.warn('ipc', `payload recusado em ${channel}`, { reason: limits.reason })
      return failure(limits.message)
    }
  }
  return { ok: true }
}

function ensureAllowed(channel: string): void {
  if (!isAllowedIpcChannel(channel)) {
    throw new Error(`Canal IPC fora da allowlist: ${String(channel)}`)
  }
}

/**
 * Registra um canal de consulta/ação. O handler só roda depois das validações;
 * resultado síncrono continua síncrono (contrato atual dos handlers).
 */
export function handle(channel: string, handler: IpcHandler): void {
  ensureAllowed(channel)
  registeredHandles.add(channel)
  ipcMain.handle(channel, (event, ...args) => {
    const checked = validate(channel, event, args)
    if (!checked.ok) return checked
    try {
      // O contrato de `IpcHandler` tem um único payload; argumentos extras do
      // IPC são ignorados, como já eram pelo handler original.
      const result = handler(event, args[0])
      if (isThenable(result)) {
        return Promise.resolve(result)
          .then((value) => sanitizeResult(value))
          .catch((error: unknown) => fromError(channel, error))
      }
      return sanitizeResult(result)
    } catch (error) {
      return fromError(channel, error)
    }
  })
}

/** Registra um canal fire-and-forget (renderer -> main) com a mesma validação. */
export function on(channel: string, listener: IpcEventListener): void {
  ensureAllowed(channel)
  registeredEvents.add(channel)
  ipcMain.on(channel, (event, ...args) => {
    const checked = validate(channel, event, args)
    if (!checked.ok) return
    try {
      const result = listener(event, args[0]) as unknown
      if (isThenable(result)) {
        Promise.resolve(result).catch((error: unknown) => {
          logger.error('ipc', `falha assíncrona em ${channel}`, error)
        })
      }
    } catch (error) {
      logger.error('ipc', `falha em ${channel}`, error)
    }
  })
}
