/**
 * Which model an agent turn may use, and whether it may leave the machine.
 *
 * A local (Ollama) model is a promise that the conversation stays on this
 * computer, so it always runs with privacy 'local-only': the router then has
 * no cloud fallback. With the Local-only switch on, a cloud model is refused
 * before anything is sent.
 */
import { GEMINI_MODEL_ID_RE, agentModelRef, availableAgentModels, type ModelKeys } from '../src/services/agentModels.js';

export const LOCAL_MODEL_RE = /^ollama:[A-Za-z0-9._:/-]+$/;

export const LOCAL_ONLY_NEEDS_MODEL =
  '**Local-only is on, so nothing is sent to the cloud.** No local model is picked yet. ' +
  'Install [Ollama](https://ollama.com), run `ollama pull qwen2.5-coder`, then pick that model in the list above. ' +
  'Or turn Local-only off to use Sunday\'s cloud models.';

export type ModelChoice =
  | { ok: true; model: string; privacy?: 'local-only' }
  | { ok: false; message: string };

/**
 * What the daemon is sent for a chosen model: a local ref as is, a picker id
 * as its gateway ref, and 'auto' (the daemon's own default) for anything else.
 */
export function daemonModelFor(model: string | undefined, keys: ModelKeys): string {
  const want = (model ?? '').trim();
  if (LOCAL_MODEL_RE.test(want)) return want;
  return agentModelRef(want, keys) ?? 'auto';
}

/** The user's own keys the daemon can use (read from its environment). */
export function modelKeysFromEnv(env: NodeJS.ProcessEnv = process.env): ModelKeys {
  return { openrouter: !!env.OPENROUTER_API_KEY?.trim(), gemini: !!env.GEMINI_API_KEY?.trim() };
}

/**
 * The cloud picker ids a send may use: the free models, paid OpenRouter
 * models with that key, and (with a Gemini key) the requested Gemini model.
 */
export function cloudModelIds(keys: ModelKeys, requested?: string): string[] {
  const ids = availableAgentModels(keys).map((m) => m.id);
  const want = (requested ?? '').trim();
  if (keys.gemini && GEMINI_MODEL_ID_RE.test(want)) ids.push(want);
  return ids;
}

export function chooseAgentModel(
  requested: string | undefined,
  opts: { cloudModels: readonly string[]; localOnly: boolean },
): ModelChoice {
  const want = (requested ?? '').trim();
  if (LOCAL_MODEL_RE.test(want)) return { ok: true, model: want, privacy: 'local-only' };
  if (opts.localOnly) return { ok: false, message: LOCAL_ONLY_NEEDS_MODEL };
  return { ok: true, model: opts.cloudModels.includes(want) ? want : 'auto' };
}
