/**
 * Opening a file for the first time reads it from disk, which takes a moment.
 * Until then the tab is already active but the editor still holds the file of
 * the tab before it. Rules for that moment:
 *
 * - The editor shows no file while the read is in flight, so keys typed right
 *   after the click cannot edit the previous tab's file.
 * - A read that finishes after its tab stopped being the one to show (another
 *   tab was picked, or the tab list changed and the open started again) is
 *   dropped: it must not put its file in the editor under another tab's name.
 *
 * Showing "no file" costs Monaco its text focus, and a click in the editor
 * while it shows no file focuses nothing. So once the file is shown the
 * editor takes the keyboard back (FocusCarry) when it had it as the load
 * began (Ctrl+Tab, F12), when the editor area was pressed during the load,
 * or when nothing had the keyboard (after Ctrl+P's picker closed), unless the
 * keyboard is now in a box elsewhere, such as the terminal or a search field.
 */

/** The part of a Monaco editor this needs. */
export interface ModelHolder {
  getModel(): unknown;
  setModel(model: null): void;
}

/** How the editor gets the keyboard back once the file is shown. */
export interface FocusCarry {
  /** The editor had the keyboard as the load began. */
  hadFocus: boolean;
  /** Nothing had the keyboard as the load began (focus was on the page itself). */
  idle: boolean;
  /** The editor's area: a press there during the load means "I want to type here". */
  area: EventTarget | null;
  /** The keyboard is in a box outside the editor now: the editor leaves it there. */
  typingElsewhere: () => boolean;
  focus: () => void;
}

/**
 * Empties the editor, reads the file, and calls `show` with what was read,
 * unless the returned cancel function ran first. Errors from the read or from
 * `show` go to `onError` (a cancelled read's error is dropped too).
 */
export function loadIntoEditor<T>(
  editor: ModelHolder,
  read: () => Promise<T>,
  show: (value: T) => void,
  onError: (err: unknown) => void,
  carry?: FocusCarry,
): () => void {
  let current = true;
  let pressed = false;
  const onPress = (): void => {
    pressed = true;
  };
  carry?.area?.addEventListener('mousedown', onPress, true);
  const stop = (): void => carry?.area?.removeEventListener('mousedown', onPress, true);
  if (editor.getModel() !== null) editor.setModel(null);
  read().then(
    (value) => {
      if (!current) return;
      stop();
      try {
        show(value);
      } catch (err) {
        onError(err);
        return;
      }
      if (carry && (carry.hadFocus || carry.idle || pressed) && !carry.typingElsewhere()) carry.focus();
    },
    (err: unknown) => {
      stop();
      if (current) onError(err);
    },
  );
  return () => {
    current = false;
    stop();
  };
}
