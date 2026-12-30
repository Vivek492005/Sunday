import { describe, expect, it } from 'vitest';
import { CLIPBOARD_NO_KEY, connectKey, connectKeyFromClipboard, type KeyConnectDeps } from './keyConnect.js';
import type { KeyStatus, SaveResult } from './providerKeys.js';
import type { GeminiKeyCheck } from './geminiKeyCheck.js';

const GM_KEY = 'gm-unit-test-key-0123456789abcdef';
const OR_KEY = 'sk-or-v1-0123456789abcdef0123';
const STATUS: KeyStatus = { openrouter: { set: false, source: null }, gemini: { set: true, source: 'saved' }, secureStorage: true };

/** A store and a Google check that record what reached them. */
function setup(opts: { precheck?: string | null; google?: GeminiKeyCheck; clipboard?: string | (() => Promise<string>) } = {}) {
  const clip = opts.clipboard;
  const readClipboard = typeof clip === 'function' ? clip : async () => clip ?? '';
  const calls = { precheck: [] as string[], save: [] as string[], google: [] as string[] };
  const deps: KeyConnectDeps & { readClipboard: () => Promise<string> } = {
    store: {
      precheck: (_p, raw) => {
        calls.precheck.push(raw);
        return opts.precheck ?? null;
      },
      save: (_p, raw): SaveResult => {
        calls.save.push(raw);
        return { ok: true, status: STATUS };
      },
    },
    checkGemini: async (key) => {
      calls.google.push(key);
      return opts.google ?? { ok: true, models: 2 };
    },
    readClipboard,
  };
  return { deps, calls };
}

describe('connecting a provider key', () => {
  it('checks a Gemini key with Google before saving it, and reports how many models it has', async () => {
    const { deps, calls } = setup();
    expect(await connectKey(deps, 'gemini', ` ${GM_KEY} `)).toEqual({ ok: true, status: STATUS, models: 2 });
    expect(calls.google).toEqual([GM_KEY]);
    expect(calls.save).toEqual([` ${GM_KEY} `]);
  });

  it('does not save a Gemini key Google refuses', async () => {
    const { deps, calls } = setup({ google: { ok: false, error: 'Google says this key is not valid.' } });
    expect(await connectKey(deps, 'gemini', GM_KEY)).toEqual({ ok: false, error: 'Google says this key is not valid.' });
    expect(calls.save).toEqual([]);
  });

  it('sends nothing to Google when the key would not be saved anyway', async () => {
    const { deps, calls } = setup({ precheck: 'GEMINI_API_KEY is set in your environment, and it is used instead.' });
    const r = await connectKey(deps, 'gemini', GM_KEY);
    expect(r.ok).toBe(false);
    expect(calls.google).toEqual([]);
    expect(calls.save).toEqual([]);
  });

  it('saves an OpenRouter key without a Google check', async () => {
    const { deps, calls } = setup();
    expect(await connectKey(deps, 'openrouter', OR_KEY)).toEqual({ ok: true, status: STATUS });
    expect(calls.google).toEqual([]);
    expect(calls.save).toEqual([OR_KEY]);
  });
});

describe('paste key and connect', () => {
  it('uses the key on the clipboard, trimmed (a copied line ending included)', async () => {
    const { deps, calls } = setup({ clipboard: `${GM_KEY}\r\n` });
    expect(await connectKeyFromClipboard(deps, 'gemini')).toEqual({ ok: true, status: STATUS, models: 2 });
    expect(calls.google).toEqual([GM_KEY]);
  });

  it('never sends or echoes clipboard text that is not a key', async () => {
    for (const clip of ['', '   ', 'Dear team, here are the notes from today', 'short', 'x'.repeat(600)]) {
      const { deps, calls } = setup({ clipboard: clip });
      const r = await connectKeyFromClipboard(deps, 'gemini');
      expect(r).toEqual({ ok: false, error: CLIPBOARD_NO_KEY.gemini });
      expect(calls.google).toEqual([]);
      expect(calls.save).toEqual([]);
    }
  });

  it('treats a clipboard that cannot be read as empty', async () => {
    const { deps } = setup({
      clipboard: async () => {
        throw new Error('no clipboard');
      },
    });
    expect(await connectKeyFromClipboard(deps, 'gemini')).toEqual({ ok: false, error: CLIPBOARD_NO_KEY.gemini });
  });

  it('asks for an OpenRouter key by name when the clipboard holds something else', async () => {
    const { deps } = setup({ clipboard: GM_KEY });
    expect(await connectKeyFromClipboard(deps, 'openrouter')).toEqual({ ok: false, error: CLIPBOARD_NO_KEY.openrouter });
  });
});
