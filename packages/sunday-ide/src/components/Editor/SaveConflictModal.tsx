/**
 * "Changed on disk" compare view: the version another program wrote (left)
 * next to the unsaved one in the editor (right), and a choice between them.
 * Opened from Save's Compare button.
 */
import React, { useEffect, useRef } from 'react';
import { ensureSundayTheme, monaco } from '../../services/monacoSetup';
import { monacoThemeName, themeById } from '../../theme/themes';
import { languageForFile } from '../../services/languageMap';
import { CloseIcon } from '../icons';
import '../Settings/settings.css';
import './saveConflict.css';

export type SaveConflictChoice = 'mine' | 'disk' | 'cancel';

export function SaveConflictModal({
  path,
  disk,
  mine,
  onChoose,
}: {
  path: string;
  disk: string;
  mine: string;
  onChoose: (choice: SaveConflictChoice) => void;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const name = path.split(/[\\/]/).pop() ?? path;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onChoose('cancel');
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onChoose]);

  useEffect(() => {
    if (!hostRef.current) return;
    ensureSundayTheme();
    const diff = monaco.editor.createDiffEditor(hostRef.current, {
      theme: monacoThemeName(themeById(document.documentElement.dataset.theme).id),
      automaticLayout: true,
      readOnly: true,
      originalEditable: false,
      renderSideBySide: true,
      // Always two columns, so "On disk" and "Yours" stay over their side.
      useInlineViewWhenSpaceIsLimited: false,
      fontSize: 12.5,
      fontFamily: "'JetBrains Mono', 'Cascadia Code', ui-monospace, Menlo, Consolas, monospace",
      scrollBeyondLastLine: false,
    });
    const lang = languageForFile(path);
    const original = monaco.editor.createModel(disk, lang);
    const modified = monaco.editor.createModel(mine, lang);
    diff.setModel({ original, modified });
    return () => {
      diff.dispose();
      original.dispose();
      modified.dispose();
    };
  }, [path, disk, mine]);

  return (
    <div className="sunday-modal-backdrop" onClick={() => onChoose('cancel')} role="presentation">
      <div
        className="sunday-modal sunday-conflict-modal"
        role="dialog"
        aria-label={`${name} was changed on disk`}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="sunday-modal-header">
          <span className="title sunday-conflict-title" title={path}>
            {name} was changed on disk
          </span>
          <button className="sunday-icon-btn" onClick={() => onChoose('cancel')} aria-label="Cancel">
            <CloseIcon size={14} />
          </button>
        </div>
        <div className="sunday-conflict-sides" aria-hidden="true">
          <span>On disk</span>
          <span>Yours, not saved</span>
        </div>
        <div className="sunday-conflict-host" ref={hostRef} />
        <div className="sunday-conflict-actions">
          <button className="sunday-btn ghost" data-choice="disk" onClick={() => onChoose('disk')}>
            Use the version on disk
          </button>
          <button className="sunday-btn" data-choice="mine" onClick={() => onChoose('mine')}>
            Overwrite with yours
          </button>
        </div>
      </div>
    </div>
  );
}
