/**
 * Error Lens (as the VS Code extension of that name): each line's most
 * serious problem after the line's end, in its colour, so it reads without
 * hovering. Settings > Error Lens turns it off. On the cursor's line it takes
 * the place of the git blame decoration (blameDecoration.ts).
 */
import { monaco } from './monacoSetup';
import { lensLines } from './errorLensLines';
import { SETTINGS_APPLIED_EVENT, currentSettings } from './settingsService';

function lensOn(): boolean {
  return currentSettings().errorLens !== false;
}

/** Lines of a model the lens writes on (blame keeps away from them). */
export function hasLensOnLine(model: monaco.editor.ITextModel, line: number): boolean {
  if (!lensOn()) return false;
  return lensLines(monaco.editor.getModelMarkers({ resource: model.uri })).some((l) => l.line === line);
}

export function attachErrorLens(editor: monaco.editor.IStandaloneCodeEditor): monaco.IDisposable {
  const decorations = editor.createDecorationsCollection();
  const render = (): void => {
    const model = editor.getModel();
    if (!model || !lensOn()) {
      decorations.clear();
      return;
    }
    const lines = lensLines(monaco.editor.getModelMarkers({ resource: model.uri })).filter((l) => l.line <= model.getLineCount());
    decorations.set(
      lines.map((l) => {
        // An empty range at the line's end shows its text only with showIfCollapsed.
        const end = model.getLineMaxColumn(l.line);
        return {
          range: new monaco.Range(l.line, end, l.line, end),
          options: {
            description: 'sunday-error-lens',
            showIfCollapsed: true,
            after: {
              content: l.text,
              inlineClassName: `sunday-errorlens sunday-errorlens-${l.severity}`,
              cursorStops: monaco.editor.InjectedTextCursorStops.None,
            },
          },
        };
      }),
    );
  };
  const markers = monaco.editor.onDidChangeMarkers((uris) => {
    const model = editor.getModel();
    if (model && uris.some((u) => u.toString() === model.uri.toString())) render();
  });
  const subs = [markers, editor.onDidChangeModel(render)];
  window.addEventListener(SETTINGS_APPLIED_EVENT, render);
  render();
  return {
    dispose() {
      for (const s of subs) s.dispose();
      window.removeEventListener(SETTINGS_APPLIED_EVENT, render);
      decorations.clear();
    },
  };
}
