/**
 * Status bar: who last changed the cursor's line and when (git blame), with
 * the commit on hover. A click shows what that commit changed in the file.
 * Shows nothing for a file git does not track, or with the setting off.
 */
import React from 'react';
import { createPortal } from 'react-dom';
import type { BlameLine } from '../../electron/preload';
import { blameLabel, blameTooltip, commitDiffLabel, revisionsForLine } from '../services/gitBlame';
import { useBlame } from '../services/blameStore';
import { useSetting } from '../services/useSetting';
import { DiffModal } from './Sidebar/DiffModal';

export function BlameStatus({ filePath, line }: { filePath: string; line: number }) {
  const enabled = useSetting('gitBlameStatusBar') !== false;
  const lines = useBlame(filePath, enabled);
  const [shown, setShown] = React.useState<BlameLine | null>(null);
  const info = lines?.[line - 1];
  if (!enabled || !info) return null;
  const now = Date.now();
  return (
    <>
      <button
        className="sb-item sb-btn sb-blame"
        title={blameTooltip(info, now)}
        disabled={info.uncommitted}
        onClick={() => setShown(info)}
      >
        {blameLabel(info, now)}
      </button>
      {shown &&
        createPortal(
          <DiffModal
            rootFolder=""
            filePath={filePath}
            staged={false}
            revisions={{ ...revisionsForLine(shown), label: commitDiffLabel(shown) }}
            onClose={() => setShown(null)}
          />,
          document.body,
        )}
    </>
  );
}
