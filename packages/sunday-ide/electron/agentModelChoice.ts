/**
 * Which model an agent turn may use, and whether it may leave the machine.
 *
 * A local (Ollama) model is a promise that the conversation stays on this
 * computer, so it always runs with privacy 'local-only': the router then has
 * no cloud fallback. With the Local-only switch on, a cloud model is refused
 * before anything is sent.
 */
export const LOCAL_MODEL_RE = /^ollama:[A-Za-z0-9._:/-]+$/;

export const LOCAL_ONLY_NEEDS_MODEL =
  '**Local-only is on, so nothing is sent to the cloud.** No local model is picked yet. ' +
  'Install [Ollama](https://ollama.com), run `ollama pull qwen2.5-coder`, then pick that model in the list above. ' +
  'Or turn Local-only off to use Sunday\'s cloud models.';

export type ModelChoice =
  | { ok: true; model: string; privacy?: 'local-only' }
  | { ok: false; message: string };

export function chooseAgentModel(
  requested: string | undefined,
  opts: { cloudModels: readonly string[]; localOnly: boolean },
): ModelChoice {
  const want = (requested ?? '').trim();
  if (LOCAL_MODEL_RE.test(want)) return { ok: true, model: want, privacy: 'local-only' };
  if (opts.localOnly) return { ok: false, message: LOCAL_ONLY_NEEDS_MODEL };
  return { ok: true, model: opts.cloudModels.includes(want) ? want : 'auto' };
}
