import { app, ipcMain, type BrowserWindow } from 'electron'
import { randomUUID } from 'node:crypto'
import {
  isTelemetryInstallationId,
  normalizeTelemetryApiKey,
  normalizeTelemetryEndpoint,
  normalizeTelemetryError,
  normalizeTelemetryEvent,
  normalizeTelemetryFeedback,
  normalizeTelemetryPreferences,
  type TelemetryPreferences
} from '../../shared/telemetry'
import { getTelemetryPreferences, setTelemetryPreferences } from '../store'
import { logger } from '../logger'
import type { TelemetryClient } from './client'
import type { TelemetryQueue } from './queue'
import { TelemetryRateLimiter } from './rateLimit'

function trustedSender(
  event: Electron.IpcMainInvokeEvent,
  getMainWindow: () => BrowserWindow | null
): boolean {
  try {
    const mainWindow = getMainWindow()
    if (!mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents)
      return false
    const frame = event.senderFrame
    if (!frame || frame !== mainWindow.webContents.mainFrame) return false
    const url = new URL(frame.url)
    if (url.protocol === 'file:') return url.pathname.toLowerCase().endsWith('/index.html')
    const developmentUrl = process.env.ELECTRON_RENDERER_URL
    return !!developmentUrl && url.origin === new URL(developmentUrl).origin
  } catch {
    return false
  }
}

function validPrefsPatch(value: unknown): Partial<TelemetryPreferences> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const raw = value as Record<string, unknown>
  const keys = Object.keys(raw)
  if (keys.some((key) => !['enabled', 'endpoint', 'apiKey'].includes(key))) return null
  const patch: Partial<TelemetryPreferences> = {}
  if ('enabled' in raw) {
    if (typeof raw.enabled !== 'boolean') return null
    patch.enabled = raw.enabled
  }
  if ('endpoint' in raw) {
    const endpoint = normalizeTelemetryEndpoint(raw.endpoint)
    if (!endpoint) return null
    patch.endpoint = endpoint
  }
  if ('apiKey' in raw) {
    const apiKey = normalizeTelemetryApiKey(raw.apiKey)
    if (!apiKey) return null
    patch.apiKey = apiKey
  }
  if (!keys.length) return null
  return patch
}

export function registerTelemetryIpc(
  client: TelemetryClient,
  queue: TelemetryQueue,
  getMainWindow: () => BrowserWindow | null
): void {
  const immediateSendLimit = new TelemetryRateLimiter(10, 60_000)
  const remoteReadLimit = new TelemetryRateLimiter(6, 60_000)
  ipcMain.handle('telemetry:get-preferences', (event) => {
    if (!trustedSender(event, getMainWindow)) return null
    const { enabled, endpoint, installationId } = getTelemetryPreferences()
    return {
      enabled: enabled === true,
      endpoint: normalizeTelemetryEndpoint(endpoint) ?? '',
      installationId: isTelemetryInstallationId(installationId) ? installationId.toLowerCase() : ''
    }
  })

  ipcMain.handle('telemetry:set-preferences', async (event, value: unknown) => {
    if (!trustedSender(event, getMainWindow)) return { success: false, error: 'Origem inválida.' }
    const patch = validPrefsPatch(value)
    if (!patch) return { success: false, error: 'Preferências inválidas.' }
    const current = getTelemetryPreferences()
    const next = normalizeTelemetryPreferences({ ...current, ...patch })
    if (patch.enabled === true && !next.enabled)
      return { success: false, error: 'Configure endpoint e chave antes de ativar.' }
    const destinationChanged = next.endpoint !== current.endpoint || next.apiKey !== current.apiKey
    const saved = setTelemetryPreferences(next)
    if (saved.success) {
      logger.info('telemetry', 'preferências de telemetria salvas')
      // Limpa a fila somente ao desativar ou quando o destino mudou. Ao apenas
      // ligar o toggle não há motivo para descartar eventos já enfileirados.
      if (patch.enabled === false || destinationChanged) {
        await queue.clear().catch(() => undefined)
      }
      // Ao ativar, registra um session_start de reativação (o boot o descartou
      // porque a telemetria estava desabilitada) e então tenta enviar imediatamente
      // qualquer evento pendente, sem depender do próximo tick de 60s.
      if (patch.enabled === true && next.enabled) {
        await queue
          .enqueue({
            eventId: randomUUID(),
            timestamp: new Date().toISOString(),
            type: 'session_start',
            area: 'dashboard',
            action: 'open',
            version: app.getVersion()
          })
          .catch(() => undefined)
        logger.info(
          'telemetry',
          'toggle ativado: session_start de reativação enfileirado e flush imediato disparado'
        )
        await queue.flush((items) => client.sendEvents(items), true).catch(() => undefined)
      }
    }
    return saved
  })

  ipcMain.handle('telemetry:clear-local', async (event) => {
    if (!trustedSender(event, getMainWindow)) return { success: false, error: 'Origem inválida.' }
    const current = getTelemetryPreferences()
    const saved = setTelemetryPreferences({
      enabled: false,
      endpoint: '',
      apiKey: '',
      installationId: current.installationId
    })
    await queue.clear().catch(() => undefined)
    return saved
  })

  ipcMain.handle('telemetry:enqueue-event', async (event, value: unknown) => {
    if (!trustedSender(event, getMainWindow) || !getTelemetryPreferences().enabled)
      return { success: false }
    const normalized = normalizeTelemetryEvent(value)
    if (!normalized) return { success: false }
    try {
      return { success: await queue.enqueue(normalized) }
    } catch {
      return { success: false }
    }
  })

  ipcMain.handle('telemetry:send-error', async (event, value: unknown) => {
    if (
      !trustedSender(event, getMainWindow) ||
      !getTelemetryPreferences().enabled ||
      !immediateSendLimit.consume(Date.now())
    )
      return { success: false }
    const normalized = normalizeTelemetryError(value)
    return { success: normalized ? await client.sendError(normalized) : false }
  })

  ipcMain.handle('telemetry:send-feedback', async (event, value: unknown) => {
    if (!trustedSender(event, getMainWindow)) return { success: false }
    const prefs = getTelemetryPreferences()
    if (!prefs.enabled || !immediateSendLimit.consume(Date.now())) return { success: false }
    const feedback = normalizeTelemetryFeedback(value)
    if (!feedback) return { success: false }
    const success = await client.sendFeedback(feedback)
    return { success }
  })

  ipcMain.handle('telemetry:refresh-remote', async (event) => {
    if (
      !trustedSender(event, getMainWindow) ||
      !getTelemetryPreferences().enabled ||
      !remoteReadLimit.consume(Date.now())
    )
      return { config: null, license: null }
    const [config, license] = await Promise.all([client.getConfig(), client.getLicense()])
    return { config, license }
  })
}
