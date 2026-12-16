/**
 * Revealing a line (Problems, call stack, a breakpoint hit, go to definition)
 * moves the keyboard to the editor. A reveal can land late, when its file
 * loads after the user has already moved on; it must not then pull the
 * keyboard out of a box they are typing in (the agent chat, search, terminal).
 */
export const STALE_REVEAL_MS = 300;

export interface RevealFocusState {
  /** How long ago the reveal was asked for. */
  ageMs: number;
  /** The focused element is a text field (input, textarea, select, contenteditable). */
  activeIsEditable: boolean;
  /** The focused element is inside the code editor itself. */
  activeInsideEditor: boolean;
}

export function shouldFocusAfterReveal(s: RevealFocusState): boolean {
  if (s.activeInsideEditor || !s.activeIsEditable) return true;
  // A fresh reveal comes from the user's own click or pick: follow it.
  return s.ageMs <= STALE_REVEAL_MS;
}

export function isEditableElement(el: Element | null): boolean {
  if (!el) return false;
  const tag = el.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  return (el as HTMLElement).isContentEditable === true;
}

/** Same file, ignoring slash direction and case (paths from tools differ in both on Windows). */
export function sameFilePath(a: string, b: string): boolean {
  const n = (p: string) => p.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  return n(a) === n(b);
}
