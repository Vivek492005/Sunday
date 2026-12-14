import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { watchFolder, type WatchBatch } from './fileWatcher.js';

const IDE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const appPackageJson = path.join(IDE, 'package.json');
const root = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'sunday-watch-')));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function collect(dir: string, forceFsWatch: boolean, act: () => void, waitMs = 2500) {
  const batches: WatchBatch[] = [];
  const w = await watchFolder(dir, (b) => batches.push(b), () => undefined, { appPackageJson, forceFsWatch });
  await sleep(300); // let the native subscription settle
  act();
  await sleep(waitMs);
  await w.close();
  return { backend: w.backend, paths: batches.flatMap((b) => b.paths) };
}

describe('folder watcher (live)', () => {
  it('uses @parcel/watcher and reports a new file in a nested folder', async () => {
    const dir = path.join(root, 'a');
    mkdirSync(path.join(dir, 'src', 'deep'), { recursive: true });
    mkdirSync(path.join(dir, 'node_modules', 'x'), { recursive: true });
    const target = path.join(dir, 'src', 'deep', 'new.ts');
    const r = await collect(dir, false, () => {
      writeFileSync(target, 'x');
      writeFileSync(path.join(dir, 'node_modules', 'x', 'i.js'), 'x');
    });
    expect(r.backend).toBe('parcel');
    expect(r.paths).toContain(target);
    expect(r.paths.some((p) => p.includes('node_modules'))).toBe(false);
  }, 15000);

  it('stops reporting after close', async () => {
    const dir = path.join(root, 'b');
    mkdirSync(dir);
    const batches: WatchBatch[] = [];
    const w = await watchFolder(dir, (b) => batches.push(b), () => undefined, { appPackageJson });
    await w.close();
    writeFileSync(path.join(dir, 'late.txt'), 'x');
    await sleep(1200);
    expect(batches).toEqual([]);
  }, 10000);

  it('falls back to fs.watch when asked, still skipping node_modules', async () => {
    const dir = path.join(root, 'c');
    mkdirSync(path.join(dir, 'node_modules'), { recursive: true });
    const r = await collect(dir, true, () => {
      writeFileSync(path.join(dir, 'top.txt'), 'x');
      writeFileSync(path.join(dir, 'node_modules', 'i.js'), 'x');
    });
    expect(r.backend).toBe('fs.watch');
    expect(r.paths).toContain(path.join(dir, 'top.txt'));
    expect(r.paths.some((p) => p.includes('node_modules'))).toBe(false);
  }, 15000);
});
