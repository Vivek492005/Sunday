/**
 * Which model the agent panel shows when Local-only is switched. Turning it
 * on moves a cloud pick to the first local model; turning it off undoes that
 * move, so the next message goes where it went before. A local model the
 * user picked by hand stays picked.
 */
export interface LocalOnlySwitch {
  model: string;
  /** Set when Local-only moved the pick: what it was before, and what it became. */
  auto: { from: string; to: string } | null;
}

export const isLocalModel = (id: string): boolean => id.startsWith('ollama:');

export function modelForLocalOnly(
  on: boolean,
  model: string,
  localModelIds: readonly string[],
  auto: LocalOnlySwitch['auto'],
): LocalOnlySwitch {
  if (on) {
    if (isLocalModel(model) || localModelIds.length === 0) return { model, auto: null };
    return { model: localModelIds[0], auto: { from: model, to: localModelIds[0] } };
  }
  if (auto && model === auto.to) return { model: auto.from, auto: null };
  return { model, auto: null };
}
