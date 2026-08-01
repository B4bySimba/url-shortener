/**
 * Sliding-window rate limiter keyed by client IP. A fixed window would let roughly twice the
 * limit through around the reset boundary; keeping raw timestamps and dropping stale ones
 * costs a little memory and removes that hole.
 */

export class RateLimiter {
  private hits = new Map<string, number[]>();

  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
    private readonly now: () => number = Date.now,
  ) {}

  /** Returns null when allowed, or the number of seconds to wait. */
  check(key: string): number | null {
    const now = this.now();
    const cutoff = now - this.windowMs;
    const recent = (this.hits.get(key) ?? []).filter((t) => t > cutoff);

    if (recent.length >= this.limit) {
      this.hits.set(key, recent);
      const oldest = recent[0] as number;
      return Math.max(1, Math.ceil((oldest + this.windowMs - now) / 1000));
    }
    recent.push(now);
    this.hits.set(key, recent);
    return null;
  }
}
