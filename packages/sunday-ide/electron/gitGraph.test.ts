import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { commitDetails, isCommitId, parseGraphLog, parseNameStatusZ, parseRefs, readGraph } from './gitGraph.js';
import { gitRunner, type GitRun } from './gitHistory.js';

const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const C = 'c'.repeat(40);

describe('Git Graph parsing', () => {
  it('reads full ref names: the branch HEAD is on, branches, remotes, tags; not stash or remote HEAD', () => {
    expect(parseRefs('HEAD -> refs/heads/main, refs/remotes/origin/main, refs/remotes/origin/HEAD, tag: refs/tags/v1.0, refs/heads/feature/x, refs/stash')).toEqual([
      { name: 'main', kind: 'head' },
      { name: 'origin/main', kind: 'remote' },
      { name: 'v1.0', kind: 'tag' },
      { name: 'feature/x', kind: 'branch' },
    ]);
    expect(parseRefs('HEAD')).toEqual([{ name: 'HEAD', kind: 'head' }]);
    expect(parseRefs('')).toEqual([]);
  });

  it('reads log records: parents, time, refs, and a subject that contains the separator', () => {
    const out = `${A}\x1f${B} ${C}\x1fAda\x1f1700000000\x1fHEAD -> refs/heads/main\x1fMerge feature\x1e\n${B}\x1f\x1fBo\x1f1690000000\x1f\x1fFirst\x1fwith a unit separator\x1e\nnot a record\x1e`;
    expect(parseGraphLog(out)).toEqual([
      { sha: A, parents: [B, C], author: 'Ada', time: 1700000000, refs: [{ name: 'main', kind: 'head' }], subject: 'Merge feature' },
      { sha: B, parents: [], author: 'Bo', time: 1690000000, refs: [], subject: 'First\x1fwith a unit separator' },
    ]);
  });

  it('reads -z name-status output, renames and copies with their old path', () => {
    expect(parseNameStatusZ('M\0src/a.ts\0R087\0old name.ts\0new name.ts\0A\0b.txt\0C100\0x\0y\0D\0gone\0')).toEqual([
      { status: 'M', path: 'src/a.ts' },
      { status: 'R', oldPath: 'old name.ts', path: 'new name.ts' },
      { status: 'A', path: 'b.txt' },
      { status: 'C', oldPath: 'x', path: 'y' },
      { status: 'D', path: 'gone' },
    ]);
  });

  it('passes only full commit ids to git', async () => {
    expect(isCommitId(A)).toBe(true);
    expect(isCommitId('f'.repeat(64))).toBe(true);
    for (const bad of ['abc123', `${A}^`, '--output=x', 'HEAD', A.toUpperCase()]) expect(isCommitId(bad), bad).toBe(false);
    const calls: string[][] = [];
    const run: GitRun = async (_cwd, args) => {
      calls.push(args);
      return { code: 0, stdout: '', stderr: '' };
    };
    expect(await commitDetails('/r', '--output=/tmp/x', run)).toMatchObject({ ok: false });
    expect(calls).toEqual([]);
  });

  it('asks for one more commit than a page, to know whether there are more', async () => {
    const calls: string[][] = [];
    const rec = (sha: string) => `${sha}\x1f\x1fA\x1f1\x1f\x1fs\x1e`;
    const cwds: string[] = [];
    const run: GitRun = async (cwd, args) => {
      calls.push(args);
      cwds.push(cwd);
      if (args[0] === 'rev-parse') return { code: 0, stdout: '/repo\n', stderr: '' };
      return { code: 0, stdout: [A, B, C].map(rec).join('\n'), stderr: '' };
    };
    const r = await readGraph('/repo/sub', run, 10, 2);
    expect(r).toMatchObject({ ok: true, top: '/repo', more: true });
    expect(r.ok && r.commits.map((c) => c.sha)).toEqual([A, B]);
    // The log runs at the top of the repository, whatever folder was asked about.
    expect(cwds).toEqual(['/repo/sub', '/repo']);
    expect(calls[1]).toEqual(expect.arrayContaining(['log', '--all', '--date-order', '--decorate=full', '--skip=10', '-n', '3']));
  });

  it('a folder that is not a repository says so; a repository with no commits has an empty graph', async () => {
    const notRepo: GitRun = async () => ({ code: 128, stdout: '', stderr: 'fatal: not a git repository (or any of the parent directories): .git\n' });
    expect(await readGraph('/r', notRepo)).toEqual({ ok: false, notRepo: true, error: 'fatal: not a git repository (or any of the parent directories): .git' });
    const empty: GitRun = async (_cwd, args) =>
      args[0] === 'rev-parse' ? { code: 0, stdout: '/r\n', stderr: '' } : { code: 128, stdout: '', stderr: "fatal: your current branch 'main' does not have any commits yet\n" };
    expect(await readGraph('/r', empty)).toEqual({ ok: true, top: '/r', commits: [], more: false });
  });
});

describe('Git Graph on a real repository', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'sunday-graph-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  // Each commit a minute after the last, so --date-order is the order they were made in.
  let minute = 0;
  const git = (...args: string[]) => {
    const date = `${1_700_000_000 + 60 * minute++} +0000`;
    return execFileSync('git', ['-c', 'user.name=Ada', '-c', 'user.email=ada@example.com', '-c', 'core.autocrlf=false', ...args], {
      cwd: dir,
      encoding: 'utf8',
      env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
    }).trim();
  };

  it("lists every branch with its refs, and a commit's changed files against its first parent", async () => {
    git('init', '-q', '-b', 'main');
    writeFileSync(path.join(dir, 'a.txt'), 'one\n');
    git('add', 'a.txt');
    git('commit', '-q', '-m', 'first');
    git('checkout', '-q', '-b', 'feature');
    writeFileSync(path.join(dir, 'b.txt'), 'feature\n');
    git('add', 'b.txt');
    git('commit', '-q', '-m', 'add b');
    git('tag', 'v1');
    git('checkout', '-q', 'main');
    git('mv', 'a.txt', 'renamed.txt');
    git('commit', '-q', '-m', 'rename a');
    git('merge', '-q', '--no-ff', 'feature', '-m', 'merge feature');
    const run = gitRunner();
    const r = await readGraph(dir, run);
    if (!r.ok) throw new Error(r.error);
    expect(r.more).toBe(false);
    // git names the folder in full (a Windows temp folder may be given in its short 8.3 form).
    expect(realpathSync.native(r.top)).toBe(realpathSync.native(dir));
    expect(r.commits.map((c) => c.subject)).toEqual(['merge feature', 'rename a', 'add b', 'first']);
    expect(r.commits[0].parents).toHaveLength(2);
    expect(r.commits[0].refs).toEqual([{ name: 'main', kind: 'head' }]);
    expect(r.commits[2].refs).toEqual(expect.arrayContaining([{ name: 'v1', kind: 'tag' }, { name: 'feature', kind: 'branch' }]));

    const merge = await commitDetails(dir, r.commits[0].sha, run);
    if (!merge.ok) throw new Error(merge.error);
    expect(merge.details).toMatchObject({ author: 'Ada', email: 'ada@example.com', message: 'merge feature' });
    expect(merge.details.files).toEqual([{ status: 'A', path: 'b.txt' }]);
    const rename = await commitDetails(dir, r.commits[1].sha, run);
    expect(rename.ok && rename.details.files).toEqual([{ status: 'R', oldPath: 'a.txt', path: 'renamed.txt' }]);
    const first = await commitDetails(dir, r.commits[3].sha, run);
    expect(first.ok && first.details).toMatchObject({ parents: [], files: [{ status: 'A', path: 'a.txt' }] });
    // A dozen git runs: slow on Windows when the whole suite runs at once.
  }, 60_000);
});
