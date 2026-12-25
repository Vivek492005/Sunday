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
 * Showing "no file" costs Monaco its text focus; Go to Definition into a file
 * not open yet still ends with the keyboard in the editor, because its reveal
 * focuses the editor once the file is shown (focusUnlessTypingElsewhere).
 */

/** The part of a Monaco editor this needs. */
export interface ModelHolder {
  getModel(): unknown;
  setModel(model: null): void;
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
): () => void {
  let current = true;
  if (editor.getModel() !== null) editor.setModel(null);
  read().then(
    (value) => {
      if (!current) return;
      try {
        show(value);
      } catch (err) {
        onError(err);
      }
    },
    (err: unknown) => {
      if (current) onError(err);
    },
  );
  return () => {
    current = false;
  };
}
