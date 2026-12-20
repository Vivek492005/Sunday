/**
 * What happens to a file's text as it is saved (VS Code's
 * files.trimTrailingWhitespace and files.insertFinalNewline). Pure: returns
 * edits, which the editor applies as one undoable step.
 */
export interface SaveEdit {
  startLineNumber: number;
  startColumn: number;
  endLineNumber: number;
  endColumn: number;
  text: string;
}

export interface SaveOptions {
  trimTrailingWhitespace: boolean;
  insertFinalNewline: boolean;
  /** Monaco language id: Markdown keeps trailing spaces (two of them are a line break). */
  languageId: string;
  /** The model's line ending, used for the final newline. */
  eol: string;
  /** Lines left alone (1-based): where the cursor is during Auto Save, as in VS Code. */
  skipLines?: number[];
}

/**
 * How long a save waits for the file's formatter (Format on save). VS Code
 * waits for it too. Longer than Ruff's own limit (electron/ruffFormat.ts), so
 * a slow Ruff run lands before the file is written, not after it, where it
 * would leave the file unsaved again.
 */
export const FORMAT_ON_SAVE_WAIT_MS = 11_000;

/**
 * Runs a formatter for at most `ms`: 'done' when it finished (or failed),
 * 'timeout' when it was still running. Never rejects.
 */
export function formatWithin(run: () => Promise<unknown>, ms: number): Promise<'done' | 'timeout'> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve('timeout'), ms);
    Promise.resolve()
      .then(run)
      .catch(() => undefined)
      .then(() => {
        clearTimeout(timer);
        resolve('done');
      });
  });
}

export function saveEdits(lines: string[], opts: SaveOptions): SaveEdit[] {
  const edits: SaveEdit[] = [];
  if (opts.trimTrailingWhitespace && opts.languageId !== 'markdown') {
    const skip = new Set(opts.skipLines ?? []);
    lines.forEach((line, i) => {
      if (skip.has(i + 1)) return;
      const m = /[ \t]+$/.exec(line);
      if (m) edits.push({ startLineNumber: i + 1, startColumn: m.index + 1, endLineNumber: i + 1, endColumn: line.length + 1, text: '' });
    });
  }
  if (opts.insertFinalNewline && lines.length > 0) {
    const last = lines[lines.length - 1];
    // An empty last line means the text already ends with a newline.
    const trimmedLast = opts.trimTrailingWhitespace && opts.languageId !== 'markdown' ? last.replace(/[ \t]+$/, '') : last;
    if (trimmedLast.length > 0) {
      // One edit per place: when the last line was also trimmed, that edit adds the newline.
      const trim = edits.find((e) => e.startLineNumber === lines.length);
      if (trim) trim.text = opts.eol;
      else edits.push({ startLineNumber: lines.length, startColumn: last.length + 1, endLineNumber: lines.length, endColumn: last.length + 1, text: opts.eol });
    }
  }
  return edits;
}
