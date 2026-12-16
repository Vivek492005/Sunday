import { describe, expect, it } from 'vitest';
import { renameWithRetry } from './sessions.js';

const errno = (code: string) => Object.assign(new Error(code), { code });

describe('renameWithRetry (Windows file locks)', () => {
  it('retries EPERM / EBUSY / EACCES and then succeeds', async () => {
    const codes = ['EPERM', 'EBUSY', 'EACCES'];
    let calls = 0;
    await renameWithRetry('a', 'b', {
      delayMs: 1,
      rename: async () => {
        calls++;
        const c = codes.shift();
        if (c) throw errno(c);
      },
    });
    expect(calls).toBe(4);
  });

  it('does not retry other errors', async () => {
    let calls = 0;
    await expect(
      renameWithRetry('a', 'b', { delayMs: 1, rename: async () => { calls++; throw errno('ENOENT'); } }),
    ).rejects.toMatchObject({ code: 'ENOENT' });
    expect(calls).toBe(1);
  });

  it('gives up after the last attempt and throws the error', async () => {
    let calls = 0;
    await expect(
      renameWithRetry('a', 'b', { delayMs: 1, attempts: 3, rename: async () => { calls++; throw errno('EPERM'); } }),
    ).rejects.toMatchObject({ code: 'EPERM' });
    expect(calls).toBe(3);
  });
});
