/**
 * The user's own model provider keys (Settings > AI models), kept encrypted
 * on this computer with the operating system's secret store (Electron
 * safeStorage: DPAPI on Windows, Keychain on macOS, the Secret Service on
 * Linux). Without a working secret store a key is never written in plain
 * text: saving is refused and the environment variable is the way.
 *
 * Keys go to the agent's daemon as its provider environment, and nowhere
 * else: the renderer only ever learns whether a key is set. A key already in
 * the environment (OPENROUTER_API_KEY, GEMINI_API_KEY) wins and cannot be
 * removed from here.
 */
import fs from 'node:fs';
import path from 'node:path';

export type KeyProvider = 'openrouter' | 'gemini';
export const KEY_PROVIDERS: readonly KeyProvider[] = ['openrouter', 'gemini'];
export const KEY_ENV: Record<KeyProvider, string> = { openrouter: 'OPENROUTER_API_KEY', gemini: 'GEMINI_API_KEY' };

export interface KeyState {
  set: boolean;
  /** 'saved' = from Settings (removable); 'environment' = set outside Sunday. */
  source: 'saved' | 'environment' | null;
}
export interface KeyStatus {
  openrouter: KeyState;
  gemini: KeyState;
  /** False when this computer has no secret store: keys cannot be saved. */
  secureStorage: boolean;
}

export interface KeyStoreDeps {
  file: string;
  env: NodeJS.ProcessEnv;
  encryptionAvailable: () => boolean;
  encrypt: (plain: string) => Buffer;
  decrypt: (data: Buffer) => string;
}

/** models: how many Gemini models Google listed for a newly connected key. */
export type SaveResult = { ok: true; status: KeyStatus; models?: number } | { ok: false; error: string };

/** A key looks like one: printable, no spaces, a sane length. Its value is never echoed back. */
export function checkKeyFormat(provider: KeyProvider, raw: string): string | null {
  const key = raw.trim();
  if (key.length < 16 || key.length > 512) return 'That does not look like a key: it should be 16 to 512 characters.';
  if (!/^[\x21-\x7e]+$/.test(key)) return 'A key has no spaces or special characters. Paste just the key.';
  if (provider === 'openrouter' && !key.startsWith('sk-or-')) return 'An OpenRouter key starts with "sk-or-". Create one at openrouter.ai/keys.';
  return null;
}

export function createKeyStore(deps: KeyStoreDeps) {
  /** Keys this store put into the environment (so removing them may unset). */
  const fromStore = new Set<KeyProvider>();

  function readFile(): Partial<Record<KeyProvider, string>> {
    try {
      const parsed = JSON.parse(fs.readFileSync(deps.file, 'utf8')) as Record<string, unknown>;
      const out: Partial<Record<KeyProvider, string>> = {};
      for (const p of KEY_PROVIDERS) if (typeof parsed[p] === 'string') out[p] = parsed[p] as string;
      return out;
    } catch {
      return {};
    }
  }

  function writeFile(data: Partial<Record<KeyProvider, string>>): void {
    fs.mkdirSync(path.dirname(deps.file), { recursive: true, mode: 0o700 });
    const tmp = `${deps.file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, deps.file);
  }

  function status(): KeyStatus {
    const state = (p: KeyProvider): KeyState => {
      if (fromStore.has(p) && deps.env[KEY_ENV[p]]?.trim()) return { set: true, source: 'saved' };
      if (deps.env[KEY_ENV[p]]?.trim()) return { set: true, source: 'environment' };
      return { set: false, source: null };
    };
    return { openrouter: state('openrouter'), gemini: state('gemini'), secureStorage: deps.encryptionAvailable() };
  }

  /**
   * Why a key would not be saved, before anything is sent anywhere: an
   * unknown provider, a key set in the environment, no secure key store, or
   * a value that is not shaped like a key. Null when save() may go ahead.
   */
  function precheck(provider: KeyProvider, raw: string): string | null {
    if (!KEY_PROVIDERS.includes(provider)) return 'Unknown provider.';
    if (status()[provider].source === 'environment') return `${KEY_ENV[provider]} is set in your environment, and it is used instead.`;
    if (!deps.encryptionAvailable()) {
      return `This computer has no secure key storage, so Sunday will not save the key. Set ${KEY_ENV[provider]} in your environment instead.`;
    }
    return checkKeyFormat(provider, raw);
  }

  return {
    status,
    precheck,

    /**
     * At startup, before the daemon starts: saved keys go into the environment
     * unless one is set there. With nothing saved the secret store is not
     * touched at all (on macOS it is the Keychain, which can block on a locked
     * keychain), so it is first used when the user saves a key.
     */
    load(): void {
      const saved = readFile();
      const pending = KEY_PROVIDERS.filter((p) => saved[p] && !deps.env[KEY_ENV[p]]?.trim());
      if (pending.length === 0 || !deps.encryptionAvailable()) return;
      for (const p of pending) {
        const blob = saved[p] as string;
        try {
          const key = deps.decrypt(Buffer.from(blob, 'base64')).trim();
          if (key) {
            deps.env[KEY_ENV[p]] = key;
            fromStore.add(p);
          }
        } catch {
          // Encrypted by another user or machine: unusable here, ignored.
        }
      }
    },

    save(provider: KeyProvider, raw: string): SaveResult {
      const problem = precheck(provider, raw);
      if (problem) return { ok: false, error: problem };
      const key = raw.trim();
      let blob: string;
      try {
        blob = deps.encrypt(key).toString('base64');
      } catch {
        return { ok: false, error: `The system key store did not accept the key, so it was not saved. Set ${KEY_ENV[provider]} in your environment instead.` };
      }
      const data = readFile();
      data[provider] = blob;
      writeFile(data);
      deps.env[KEY_ENV[provider]] = key;
      fromStore.add(provider);
      return { ok: true, status: status() };
    },

    /** Removes a saved key; a key from the environment is left alone. */
    remove(provider: KeyProvider): KeyStatus {
      if (!KEY_PROVIDERS.includes(provider)) return status();
      const data = readFile();
      if (data[provider]) {
        delete data[provider];
        writeFile(data);
      }
      if (fromStore.has(provider)) {
        delete deps.env[KEY_ENV[provider]];
        fromStore.delete(provider);
      }
      return status();
    },

    /** The keys to give the daemon: a saved key's value, or null after removal (environment keys it already has). */
    daemonKeys(): Partial<Record<KeyProvider, string | null>> {
      const out: Partial<Record<KeyProvider, string | null>> = {};
      for (const p of KEY_PROVIDERS) {
        const s = status()[p];
        if (s.source === 'environment') continue;
        out[p] = s.set ? (deps.env[KEY_ENV[p]] ?? null) : null;
      }
      return out;
    },
  };
}

export type KeyStore = ReturnType<typeof createKeyStore>;
