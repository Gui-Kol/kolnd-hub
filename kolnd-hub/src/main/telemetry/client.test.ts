import { afterEach, describe, expect, it, vi } from 'vitest'
import { FetchTelemetryTransport, TelemetryClient, type TelemetryTransport } from './client'
import type { TelemetryPreferences } from '../../shared/telemetry'

vi.mock('node:os', () => ({ hostname: vi.fn(() => 'PC-TESTE-KOLND') }))

const prefs: TelemetryPreferences = {
  enabled: true,
  endpoint: 'https://script.google.com/macros/s/abcdefghijklmnop/exec',
  apiKey: 'Abcdefghijklmnopqrstuvwxyz123456',
  installationId: '123e4567-e89b-42d3-a456-426614174000'
}

afterEach(() => vi.unstubAllGlobals())

describe('TelemetryClient', () => {
  it('sends only normalized payload and uses action contract', async () => {
    let body = ''
    const transport: TelemetryTransport = {
      post: async (_url, request) => {
        body = request
        return { ok: true, code: 'ok' }
      }
    }
    const client = new TelemetryClient(() => prefs, transport)
    const ok = await client.sendEvents([
      {
        eventId: '123e4567-e89b-42d3-a456-426614174000',
        timestamp: '2026-01-01T00:00:00Z',
        type: 'navigation',
        area: 'dashboard',
        action: 'open',
        version: '1.4.0'
      }
    ])
    expect(ok).toBe(true)
    expect(JSON.parse(body)).toMatchObject({
      action: 'event.batch',
      installationId: prefs.installationId,
      deviceName: 'PC-TESTE-KOLND'
    })
  })

  it('fails closed when consent is off or transport response is malformed', async () => {
    const post = vi.fn(async () => null)
    const transport: TelemetryTransport = { post }
    const client = new TelemetryClient(() => ({ ...prefs, enabled: false }), transport)
    expect(await client.sendEvents([])).toBe(false)
    expect(await client.getConfig()).toBeNull()
    expect(post).not.toHaveBeenCalled()
  })

  it('omits raw error stacks from the outgoing payload', async () => {
    let body = ''
    const client = new TelemetryClient(() => prefs, {
      post: async (_url, request) => {
        body = request
        return { ok: true, code: 'ok' }
      }
    })
    expect(
      await client.sendError({
        eventId: '123e4567-e89b-42d3-a456-426614174000',
        timestamp: '2026-01-01T00:00:00Z',
        type: 'operation',
        screen: 'dashboard',
        message: 'operation_failed',
        stack: 'Error at C:\\Users\\Player\\app.ts'
      })
    ).toBe(true)
    expect(body).not.toContain('stack')
    expect(body).not.toContain('C:\\Users')
  })
})

describe('FetchTelemetryTransport', () => {
  it('follows only the expected ContentService redirect without forwarding the key', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(null, {
          status: 302,
          headers: { location: 'https://script.googleusercontent.com/macros/echo?id=test' }
        })
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ ok: true, code: 'ok' }), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        })
      )
    vi.stubGlobal('fetch', fetchMock)
    const transport = new FetchTelemetryTransport()
    expect(
      await transport.post(prefs.endpoint, JSON.stringify({ key: 'segredo-de-teste' }), 1000)
    ).toEqual({ ok: true, code: 'ok' })
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(fetchMock.mock.calls[1][1].method).toBe('GET')
    expect(fetchMock.mock.calls[1][1].body).toBeUndefined()
  })

  it('rejects redirects to unexpected hosts', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(null, {
        status: 302,
        headers: { location: 'https://example.com/result' }
      })
    )
    vi.stubGlobal('fetch', fetchMock)
    expect(await new FetchTelemetryTransport().post(prefs.endpoint, '{}', 1000)).toBeNull()
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})
