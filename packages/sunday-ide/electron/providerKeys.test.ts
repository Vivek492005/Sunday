import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { checkKeyFormat, createKeyStore, type KeyStoreDeps } from './providerKeys.js';

const OR_KEY = 'sk-or-v1-0123456789abcdef0123';
const GM_KEY = 'gm-test-key-0123456789abcdef';

/** A reversible stand-in for safeStorage, so the file is visibly not plain text. */
const fakeCrypto = {
  encrypt: (s: string) => Buffer.from(`enc:${[...s].reverse().join('')}`),
  decrypt: (b: Buffer) => {
    const t = b.toString();
    if (!t.startsWith('enc:')) throw new Error('not ours');
    return [...t.slice(4)].reverse().join('');
  },
};

describe('provider key store', () => {
  let dir: string;
  let file: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sunday-keys-'));
    file = path.join(dir, 'provider-keys.json');
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  const make = (env: NodeJS.ProcessEnv, over: Partial<KeyStoreDeps> = {}) =>
    createKeyStore({ file, env, encryptionAvailable: () => true, ...fakeCrypto, ...over });

  it('saves a key encrypted, never in plain text, and puts it in the environment', () => {
    const env: NodeJS.ProcessEnv = {};
    const store = make(env);
    const r = store.save('openrouter', `  ${OR_KEY}  `);
    expect(r.ok).toBe(true);
    expect(env.OPENROUTER_API_KEY).toBe(OR_KEY);
    const onDisk = fs.readFileSync(file, 'utf8');
    expect(onDisk).not.toContain(OR_KEY);
    expect(store.status().openrouter).toEqual({ set: true, source: 'saved' });
    if (process.platform !== 'win32') expect(fs.statSync(file).mode & 0o777).toBe(0o600);
  });

  it('loads saved keys at the next start, unless the environment has one', () => {
    make({}).save('openrouter', OR_KEY);
    make({}).save('gemini', GM_KEY);
    const env: NodeJS.ProcessEnv = { GEMINI_API_KEY: 'from-env-key-0123456789' };
    const store = make(env);
    store.load();
    expect(env.OPENROUTER_API_KEY).toBe(OR_KEY);
    expect(env.GEMINI_API_KEY).toBe('from-env-key-0123456789');
    expect(store.status()).toMatchObject({ openrouter: { source: 'saved' }, gemini: { source: 'environment' } });
  });

  it('removes a saved key from the file and the environment, but never an environment key', () => {
    const env: NodeJS.ProcessEnv = { GEMINI_API_KEY: 'from-env-key-0123456789' };
    const store = make(env);
    store.save('openrouter', OR_KEY);
    expect(store.remove('openrouter').openrouter).toEqual({ set: false, source: null });
    expect(env.OPENROUTER_API_KEY).toBeUndefined();
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual({});
    store.remove('gemini');
    expect(env.GEMINI_API_KEY).toBe('from-env-key-0123456789');
  });

  it('refuses to save without a secret store, and writes nothing', () => {
    const env: NodeJS.ProcessEnv = {};
    const r = make(env, { encryptionAvailable: () => false }).save('openrouter', OR_KEY);
    expect(r).toMatchObject({ ok: false });
    if (!r.ok) expect(r.error).toContain('OPENROUTER_API_KEY');
    expect(fs.existsSync(file)).toBe(false);
    expect(env.OPENROUTER_API_KEY).toBeUndefined();
  });

  it('will not replace a key set in the environment', () => {
    const env: NodeJS.ProcessEnv = { OPENROUTER_API_KEY: 'sk-or-env-0123456789abcdef' };
    const r = make(env).save('openrouter', OR_KEY);
    expect(r.ok).toBe(false);
    expect(env.OPENROUTER_API_KEY).toBe('sk-or-env-0123456789abcdef');
  });

  it('does not touch the secret store at startup when no key is saved', () => {
    let asked = 0;
    let decrypted = 0;
    const env: NodeJS.ProcessEnv = {};
    const store = make(env, {
      encryptionAvailable: () => (asked++, true),
      decrypt: (b) => (decrypted++, fakeCrypto.decrypt(b)),
    });
    store.load();
    fs.writeFileSync(file, JSON.stringify({}));
    store.load();
    expect({ asked, decrypted }).toEqual({ asked: 0, decrypted: 0 });
    expect(env.OPENROUTER_API_KEY).toBeUndefined();
  });

  it('does not touch the secret store at startup when the environment already has every saved key', () => {
    make({}).save('openrouter', OR_KEY);
    let asked = 0;
    const env: NodeJS.ProcessEnv = { OPENROUTER_API_KEY: 'sk-or-from-env-0123456789' };
    make(env, { encryptionAvailable: () => (asked++, true) }).load();
    expect(asked).toBe(0);
    expect(env.OPENROUTER_API_KEY).toBe('sk-or-from-env-0123456789');
  });

  it('saves nothing when the system key store refuses the key', () => {
    const env: NodeJS.ProcessEnv = {};
    const r = make(env, { encrypt: () => { throw new Error('keychain denied'); } }).save('gemini', GM_KEY);
    expect(r).toMatchObject({ ok: false });
    if (!r.ok) {
      expect(r.error).toContain('GEMINI_API_KEY');
      expect(r.error).not.toContain(GM_KEY);
    }
    expect(fs.existsSync(file)).toBe(false);
    expect(env.GEMINI_API_KEY).toBeUndefined();
  });

  it('ignores a file it cannot decrypt (another user or machine)', () => {
    fs.writeFileSync(file, JSON.stringify({ openrouter: Buffer.from('garbage').toString('base64') }));
    const env: NodeJS.ProcessEnv = {};
    make(env).load();
    expect(env.OPENROUTER_API_KEY).toBeUndefined();
  });

  it('prechecks a key before anything is sent: environment, key store and shape, without saving', () => {
    const env: NodeJS.ProcessEnv = {};
    expect(make(env).precheck('gemini', GM_KEY)).toBeNull();
    expect(make(env).precheck('openrouter', 'not-an-openrouter-key-at-all')).toMatch(/starts with "sk-or-"/);
    expect(make(env, { encryptionAvailable: () => false }).precheck('gemini', GM_KEY)).toMatch(/no secure key storage/);
    expect(make({ GEMINI_API_KEY: 'from-the-environment-key' }).precheck('gemini', GM_KEY)).toMatch(/set in your environment/);
    expect(make(env).precheck('groq' as never, GM_KEY)).toBe('Unknown provider.');
    expect(fs.existsSync(file)).toBe(false);
    expect(env.GEMINI_API_KEY).toBeUndefined();
  });

  it('gives the daemon saved keys and removals, not environment keys', () => {
    const env: NodeJS.ProcessEnv = { GEMINI_API_KEY: 'from-env-key-0123456789' };
    const store = make(env);
    store.save('openrouter', OR_KEY);
    expect(store.daemonKeys()).toEqual({ openrouter: OR_KEY });
    store.remove('openrouter');
    expect(store.daemonKeys()).toEqual({ openrouter: null });
  });
});

describe('checkKeyFormat', () => {
  it('accepts real-looking keys and explains bad ones without echoing them', () => {
    expect(checkKeyFormat('openrouter', OR_KEY)).toBeNull();
    expect(checkKeyFormat('gemini', GM_KEY)).toBeNull();
    expect(checkKeyFormat('openrouter', 'short')).toMatch(/16 to 512/);
    expect(checkKeyFormat('gemini', 'has a space in it 0123456789')).toMatch(/no spaces/);
    expect(checkKeyFormat('openrouter', 'sk-proj-0123456789abcdef0123')).toMatch(/sk-or-/);
    const bad = checkKeyFormat('openrouter', 'sk-proj-0123456789abcdef0123') ?? '';
    expect(bad).not.toContain('0123456789abcdef');
  });
});
