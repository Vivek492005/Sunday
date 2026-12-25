import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequest } from '@sunday/protocol';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SundayDaemon, applyProviderKeys } from './daemon.js';

const TOKEN = 'test-boot-token-keys';
const NAMES = ['OPENROUTER_API_KEY', 'GEMINI_API_KEY'] as const;

describe('daemon/configure: the user\'s own provider keys', () => {
  const saved: Record<string, string | undefined> = {};
  beforeEach(() => {
    for (const n of NAMES) {
      saved[n] = process.env[n];
      delete process.env[n];
    }
  });
  afterEach(() => {
    for (const n of NAMES) {
      if (saved[n] === undefined) delete process.env[n];
      else process.env[n] = saved[n];
    }
  });

  function setup() {
    const daemon = new SundayDaemon({ onShutdown: () => undefined, bootToken: TOKEN });
    const ws = mkdtempSync(join(tmpdir(), 'ws-keys-'));
    return (id: string, extra: Record<string, unknown>) =>
      daemon.handleRequest(createRequest(id, 'daemon/configure', { workspaceRoot: ws, ...extra }));
  }

  it('sets and removes keys with the boot token', async () => {
    const configure = setup();
    await configure('1', { providerKeys: { openrouter: 'sk-or-test', gemini: 'gm-test' }, bootToken: TOKEN });
    expect(process.env.OPENROUTER_API_KEY).toBe('sk-or-test');
    expect(process.env.GEMINI_API_KEY).toBe('gm-test');
    // Omitted keys stay; null removes.
    await configure('2', { providerKeys: { gemini: null }, bootToken: TOKEN });
    expect(process.env.OPENROUTER_API_KEY).toBe('sk-or-test');
    expect(process.env.GEMINI_API_KEY).toBeUndefined();
  });

  it('ignores keys without the boot token, or with a wrong one', async () => {
    const configure = setup();
    for (const extra of [{}, { bootToken: 'wrong' }]) {
      const res = await configure('1', { providerKeys: { openrouter: 'sk-or-evil' }, ...extra });
      expect(res).toMatchObject({ ok: true });
      expect(process.env.OPENROUTER_API_KEY).toBeUndefined();
    }
    process.env.OPENROUTER_API_KEY = 'mine';
    await configure('2', { providerKeys: { openrouter: null } });
    expect(process.env.OPENROUTER_API_KEY).toBe('mine');
  });

  it('refuses unknown providers in the schema', async () => {
    const configure = setup();
    await expect(configure('1', { providerKeys: { anthropic: 'x' }, bootToken: TOKEN })).rejects.toThrow();
    expect(process.env.OPENROUTER_API_KEY).toBeUndefined();
  });
});

describe('applyProviderKeys', () => {
  it('trims, sets, removes, and leaves blanks and omitted keys alone', () => {
    const env: NodeJS.ProcessEnv = { GEMINI_API_KEY: 'keep' };
    applyProviderKeys({ openrouter: '  sk-1  ', gemini: '   ' }, env);
    expect(env).toEqual({ OPENROUTER_API_KEY: 'sk-1', GEMINI_API_KEY: 'keep' });
    applyProviderKeys({ openrouter: null }, env);
    expect(env).toEqual({ GEMINI_API_KEY: 'keep' });
  });
});
