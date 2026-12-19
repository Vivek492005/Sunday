import { afterEach, describe, expect, it, vi } from 'vitest';
import { waitReady, type CancelToken } from './waitReady';

afterEach(() => vi.useRealTimers());

function token(): CancelToken & { cancel(): void; listeners: number } {
  const ls = new Set<() => void>();
  return {
    isCancellationRequested: false,
    onCancellationRequested(l) { ls.add(l); return { dispose: () => ls.delete(l) }; },
    cancel() { this.isCancellationRequested = true; for (const l of [...ls]) l(); },
    get listeners() { return ls.size; },
  };
}

describe('waitReady', () => {
  it('answers as soon as the server is ready', async () => {
    let ready!: () => void;
    const p = waitReady(new Promise<void>((r) => (ready = r)), 10_000);
    ready();
    await expect(p).resolves.toBe('ready');
  });
  it('gives up after the time limit', async () => {
    vi.useFakeTimers();
    const p = waitReady(new Promise<void>(() => undefined), 10_000);
    await vi.advanceTimersByTimeAsync(10_000);
    await expect(p).resolves.toBe('timeout');
  });
  it('stops waiting when the editor cancels the request, and lets go of the token', async () => {
    const t = token();
    const p = waitReady(new Promise<void>(() => undefined), 10_000, t);
    expect(t.listeners).toBe(1);
    t.cancel();
    await expect(p).resolves.toBe('cancelled');
    expect(t.listeners).toBe(0);
  });
  it('an already-cancelled request does not wait at all', async () => {
    const t = token();
    t.isCancellationRequested = true;
    await expect(waitReady(new Promise<void>(() => undefined), 10_000, t)).resolves.toBe('cancelled');
  });
  it('a server that failed to start does not leave the request hanging', async () => {
    await expect(waitReady(Promise.reject(new Error('no server')), 10_000)).resolves.toBe('ready');
  });
});
