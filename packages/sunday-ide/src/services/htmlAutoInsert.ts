/**
 * VS Code's HTML auto-close: typing ">" after "<div" adds "</div>", typing
 * "/" after "<" closes the open tag, and "=" after an attribute name adds
 * quotes. The HTML language server works out what to add (html/autoInsert);
 * this only decides when to ask and inserts the answer as a snippet.
 */
import type * as Monaco from 'monaco-editor';

export type AutoInsertKind = 'autoClose' | 'autoQuote';

export const HTML_AUTO_INSERT_LANGUAGES = new Set(['html']);

/** What one typed change asks for, or null. Pure. */
export function autoInsertKind(change: { text: string; rangeLength: number }): AutoInsertKind | null {
  if (change.rangeLength !== 0) return null;
  if (change.text === '>' || change.text === '/') return 'autoClose';
  if (change.text === '=') return 'autoQuote';
  return null;
}

/** The cursor right after a typed change (single-line text). */
export function positionAfter(change: { range: { startLineNumber: number; startColumn: number }; text: string }): {
  lineNumber: number;
  column: number;
} {
  return { lineNumber: change.range.startLineNumber, column: change.range.startColumn + change.text.length };
}

export function attachHtmlAutoInsert(
  editor: Monaco.editor.IStandaloneCodeEditor,
  ask: (model: Monaco.editor.ITextModel, position: Monaco.IPosition, kind: AutoInsertKind) => Promise<string | null>,
  enabled: () => boolean = () => true,
): Monaco.IDisposable {
  let seq = 0;
  return editor.onDidChangeModelContent((e) => {
    const model = editor.getModel();
    if (!model || !enabled() || !HTML_AUTO_INSERT_LANGUAGES.has(model.getLanguageId())) return;
    if (e.isUndoing || e.isRedoing || e.isFlush || e.changes.length !== 1) return;
    const change = e.changes[0];
    const kind = autoInsertKind(change);
    if (!kind) return;
    const at = positionAfter(change);
    const version = model.getVersionId();
    const mine = ++seq;
    void ask(model, at, kind).then((snippet) => {
      // Insert only if nothing moved while the server answered.
      if (!snippet || mine !== seq || model.isDisposed() || model.getVersionId() !== version) return;
      const pos = editor.getPosition();
      if (!pos || pos.lineNumber !== at.lineNumber || pos.column !== at.column || editor.getModel() !== model) return;
      const snippets = editor.getContribution('snippetController2') as { insert(template: string): void } | null;
      snippets?.insert(snippet);
    });
  });
}
