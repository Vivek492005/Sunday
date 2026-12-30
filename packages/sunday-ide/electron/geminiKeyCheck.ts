/**
 * Connect Gemini: before a Google AI Studio key is saved, Sunday asks Google
 * which models the key can use, at the same address the chat uses. A key
 * Google refuses is not saved, and the reason is said in plain words.
 *
 * The key travels only in the Authorization header, never in a URL, and no
 * reply text from Google is passed on, so nothing can echo the key back.
 */
import { GEMINI_OPENAI_BASE_URL, geminiChatModels } from '@sunday/gateway';

export type GeminiKeyCheck = { ok: true; models: number } | { ok: false; error: string };

export interface GeminiCheckDeps {
  fetchImpl?: typeof fetch;
  /** Defaults to GEMINI_BASE_URL (as the chat uses it), else Google's address. */
  baseUrl?: string;
  timeoutMs?: number;
}

export const GEMINI_UNREACHABLE =
  'Sunday could not reach Google to check the key. Check your internet connection, then try again.';

/** The address the chat uses for Gemini: GEMINI_BASE_URL when set, else Google's. */
export function geminiBaseUrl(env: NodeJS.ProcessEnv = process.env): string {
  return (env.GEMINI_BASE_URL?.trim() || GEMINI_OPENAI_BASE_URL).replace(/\/$/, '');
}

/** What an HTTP refusal from Google means for the user, by status code. */
export function geminiCheckError(status: number): string {
  if (status === 400 || status === 401) {
    return 'Google says this key is not valid. In AI Studio, copy the key again with the Copy button next to it, then try again.';
  }
  if (status === 403) {
    return 'Google refused this key. Its Google Cloud project may have the Gemini API turned off, or the key may be limited to other APIs or sites.';
  }
  if (status === 429) return 'Google is limiting requests for this key right now. Try again in a minute.';
  if (status >= 500) return `Google\u2019s service had a problem (HTTP ${status}). Try again in a minute.`;
  return `Google did not accept the key (HTTP ${status}).`;
}

/** Asks Google for the key's models; the key is never part of what comes back. */
export async function checkGeminiKey(rawKey: string, deps: GeminiCheckDeps = {}): Promise<GeminiKeyCheck> {
  const key = rawKey.trim();
  const fetchImpl = deps.fetchImpl ?? ((...a: Parameters<typeof fetch>) => fetch(...a));
  let res: Response;
  try {
    res = await fetchImpl(`${deps.baseUrl ?? geminiBaseUrl()}/models`, {
      headers: { Authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(deps.timeoutMs ?? 10_000),
    });
  } catch {
    return { ok: false, error: GEMINI_UNREACHABLE };
  }
  if (!res.ok) return { ok: false, error: geminiCheckError(res.status) };
  let ids: string[];
  try {
    const body = (await res.json()) as { data?: Array<{ id?: unknown }> };
    ids = (Array.isArray(body.data) ? body.data : []).map((m) => (typeof m?.id === 'string' ? m.id : '')).filter(Boolean);
  } catch {
    return { ok: false, error: 'Google sent a reply Sunday could not read. Try again in a minute.' };
  }
  const models = geminiChatModels(ids).length;
  if (models === 0) {
    return { ok: false, error: 'Google accepted the key, but lists no Gemini chat models for it, so it was not saved.' };
  }
  return { ok: true, models };
}
