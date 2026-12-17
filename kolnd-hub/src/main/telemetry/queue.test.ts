import { describe, expect, it } from 'vitest'
import { TELEMETRY_RETRY_DELAYS_MS, TelemetryQueue, normalizeQueue } from './queue'
import type { TelemetryQueuedEvent } from '../../shared/telemetry'

function event(id = '123e4567-e89b-42d3-a456-426614174000') {
  return {
    eventId: id,
    timestamp: '2026-01-01T00:00:00.000Z',
    type: 'navigation' as const,
    area: 'dashboard',
    action: 'open',
    version: '1.4.0'
  }
}

function adapter(initial: TelemetryQueuedEvent[] = []) {
  let items: unknown = initial
  return {
    adapter: {
      read: async () => items,
      write: async (next: TelemetryQueuedEvent[]) => {
        items = next
      }
    },
    get: () => items as TelemetryQueuedEvent[]
  }
}

describe('telemetry durable queue', () => {
  it('revalidates and deduplicates persisted values', () => {
    expect(
      normalizeQueue([
        { ...event(), attempts: 0, nextAttemptAt: 0 },
        { ...event(), attempts: 0, nextAttemptAt: 0 }
      ])
    ).toHaveLength(1)
    expect(
      normalizeQueue([{ ...event(), area: 'C:\\Users', attempts: 0, nextAttemptAt: 0 }])
    ).toHaveLength(0)
  })

  it('does not delete items until server success and retries with schedule', async () => {
    const storage = adapter()
    let now = 1000
    const queue = new TelemetryQueue(storage.adapter, { now: () => now })
    await queue.enqueue(event())
    expect(await queue.flush(async () => false, true)).toBe(0)
    expect(storage.get()[0].nextAttemptAt).toBe(61_000)
    now = 61_000
    expect(await queue.flush(async () => true, true)).toBe(1)
    expect(storage.get()).toHaveLength(0)
  })

  it('applies 1/5/15/30 minute retries and then prunes the exhausted item', async () => {
    const storage = adapter()
    let now = 1000
    const queue = new TelemetryQueue(storage.adapter, { now: () => now })
    await queue.enqueue(event())
    for (let attempt = 0; attempt < TELEMETRY_RETRY_DELAYS_MS.length; attempt++) {
      await queue.flush(async () => false, true)
      expect(storage.get()[0].attempts).toBe(attempt + 1)
      expect(storage.get()[0].nextAttemptAt).toBe(now + TELEMETRY_RETRY_DELAYS_MS[attempt])
      now += TELEMETRY_RETRY_DELAYS_MS[attempt]
    }
    await queue.flush(async () => false, true)
    expect(storage.get()).toHaveLength(0)
  })

  it('limits a flush to ten items', async () => {
    const storage = adapter()
    const queue = new TelemetryQueue(storage.adapter, { now: () => 1000 })
    for (let index = 0; index < 12; index++) {
      await queue.enqueue(event(`00000000-0000-4000-8000-${String(index).padStart(12, '0')}`))
    }
    let received = 0
    expect(
      await queue.flush(async (items) => {
        received = items.length
        return true
      }, true)
    ).toBe(10)
    expect(received).toBe(10)
    expect(storage.get()).toHaveLength(2)
  })

  it('never flushes when consent is off and supports revocation clearing', async () => {
    const storage = adapter()
    const queue = new TelemetryQueue(storage.adapter)
    await queue.enqueue(event())
    expect(await queue.flush(async () => true, false)).toBe(0)
    expect(storage.get()).toHaveLength(1)
    await queue.clear()
    expect(storage.get()).toHaveLength(0)
  })

  it('serializes revocation after an in-flight flush without resurrecting entries', async () => {
    const storage = adapter()
    const queue = new TelemetryQueue(storage.adapter, { now: () => 1000 })
    await queue.enqueue(event())
    let release: (value: boolean) => void = () => undefined
    const flushing = queue.flush(
      () =>
        new Promise<boolean>((resolve) => {
          release = resolve
        }),
      true
    )
    await Promise.resolve()
    await Promise.resolve()
    const clearing = queue.clear()
    release(false)
    await flushing
    await clearing
    expect(storage.get()).toHaveLength(0)
  })
})
