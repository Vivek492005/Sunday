import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { formatWithin } from './saveParticipants';

describe('formatWithin (Format on save)', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('waits for a formatter that needs a few seconds', async () => {
    let finish!: () => void;
    const run = vi.fn(() => new Promise<void>((r) => (finish = r)));
    let outcome: string | undefined;
    void formatWithin(run, 11_000).then((o) => (outcome = o));
    await vi.advanceTimersByTimeAsync(3_000);
    expect(outcome).toBeUndefined();
    finish();
    await vi.advanceTimersByTimeAsync(0);
    expect(outcome).toBe('done');
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('gives up on a formatter still running at the limit', async () => {
    let outcome: string | undefined;
    void formatWithin(() => new Promise(() => undefined), 11_000).then((o) => (outcome = o));
    await vi.advanceTimersByTimeAsync(10_999);
    expect(outcome).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(outcome).toBe('timeout');
  });

  it('counts a failed formatter as finished, so the save goes on at once', async () => {
    await expect(formatWithin(() => Promise.reject(new Error('no formatter')), 11_000)).resolves.toBe('done');
    await expect(formatWithin(() => { throw new Error('threw'); }, 11_000)).resolves.toBe('done');
  });
});
