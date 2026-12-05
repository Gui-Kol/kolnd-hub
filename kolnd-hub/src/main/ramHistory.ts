import { randomUUID } from 'crypto'
import { ipcMain } from 'electron'
import {
  RAM_CLEANUP_HISTORY_LIMIT,
  type RamCleanupEntry,
  type RamOptimizeResult
} from '../shared/ram'
import { getRamCleanupHistory, setRamCleanupHistory } from './store'
import { logger } from './logger'

/** Tamanho máximo da mensagem de erro persistida; o restante é descartado. */
const MAX_ERROR_LENGTH = 120

/** Número finito e não negativo; qualquer outro valor vira null. */
function numberOrNull(value: number | null): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null
}

/**
 * Monta a entrada do histórico a partir do resultado da limpeza.
 *
 * Função pura (exceto pelo id/timestamp) para os testes não tocarem no store.
 * `freedPercent` usa o disponível ANTES como base — sem essa leitura, fica
 * null em vez de inventar percentual.
 */
export function buildRamCleanupEntry(
  result: RamOptimizeResult,
  origin: 'auto' | 'manual'
): RamCleanupEntry {
  const freedBytes = numberOrNull(result.freedBytes) ?? 0
  const beforeAvailableBytes = numberOrNull(result.beforeAvailableBytes)
  const afterAvailableBytes = numberOrNull(result.afterAvailableBytes)
  const freedPercent =
    beforeAvailableBytes !== null && beforeAvailableBytes > 0
      ? Math.round((freedBytes / beforeAvailableBytes) * 100)
      : null

  const entry: RamCleanupEntry = {
    id: randomUUID(),
    at: new Date().toISOString(),
    origin,
    mode: result.mode,
    trigger: origin === 'auto' ? 'automatica' : 'manual',
    ok: result.ok,
    freedBytes,
    beforeAvailableBytes,
    afterAvailableBytes,
    freedPercent
  }

  if (result.cancelled) entry.cancelled = true
  if (result.error) {
    const short = result.error.trim().slice(0, MAX_ERROR_LENGTH)
    if (short) entry.error = short
  }
  return entry
}

/**
 * Registra uma limpeza no histórico persistido (mais recente primeiro, cap 5).
 *
 * Best-effort de propósito: uma falha de disco no histórico nunca pode
 * derrubar a otimização de RAM que o usuário pediu.
 */
export function recordRamCleanup(result: RamOptimizeResult, origin: 'auto' | 'manual'): void {
  try {
    const entry = buildRamCleanupEntry(result, origin)
    const current = getRamCleanupHistory()
    const next = [entry, ...current.filter((item) => item.id !== entry.id)].slice(
      0,
      RAM_CLEANUP_HISTORY_LIMIT
    )
    if (!setRamCleanupHistory(next)) {
      logger.warn('ram', 'Não foi possível persistir o histórico de limpeza de RAM')
    }
  } catch (err) {
    logger.warn('ram', 'Falha ao registrar o histórico de limpeza de RAM:', err)
  }
}

/** Registra o canal de leitura do histórico (sem argumentos por contrato). */
export function registerRamHistoryIpc(): void {
  ipcMain.handle('ram:cleanup-history', (_event, ...args: unknown[]): RamCleanupEntry[] => {
    if (args.length > 0) {
      logger.warn('ram', 'ram:cleanup-history ignorou argumentos inesperados')
    }
    return getRamCleanupHistory()
  })
}
