/** What the agent box sends when a key is pressed, or null when the key is not a send. */
export interface EnterKey {
  key: string;
  shiftKey: boolean;
  /** True while an IME (e.g. Hindi or Japanese input) is composing: Enter then confirms the text. */
  isComposing: boolean;
  /** The text box's current value, read from the element itself. */
  value: string;
}

export function enterToSend(k: EnterKey): string | null {
  if (k.key !== 'Enter' || k.shiftKey || k.isComposing) return null;
  // The box's own value, not React state: a key that arrives before React has
  // re-rendered would otherwise see the previous (often empty) state.
  return k.value;
}
