import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { startLspServer, stopLspServer } from './lspManager.js';
import { formatterEnv } from './ruffFormat.js';

const dir = mkdtempSync(path.join(tmpdir(), 'sunday-lspm-'));
afterAll(async () => {
  stopLspServer('env-clean');
  stopLspServer('env-full');
  await new Promise((r) => setTimeout(r, 500));
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
});

/** A "server" that writes the names of its environment variables to a file and waits. */
const script = path.join(dir, 'env-server.cjs');
writeFileSync(script, "require('node:fs').writeFileSync(process.argv[2], JSON.stringify(Object.keys(process.env)));\nsetInterval(() => {}, 1000);\n");

async function namesSeenBy(key: string, opts: Parameters<typeof startLspServer>[5]): Promise<string[]> {
  const out = path.join(dir, `${key}.json`);
  // Not run in `dir`: on Windows a process's working folder cannot be removed
  // until it exits, and afterAll removes `dir` right after stopping it.
  expect(startLspServer(key, process.execPath, [script, out], tmpdir(), { SUNDAY_EXTRA_FOR_SERVER: '1' }, opts).ok).toBe(true);
  for (let i = 0; i < 100 && !existsSync(out); i++) await new Promise((r) => setTimeout(r, 50));
  return JSON.parse(readFileSync(out, 'utf8')) as string[];
}

describe('startLspServer environment', () => {
  it('starts from the given base environment (no credentials), with the server\'s own variables on top', async () => {
    process.env.FC_TEST_API_TOKEN = 'secret';
    try {
      const clean = await namesSeenBy('env-clean', { baseEnv: formatterEnv(process.env) });
      expect(clean).not.toContain('FC_TEST_API_TOKEN');
      expect(clean).toContain('SUNDAY_EXTRA_FOR_SERVER');
      expect(clean.some((k) => k.toUpperCase() === 'PATH')).toBe(true);
      // Without one, a server gets Sunday's whole environment (the default).
      expect(await namesSeenBy('env-full', {})).toContain('FC_TEST_API_TOKEN');
    } finally {
      delete process.env.FC_TEST_API_TOKEN;
    }
  });
});
