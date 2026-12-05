import { logger } from './logger'

/**
 * Watchdog do event loop do processo main.
 *
 * Um `setInterval` de 100 ms mede o atraso real entre ticks. Se o main ficar
 * bloqueado (ex.: `execFileSync`/`fs` síncrono pesado em um handler de IPC), o
 * próximo tick chega atrasado e o drift denuncia o travamento no log. Fica
 * ativo só em desenvolvimento ou com `KOLND_HUB_LOG_LEVEL=debug` — em produção
 * o custo e o ruído não se justificam.
 */

export const EVENT_LOOP_WATCHDOG_INTERVAL_MS = 100
export const EVENT_LOOP_STALL_THRESHOLD_MS = 100
/** No máximo um aviso por segundo, mesmo com vários stalls seguidos. */
export const EVENT_LOOP_WATCHDOG_LOG_INTERVAL_MS = 1000

/**
 * Drift do event loop: quanto o tick atrasou além do intervalo esperado.
 * Nunca negativo (um tick adiantado não é stall). Função pura para teste.
 */
export function computeEventLoopDrift(
  nowMs: number,
  lastTickMs: number,
  intervalMs: number = EVENT_LOOP_WATCHDOG_INTERVAL_MS
): number {
  return Math.max(0, nowMs - lastTickMs - intervalMs)
}

/**
 * Ativo em desenvolvimento (`!app.isPackaged`) ou quando o log está em debug.
 * Função pura: recebe o estado em vez de importar `app` (testável sem Electron).
 */
export function isEventLoopWatchdogEnabled(
  isPackaged: boolean,
  logLevel: string | undefined = process.env.KOLND_HUB_LOG_LEVEL
): boolean {
  return !isPackaged || (logLevel ?? '').trim().toLowerCase() === 'debug'
}

export interface EventLoopWatchdogOptions {
  enabled: boolean
  intervalMs?: number
  thresholdMs?: number
  logIntervalMs?: number
  logger?: Pick<typeof logger, 'warn'>
  /** Relógio injetável (testes). */
  now?: () => number
}

/**
 * Inicia o watchdog e devolve a função de parada. Desabilitado → no-op.
 * O timer é `unref()`: nunca segura o processo vivo sozinho.
 */
export function startEventLoopWatchdog(options: EventLoopWatchdogOptions): () => void {
  if (!options.enabled) return () => undefined

  const intervalMs = options.intervalMs ?? EVENT_LOOP_WATCHDOG_INTERVAL_MS
  const thresholdMs = options.thresholdMs ?? EVENT_LOOP_STALL_THRESHOLD_MS
  const logIntervalMs = options.logIntervalMs ?? EVENT_LOOP_WATCHDOG_LOG_INTERVAL_MS
  const log = options.logger ?? logger
  const now = options.now ?? Date.now

  let lastTick = now()
  let lastLogAt = Number.NEGATIVE_INFINITY

  const timer = setInterval(() => {
    const at = now()
    const drift = computeEventLoopDrift(at, lastTick, intervalMs)
    lastTick = at
    if (drift <= thresholdMs) return
    if (at - lastLogAt < logIntervalMs) return
    lastLogAt = at
    log.warn('perf', `event loop travado por ${Math.round(drift)} ms`)
  }, intervalMs)

  timer.unref?.()
  return () => clearInterval(timer)
}
