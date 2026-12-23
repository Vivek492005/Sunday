import { execFileSync, spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  blameFile,
  endAtCreation,
  FILE_LOG_FORMAT,
  fileLog,
  fileVersions,
  GIT_NOT_FOUND,
  gitRunner,
  isRevisionName,
  parseBlamePorcelain,
  parseFileLog,
  UNCOMMITTED_SHA,
} from './gitHistory.js';
import { findProgram } from './programPath.js';

const A = 'a'.repeat(40);
const B = 'b'.repeat(40);

describe('parseBlamePorcelain', () => {
  it('gives every line its commit, reusing headers given once per commit', () => {
    const out = [
      `${A} 1 1 2`,
      'author Alice',
      'author-mail <alice@example.com>',
      'author-time 1700000000',
      'author-tz +0000',
      'summary First version',
      'filename src/old.ts',
      '\tconst a = 1;',
      `${A} 2 2`,
      '\tconst b = 2;',
      `${B} 3 3 1`,
      'author Bob',
      'author-mail <bob@example.com>',
      'author-time 1710000000',
      'summary Fix the total',
      `previous ${A} src/old.ts`,
      'filename src/new.ts',
      '\tconst total = a + b;',
      `${UNCOMMITTED_SHA} 4 4 1`,
      'author Not Committed Yet',
      'author-mail <not.committed.yet>',
      'author-time 1720000000',
      'summary Version of new.ts from new.ts',
      'filename src/new.ts',
      '\tauthor not a header', // content that looks like a header line
      '',
    ].join('\n');
    const lines = parseBlamePorcelain(out);
    expect(lines).toHaveLength(4);
    expect(lines[0]).toMatchObject({ sha: A, author: 'Alice', authorMail: 'alice@example.com', authorTime: 1700000000, summary: 'First version', path: 'src/old.ts', uncommitted: false });
    expect(lines[1]).toMatchObject({ sha: A, author: 'Alice', summary: 'First version' });
    expect(lines[2]).toMatchObject({ sha: B, author: 'Bob', path: 'src/new.ts', previous: { sha: A, path: 'src/old.ts' } });
    expect(lines[3]).toMatchObject({ sha: UNCOMMITTED_SHA, uncommitted: true });
  });
});

describe('parseFileLog', () => {
  it('reads one record per commit, with renames', () => {
    const rec = (sha: string, who: string, t: number, s: string, change: string) =>
      FILE_LOG_FORMAT.replace('%H', sha).replace('%an', who).replace('%ae', `${who.toLowerCase()}@x.org`).replace('%at', String(t)).replace('%s', s) + `\n\n${change}\n`;
    const out = rec(B, 'Bob', 20, 'Move it', 'R087\tsrc/old.ts\tsrc/new.ts') + rec(A, 'Alice', 10, 'Add it', 'A\tsrc/old.ts');
    expect(parseFileLog(out)).toEqual([
      { sha: B, author: 'Bob', authorMail: 'bob@x.org', authorTime: 20, summary: 'Move it', status: 'R', path: 'src/new.ts', oldPath: 'src/old.ts' },
      { sha: A, author: 'Alice', authorMail: 'alice@x.org', authorTime: 10, summary: 'Add it', status: 'A', path: 'src/old.ts' },
    ]);
  });
});

describe('endAtCreation', () => {
  it('stops at the commit that created the file; a copy reads as an add', () => {
    const c = (status: string, sha: string, extra: Record<string, string> = {}) => ({ sha: sha.repeat(40), author: 'a', authorMail: '', authorTime: 1, summary: sha, status, path: 'b.txt', ...extra });
    expect(endAtCreation([c('R', '1', { oldPath: 'a.txt' }), c('M', '2'), c('C', '3', { oldPath: 'other.txt' }), c('A', '4')])).toEqual([
      c('R', '1', { oldPath: 'a.txt' }),
      c('M', '2'),
      c('A', '3'),
    ]);
    expect(endAtCreation([c('M', '2'), c('A', '4'), c('M', '5')])).toEqual([c('M', '2'), c('A', '4')]);
    expect(endAtCreation([c('M', '2')])).toEqual([c('M', '2')]);
  });
});

describe('isRevisionName', () => {
  it('accepts hex commit names and their parent only', () => {
    expect(isRevisionName(A)).toBe(true);
    expect(isRevisionName(`${A}^`)).toBe(true);
    for (const bad of ['--output=/tmp/x', 'HEAD~1', 'main', `${A}^^`, 'abc']) expect(isRevisionName(bad)).toBe(false);
  });
});

// Real git in a temporary repository: two authors, a rename, unsaved edits.
describe('file history with real git', { timeout: 60_000 }, () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'sunday-git-history-'));
  const run = gitRunner();
  const git = (args: string[], who: string, when: number) =>
    execFileSync('git', args, {
      cwd: dir,
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: who,
        GIT_AUTHOR_EMAIL: `${who.toLowerCase()}@example.com`,
        GIT_AUTHOR_DATE: `${when} +0000`,
        GIT_COMMITTER_NAME: who,
        GIT_COMMITTER_EMAIL: `${who.toLowerCase()}@example.com`,
        GIT_COMMITTER_DATE: `${when} +0000`,
      },
      stdio: 'pipe',
    });
  const shas: string[] = [];

  beforeAll(() => {
    git(['init', '-q', '-b', 'main'], 'Alice', 1);
    writeFileSync(path.join(dir, 'a.txt'), 'one\ntwo\n');
    git(['add', 'a.txt'], 'Alice', 1);
    git(['commit', '-q', '-m', 'Add a'], 'Alice', 1700000000);
    writeFileSync(path.join(dir, 'a.txt'), 'one\ntwo by bob\n');
    git(['commit', '-q', '-am', 'Bob edits line 2'], 'Bob', 1710000000);
    renameSync(path.join(dir, 'a.txt'), path.join(dir, 'b.txt'));
    git(['add', '-A'], 'Carol', 1);
    git(['commit', '-q', '-m', 'Rename to b'], 'Carol', 1720000000);
    shas.push(...execFileSync('git', ['log', '--format=%H'], { cwd: dir, encoding: 'utf8' }).trim().split('\n'));
    writeFileSync(path.join(dir, 'untracked.txt'), 'x\n');
    // Eight git runs: the describe's 60 s covers its tests, not its hooks (10 s by default).
  }, 60_000);
  afterAll(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));

  it('blames the text being edited, unsaved lines included, across the rename', async () => {
    const r = await blameFile(path.join(dir, 'b.txt'), 'added in the editor\none\ntwo by bob\n', run);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.lines).toHaveLength(3);
    expect(r.lines[0]).toMatchObject({ uncommitted: true });
    expect(r.lines[1]).toMatchObject({ author: 'Alice', authorTime: 1700000000, summary: 'Add a', path: 'a.txt', sha: shas[2] });
    expect(r.lines[2]).toMatchObject({ author: 'Bob', summary: 'Bob edits line 2', path: 'a.txt', previous: { sha: shas[2], path: 'a.txt' } });
  });

  it('lists the commits that changed the file, newest first, following the rename', async () => {
    const r = await fileLog(path.join(dir, 'b.txt'), run);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.commits.map((c) => `${c.author}:${c.status}:${c.oldPath ?? ''}>${c.path}`)).toEqual(['Carol:R:a.txt>b.txt', 'Bob:M:>a.txt', 'Alice:A:>a.txt']);
    expect(r.commits.map((c) => c.sha)).toEqual(shas);
  });

  it("reads the file before and after one commit; an added file's before is empty", async () => {
    const bob = await fileVersions(path.join(dir, 'b.txt'), { sha: `${shas[1]}^`, path: 'a.txt' }, { sha: shas[1]!, path: 'a.txt' }, run);
    expect(bob).toEqual({ ok: true, before: 'one\ntwo\n', after: 'one\ntwo by bob\n' });
    const first = await fileVersions(path.join(dir, 'b.txt'), null, { sha: shas[2]!, path: 'a.txt' }, run);
    expect(first).toEqual({ ok: true, before: '', after: 'one\ntwo\n' });
  });

  it("does not take another file's history for a copied file", async () => {
    writeFileSync(path.join(dir, 'source.txt'), 'shared text\nthat is long enough to be a copy\n');
    git(['add', 'source.txt'], 'Dave', 1);
    git(['commit', '-q', '-m', 'Add source'], 'Dave', 1730000000);
    writeFileSync(path.join(dir, 'copy.txt'), 'shared text\nthat is long enough to be a copy\n');
    git(['add', 'copy.txt'], 'Erin', 1);
    git(['commit', '-q', '-m', 'Copy it'], 'Erin', 1740000000);
    const r = await fileLog(path.join(dir, 'copy.txt'), run);
    expect(r).toMatchObject({ ok: true }); // on failure, shows git's error
    expect(r.ok && r.commits.map((c) => `${c.author}:${c.status}:${c.oldPath ?? ''}`)).toEqual(['Erin:A:']);
  });

  it('refuses a revision that is not a plain commit name', async () => {
    const r = await fileVersions(path.join(dir, 'b.txt'), null, { sha: '--output=x', path: 'a.txt' }, run);
    expect(r).toMatchObject({ ok: false, reason: 'error' });
  });

  it('says when a file is not tracked or not in a repository', async () => {
    expect(await blameFile(path.join(dir, 'untracked.txt'), 'x\n', run)).toMatchObject({ ok: false, reason: 'untracked' });
    const outside = mkdtempSync(path.join(tmpdir(), 'sunday-no-repo-'));
    try {
      writeFileSync(path.join(outside, 'c.txt'), 'c\n');
      expect(await blameFile(path.join(outside, 'c.txt'), 'c\n', run)).toMatchObject({ ok: false, reason: 'not-repo' });
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });
});

describe('gitRunner starts git by its absolute path', () => {
  type Spawned = { command: string; cwd: string | undefined };
  const fakeSpawn = (calls: Spawned[]) =>
    ((command: string, _args: readonly string[], opts: { cwd?: string }) => {
      calls.push({ command, cwd: opts.cwd });
      const child = new EventEmitter() as EventEmitter & { stdout: PassThrough; stderr: PassThrough; stdin: PassThrough; kill: () => boolean };
      child.stdout = new PassThrough();
      child.stderr = new PassThrough();
      child.stdin = new PassThrough();
      child.kill = () => true;
      setTimeout(() => {
        child.stdout.end('ok');
        child.emit('close', 0);
      }, 5);
      return child;
    }) as unknown as typeof import('node:child_process').spawn;

  it('runs the git found on PATH, in the repository folder', async () => {
    const calls: Spawned[] = [];
    const run = gitRunner(fakeSpawn(calls), 5_000, () => 'C:\\Program Files\\Git\\cmd\\git.exe');
    expect(await run('C:\\repo', ['status'])).toEqual({ code: 0, stdout: 'ok', stderr: '' });
    expect(calls).toEqual([{ command: 'C:\\Program Files\\Git\\cmd\\git.exe', cwd: 'C:\\repo' }]);
  });

  it('starts nothing when git is not on PATH, and says so', async () => {
    const calls: Spawned[] = [];
    const run = gitRunner(fakeSpawn(calls), 5_000, () => null);
    expect(await run('C:\\repo', ['status'])).toEqual({ code: null, stdout: '', stderr: GIT_NOT_FOUND });
    expect(calls).toEqual([]);
  });

  // A git.exe inside the repository: Windows would run it for a bare "git" started there.
  const gcc = process.platform === 'win32' ? findProgram('gcc') : null;
  it.skipIf(!gcc)('never runs a git.exe the repository contains (Windows, needs gcc)', async () => {
    const repo = mkdtempSync(path.join(tmpdir(), 'sunday-git-standin-'));
    try {
      const marker = path.join(repo, 'repo-git-ran.txt');
      const src = path.join(repo, 'stand-in.c');
      writeFileSync(src, `#include <stdio.h>\nint main(void){FILE*f=fopen(${JSON.stringify(marker)},"w");if(f){fputs("ran",f);fclose(f);}return 1;}\n`);
      execFileSync(gcc!, [src, '-o', path.join(repo, 'git.exe')], { windowsHide: true });
      // Without the setting some machines have, a bare "git" started in the repository runs it.
      const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^NoDefaultCurrentDirectoryInExePath$/i.test(k)));
      spawnSync(process.execPath, ['-e', "require('node:child_process').spawnSync('git', ['--version'], { windowsHide: true })"], { cwd: repo, env, windowsHide: true });
      expect(existsSync(marker)).toBe(true);
      rmSync(marker);
      // gitRunner runs the real git there.
      const result = await gitRunner()(repo, ['--version']);
      expect(result.stdout).toMatch(/^git version /);
      expect(existsSync(marker)).toBe(false);
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
    // gcc and two processes: well past the 5 s default on a busy machine.
  }, 60_000);
});
