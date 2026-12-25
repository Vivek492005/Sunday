/**
 * A picker (Go to File, the command palette, the theme picker) holds the
 * keyboard from the moment it opens: keys typed right after Ctrl+P belong in
 * its box, not in the editor behind it.
 *
 * Call this from a layout effect, so the focus moves while React commits the
 * picker, and render the picker inside the key press that opens it (a picker
 * opened by a custom event uses flushSync: React would give that update
 * normal priority, behind the next key). A timer alone is too late when the
 * window is busy: the first letters go to whatever had focus, and Enter then
 * picks from an unfiltered list. It focuses again a moment later as well,
 * because what had focus (an editor, a menu, a terminal just opened) may still
 * be handing it back.
 */

export interface FocusTimers {
  set(fn: () => void, ms: number): unknown;
  clear(id: unknown): void;
}

const windowTimers: FocusTimers = {
  set: (fn, ms) => window.setTimeout(fn, ms),
  clear: (id) => window.clearTimeout(id as number),
};

/**
 * Focuses `target()` now unless `hasFocus` says it already holds focus, and
 * again after each of `delays`. Returns a cleanup that cancels the later tries.
 */
export function holdFocus<T extends { focus(): void }>(
  target: () => T | null,
  hasFocus: (el: T) => boolean,
  delays: readonly number[] = [50, 150],
  timers: FocusTimers = windowTimers,
): () => void {
  const focus = () => {
    const el = target();
    if (el && !hasFocus(el)) el.focus();
  };
  focus();
  const ids = delays.map((ms) => timers.set(focus, ms));
  return () => ids.forEach((id) => timers.clear(id));
}
