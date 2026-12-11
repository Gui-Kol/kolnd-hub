import { describe, expect, it } from 'vitest'
import { TelemetryRateLimiter } from './rateLimit'

describe('TelemetryRateLimiter', () => {
  it('limits each window and recovers after the interval', () => {
    const limiter = new TelemetryRateLimiter(2, 60_000)
    expect(limiter.consume(1000)).toBe(true)
    expect(limiter.consume(1001)).toBe(true)
    expect(limiter.consume(1002)).toBe(false)
    expect(limiter.consume(61_001)).toBe(true)
  })

  it('resets after a backwards clock jump and rejects invalid time', () => {
    const limiter = new TelemetryRateLimiter(1, 60_000)
    expect(limiter.consume(100_000)).toBe(true)
    expect(limiter.consume(90_000)).toBe(true)
    expect(limiter.consume(Number.NaN)).toBe(false)
  })
})
