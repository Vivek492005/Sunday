import { describe, expect, it } from 'vitest';
import { loadIconWithRetry, type RetryTimers } from './iconRetry';

/** Timers that run only when told to, so each retry can be stepped. */
function steppedTimers() {
  const queue: { fn: () => void; ms: number; id: number }[] = [];
  let next = 1;
  const cleared = new Set<number>();
  const timers: RetryTimers = {
    set: (fn, ms) => {
      const id = next++;
      queue.push({ fn, ms, id });
      return id;
    },
    clear: (h) => cleared.add(h as number),
  };
  const runNext = async () => {
    const t = queue.shift();
    if (t && !cleared.has(t.id)) t.fn();
    await new Promise((r) => setTimeout(r, 0));
  };
  return { timers, queue, runNext };
}
const flush = () => new Promise((r) => setTimeout(r, 0));

describe('loading an extension icon again after a failure', () => {
  it('asks again after each delay until the icon comes, then stops', async () => {
    const answers = [null, null, 'data:image/png;base64,AAA'];
    let asked = 0;
    const got: string[] = [];
    const { timers, queue, runNext } = steppedTimers();
    loadIconWithRetry(async () => answers[asked++] ?? null, (d) => got.push(d), timers, [10, 20, 30]);
    await flush();
    expect(asked).toBe(1);
    expect(queue.map((t) => t.ms)).toEqual([10]);
    await runNext();
    expect(asked).toBe(2);
    expect(queue.map((t) => t.ms)).toEqual([20]);
    await runNext();
    expect(asked).toBe(3);
    expect(got).toEqual(['data:image/png;base64,AAA']);
    expect(queue).toEqual([]);
  });

  it('gives up after the last delay, and treats an error like a missing icon', async () => {
    let asked = 0;
    const { timers, queue, runNext } = steppedTimers();
    loadIconWithRetry(async () => {
      asked++;
      throw new Error('offline');
    }, () => undefined, timers, [10, 20]);
    await flush();
    await runNext();
    await runNext();
    expect(asked).toBe(3);
    expect(queue).toEqual([]);
  });

  it('stops asking once cancelled (the row left the view)', async () => {
    let asked = 0;
    const got: string[] = [];
    const { timers, runNext } = steppedTimers();
    const cancel = loadIconWithRetry(async () => (asked++, asked > 1 ? 'data:image/png;base64,B' : null), (d) => got.push(d), timers, [10]);
    await flush();
    cancel();
    await runNext();
    expect(asked).toBe(1);
    expect(got).toEqual([]);
  });
  it('ignores an answer that arrives after the row left the view', async () => {
    let answer: (v: string | null) => void = () => undefined;
    const got: string[] = [];
    const { timers, queue } = steppedTimers();
    const cancel = loadIconWithRetry(() => new Promise((r) => (answer = r)), (d) => got.push(d), timers, [10]);
    cancel();
    answer('data:image/png;base64,LATE');
    await flush();
    expect(got).toEqual([]);
    answer(null);
    await flush();
    expect(queue).toEqual([]);
  });
});
