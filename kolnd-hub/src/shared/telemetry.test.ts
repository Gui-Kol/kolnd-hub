import { describe, expect, it } from 'vitest'
import {
  normalizeLicense,
  normalizePublicTelemetryPreferences,
  normalizeRemoteConfig,
  normalizeTelemetryEndpoint,
  normalizeTelemetryError,
  normalizeTelemetryEvent,
  normalizeTelemetryFeedback,
  normalizeTelemetryPreferences
} from './telemetry'

describe('telemetry privacy and validation', () => {
  it('requires HTTPS Google Apps Script URL and keeps consent disabled without complete config', () => {
    expect(
      normalizeTelemetryEndpoint('http://script.google.com/macros/s/abcdefghijklmnop/exec')
    ).toBeNull()
    expect(
      normalizeTelemetryEndpoint('https://evil.example/macros/s/abcdefghijklmnop/exec')
    ).toBeNull()
    expect(
      normalizeTelemetryEndpoint('https://script.google.com/macros/s/abcdefghijklmnop/exec')
    ).not.toBeNull()
    expect(
      normalizeTelemetryPreferences({ enabled: true, endpoint: '', apiKey: '', installationId: '' })
        .enabled
    ).toBe(false)
  })

  it('allows only generic event labels and rejects path-like names', () => {
    const base = {
      eventId: '123e4567-e89b-42d3-a456-426614174000',
      timestamp: '2026-01-01T00:00:00Z',
      type: 'navigation',
      area: 'dashboard',
      action: 'open',
      version: '1.4.0'
    }
    expect(normalizeTelemetryEvent(base)).not.toBeNull()
    expect(normalizeTelemetryEvent({ ...base, area: 'C:\\Users\\Player' })).toBeNull()
  })

  it('rejects feedback containing obvious secrets, IPs, URLs, or local paths', () => {
    const base = { timestamp: '2026-01-01T00:00:00Z', category: 'problema', version: '1.4.0' }
    for (const message of [
      'token=abc123',
      'https://example.com',
      '192.168.1.2',
      'C:\\Users\\Player',
      'pessoa@example.com',
      '/home/player/dados.txt',
      'powershell.exe -Command Get-Content'
    ]) {
      expect(normalizeTelemetryFeedback({ ...base, message })).toBeNull()
    }
    expect(
      normalizeTelemetryFeedback({ ...base, message: 'A navegação ficou lenta.' })
    ).not.toBeNull()
  })

  it('accepts only coded errors and never forwards raw stacks', () => {
    const base = {
      eventId: '123e4567-e89b-42d3-a456-426614174000',
      timestamp: '2026-01-01T00:00:00Z',
      type: 'operation',
      screen: 'dashboard',
      message: 'operation_failed'
    }
    expect(normalizeTelemetryError(base)).not.toBeNull()
    expect(normalizeTelemetryError({ ...base, message: 'Falha em C:\\Users\\Player' })).toBeNull()
    expect(
      normalizeTelemetryError({ ...base, stack: 'Error at C:\\Users\\Player\\app.ts' })
    ).not.toHaveProperty('stack')
  })

  it('fails closed on malformed remote data and never exposes the API key', () => {
    expect(normalizeRemoteConfig({ betaEnabled: true, message: 'Texto informativo' })).toEqual({
      betaEnabled: true,
      message: 'Texto informativo'
    })
    expect(normalizeRemoteConfig({ betaEnabled: true, message: '<script>x</script>' })).toBeNull()
    expect(normalizeLicense({ status: 'ATIVO', expiresAt: 'data inválida' })).toBeNull()
    expect(
      normalizePublicTelemetryPreferences({
        enabled: false,
        endpoint: '',
        installationId: '123e4567-e89b-42d3-a456-426614174000',
        apiKey: 'não pode vazar'
      })
    ).toBeNull()
  })

  it('rejects malformed UUIDs, extra fields and non-ISO timestamps', () => {
    const base = {
      eventId: '123e4567-e89b-42d3-a456-426614174000',
      timestamp: '2026-01-01T00:00:00Z',
      type: 'navigation',
      area: 'dashboard',
      action: 'open',
      version: '1.4.0'
    }
    expect(
      normalizeTelemetryEvent({ ...base, eventId: '------------------------------------' })
    ).toBeNull()
    expect(normalizeTelemetryEvent({ ...base, timestamp: '01/01/2026' })).toBeNull()
    expect(normalizeTelemetryEvent({ ...base, gameName: 'não permitido' })).toBeNull()
  })
})
