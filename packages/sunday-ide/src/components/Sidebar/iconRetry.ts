/**
 * Extension icons in the Extensions view: an icon that did not load (a slow
 * or failed download from Open VSX) is asked for again a few times, instead
 * of leaving its letter placeholder until the view is opened again. The main
 * process keeps a failed download about 15 s, so the first retry comes after.
 */
export const ICON_RETRY_DELAYS_MS: readonly number[] = [16_000, 32_000, 64_000];

export interface RetryTimers {
  set(fn: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

const realTimers: RetryTimers = {
  set: (fn, ms) => setTimeout(fn, ms),
  clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
};

/** Asks for an icon, and again after each delay until it comes. Returns a cancel function. */
export function loadIconWithRetry(
  ask: () => Promise<string | null>,
  onIcon: (data: string) => void,
  timers: RetryTimers = realTimers,
  delays: readonly number[] = ICON_RETRY_DELAYS_MS,
): () => void {
  let live = true;
  let handle: unknown;
  let tries = 0;
  const attempt = (): void => {
    void ask()
      .then(
        (data) => data,
        () => null,
      )
      .then((data) => {
        if (!live) return;
        if (data) onIcon(data);
        else if (tries < delays.length) handle = timers.set(attempt, delays[tries++]);
      });
  };
  attempt();
  return () => {
    live = false;
    if (handle !== undefined) timers.clear(handle);
  };
}
