/**
 * The one blame cache the status bar and the editor decoration share, and
 * the event that says git history may have moved (a commit, or the window
 * coming back after work in a terminal), so both fetch blame again.
 */
import { useEffect, useState } from 'react';
import type { BlameLine } from '../../electron/preload';
import { monaco } from './monacoSetup';
import { BlameCache } from './gitBlame';
import { GIT_HISTORY_CHANGED_EVENT, gitService } from './gitService';

export const blameCache = new BlameCache((file, contents) => gitService.blame(file, contents));

// After a commit every cached answer may be out of date.
if (typeof window !== 'undefined') window.addEventListener(GIT_HISTORY_CHANGED_EVENT, () => blameCache.clear());

/**
 * Blame of a file's editor text, fetched again after edits settle (600 ms)
 * and when git history may have changed. null: none (off, untracked, no
 * repository, or not loaded yet).
 */
export function useBlame(filePath: string | null, enabled: boolean): BlameLine[] | null {
  const [lines, setLines] = useState<BlameLine[] | null>(null);
  useEffect(() => {
    setLines(null);
    if (!enabled || !filePath) return;
    const uri = monaco.Uri.file(filePath);
    let alive = true;
    let timer: number | undefined;
    let contentSub: monaco.IDisposable | undefined;
    const load = (model: monaco.editor.ITextModel): void => {
      const version = model.getVersionId();
      const hit = blameCache.peek(filePath, version);
      if (hit !== undefined) {
        setLines(hit);
        return;
      }
      void blameCache.get(filePath, version, model.getValue()).then((l) => {
        if (alive && !model.isDisposed() && model.getVersionId() === version) setLines(l);
      });
    };
    const attach = (model: monaco.editor.ITextModel): void => {
      contentSub?.dispose();
      load(model);
      contentSub = model.onDidChangeContent(() => {
        window.clearTimeout(timer);
        timer = window.setTimeout(() => !model.isDisposed() && load(model), 600);
      });
    };
    const existing = monaco.editor.getModel(uri);
    if (existing) attach(existing);
    // The editor creates the model after reading the file.
    const created = monaco.editor.onDidCreateModel((m) => {
      if (m.uri.toString() === uri.toString()) attach(m);
    });
    const reload = (): void => {
      const m = monaco.editor.getModel(uri);
      if (m) {
        blameCache.forget(filePath);
        load(m);
      }
    };
    window.addEventListener(GIT_HISTORY_CHANGED_EVENT, reload);
    window.addEventListener('focus', reload);
    return () => {
      alive = false;
      window.clearTimeout(timer);
      contentSub?.dispose();
      created.dispose();
      window.removeEventListener(GIT_HISTORY_CHANGED_EVENT, reload);
      window.removeEventListener('focus', reload);
    };
  }, [filePath, enabled]);
  return lines;
}
