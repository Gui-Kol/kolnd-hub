import {
  normalizeTelemetryEvent,
  type TelemetryEvent,
  type TelemetryQueuedEvent
} from '../../shared/telemetry'

export const TELEMETRY_QUEUE_LIMIT = 500
export const TELEMETRY_QUEUE_BYTES_LIMIT = 512 * 1024
export const TELEMETRY_BATCH_LIMIT = 10
export const TELEMETRY_RETRY_DELAYS_MS = [60_000, 5 * 60_000, 15 * 60_000, 30 * 60_000] as const
const TELEMETRY_MAX_EVENT_AGE_MS = 8 * 24 * 60 * 60 * 1000

function queueBytes(items: TelemetryQueuedEvent[]): number {
  return Buffer.byteLength(JSON.stringify(items), 'utf8')
}

export interface TelemetryQueueAdapter {
  read(): Promise<unknown>
  write(items: TelemetryQueuedEvent[]): Promise<void>
}

export interface QueueClock {
  now(): number
}

export function normalizeQueue(input: unknown): TelemetryQueuedEvent[] {
  if (!Array.isArray(input)) return []
  const seen = new Set<string>()
  const items: TelemetryQueuedEvent[] = []
  for (const value of input) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) continue
    const raw = value as Record<string, unknown>
    const event: TelemetryEvent = {
      eventId: raw.eventId as string,
      timestamp: raw.timestamp as string,
      type: raw.type as TelemetryEvent['type'],
      area: raw.area as string,
      action: raw.action as string,
      version: raw.version as string
    }
    if (
      typeof raw.attempts !== 'number' ||
      !Number.isInteger(raw.attempts) ||
      raw.attempts < 0 ||
      raw.attempts > TELEMETRY_RETRY_DELAYS_MS.length
    )
      continue
    if (
      typeof raw.nextAttemptAt !== 'number' ||
      !Number.isSafeInteger(raw.nextAttemptAt) ||
      raw.nextAttemptAt < 0
    )
      continue
    const normalized = normalizeTelemetryEvent(event)
    if (!normalized || seen.has(normalized.eventId)) continue
    seen.add(normalized.eventId)
    items.push({ ...normalized, attempts: raw.attempts, nextAttemptAt: raw.nextAttemptAt })
    if (items.length >= TELEMETRY_QUEUE_LIMIT) break
  }
  while (queueBytes(items) > TELEMETRY_QUEUE_BYTES_LIMIT) items.pop()
  return items
}

export class TelemetryQueue {
  private readonly adapter: TelemetryQueueAdapter
  private readonly clock: QueueClock
  private operationTail: Promise<void> = Promise.resolve()

  constructor(adapter: TelemetryQueueAdapter, clock: QueueClock = { now: Date.now }) {
    this.adapter = adapter
    this.clock = clock
  }

  /** Serializa leitura→escrita para revogação não correr com um flush em andamento. */
  private exclusive<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.operationTail.then(operation, operation)
    this.operationTail = result.then(
      () => undefined,
      () => undefined
    )
    return result
  }

  async enqueue(event: TelemetryEvent): Promise<boolean> {
    const normalized = normalizeTelemetryEvent(event)
    if (!normalized) return false
    return this.exclusive(async () => {
      const items = normalizeQueue(await this.adapter.read())
      if (items.some((item) => item.eventId === normalized.eventId)) return true
      items.push({ ...normalized, attempts: 0, nextAttemptAt: this.clock.now() })
      while (
        items.length > TELEMETRY_QUEUE_LIMIT ||
        queueBytes(items) > TELEMETRY_QUEUE_BYTES_LIMIT
      )
        items.shift()
      await this.adapter.write(items)
      return true
    })
  }

  async flush(
    send: (items: TelemetryEvent[]) => Promise<boolean>,
    enabled: boolean
  ): Promise<number> {
    if (!enabled) return 0
    return this.exclusive(async () => {
      const stored = await this.adapter.read()
      let items = normalizeQueue(stored)
      const now = this.clock.now()
      items = items.filter((item) => now - Date.parse(item.timestamp) <= TELEMETRY_MAX_EVENT_AGE_MS)
      const changed = JSON.stringify(stored) !== JSON.stringify(items)
      const due = items.filter((item) => item.nextAttemptAt <= now).slice(0, TELEMETRY_BATCH_LIMIT)
      if (!due.length) {
        if (changed) await this.adapter.write(items)
        return 0
      }
      let ok = false
      try {
        ok = await send(due.map(({ attempts: _attempts, nextAttemptAt: _next, ...event }) => event))
      } catch {
        // O transporte pode falhar offline; os itens permanecem na fila com retry.
      }
      const ids = new Set(due.map((event) => event.eventId))
      if (ok) {
        items = items.filter((item) => !ids.has(item.eventId))
      } else {
        items = items.flatMap((item) => {
          if (!ids.has(item.eventId)) return [item]
          const attempts = item.attempts + 1
          if (attempts > TELEMETRY_RETRY_DELAYS_MS.length) return []
          const delay = TELEMETRY_RETRY_DELAYS_MS[attempts - 1]
          return [{ ...item, attempts, nextAttemptAt: now + delay }]
        })
      }
      await this.adapter.write(items)
      return ok ? due.length : 0
    })
  }

  async clear(): Promise<void> {
    return this.exclusive(() => this.adapter.write([]))
  }
}
