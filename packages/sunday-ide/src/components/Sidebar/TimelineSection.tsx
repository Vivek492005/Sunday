/**
 * Explorer > TIMELINE: the commits that changed the open file, newest first
 * (renames followed). A row opens the whole file before and after that commit.
 * Collapsed by default, as in VS Code; history is read only while it is open.
 */
import React from 'react';
import { createPortal } from 'react-dom';
import type { FileCommit } from '../../../electron/preload';
import { GIT_HISTORY_CHANGED_EVENT, gitService } from '../../services/gitService';
import { revisionsForCommit, timelineEmptyText, timelineRow } from '../../services/gitTimeline';
import { ChevronDown, ChevronRight } from '../icons';
import { DiffModal } from './DiffModal';

type Loaded =
  | { status: 'loading' }
  | { status: 'ready'; commits: FileCommit[] }
  | { status: 'empty'; reason: 'not-repo' | 'untracked' | 'error' | 'none' };

export function TimelineSection({ filePath }: { filePath: string | null }) {
  const [open, setOpen] = React.useState(false);
  const [loaded, setLoaded] = React.useState<Loaded>({ status: 'loading' });
  const [shown, setShown] = React.useState<FileCommit | null>(null);
  const [reloads, bump] = React.useReducer((n: number) => n + 1, 0);

  React.useEffect(() => {
    window.addEventListener(GIT_HISTORY_CHANGED_EVENT, bump);
    return () => window.removeEventListener(GIT_HISTORY_CHANGED_EVENT, bump);
  }, []);

  React.useEffect(() => {
    if (!open || !filePath) return;
    let alive = true;
    setLoaded({ status: 'loading' });
    gitService
      .fileLog(filePath)
      .then((r) => {
        if (!alive) return;
        if (!r.ok) setLoaded({ status: 'empty', reason: r.reason });
        else setLoaded(r.commits.length ? { status: 'ready', commits: r.commits } : { status: 'empty', reason: 'none' });
      })
      .catch(() => alive && setLoaded({ status: 'empty', reason: 'error' }));
    return () => {
      alive = false;
    };
  }, [open, filePath, reloads]);

  const now = Date.now();
  return (
    <div className={`sunday-timeline${open ? ' open' : ''}`}>
      <button className="sunday-timeline-header" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
        <span className="title">TIMELINE</span>
      </button>
      {open && (
        <div className="sunday-timeline-body" role="list">
          {!filePath ? (
            <div className="sunday-timeline-hint">{timelineEmptyText('no-file')}</div>
          ) : loaded.status === 'loading' ? (
            <div className="sunday-timeline-hint">Reading history…</div>
          ) : loaded.status === 'empty' ? (
            <div className="sunday-timeline-hint">{timelineEmptyText(loaded.reason)}</div>
          ) : (
            loaded.commits.map((c) => {
              const row = timelineRow(c, now);
              return (
                <button key={c.sha} className="sunday-timeline-row" role="listitem" title={row.tooltip} data-sha={c.sha} onClick={() => setShown(c)}>
                  <span className="t-title">{row.title}</span>
                  <span className="t-detail">{row.detail}</span>
                </button>
              );
            })
          )}
        </div>
      )}
      {shown &&
        filePath &&
        createPortal(
          <DiffModal
            rootFolder=""
            filePath={filePath}
            staged={false}
            revisions={{ ...revisionsForCommit(shown), label: `${shown.sha.slice(0, 8)} · ${shown.summary}` }}
            onClose={() => setShown(null)}
          />,
          document.body,
        )}
    </div>
  );
}
