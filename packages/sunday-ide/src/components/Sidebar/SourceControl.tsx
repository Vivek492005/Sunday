/**
 * Sunday Source Control — git status/stage/commit/diff, all Sunday's own UI.
 * Raw git CLI in the main process; porcelain parsing in gitParse.ts. In a
 * multi-root workspace each repository behind the folders gets its own
 * section (name, branch, changes, commit box); one repository looks as it
 * always did.
 */
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useIde } from '../../state/ideStore';
import { gitService, type GitFileChange } from '../../services/gitService';
import { statusLabel } from '../../services/gitParse';
import { repoFilePath, scmRepos, type ScmRepo } from '../../services/scmRepos';
import { workspaceFolders } from '../../services/workspaceRoots';
import { ChevronDown, ChevronRight, RefreshIcon, PlusIcon } from '../icons';
import { DiffModal } from './DiffModal';
import './sourcecontrol.css';

function fileName(p: string): string {
  const idx = Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\'));
  return idx === -1 ? p : p.slice(idx + 1);
}

export function SourceControl() {
  const { state, dispatch } = useIde();
  const folders = useMemo(
    () => workspaceFolders(state.rootFolder, state.workspace.extraFolders),
    [state.rootFolder, state.workspace.extraFolders],
  );
  const names = state.workspace.names;
  const [repos, setRepos] = useState<ScmRepo[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [diffTarget, setDiffTarget] = useState<{ root: string; path: string; staged: boolean } | null>(null);

  const refresh = useCallback(async () => {
    if (!folders.length) {
      setRepos(null);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const results = await Promise.all(folders.map(async (folder) => ({ folder, status: await gitService.status(folder) })));
      setRepos((before) => scmRepos(results, names, before ?? []));
      const silent = results.find((r) => r.status.unknown);
      if (silent) setError(`git did not answer about ${silent.folder}: ${silent.status.error ?? 'no reply'}`);
      // The status bar shows the primary folder's branch.
      dispatch({ type: 'SET_BRANCH', branch: results[0]?.status.branch ?? null });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Git status failed');
    } finally {
      setLoading(false);
    }
  }, [folders, names, dispatch]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  if (!state.rootFolder) {
    return (
      <div className="sunday-sc-root">
        <div className="sunday-sidebar-header"><span className="title">SOURCE CONTROL</span></div>
        <div className="sunday-empty-state">
          <div style={{ fontSize: 14, color: 'var(--sunday-fg-dim)' }}>Open a folder to use git</div>
        </div>
      </div>
    );
  }

  const several = (repos?.length ?? 0) > 1;
  const onlyBranch = repos?.length === 1 ? repos[0]!.status.branch : null;

  return (
    <div className="sunday-sc-root">
      <div className="sunday-sidebar-header">
        <span className="title">SOURCE CONTROL{onlyBranch ? ` — ${onlyBranch}` : ''}</span>
        <div className="sunday-icon-actions">
          <button className="sunday-icon-btn" title="Refresh" onClick={() => void refresh()}>
            <RefreshIcon size={15} />
          </button>
        </div>
      </div>

      <div className="sunday-sc-body">
        {loading && !repos && <div className="sunday-sc-hint">Reading git status…</div>}
        {error && <div className="sunday-sc-error">{error}</div>}

        {repos && repos.length === 0 && (
          <div className="sunday-sc-hint">
            {folders.length > 1 ? 'None of these folders is a git repository.' : 'This folder is not a git repository.'}
          </div>
        )}

        {repos?.map((repo) => (
          <RepoSection
            key={repo.root}
            repo={repo}
            showHeader={several}
            onChanged={refresh}
            onError={setError}
            onDiff={(path, staged) => setDiffTarget({ root: repo.root, path, staged })}
            onOpen={(path) => dispatch({ type: 'OPEN_FILE', path: repoFilePath(repo.root, path) })}
          />
        ))}
      </div>

      {diffTarget && (
        <DiffModal
          rootFolder={diffTarget.root}
          filePath={diffTarget.path}
          staged={diffTarget.staged}
          onClose={() => setDiffTarget(null)}
        />
      )}
    </div>
  );
}

/** One repository: its changes and commit box. Git runs in its top folder. */
function RepoSection({
  repo,
  showHeader,
  onChanged,
  onError,
  onDiff,
  onOpen,
}: {
  repo: ScmRepo;
  showHeader: boolean;
  onChanged: () => Promise<void>;
  onError: (message: string | null) => void;
  onDiff: (path: string, staged: boolean) => void;
  onOpen: (path: string) => void;
}) {
  const { root, status } = repo;
  const [message, setMessage] = useState('');
  const [committing, setCommitting] = useState(false);
  // With several repositories each section folds away, as in VS Code.
  const [open, setOpen] = useState(true);
  const expanded = open || !showHeader;

  const mutate = async (fn: () => Promise<{ ok: boolean; error?: string }>) => {
    const r = await fn();
    if (!r.ok) onError(r.error ?? 'Git operation failed');
    await onChanged();
  };
  const stage = (f: GitFileChange) => mutate(() => gitService.stage(root, [f.path]));
  const unstage = (f: GitFileChange) => mutate(() => gitService.unstage(root, [f.path]));
  const stageAll = () => mutate(() => gitService.stage(root, status.unstaged.map((f) => f.path)));

  const commit = async () => {
    if (!message.trim() || committing) return;
    setCommitting(true);
    onError(null);
    try {
      const r = await gitService.commit(root, message.trim());
      if (!r.ok) onError(r.error ?? 'Commit failed');
      else setMessage('');
    } finally {
      setCommitting(false);
      await onChanged();
    }
  };

  const total = status.staged.length + status.unstaged.length;

  return (
    <div className="sunday-sc-repo" data-repo={repo.label}>
      {showHeader && (
        <button
          className="sunday-sc-repo-header"
          aria-expanded={open}
          title={repo.root}
          onClick={() => setOpen((o) => !o)}
        >
          {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
          <span className="name">{repo.label}</span>
          {status.branch && <span className="branch">{status.branch}</span>}
          {total > 0 && <span className="count">{total}</span>}
        </button>
      )}

      {expanded && (
        <>
          {total === 0 && <div className="sunday-sc-hint">Working tree clean — nothing to commit.</div>}

          {status.staged.length > 0 && (
            <div className="sunday-sc-group">
              <div className="sunday-sc-group-title">STAGED · {status.staged.length}</div>
              {status.staged.map((f) => (
                <ScRow
                  key={`s:${f.path}`}
                  file={f}
                  actionLabel="Unstage"
                  onAction={() => void unstage(f)}
                  onDiff={() => onDiff(f.path, true)}
                  onOpen={() => onOpen(f.path)}
                />
              ))}
            </div>
          )}

          {status.unstaged.length > 0 && (
            <div className="sunday-sc-group">
              <div className="sunday-sc-group-title">
                CHANGES · {status.unstaged.length}
                <button className="sunday-sc-link" onClick={() => void stageAll()}>Stage all</button>
              </div>
              {status.unstaged.map((f) => (
                <ScRow
                  key={`u:${f.path}`}
                  file={f}
                  actionLabel="Stage"
                  onAction={() => void stage(f)}
                  onDiff={() => onDiff(f.path, false)}
                  onOpen={() => onOpen(f.path)}
                />
              ))}
            </div>
          )}

          <div className="sunday-sc-commit">
            <textarea
              className="sunday-sc-message"
              placeholder={showHeader ? `Commit message for ${repo.label}…` : 'Commit message…'}
              value={message}
              rows={3}
              onChange={(e) => setMessage(e.target.value)}
              onKeyDown={(e) => {
                if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') void commit();
              }}
            />
            <button
              className="sunday-btn sunday-sc-commit-btn"
              disabled={!message.trim() || status.staged.length === 0 || committing}
              onClick={() => void commit()}
              title={status.staged.length === 0 ? 'Stage changes first' : 'Commit (Ctrl+Enter)'}
            >
              {committing ? 'Committing…' : `Commit${status.staged.length ? ` (${status.staged.length})` : ''}`}
            </button>
          </div>
        </>
      )}
    </div>
  );
}

function ScRow({
  file,
  actionLabel,
  onAction,
  onDiff,
  onOpen,
}: {
  file: GitFileChange;
  actionLabel: string;
  onAction: () => void;
  onDiff: () => void;
  onOpen: () => void;
}) {
  return (
    <div className="sunday-sc-row" title={file.path}>
      <button className="sunday-sc-name" onClick={onOpen}>
        <span className="fname">{fileName(file.path)}</span>
        <span className="fdir">{file.path}</span>
      </button>
      <span className={`sunday-sc-badge s-${file.status}`} title={statusLabel(file.status)}>{file.status}</span>
      <button className="sunday-sc-mini" onClick={onDiff} title="View diff">
        Diff
      </button>
      <button className="sunday-sc-mini" onClick={onAction} title={actionLabel}>
        {actionLabel === 'Stage' ? <PlusIcon size={13} /> : '−'}
      </button>
    </div>
  );
}
