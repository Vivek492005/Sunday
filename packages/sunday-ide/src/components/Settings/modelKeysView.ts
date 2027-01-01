/**
 * What Settings > AI models shows for each provider key. Pure, so the rules
 * are unit tested: the key's value never reaches the renderer, only whether
 * one is set and where it came from.
 */
import type { KeyProvider, KeyState, KeyStatus } from '../../../electron/providerKeys';
import { PAID_OPENROUTER_MODELS } from '../../services/agentModels';

export type KeyRowMode = 'checking' | 'unreadable' | 'saved' | 'environment' | 'enter' | 'unavailable';

/** What Settings has learnt about the keys: nothing yet (null), a read error, or the status. */
export type KeyStatusView = KeyStatus | null | 'error';

/**
 * A row's mode from what Settings has learnt: 'checking' until the status has
 * loaded, so a saved key never shows as an empty box for a moment.
 */
export function keyRowModeFor(status: KeyStatusView, provider: KeyProvider): KeyRowMode {
  if (status === null) return 'checking';
  if (status === 'error') return 'unreadable';
  return keyRowMode(status[provider], status.secureStorage);
}

export function keyRowMode(state: KeyState | undefined, secureStorage: boolean): KeyRowMode {
  if (state?.source === 'environment') return 'environment';
  if (state?.set) return 'saved';
  return secureStorage ? 'enter' : 'unavailable';
}

export interface KeyRowInfo {
  provider: KeyProvider;
  label: string;
  hint: string;
  env: string;
  placeholder: string;
  getKeyUrl: string;
  /** Shown as the guided Connect step (open the key page, copy, paste and check) instead of a bare box. */
  guided?: boolean;
}

export const KEY_ROWS: readonly KeyRowInfo[] = [
  {
    provider: 'openrouter',
    label: 'OpenRouter key',
    hint: `Adds ${PAID_OPENROUTER_MODELS.length} paid models (Claude, GPT, Gemini, DeepSeek, Grok, NVIDIA Nemotron and more) to the model lists. OpenRouter bills your key for what you use.`,
    env: 'OPENROUTER_API_KEY',
    placeholder: 'sk-or-…',
    getKeyUrl: 'https://openrouter.ai/keys',
  },
  {
    provider: 'gemini',
    label: 'Google AI Studio key',
    hint: 'Adds the Gemini models your key can use, as Google lists them, under your key\u2019s own limits and billing.',
    env: 'GEMINI_API_KEY',
    placeholder: 'Or paste the key here',
    getKeyUrl: 'https://aistudio.google.com/apikey',
    guided: true,
  },
];

/** The line after a key is connected: how many Gemini models Google listed for it. */
export function connectedLine(models: number): string {
  return `Connected. ${models} Gemini ${models === 1 ? 'model is' : 'models are'} now in the model pickers.`;
}

/** The line under the Sunday account row. */
export function accountLine(access: { signedIn: boolean; signInAvailable: boolean } | null): string {
  if (!access) return 'Checking your account…';
  if (access.signedIn) return 'Signed in: free models, up to your account\u2019s daily limit.';
  if (!access.signInAvailable) return 'This build has no Sunday sign-in. Add a key below, or use Ollama.';
  return 'Sign in with Google (top right) for free models, up to a daily limit.';
}
