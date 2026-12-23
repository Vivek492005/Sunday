import { describe, expect, it } from 'vitest';
import type { GitStatusResult } from '../../electron/preload';
import { repoFilePath, scmRepos } from './scmRepos';

const repo = (root: string, branch = 'main'): GitStatusResult => ({ isRepo: true, root, branch, staged: [], unstaged: [] });
const none: GitStatusResult = { isRepo: false, root: null, branch: null, staged: [], unstaged: [] };

describe('scmRepos', () => {
  it('lists each folder that is a repository, in workspace order, by folder name', () => {
    const r = scmRepos(
      [
        { folder: 'C:\\code\\app', status: repo('C:\\code\\app') },
        { folder: 'D:\\lib', status: repo('D:\\lib', 'dev') },
      ],
      { 'D:\\lib': 'Shared lib' },
    );
    expect(r.map((x) => [x.root, x.label, x.status.branch])).toEqual([
      ['C:\\code\\app', 'app', 'main'],
      ['D:\\lib', 'Shared lib', 'dev'],
    ]);
  });

  it('shows a repository once when two folders are inside it', () => {
    const r = scmRepos([
      { folder: 'C:\\code\\mono', status: repo('C:\\code\\mono') },
      { folder: 'C:\\code\\mono\\packages\\web', status: repo('c:/code/mono') },
    ]);
    expect(r).toHaveLength(1);
    expect(r[0]!.folders).toEqual(['C:\\code\\mono', 'C:\\code\\mono\\packages\\web']);
  });

  it("names a folder inside a repository by the repository's own folder", () => {
    const r = scmRepos([{ folder: 'C:\\code\\mono\\web', status: repo('C:\\code\\mono') }]);
    expect(r[0]).toMatchObject({ root: 'C:\\code\\mono', label: 'mono' });
  });

  it('keeps the repository it showed for a folder git did not answer about', () => {
    const before = scmRepos([
      { folder: 'C:\\code\\app', status: repo('C:\\code\\app') },
      { folder: 'D:\\lib', status: { ...repo('D:\\lib', 'dev'), staged: [{ path: 'a.txt', status: 'M', staged: true }] } },
    ]);
    const silent: GitStatusResult = { ...none, unknown: true, error: 'timed out' };
    const after = scmRepos(
      [
        { folder: 'C:\\code\\app', status: repo('C:\\code\\app') },
        { folder: 'D:\\lib', status: silent },
      ],
      {},
      before,
    );
    expect(after.map((r) => [r.root, r.status.branch, r.status.staged.length])).toEqual([
      ['C:\\code\\app', 'main', 0],
      ['D:\\lib', 'dev', 1],
    ]);
    // Nothing shown before: an unanswered folder shows nothing, rather than a guess.
    expect(scmRepos([{ folder: 'D:\\lib', status: silent }])).toEqual([]);
  });

  it('leaves out folders that are not repositories', () => {
    expect(scmRepos([{ folder: 'C:\\notes', status: none }, { folder: 'D:\\lib', status: repo('D:\\lib') }]).map((x) => x.label)).toEqual(['lib']);
    expect(scmRepos([{ folder: 'C:\\notes', status: none }])).toEqual([]);
  });
});

describe('repoFilePath', () => {
  it("joins git's relative path to the repository's top folder", () => {
    expect(repoFilePath('C:\\code\\mono', 'web/src/a.ts')).toBe('C:\\code\\mono/web/src/a.ts');
    expect(repoFilePath('/home/me/app/', 'a.ts')).toBe('/home/me/app/a.ts');
  });
});
