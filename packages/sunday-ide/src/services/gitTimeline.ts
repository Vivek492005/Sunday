/**
 * The Explorer's Timeline: the commits that changed the open file, newest
 * first (renames followed), each opening the whole file before and after it.
 * Pure: the rows' words and the revisions a click compares.
 */
import type { FileCommit, Revision } from '../../electron/preload';
import { relativeTime } from './gitBlame';

export interface TimelineRow {
  sha: string;
  /** The commit's summary line. */
  title: string;
  /** "Alice · 3 days ago", plus what happened to the file when it was not a plain change. */
  detail: string;
  /** Hover text: the full commit name, author, e-mail and date. */
  tooltip: string;
}

const WHAT: Record<string, string> = { A: 'added', D: 'deleted', R: 'renamed', C: 'copied' };

export function timelineRow(c: FileCommit, nowMs: number): TimelineRow {
  const what = WHAT[c.status];
  const renamed = c.status === 'R' && c.oldPath ? ` from ${c.oldPath.split('/').pop()}` : '';
  const date = new Date(c.authorTime * 1000).toISOString().slice(0, 10);
  return {
    sha: c.sha,
    title: c.summary || '(no message)',
    detail: `${c.author} · ${relativeTime(c.authorTime, nowMs)}${what ? ` · ${what}${renamed}` : ''}`,
    tooltip: `${c.summary}\n${c.author}${c.authorMail ? ` <${c.authorMail}>` : ''}, ${date}\nCommit ${c.sha.slice(0, 8)}`,
  };
}

/**
 * What a click compares: the file in the commit's parent (by its old name if
 * the commit renamed it; nothing if the commit added it) and in the commit
 * (nothing if the commit deleted it).
 */
export function revisionsForCommit(c: FileCommit): { before: Revision | null; after: Revision | null } {
  return {
    before: c.status === 'A' ? null : { sha: `${c.sha}^`, path: c.oldPath ?? c.path },
    after: c.status === 'D' ? null : { sha: c.sha, path: c.path },
  };
}

/** Why the Timeline is empty, in words. */
export function timelineEmptyText(reason: 'not-repo' | 'untracked' | 'error' | 'no-file' | 'none'): string {
  switch (reason) {
    case 'no-file':
      return 'Open a file to see the commits that changed it.';
    case 'not-repo':
      return 'This file is not in a git repository.';
    case 'untracked':
      return 'This file is not committed yet.';
    case 'none':
      return 'No commits changed this file yet.';
    default:
      return 'Git could not read this file\u2019s history.';
  }
}
