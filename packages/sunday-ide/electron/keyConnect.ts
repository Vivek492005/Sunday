/**
 * Saving a provider key from Settings > AI models. The key store's own checks
 * come first (so nothing is sent when the key would not be saved anyway),
 * then, for a Google AI Studio key, a check with Google, and only then the
 * encrypted save.
 *
 * "Paste key and connect" reads the clipboard here, in the main process (in
 * Electron 45 clipboard.readText() is async, like the web's), and
 * only when the user clicks: the key never passes through the renderer, and
 * the clipboard's text is never sent back, whatever it holds.
 */
import { checkKeyFormat, type KeyProvider, type KeyStore, type SaveResult } from './providerKeys.js';
import type { GeminiKeyCheck } from './geminiKeyCheck.js';

export interface KeyConnectDeps {
  store: Pick<KeyStore, 'precheck' | 'save'>;
  checkGemini: (key: string) => Promise<GeminiKeyCheck>;
}

/** What to say when the clipboard holds something that is not a key (never what it holds). */
export const CLIPBOARD_NO_KEY: Record<KeyProvider, string> = {
  gemini: 'Your clipboard does not hold a key. In Google AI Studio, click Copy next to your key, then try again.',
  openrouter: 'Your clipboard does not hold an OpenRouter key. Copy your key at openrouter.ai/keys, then try again.',
};

export async function connectKey(deps: KeyConnectDeps, provider: KeyProvider, raw: string): Promise<SaveResult> {
  const problem = deps.store.precheck(provider, raw);
  if (problem) return { ok: false, error: problem };
  if (provider !== 'gemini') return deps.store.save(provider, raw);
  const checked = await deps.checkGemini(raw.trim());
  if (!checked.ok) return { ok: false, error: checked.error };
  const saved = deps.store.save(provider, raw);
  return saved.ok ? { ...saved, models: checked.models } : saved;
}

export async function connectKeyFromClipboard(
  deps: KeyConnectDeps & { readClipboard: () => string | Promise<string> },
  provider: KeyProvider,
): Promise<SaveResult> {
  let text: string;
  try {
    text = (await deps.readClipboard()).trim();
  } catch {
    text = '';
  }
  if (!text || checkKeyFormat(provider, text)) return { ok: false, error: CLIPBOARD_NO_KEY[provider] };
  return connectKey(deps, provider, text);
}
