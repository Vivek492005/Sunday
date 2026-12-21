/**
 * Format Document (Shift+Alt+F) and format-on-save for Python, with Ruff in
 * the main process (electron/ruffFormat.ts). Pyright, the built-in Python
 * server, has no formatter, so Ruff is the one formatter for 'python'
 * (formatterRegistry.ts).
 */
import type * as Monaco from 'monaco-editor';
import type { RuffFormatResult } from '../../electron/preload';
import { showEditorMessage } from './editorMessage';
import { addDocumentFormatter, FORMATTER_PRIORITY } from './formatterRegistry';
import { currentSettings } from './settingsService';
import { notebookOfCell, ruffNameForCell } from './notebookCellUri';

export interface PythonFormatApi {
  python(filePath: string, text: string): Promise<RuffFormatResult>;
}

/** One whole-document edit when Ruff changed something, else none. Monaco narrows it to the changed lines. */
export function formattingEdits(
  original: string,
  formatted: string,
  fullRange: Monaco.IRange,
): Monaco.languages.TextEdit[] {
  return formatted === original ? [] : [{ range: fullRange, text: formatted }];
}

/** The text shown next to the cursor when Ruff could not format. */
export function formatFailureMessage(error: string): string {
  return `Ruff could not format this file: ${error}`;
}

let registered = false;

export function registerPythonFormatter(monaco: typeof Monaco, api: PythonFormatApi | undefined = window.sunday?.format): void {
  if (registered || !api) return;
  registered = true;
  addDocumentFormatter(monaco, 'python', {
    label: 'Ruff',
    priority: FORMATTER_PRIORITY.ruff,
    async format(model) {
      if (!currentSettings().pythonFormatWithRuff) return null;
      const version = model.getVersionId();
      const text = model.getValue();
      // A notebook cell is formatted as Python next to its notebook (that folder's Ruff settings).
      const notebook = notebookOfCell(model.uri);
      const r = await api.python(notebook ? ruffNameForCell(notebook) : model.uri.fsPath, text);
      // The file changed (or closed) while Ruff ran: its edits would land on other text.
      if (model.isDisposed() || model.getVersionId() !== version) return [];
      if (!r.ok) {
        showEditorMessage(monaco, model, formatFailureMessage(r.error));
        return [];
      }
      return formattingEdits(text, r.text, model.getFullModelRange());
    },
  });
}
