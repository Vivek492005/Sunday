import { mkdtempSync, existsSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { removeTempDir } from './tempDirCleanup.js';

const held = (code: string) => Object.assign(new Error(code), { code });

/** A fake clock the injected sleep moves forward. */
function clock() {
  let t = 0;
  return { now: () => t, sleep: async (ms: number) => void (t += ms) };
}

describe('removeTempDir', () => {
  it('deletes a real folder', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'sunday-cleanup-'));
    writeFileSync(path.join(dir, 'f.txt'), 'x');
    expect(await removeTempDir(dir)).toBe(true);
    expect(existsSync(dir)).toBe(false);
  });

  it('keeps trying while the folder is still held, then deletes it', async () => {
    const c = clock();
    let tries = 0;
    const rm = () => {
      tries += 1;
      if (tries < 4) throw held(tries % 2 ? 'EPERM' : 'EBUSY');
    };
    expect(await removeTempDir('d', { rm, ...c, timeoutMs: 10_000, intervalMs: 500 })).toBe(true);
    expect(tries).toBe(4);
  });

  it('leaves a folder still held at the deadline, says so, and does not throw', async () => {
    const c = clock();
    const warnings: string[] = [];
    let tries = 0;
    const rm = () => {
      tries += 1;
      // Past the deadline it must stop; a loop that never does fails here instead of hanging.
      if (tries > 100) throw new Error('kept trying past the deadline');
      throw held('EPERM');
    };
    expect(await removeTempDir('d', { rm, ...c, timeoutMs: 2_000, intervalMs: 500, warn: (m) => warnings.push(m) })).toBe(false);
    expect(tries).toBe(5);
    expect(warnings).toEqual(['Left d in the temp folder: still in use after 2000 ms (EPERM).']);
  });

  it('throws any other error at once', async () => {
    const c = clock();
    let tries = 0;
    const rm = () => {
      tries += 1;
      throw held('EINVAL');
    };
    await expect(removeTempDir('d', { rm, ...c })).rejects.toThrow('EINVAL');
    expect(tries).toBe(1);
  });
});
