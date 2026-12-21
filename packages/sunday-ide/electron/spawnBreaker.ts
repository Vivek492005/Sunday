/**
 * Crash circuit breaker for language servers: at most `limit` starts of one
 * server in `windowMs`. A start that Sunday ended on purpose (a folder was
 * added, the settings changed) is forgiven, so only crashes count.
 */
export class SpawnBreaker {
  private starts = new Map<string, number[]>();

  constructor(
    private readonly limit = 3,
    private readonly windowMs = 60_000,
  ) {}

  /** Whether another start is allowed now. */
  allow(key: string, now = Date.now()): boolean {
    const recent = (this.starts.get(key) ?? []).filter((t) => now - t < this.windowMs);
    this.starts.set(key, recent);
    return recent.length < this.limit;
  }

  /** Record a start; returns its time, to hand back to `forgive`. */
  record(key: string, now = Date.now()): number {
    const list = this.starts.get(key) ?? [];
    list.push(now);
    this.starts.set(key, list);
    return now;
  }

  /** The start at `startedAt` ended because Sunday stopped it: do not count it. */
  forgive(key: string, startedAt: number): void {
    const list = this.starts.get(key);
    if (!list) return;
    const i = list.indexOf(startedAt);
    if (i >= 0) list.splice(i, 1);
  }
}
