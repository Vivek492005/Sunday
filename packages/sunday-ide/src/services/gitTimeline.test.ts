import { describe, expect, it } from 'vitest';
import type { FileCommit } from '../../electron/preload';
import { revisionsForCommit, timelineEmptyText, timelineRow } from './gitTimeline';

const NOW = Date.UTC(2026, 11, 20, 12);
const commit = (over: Partial<FileCommit> = {}): FileCommit => ({
  sha: '1234567890abcdef1234567890abcdef12345678',
  author: 'Alice',
  authorMail: 'alice@example.com',
  authorTime: Math.floor(NOW / 1000) - 2 * 86400,
  summary: 'Fix the total',
  status: 'M',
  path: 'src/a.ts',
  ...over,
});

describe('timelineRow', () => {
  it('shows the summary, then who and when', () => {
    expect(timelineRow(commit(), NOW)).toEqual({
      sha: commit().sha,
      title: 'Fix the total',
      detail: 'Alice · 2 days ago',
      tooltip: 'Fix the total\nAlice <alice@example.com>, 2026-12-18\nCommit 12345678',
    });
  });

  it('says when the commit added, deleted or renamed the file', () => {
    expect(timelineRow(commit({ status: 'A' }), NOW).detail).toBe('Alice · 2 days ago · added');
    expect(timelineRow(commit({ status: 'D' }), NOW).detail).toBe('Alice · 2 days ago · deleted');
    expect(timelineRow(commit({ status: 'R', oldPath: 'lib/old.ts' }), NOW).detail).toBe('Alice · 2 days ago · renamed from old.ts');
    expect(timelineRow(commit({ summary: '' }), NOW).title).toBe('(no message)');
  });
});

describe('revisionsForCommit', () => {
  it("compares the parent's file with the commit's", () => {
    expect(revisionsForCommit(commit())).toEqual({ before: { sha: `${commit().sha}^`, path: 'src/a.ts' }, after: { sha: commit().sha, path: 'src/a.ts' } });
  });

  it('uses the old name before a rename, and nothing for the side that does not exist', () => {
    expect(revisionsForCommit(commit({ status: 'R', oldPath: 'lib/old.ts' })).before).toEqual({ sha: `${commit().sha}^`, path: 'lib/old.ts' });
    expect(revisionsForCommit(commit({ status: 'A' })).before).toBeNull();
    expect(revisionsForCommit(commit({ status: 'D' })).after).toBeNull();
  });
});

describe('timelineEmptyText', () => {
  it('says why there is nothing to show', () => {
    expect(timelineEmptyText('no-file')).toMatch(/Open a file/);
    expect(timelineEmptyText('untracked')).toMatch(/not committed/);
    expect(timelineEmptyText('not-repo')).toMatch(/not in a git repository/);
  });
});
