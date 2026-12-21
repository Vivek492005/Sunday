/**
 * A short message next to the cursor of the editor showing `model` (Monaco's
 * own "Cannot edit in read-only editor" bubble), for things like a formatter
 * that could not run. Nothing happens when no editor shows the model.
 */
import type * as Monaco from 'monaco-editor';

const MESSAGE_CONTROLLER = 'editor.contrib.messageController';

export function showEditorMessage(monaco: typeof Monaco, model: Monaco.editor.ITextModel, text: string): void {
  const ed = monaco.editor.getEditors().find((e) => e.getModel() === model);
  const pos = ed?.getPosition();
  if (!ed || !pos) return;
  try {
    const ctl = ed.getContribution(MESSAGE_CONTROLLER) as unknown as { showMessage?: (m: string, p: Monaco.IPosition) => void } | null;
    ctl?.showMessage?.(text, pos);
  } catch {
    /* the message is a courtesy */
  }
}
