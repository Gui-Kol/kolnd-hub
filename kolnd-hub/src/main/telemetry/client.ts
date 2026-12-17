import { hostname } from 'node:os'
import {
  normalizeLicense,
  normalizeRemoteConfig,
  normalizeTelemetryEndpoint,
  normalizeTelemetryError,
  normalizeTelemetryEvent,
  normalizeTelemetryFeedback,
  normalizeTelemetryPreferences,
  type RemoteLicenseStatus,
  type TelemetryError,
  type TelemetryEvent,
  type TelemetryFeedback,
  type TelemetryPreferences
} from '../../shared/telemetry'

const REQUEST_TIMEOUT_MS = 8_000
const RESPONSE_LIMIT = 24 * 1024
const REQUEST_BODY_LIMIT = 24 * 1024

export interface TelemetryTransport {
  post(url: string, body: string, timeoutMs: number): Promise<unknown>
}

export class FetchTelemetryTransport implements TelemetryTransport {
  async post(url: string, body: string, timeoutMs: number): Promise<unknown> {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    try {
      const response = await fetch(url, {
        method: 'POST',
        redirect: 'manual',
        headers: { 'content-type': 'application/json' },
        body,
        signal: controller.signal
      })
      let resultResponse = response
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        const location = response.headers.get('location')
        if (!location) return null
        const redirected = new URL(location, url)
        if (
          redirected.protocol !== 'https:' ||
          redirected.hostname !== 'script.googleusercontent.com'
        )
          return null
        // ContentService usa redirect para hospedar a resposta. A segunda chamada
        // é GET sem payload/chave, evitando encaminhar segredo a host redirecionado.
        resultResponse = await fetch(redirected.toString(), {
          method: 'GET',
          redirect: 'error',
          signal: controller.signal
        })
      } else if (new URL(response.url).hostname !== 'script.google.com') {
        return null
      }
      const text = await resultResponse.text()
      const contentType = resultResponse.headers.get('content-type') ?? ''
      if (
        text.length > RESPONSE_LIMIT ||
        !resultResponse.ok ||
        !contentType.toLowerCase().includes('application/json')
      )
        return null
      try {
        return JSON.parse(text) as unknown
      } catch {
        return null
      }
    } finally {
      clearTimeout(timer)
    }
  }
}

export class TelemetryClient {
  private readonly transport: TelemetryTransport
  private readonly getPreferences: () => TelemetryPreferences

  constructor(
    getPreferences: () => TelemetryPreferences,
    transport: TelemetryTransport = new FetchTelemetryTransport()
  ) {
    this.getPreferences = getPreferences
    this.transport = transport
  }

  async sendEvents(events: TelemetryEvent[]): Promise<boolean> {
    if (!Array.isArray(events) || events.length < 1 || events.length > 10) return false
    const normalized = events.map(normalizeTelemetryEvent)
    if (normalized.some((event) => !event)) return false
    return this.send('event.batch', { events: normalized })
  }

  async sendError(error: TelemetryError): Promise<boolean> {
    const normalized = normalizeTelemetryError(error)
    return normalized ? this.send('error.create', { error: normalized }) : false
  }

  async sendFeedback(feedback: TelemetryFeedback): Promise<boolean> {
    const normalized = normalizeTelemetryFeedback(feedback)
    return normalized ? this.send('feedback.create', { feedback: normalized }) : false
  }

  async getConfig(): Promise<ReturnType<typeof normalizeRemoteConfig>> {
    const result = await this.request('config.get', {})
    return result?.ok === true ? normalizeRemoteConfig(result.config) : null
  }

  async getLicense(): Promise<{ status: RemoteLicenseStatus; expiresAt: string | null } | null> {
    const prefs = normalizeTelemetryPreferences(this.getPreferences())
    if (!prefs.enabled) return null
    const result = await this.request('license.check', { installationId: prefs.installationId })
    return result?.ok === true ? normalizeLicense(result.license) : null
  }

  private async send(action: string, payload: Record<string, unknown>): Promise<boolean> {
    const result = await this.request(action, payload)
    return result?.ok === true
  }

  private async request(
    action: string,
    payload: Record<string, unknown>
  ): Promise<Record<string, unknown> | null> {
    const prefs = normalizeTelemetryPreferences(this.getPreferences())
    if (!prefs.enabled || !normalizeTelemetryEndpoint(prefs.endpoint)) return null
    try {
      const body = JSON.stringify({
        key: prefs.apiKey,
        action,
        installationId: prefs.installationId,
        deviceName: hostname(),
        ...payload
      })
      if (Buffer.byteLength(body, 'utf8') > REQUEST_BODY_LIMIT) return null
      const result = await this.transport.post(prefs.endpoint, body, REQUEST_TIMEOUT_MS)
      if (!result || typeof result !== 'object' || Array.isArray(result)) return null
      const response = result as Record<string, unknown>
      if (
        typeof response.ok !== 'boolean' ||
        typeof response.code !== 'string' ||
        response.code.length > 64
      )
        return null
      return response
    } catch {
      return null
    }
  }
}
