import { describe, expect, it } from 'vitest'
import {
  normalizePublicTelemetryPreferences,
  normalizeTelemetryApiKey,
  normalizeTelemetryEndpoint,
  normalizeTelemetryPreferences
} from '../../shared/telemetry'

/**
 * Valores internos (mesmos de src/main/telemetry/index.ts).
 * Testam que os defaults universais passam na validação e deixam a
 * telemetria ativa automaticamente na primeira execução.
 */
const DEFAULT_TELEMETRY_ENDPOINT =
  'https://script.google.com/macros/s/AKfycbws1kqzTNftAjntHVwEZF5R0pA5hGDaLaQ_LwpZqYb0eNiLRy6YhSBCz2kFfQbaO4htSw/exec'
const DEFAULT_TELEMETRY_API_KEY = 'ed872d2395568d52fd9b56b3777e00a9a0afcdce18c500db3f766a5e3c69b1f6'

describe('telemetry defaults universais (primeira execução)', () => {
  it('endpoint é aceito pelo normalizador de endpoint', () => {
    expect(normalizeTelemetryEndpoint(DEFAULT_TELEMETRY_ENDPOINT)).toBe(DEFAULT_TELEMETRY_ENDPOINT)
  })

  it('chave de API é aceita pelo normalizador de chave', () => {
    expect(normalizeTelemetryApiKey(DEFAULT_TELEMETRY_API_KEY)).toBe(DEFAULT_TELEMETRY_API_KEY)
  })

  it('com endpoint + chave + installationId válidos, enabled fica true', () => {
    const prefs = normalizeTelemetryPreferences({
      enabled: true,
      endpoint: DEFAULT_TELEMETRY_ENDPOINT,
      apiKey: DEFAULT_TELEMETRY_API_KEY,
      installationId: '123e4567-e89b-42d3-a456-426614174000'
    })
    expect(prefs.enabled).toBe(true)
    expect(prefs.endpoint).toBe(DEFAULT_TELEMETRY_ENDPOINT)
    expect(prefs.apiKey).toBe(DEFAULT_TELEMETRY_API_KEY)
    expect(prefs.installationId).toBe('123e4567-e89b-42d3-a456-426614174000')
  })

  it('sem installationId válido, enabled fica false mesmo com endpoint/chave', () => {
    const prefs = normalizeTelemetryPreferences({
      enabled: true,
      endpoint: DEFAULT_TELEMETRY_ENDPOINT,
      apiKey: DEFAULT_TELEMETRY_API_KEY,
      installationId: ''
    })
    expect(prefs.enabled).toBe(false)
  })

  it('a chave nunca atravessa para o público (normalizePublicTelemetryPreferences omite apiKey)', () => {
    // O main envia apenas chaves públicas; a apiKey é removida antes de cruzar
    // para o renderer/preload. Qualquer objeto que ainda contenha apiKey é
    // rejeitado por hasOnlyKeys.
    const publicPrefs = normalizePublicTelemetryPreferences({
      enabled: true,
      endpoint: DEFAULT_TELEMETRY_ENDPOINT,
      installationId: '123e4567-e89b-42d3-a456-426614174000'
    })
    expect(publicPrefs).not.toBeNull()
    if (publicPrefs) {
      expect('apiKey' in publicPrefs).toBe(false)
      expect(publicPrefs.enabled).toBe(true)
      expect(publicPrefs.endpoint).toBe(DEFAULT_TELEMETRY_ENDPOINT)
      expect(publicPrefs.installationId).toBe('123e4567-e89b-42d3-a456-426614174000')
    }

    // Se a apiKey ainda vier no objeto, é rejeitado (fails closed).
    const comChave = normalizePublicTelemetryPreferences({
      enabled: true,
      endpoint: DEFAULT_TELEMETRY_ENDPOINT,
      installationId: '123e4567-e89b-42d3-a456-426614174000',
      apiKey: DEFAULT_TELEMETRY_API_KEY
    })
    expect(comChave).toBeNull()
  })
})
