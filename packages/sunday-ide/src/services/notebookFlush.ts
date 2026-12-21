/**
 * An open notebook writes its cells into the file's text a moment after each
 * edit. Saving, closing a tab or quitting first asks it to write now, so the
 * last keystrokes are never left out.
 */
const flushers = new Map<string, () => void>();

export function registerNotebookFlush(path: string, flush: () => void): () => void {
  flushers.set(path, flush);
  return () => {
    if (flushers.get(path) === flush) flushers.delete(path);
  };
}

export function flushNotebook(path: string): void {
  flushers.get(path)?.();
}

export function flushAllNotebooks(): void {
  for (const flush of [...flushers.values()]) flush();
}

/**
 * The notebook shown as cells right now (null: a text editor or nothing).
 * The status bar then leaves out what belongs to a text editor: the cursor's
 * line and column, its blame, the JSON language.
 */
export const NOTEBOOK_SHOWN_EVENT = 'sunday:notebook-shown';
let shown: string | null = null;

export function setShownNotebook(path: string | null): void {
  if (shown === path) return;
  shown = path;
  window.dispatchEvent(new CustomEvent(NOTEBOOK_SHOWN_EVENT, { detail: path }));
}

export function shownNotebook(): string | null {
  return shown;
}
