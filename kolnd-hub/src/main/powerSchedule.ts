import { ipcMain } from 'electron'
import { execFile } from 'child_process'
import { promisify } from 'util'
import { logger } from './logger'
import { getPowerShutdownAt, setPowerShutdownAt } from './store'
import { isAnyUninstallInProgress } from './uninstaller'
import {
  formatClockTime,
  MAX_SHUTDOWN_MINUTES,
  MIN_SHUTDOWN_MINUTES,
  remainingSeconds,
  type PowerActionResult,
  type PowerScheduleStatus
} from '../shared/power'

/**
 * Desligamento programado do PC (card da aba Vídeo e energia em Meu PC).
 *
 * O timer é do próprio Windows: o main só chama `shutdown.exe /s /t …` e
 * persiste a deadline no store para a UI mostrar a contagem. Por isso o
 * agendamento continua valendo com o Hub fechado — nenhum `setTimeout` do
 * processo segura o desligamento.
 *
 * Limitação conhecida: um cancelamento feito FORA do Hub (outro app ou
 * `shutdown /a` manual) não pode ser detectado enquanto a deadline está no
 * futuro — o Windows não expõe uma consulta de "há desligamento agendado".
 * O estado só é limpo quando a deadline passa (o PC desligou) ou quando o
 * usuário cancela pelo próprio Hub.
 */

const execFileAsync = promisify(execFile)

const SHUTDOWN_EXE = 'shutdown.exe'
const SHUTDOWN_COMMENT = 'Desligamento programado pelo Kolnd Hub'
const COMMAND_TIMEOUT_MS = 10_000

/** `shutdown.exe` retorna 1116 quando não há desligamento em andamento. */
const RC_NO_SHUTDOWN = 1116
/** 1190: já existe um desligamento agendado que o `/a` não conseguiu limpar. */
const RC_ALREADY_SCHEDULED = 1190

const INVALID_MINUTES_ERROR = 'Escolha um tempo entre 1 minuto e 24 horas.'
const ALREADY_SCHEDULED_ERROR =
  'Já existe um desligamento agendado no Windows. Cancele-o e tente novamente.'
const GENERIC_SCHEDULE_ERROR = 'Não foi possível agendar o desligamento. Tente novamente.'
const GENERIC_CANCEL_ERROR = 'Não foi possível cancelar o desligamento. Tente novamente.'
const GENERIC_SHUTDOWN_NOW_ERROR = 'Não foi possível desligar o PC. Tente novamente.'
const UNINSTALL_IN_PROGRESS_ERROR = 'Uma desinstalação está em andamento — aguarde o término.'

const INACTIVE_STATUS: PowerScheduleStatus = {
  active: false,
  shutdownAt: null,
  secondsRemaining: null
}

function inactiveStatus(): PowerScheduleStatus {
  return { ...INACTIVE_STATUS }
}

/**
 * Roda `shutdown.exe` sem shell e devolve o código de saída real.
 *
 * `execFile` rejeita em código != 0; o `code` do erro é o rc do processo
 * (string como `ENOENT` quando o binário nem iniciou → -1).
 */
async function runShutdown(args: string[]): Promise<number> {
  try {
    await execFileAsync(SHUTDOWN_EXE, args, {
      windowsHide: true,
      timeout: COMMAND_TIMEOUT_MS
    })
    return 0
  } catch (err) {
    const code = (err as { code?: unknown }).code
    return typeof code === 'number' ? code : -1
  }
}

/** Status atual; deadline expirada é tratada como inativa e limpa o store. */
export function getPowerScheduleStatus(now: number = Date.now()): PowerScheduleStatus {
  const shutdownAt = getPowerShutdownAt()
  if (shutdownAt === null) return inactiveStatus()

  const secondsRemaining = remainingSeconds(shutdownAt, now)
  if (secondsRemaining === null || secondsRemaining <= 0) {
    // Ou o Windows desligou e o Hub voltou sem estado, ou o desligamento foi
    // cancelado por fora. Em ambos os casos a deadline não vale mais.
    setPowerShutdownAt(null)
    logger.info('power', 'deadline expirada — estado do desligamento limpo')
    return inactiveStatus()
  }

  return { active: true, shutdownAt, secondsRemaining }
}

function safeStatus(): PowerScheduleStatus {
  try {
    return getPowerScheduleStatus()
  } catch (err) {
    logger.warn('power', `falha ao ler o estado do desligamento: ${String(err)}`)
    return inactiveStatus()
  }
}

/** Inteiro de 1 a 1440 minutos; qualquer outra coisa → null. */
function readMinutes(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isInteger(value)) return null
  if (value < MIN_SHUTDOWN_MINUTES || value > MAX_SHUTDOWN_MINUTES) return null
  return value
}

/**
 * Agenda o desligamento em N minutos.
 *
 * Se o Hub já tinha uma deadline, tenta descartá-la antes (`/a`, best-effort)
 * para o `/s` não ser recusado com 1190. A chave do store só é gravada depois
 * de o Windows aceitar o comando.
 */
export async function scheduleShutdown(minutes: unknown): Promise<PowerActionResult> {
  const totalMinutes = readMinutes(minutes)
  if (totalMinutes === null) {
    return { ok: false, error: INVALID_MINUTES_ERROR, status: safeStatus() }
  }

  if (getPowerShutdownAt() !== null) {
    const cancelRc = await runShutdown(['/a'])
    if (cancelRc !== 0 && cancelRc !== RC_NO_SHUTDOWN) {
      logger.warn('power', `não foi possível descartar o agendamento anterior (rc ${cancelRc})`)
    }
  }

  const seconds = totalMinutes * 60
  const rc = await runShutdown(['/s', '/t', String(seconds), '/c', SHUTDOWN_COMMENT])
  if (rc !== 0) {
    logger.warn('power', `shutdown /s recusado (rc ${rc})`)
    return {
      ok: false,
      error: rc === RC_ALREADY_SCHEDULED ? ALREADY_SCHEDULED_ERROR : GENERIC_SCHEDULE_ERROR,
      status: safeStatus()
    }
  }

  const shutdownAt = Date.now() + seconds * 1000
  const saved = setPowerShutdownAt(shutdownAt)
  if (!saved.success) {
    // O Windows já aceitou; a chave é só o espelho para a UI. Mantém a
    // resposta ativa (é a verdade) e registra o problema.
    logger.warn('power', `desligamento agendado sem salvar o estado: ${saved.error ?? '?'}`)
  }
  logger.info(
    'power',
    `desligamento agendado para ${formatClockTime(shutdownAt)} (${totalMinutes} min)`
  )

  const status: PowerScheduleStatus = {
    active: true,
    shutdownAt,
    secondsRemaining: remainingSeconds(shutdownAt, Date.now())
  }
  return { ok: true, status }
}

/** Cancela o desligamento agendado. 1116 conta como "já inativo". */
export async function cancelShutdown(): Promise<PowerActionResult> {
  const rc = await runShutdown(['/a'])
  if (rc !== 0 && rc !== RC_NO_SHUTDOWN) {
    logger.warn('power', `shutdown /a recusado (rc ${rc})`)
    return { ok: false, error: GENERIC_CANCEL_ERROR, status: safeStatus() }
  }

  setPowerShutdownAt(null)
  logger.info(
    'power',
    rc === RC_NO_SHUTDOWN
      ? 'cancelamento: nenhum desligamento em andamento'
      : 'desligamento cancelado'
  )
  return { ok: true, status: inactiveStatus() }
}

/**
 * Desligamento IMEDIATO do PC (item "Desligar o PC" do Big Picture).
 *
 * Sem argumentos (o renderer não escolhe nada) e **sem `/f`**: o Windows avisa
 * os apps e o Hub não encerra a si mesmo — o SO fecha tudo e o `session-end` da
 * janela principal já marca a saída. Um agendamento anterior é descartado antes
 * (`/a`, best-effort) para o `/s` não ser recusado com 1190, e a chave
 * `power.shutdownAt` é limpa porque a deadline agendada não vale mais.
 *
 * Durante uma desinstalação destrutiva o pedido é recusado: desligar no meio de
 * um msiexec/wipe deixaria o sistema pela metade.
 */
export async function shutdownNow(): Promise<PowerActionResult> {
  if (isAnyUninstallInProgress()) {
    logger.warn('power', 'desligamento imediato recusado: desinstalação em andamento')
    return { ok: false, error: UNINSTALL_IN_PROGRESS_ERROR, status: safeStatus() }
  }

  if (getPowerShutdownAt() !== null) {
    const cancelRc = await runShutdown(['/a'])
    if (cancelRc !== 0 && cancelRc !== RC_NO_SHUTDOWN) {
      logger.warn('power', `não foi possível descartar o agendamento anterior (rc ${cancelRc})`)
    }
  }

  const rc = await runShutdown(['/s', '/t', '0', '/c', SHUTDOWN_COMMENT])
  if (rc !== 0) {
    logger.warn('power', `shutdown imediato recusado (rc ${rc})`)
    return {
      ok: false,
      error: rc === RC_ALREADY_SCHEDULED ? ALREADY_SCHEDULED_ERROR : GENERIC_SHUTDOWN_NOW_ERROR,
      status: safeStatus()
    }
  }

  setPowerShutdownAt(null)
  logger.info('power', 'desligamento imediato solicitado pelo usuário')
  return { ok: true, status: inactiveStatus() }
}

/** Registra os canais IPC do desligamento programado (aba Vídeo e energia). */
export function registerPowerScheduleIpc(): void {
  ipcMain.handle('power:get-schedule', (): PowerScheduleStatus => safeStatus())

  ipcMain.handle(
    'power:schedule-shutdown',
    async (_event, minutes: unknown): Promise<PowerActionResult> => {
      try {
        return await scheduleShutdown(minutes)
      } catch (err) {
        logger.warn('power', `falha inesperada ao agendar o desligamento: ${String(err)}`)
        return { ok: false, error: GENERIC_SCHEDULE_ERROR, status: safeStatus() }
      }
    }
  )

  ipcMain.handle('power:cancel-shutdown', async (): Promise<PowerActionResult> => {
    try {
      return await cancelShutdown()
    } catch (err) {
      logger.warn('power', `falha inesperada ao cancelar o desligamento: ${String(err)}`)
      return { ok: false, error: GENERIC_CANCEL_ERROR, status: safeStatus() }
    }
  })

  // Sem argumentos: o renderer só confirma na UI e chama; o main decide tudo.
  ipcMain.handle('power:shutdown-now', async (): Promise<PowerActionResult> => {
    try {
      return await shutdownNow()
    } catch (err) {
      logger.warn('power', `falha inesperada ao desligar o PC: ${String(err)}`)
      return { ok: false, error: GENERIC_SHUTDOWN_NOW_ERROR, status: safeStatus() }
    }
  })
}
