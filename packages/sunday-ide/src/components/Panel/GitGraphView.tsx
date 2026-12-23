/**
 * Git Graph: every branch's commits, newest first, drawn as lanes, with the
 * branches, tags and remotes that point at them. Click a commit for its
 * message and changed files; click a file for its diff. Loads when the view
 * is first shown, 300 commits at a time.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { useIde } from '../../state/ideStore';
import { folderLabel, workspaceFolders } from '../../services/workspaceRoots';
import { laneColor, layoutGraph, messageBody, type GraphRow } from '../../services/gitGraphLayout';
import { DiffModal } from '../Sidebar/DiffModal';
import type { CommitDetails, GraphCommit } from '../../../electron/gitGraph';
import type { Revision } from '../../../electron/gitHistory';

const LANE_W = 14;
const ROW_H = 24;
const MAX_LANES = 16;

type Loaded =
  | { status: 'idle' | 'loading' }
  | { status: 'error'; error: string; notRepo: boolean }
  | { status: 'ready'; top: string; commits: GraphCommit[]; more: boolean; loadingMore: boolean };

function when(time: number): string {
  const d = new Date(time * 1000);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function Lanes({ row, lanes, merge }: { row: GraphRow; lanes: number; merge: boolean }) {
  const x = (i: number) => i * LANE_W + LANE_W / 2;
  const mid = ROW_H / 2;
  const curve = (x1: number, y1: number, x2: number, y2: number) => `M${x1} ${y1} C${x1} ${(y1 + y2) / 2} ${x2} ${(y1 + y2) / 2} ${x2} ${y2}`;
  const shown = (i: number) => i < MAX_LANES;
  return (
    <svg className="g-lanes" width={lanes * LANE_W} height={ROW_H} aria-hidden="true">
      {row.through.filter(shown).map((i) => (
        <line key={`t${i}`} x1={x(i)} y1={0} x2={x(i)} y2={ROW_H} stroke={laneColor(i)} strokeWidth={2} />
      ))}
      {row.into.filter(shown).map((i) => (
        <path key={`i${i}`} d={curve(x(i), 0, x(row.col), mid)} stroke={laneColor(i)} strokeWidth={2} fill="none" />
      ))}
      {row.out.filter(shown).map((i) => (
        <path key={`o${i}`} d={curve(x(row.col), mid, x(i), ROW_H)} stroke={laneColor(i)} strokeWidth={2} fill="none" />
      ))}
      {shown(row.col) && (
        <circle cx={x(row.col)} cy={mid} r={4} fill={merge ? 'var(--sunday-bg-deep, #111)' : laneColor(row.col)} stroke={laneColor(row.col)} strokeWidth={2} />
      )}
    </svg>
  );
}

function statusWord(s: string): string {
  return ({ A: 'added', M: 'modified', D: 'deleted', R: 'renamed', C: 'copied', T: 'type changed' } as Record<string, string>)[s] ?? s;
}

export function GitGraphView({ active }: { active: boolean }) {
  const { state } = useIde();
  const folders = useMemo(() => workspaceFolders(state.rootFolder, state.workspace.extraFolders), [state.rootFolder, state.workspace.extraFolders]);
  const [folder, setFolder] = useState<string | null>(folders[0] ?? null);
  const [loaded, setLoaded] = useState<Loaded>({ status: 'idle' });
  const [open, setOpen] = useState<string | null>(null);
  const [details, setDetails] = useState<Record<string, CommitDetails | { error: string }>>({});
  const [diff, setDiff] = useState<{ file: string; revisions: { before: Revision | null; after: Revision | null; label: string } } | null>(null);

  useEffect(() => {
    if (!folder || !folders.includes(folder)) setFolder(folders[0] ?? null);
  }, [folders, folder]);

  const load = useCallback(
    async (skip: number) => {
      const api = window.sunday?.git;
      if (!folder || !api) {
        setLoaded({ status: 'error', error: 'Open a folder to see its Git Graph.', notRepo: true });
        return;
      }
      if (skip === 0) setLoaded({ status: 'loading' });
      else setLoaded((l) => (l.status === 'ready' ? { ...l, loadingMore: true } : l));
      const r = await api.graph(folder, skip);
      if (!r.ok) {
        setLoaded({ status: 'error', error: r.notRepo ? 'This folder is not a git repository.' : r.error, notRepo: r.notRepo });
        return;
      }
      setLoaded((l) =>
        skip > 0 && l.status === 'ready'
          ? { status: 'ready', top: r.top, commits: [...l.commits, ...r.commits], more: r.more, loadingMore: false }
          : { status: 'ready', top: r.top, commits: r.commits, more: r.more, loadingMore: false },
      );
    },
    [folder],
  );

  // Loads when first shown, and again for another folder.
  useEffect(() => {
    if (active) {
      setOpen(null);
      setDetails({});
      void load(0);
    }
  }, [active, load]);

  const commits = loaded.status === 'ready' ? loaded.commits : [];
  const rows = useMemo(() => layoutGraph(commits), [commits]);
  const lanes = Math.min(MAX_LANES, Math.max(1, ...rows.map((r) => r.width)));

  const toggle = async (c: GraphCommit) => {
    if (open === c.sha) {
      setOpen(null);
      return;
    }
    setOpen(c.sha);
    if (!details[c.sha] && loaded.status === 'ready') {
      const r = await window.sunday?.git.commitDetails(loaded.top, c.sha);
      setDetails((d) => ({ ...d, [c.sha]: r?.ok ? r.details : { error: r?.error ?? 'Could not read the commit' } }));
    }
  };

  const showDiff = (top: string, d: CommitDetails, f: CommitDetails['files'][number]) => {
    const parent = d.parents[0];
    setDiff({
      file: `${top}/${f.path}`,
      revisions: {
        before: f.status === 'A' || !parent ? null : { sha: parent, path: f.oldPath ?? f.path },
        after: f.status === 'D' ? null : { sha: d.sha, path: f.path },
        label: `${d.sha.slice(0, 8)} · ${d.message.split('\n')[0]}`,
      },
    });
  };

  return (
    <div className="sunday-graph">
      <div className="sunday-graph-bar">
        {folders.length > 1 && (
          <select className="sunday-input" aria-label="Repository" value={folder ?? ''} onChange={(e) => setFolder(e.target.value)}>
            {folders.map((f) => (
              <option key={f} value={f}>
                {folderLabel(f, state.workspace.names)}
              </option>
            ))}
          </select>
        )}
        <button type="button" className="sunday-btn ghost" onClick={() => void load(0)} disabled={loaded.status === 'loading'}>
          Refresh
        </button>
        {loaded.status === 'ready' && <span className="sunday-graph-count">{loaded.commits.length}{loaded.more ? '+' : ''} commits</span>}
      </div>
      {loaded.status === 'loading' && <div className="sunday-graph-empty">Reading the history…</div>}
      {loaded.status === 'error' && <div className="sunday-graph-empty">{loaded.error}</div>}
      {loaded.status === 'ready' && commits.length === 0 && <div className="sunday-graph-empty">No commits yet.</div>}
      {loaded.status === 'ready' && commits.length > 0 && (
        <div className="sunday-graph-list" role="list" aria-label="Commits">
          {commits.map((c, i) => {
            const d = details[c.sha];
            return (
              <div key={c.sha} role="listitem">
                <button type="button" className={`g-row${open === c.sha ? ' open' : ''}`} data-sha={c.sha} aria-expanded={open === c.sha} onClick={() => void toggle(c)}>
                  <Lanes row={rows[i]} lanes={lanes} merge={c.parents.length > 1} />
                  {c.refs.map((r) => (
                    <span key={`${r.kind}:${r.name}`} className={`g-ref ${r.kind}`} title={r.kind === 'head' ? `HEAD is on ${r.name}` : `${r.kind}: ${r.name}`}>
                      {r.name}
                    </span>
                  ))}
                  <span className="g-subject">{c.subject}</span>
                  <span className="g-author">{c.author}</span>
                  <span className="g-date">{when(c.time)}</span>
                  <span className="g-sha">{c.sha.slice(0, 7)}</span>
                </button>
                {open === c.sha && (
                  <div className="g-details" style={{ marginLeft: lanes * LANE_W + 8 }}>
                    {!d && <div className="sunday-graph-empty">Reading the commit…</div>}
                    {d && 'error' in d && <div className="sunday-graph-empty">{d.error}</div>}
                    {d && !('error' in d) && (
                      <>
                        {/* The row shows the subject, author and date: only what it does not. */}
                        {messageBody(d.message) && <pre className="g-message">{messageBody(d.message)}</pre>}
                        <div className="g-meta" data-sha={d.sha}>
                          {d.email} · {d.sha}
                          {d.parents.length > 0 && ` · parent${d.parents.length > 1 ? 's' : ''} ${d.parents.map((p) => p.slice(0, 7)).join(', ')}`}
                          {' '}
                          <button type="button" className="sunday-btn ghost g-copy" onClick={() => void navigator.clipboard.writeText(d.sha)}>
                            Copy hash
                          </button>
                        </div>
                        {d.files.length === 0 ? (
                          <div className="sunday-graph-empty">No files changed against the first parent.</div>
                        ) : (
                          <ul className="g-files">
                            {d.files.map((f) => (
                              <li key={`${f.status}:${f.oldPath ?? ''}:${f.path}`}>
                                <button type="button" className="g-file" data-file={f.path} title={`${statusWord(f.status)}: open the diff`} onClick={() => loaded.status === 'ready' && showDiff(loaded.top, d, f)}>
                                  <span className={`g-status s-${f.status}`}>{f.status}</span>
                                  {f.oldPath ? `${f.oldPath} → ${f.path}` : f.path}
                                </button>
                              </li>
                            ))}
                          </ul>
                        )}
                      </>
                    )}
                  </div>
                )}
              </div>
            );
          })}
          {loaded.more && (
            <button type="button" className="sunday-btn ghost sunday-graph-more" disabled={loaded.loadingMore} onClick={() => void load(loaded.commits.length)}>
              {loaded.loadingMore ? 'Loading…' : 'Load more commits'}
            </button>
          )}
        </div>
      )}
      {diff &&
        createPortal(<DiffModal rootFolder="" filePath={diff.file} staged={false} revisions={diff.revisions} onClose={() => setDiff(null)} />, document.body)}
    </div>
  );
}
