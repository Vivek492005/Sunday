// Live: the pinned Ruff that scripts/fetch-ruff.mjs puts in vendor/ruff
// (`pnpm test` runs the fetch first) formats real Python through ruffFormat.
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { locateRuff, ruffFormat } from './ruffFormat.js';

const vendor = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'vendor', 'ruff');
const ruff = locateRuff(vendor, {
  platform: process.platform,
  path: '',
  isFile: (p) => {
    try {
      return statSync(p).isFile();
    } catch {
      return false;
    }
  },
});
const tmp = mkdtempSync(path.join(tmpdir(), 'sunday-ruff-live-'));
// A Ruff still running when a test times out holds the folder for a moment (EPERM on Windows).
afterAll(() => rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }));
// Each test starts real Ruff processes: alone they take about a second, but
// with the whole suite running in parallel 5 s is not enough on a slow machine.
const LIVE_MS = 30_000;

describe.runIf(ruff)('Ruff formatting (vendor/ruff)', () => {
  it('formats messy Python the way ruff format does', async () => {
    const r = await ruffFormat("def  f( a,b ):\n  return {'x':a,'y':b}\n", path.join(tmp, 'a.py'), { ruff });
    expect(r).toEqual({ ok: true, via: 'bundled', text: 'def f(a, b):\n    return {"x": a, "y": b}\n' });
  }, LIVE_MS);

  it("uses the project's pyproject.toml found from the file's path", async () => {
    const proj = path.join(tmp, 'proj');
    mkdirSync(path.join(proj, 'pkg'), { recursive: true });
    writeFileSync(path.join(proj, 'pyproject.toml'), '[tool.ruff]\nline-length = 40\n\n[tool.ruff.format]\nquote-style = "single"\n');
    const src = 'value = {"alpha": 1, "beta": 2, "gamma": 3, "delta": 4}\n';
    const r = await ruffFormat(src, path.join(proj, 'pkg', 'm.py'), { ruff });
    expect(r.ok && r.text).toBe("value = {\n    'alpha': 1,\n    'beta': 2,\n    'gamma': 3,\n    'delta': 4,\n}\n");
    // the same text outside that project keeps Ruff's defaults
    const outside = await ruffFormat(src, path.join(tmp, 'b.py'), { ruff });
    expect(outside.ok && outside.text).toBe(src);
  }, LIVE_MS);

  it('keeps Windows line endings', async () => {
    const r = await ruffFormat('x=1\r\ny  =  2\r\n', path.join(tmp, 'c.py'), { ruff });
    expect(r.ok && r.text).toBe('x = 1\r\ny = 2\r\n');
  }, LIVE_MS);

  it('says where a syntax error is instead of changing the file', async () => {
    const r = await ruffFormat('def f(:\n    pass\n', path.join(tmp, 'd.py'), { ruff });
    expect(r.ok).toBe(false);
    expect(!r.ok && r.error).toMatch(/^Failed to parse .*d\.py:1:7: /);
  }, LIVE_MS);
});
