/** Janela fixa simples para impedir que um renderer comprometido dispare uploads sem freio. */
export class TelemetryRateLimiter {
  private windowStartedAt = Number.NEGATIVE_INFINITY
  private count = 0

  constructor(
    private readonly limit: number,
    private readonly windowMs: number
  ) {}

  consume(now: number): boolean {
    if (!Number.isFinite(now) || now < 0) return false
    if (now < this.windowStartedAt || now - this.windowStartedAt >= this.windowMs) {
      this.windowStartedAt = now
      this.count = 0
    }
    if (this.count >= this.limit) return false
    this.count += 1
    return true
  }
}
