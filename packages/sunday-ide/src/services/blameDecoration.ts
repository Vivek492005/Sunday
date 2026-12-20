/**
 * Optional editor decoration (Settings > Source Control): who last changed
 * the cursor's line, faded after its end, as VS Code's
 * git.blame.editorDecoration.enabled. Shares the status bar's blame cache.
 */
import { monaco } from './monacoSetup';
import { blameDecorationFor } from './gitBlame';
import { blameCache } from './blameStore';
import { GIT_HISTORY_CHANGED_EVENT } from './gitService';
import { SETTINGS_APPLIED_EVENT, currentSettings } from './settingsService';

export function attachBlameDecoration(editor: monaco.editor.IStandaloneCodeEditor): monaco.IDisposable {
  const decorations = editor.createDecorationsCollection();
  let timer: number | undefined;
  const render = (): void => {
    const model = editor.getModel();
    const pos = editor.getPosition();
    if (!currentSettings().gitBlameEditorDecoration || !model || !pos || model.uri.scheme !== 'file') {
      decorations.clear();
      return;
    }
    const file = model.uri.fsPath;
    const version = model.getVersionId();
    const cached = blameCache.peek(file, version);
    if (cached === undefined) {
      decorations.clear();
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        if (model.isDisposed() || model.getVersionId() !== version) return;
        void blameCache.get(file, version, model.getValue()).then(() => editor.getModel() === model && render());
      }, 600);
      return;
    }
    decorations.set(blameDecorationFor(cached, pos.lineNumber, model.getLineMaxColumn(pos.lineNumber), Date.now()));
  };
  const reload = (): void => {
    const file = editor.getModel()?.uri.fsPath;
    if (file) blameCache.forget(file);
    render();
  };
  const subs = [editor.onDidChangeCursorPosition(render), editor.onDidChangeModel(render), editor.onDidChangeModelContent(render)];
  window.addEventListener(SETTINGS_APPLIED_EVENT, render);
  window.addEventListener(GIT_HISTORY_CHANGED_EVENT, render);
  window.addEventListener('focus', reload);
  render();
  return {
    dispose() {
      window.clearTimeout(timer);
      for (const s of subs) s.dispose();
      window.removeEventListener(SETTINGS_APPLIED_EVENT, render);
      window.removeEventListener(GIT_HISTORY_CHANGED_EVENT, render);
      window.removeEventListener('focus', reload);
      decorations.clear();
    },
  };
}
