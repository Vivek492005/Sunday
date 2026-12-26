import { describe, expect, it } from 'vitest';
import { download, isRetryableStatus } from './download.mjs';

const ok = (text: string) => ({ ok: true, status: 200, arrayBuffer: async () => new TextEncoder().encode(text).buffer });
const status = (code: number) => ({ ok: false, status: code, arrayBuffer: async () => new ArrayBuffer(0) });

/** A fetch that gives each answer in turn and records every call. */
function scripted(answers: Array<ReturnType<typeof ok> | Error>) {
  const calls: string[] = [];
  const fetchImpl = async (url: string) => {
    calls.push(url);
    const next = answers.shift();
    if (!next) throw new Error('no more answers');
    if (next instanceof Error) throw next;
    return next;
  };
  return { calls, fetchImpl };
}

describe('download', () => {
  const url = 'https://example.test/LICENSE';

  it('tries again after a 503 and returns the body that follows', async () => {
    const waits: number[] = [];
    const { calls, fetchImpl } = scripted([status(503), status(502), ok('licence text')]);
    const buf = await download(url, { fetchImpl, sleep: async (ms) => { waits.push(ms); }, delayMs: 10 });
    expect(buf.toString()).toBe('licence text');
    expect(calls).toHaveLength(3);
    expect(waits).toEqual([10, 20]);
  });

  it('tries again after a dropped connection', async () => {
    const { calls, fetchImpl } = scripted([new TypeError('fetch failed'), ok('body')]);
    const buf = await download(url, { fetchImpl, sleep: async () => {} });
    expect(buf.toString()).toBe('body');
    expect(calls).toHaveLength(2);
  });

  it('fails at once on a 404, which a retry cannot fix', async () => {
    const { calls, fetchImpl } = scripted([status(404), ok('never reached')]);
    await expect(download(url, { fetchImpl, sleep: async () => {} })).rejects.toThrow(`could not download ${url}: HTTP 404 from ${url}`);
    expect(calls).toHaveLength(1);
  });

  it('gives up after the last attempt and names the last error', async () => {
    const { calls, fetchImpl } = scripted([status(503), status(503), status(503), ok('too late')]);
    await expect(download(url, { attempts: 3, fetchImpl, sleep: async () => {} })).rejects.toThrow('HTTP 503');
    expect(calls).toHaveLength(3);
  });
});

describe('isRetryableStatus', () => {
  it('retries rate limits, timeouts and server errors only', () => {
    expect([408, 429, 500, 502, 503, 504].every(isRetryableStatus)).toBe(true);
    expect([400, 401, 403, 404, 410].some(isRetryableStatus)).toBe(false);
  });
});
