/**
 * Merge conflicts in the editor, as VS Code shows them inline: above each
 * block "Accept Current Change | Accept Incoming Change | Accept Both
 * Changes" (CodeLens), and the two sides coloured. Accepting is one edit,
 * so Ctrl+Z puts the block back.
 */
import { monaco } from './monacoSetup';
import { CONFLICT_ACTIONS, conflictDecorations, findConflicts, hasConflictMarkers, resolveEdit, type ConflictChoice } from './mergeConflicts';

const ACCEPT = 'sunday.mergeConflict.accept';
let registered = false;

/** Resolves the block that starts at `start` in the model with this URI. */
export function acceptConflict(uri: string, start: number, choice: ConflictChoice): boolean {
  const model = monaco.editor.getModels().find((m) => m.uri.toString() === uri);
  if (!model) return false;
  const block = findConflicts(model.getLinesContent()).find((b) => b.start === start);
  if (!block) return false;
  const e = resolveEdit(block, choice, model.getLineCount(), model.getEOL());
  const range = new monaco.Range(e.startLineNumber, e.startColumn, e.endLineNumber, Math.min(e.endColumn, model.getLineMaxColumn(e.endLineNumber)));
  const editor = monaco.editor.getEditors().find((ed) => ed.getModel() === model);
  if (editor) {
    editor.pushUndoStop();
    editor.executeEdits('merge-conflict', [{ range, text: e.text, forceMoveMarkers: true }]);
    editor.pushUndoStop();
  } else {
    model.pushEditOperations([], [{ range, text: e.text }], () => null);
  }
  return true;
}

/** Once per window: the accept command and the CodeLens for every language. */
export function registerMergeConflicts(): void {
  if (registered) return;
  registered = true;
  monaco.editor.registerCommand(ACCEPT, (_accessor: unknown, uri: string, start: number, choice: ConflictChoice) => {
    acceptConflict(uri, start, choice);
  });
  monaco.languages.registerCodeLensProvider('*', {
    provideCodeLenses(model) {
      if (!hasConflictMarkers(model.getValue())) return { lenses: [], dispose() {} };
      const lenses = findConflicts(model.getLinesContent()).flatMap((b) =>
        CONFLICT_ACTIONS.map((a) => ({
          range: { startLineNumber: b.start, startColumn: 1, endLineNumber: b.start, endColumn: 1 },
          id: `${b.start}:${a.choice}`,
          command: { id: ACCEPT, title: a.title, arguments: [model.uri.toString(), b.start, a.choice] },
        })),
      );
      return { lenses, dispose() {} };
    },
  });
}

/** Colours the conflict blocks of whatever model the editor shows. */
export function attachMergeDecorations(editor: monaco.editor.IStandaloneCodeEditor): monaco.IDisposable {
  const decorations = editor.createDecorationsCollection();
  let timer: number | undefined;
  const render = (): void => {
    const model = editor.getModel();
    if (!model || !hasConflictMarkers(model.getValue())) {
      decorations.clear();
      return;
    }
    const lines = model.getLinesContent();
    decorations.set(conflictDecorations(findConflicts(lines), lines));
  };
  const later = (): void => {
    window.clearTimeout(timer);
    timer = window.setTimeout(render, 100);
  };
  const subs = [editor.onDidChangeModel(render), editor.onDidChangeModelContent(later)];
  render();
  return {
    dispose() {
      window.clearTimeout(timer);
      for (const s of subs) s.dispose();
      decorations.clear();
    },
  };
}
