/**
 * A file's git history for the editor: who last changed each line (git blame,
 * of the text being edited, so unsaved edits keep the line numbers right),
 * the commits that changed the file (with renames followed), and the file's
 * text before and after one of those commits.
 *
 * Parsing is pure; running git is passed in, so all of it is unit-tested.
 */
import { spawn as nodeSpawn, type ChildProcess } from 'node:child_process';
import path from 'node:path';

import { programPath } from './programPath.js';

/**
 * The commit git blame reports for lines not committed yet. Their author is
 * "Not Committed Yet", or "External file (--contents)" in newer git, so
 * Sunday goes by this commit name, not the author.
 */
export const UNCOMMITTED_SHA = '0000000000000000000000000000000000000000';

export interface BlameLine {
  sha: string;
  author: string;
  authorMail: string;
  /** Seconds since the epoch. */
  authorTime: number;
  summary: string;
  /** The file's path (from the repository root) in this commit. */
  path: string;
  /** The commit before this one that touched the file, and the file's path there. */
  previous?: { sha: string; path: string };
  uncommitted: boolean;
}

/** `git blame --porcelain` output → one entry per line of the file (index 0 = line 1). */
export function parseBlamePorcelain(out: string): BlameLine[] {
  type Info = Omit<BlameLine, 'sha' | 'uncommitted'>;
  const commits = new Map<string, Info>();
  const lines: BlameLine[] = [];
  const rows = out.split('\n');
  let i = 0;
  while (i < rows.length) {
    const head = /^([0-9a-f]{40}) (\d+) (\d+)(?: \d+)?$/.exec(rows[i] ?? '');
    if (!head) {
      i++;
      continue;
    }
    const sha = head[1]!;
    const finalLine = Number(head[3]);
    const info: Info = commits.get(sha) ?? { author: '', authorMail: '', authorTime: 0, summary: '', path: '' };
    i++;
    // Headers follow the first line from each commit; content lines start with a tab.
    while (i < rows.length && !rows[i]!.startsWith('\t')) {
      const row = rows[i]!;
      const sp = row.indexOf(' ');
      const key = sp < 0 ? row : row.slice(0, sp);
      const value = sp < 0 ? '' : row.slice(sp + 1);
      if (key === 'author') info.author = value;
      else if (key === 'author-mail') info.authorMail = value.replace(/^<|>$/g, '');
      else if (key === 'author-time') info.authorTime = Number(value) || 0;
      else if (key === 'summary') info.summary = value;
      else if (key === 'filename') info.path = value;
      else if (key === 'previous') {
        const p = value.indexOf(' ');
        if (p > 0) info.previous = { sha: value.slice(0, p), path: value.slice(p + 1) };
      }
      i++;
    }
    commits.set(sha, info);
    i++; // the line's content
    lines[finalLine - 1] = { sha, ...info, uncommitted: sha === UNCOMMITTED_SHA };
  }
  return lines;
}

export interface FileCommit {
  sha: string;
  author: string;
  authorMail: string;
  authorTime: number;
  summary: string;
  /** A added, M modified, D deleted, R renamed (from oldPath), C copied. */
  status: string;
  /** The file's path (from the repository root) after this commit. */
  path: string;
  oldPath?: string;
}

const RS = '\x1e';
const US = '\x1f';
/** --format for parseFileLog: one record per commit, fields split by US. */
export const FILE_LOG_FORMAT = `${RS}%H${US}%an${US}%ae${US}%at${US}%s`;

/** `git log --follow --name-status --format=FILE_LOG_FORMAT` output → commits, newest first. */
export function parseFileLog(out: string): FileCommit[] {
  const commits: FileCommit[] = [];
  for (const record of out.split(RS)) {
    if (!record.trim()) continue;
    const [header, ...rest] = record.split('\n');
    const [sha, author, authorMail, time, summary] = (header ?? '').split(US);
    if (!sha || !/^[0-9a-f]{40}$/.test(sha)) continue;
    const change = rest.map((l) => l.trim()).find((l) => /^[ACDMRT]\d*\t/.test(l));
    if (!change) continue;
    const parts = change.split('\t');
    const status = parts[0]!.charAt(0);
    const renamed = status === 'R' || status === 'C';
    commits.push({
      sha,
      author: author ?? '',
      authorMail: authorMail ?? '',
      authorTime: Number(time) || 0,
      summary: summary ?? '',
      status,
      path: renamed ? parts[2] ?? '' : parts[1] ?? '',
      ...(renamed ? { oldPath: parts[1] ?? '' } : {}),
    });
  }
  return commits;
}

export interface GitResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

/**
 * Runs git in `cwd`, writing `input` to its stdin. Never rejects. git is
 * started by its absolute path (programPath): by bare name, Windows would
 * first look for a git.exe in `cwd`, the repository.
 */
export type GitRun = (cwd: string, args: string[], input?: string) => Promise<GitResult>;

export const GIT_NOT_FOUND = 'git was not found on PATH: install Git, then reopen the folder.';

export function gitRunner(spawn = nodeSpawn, timeoutMs = 20_000, findGit: () => string | null = () => programPath('git')): GitRun {
  return (cwd, args, input) =>
    new Promise((resolve) => {
      const git = findGit();
      if (!git) {
        resolve({ code: null, stdout: '', stderr: GIT_NOT_FOUND });
        return;
      }
      let child: ChildProcess;
      try {
        child = spawn(git, args, { cwd, windowsHide: true });
      } catch (err) {
        resolve({ code: null, stdout: '', stderr: String((err as Error)?.message ?? err) });
        return;
      }
      const out: Buffer[] = [];
      const err: Buffer[] = [];
      let settled = false;
      const finish = (code: number | null, extra = ''): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({ code, stdout: Buffer.concat(out).toString('utf8'), stderr: Buffer.concat(err).toString('utf8') + extra });
      };
      const timer = setTimeout(() => {
        child.kill();
        finish(null, 'git took too long');
      }, timeoutMs);
      child.stdout?.on('data', (d: Buffer) => out.push(d));
      child.stderr?.on('data', (d: Buffer) => err.push(d));
      child.on('error', (e: Error) => finish(null, e.message));
      child.on('close', (code: number | null) => finish(code));
      child.stdin?.on('error', () => undefined);
      child.stdin?.end(input ?? '');
    });
}

export type HistoryFailure = { ok: false; reason: 'not-repo' | 'untracked' | 'error'; error: string };

function failure(r: GitResult): HistoryFailure {
  const text = r.stderr.trim();
  if (/not a git repository/i.test(text)) return { ok: false, reason: 'not-repo', error: text };
  if (/no such path|does not exist in|is outside repository|no such file/i.test(text)) return { ok: false, reason: 'untracked', error: text };
  return { ok: false, reason: 'error', error: text.split('\n')[0] || `git exited with code ${r.code}` };
}

/** Blame for `file` as it reads now (`contents`: the editor's text). */
export async function blameFile(file: string, contents: string, run: GitRun): Promise<{ ok: true; lines: BlameLine[] } | HistoryFailure> {
  const r = await run(path.dirname(file), ['blame', '--porcelain', '--contents', '-', '--', path.basename(file)], contents);
  return r.code === 0 ? { ok: true, lines: parseBlamePorcelain(r.stdout) } : failure(r);
}

/**
 * The file's own history: up to the commit that created it. git log --follow
 * looks for where a new file came from among all the files of the commit
 * before, so a small new file can be taken for a copy ("C") of another file
 * with similar text, and that file's older commits follow. A copy starts a
 * file just as an add does, so the list stops there and the commit reads as
 * an add. Renames ("R") are the same file moving and are kept.
 */
export function endAtCreation(commits: FileCommit[]): FileCommit[] {
  const i = commits.findIndex((c) => c.status === 'A' || c.status === 'C');
  if (i < 0) return commits;
  const created = commits[i]!;
  if (created.status !== 'C') return commits.slice(0, i + 1);
  const asAdd: FileCommit = { ...created, status: 'A' };
  delete asAdd.oldPath;
  return [...commits.slice(0, i), asAdd];
}

/** The commits that changed `file`, newest first (renames followed), at most `limit`. */
export async function fileLog(file: string, run: GitRun, limit = 200): Promise<{ ok: true; commits: FileCommit[] } | HistoryFailure> {
  const r = await run(path.dirname(file), [
    'log',
    '--follow',
    '--name-status',
    `--format=${FILE_LOG_FORMAT}`,
    `-n${Math.max(1, Math.min(limit, 1000))}`,
    '--',
    path.basename(file),
  ]);
  return r.code === 0 ? { ok: true, commits: endAtCreation(parseFileLog(r.stdout)) } : failure(r);
}

/** A file at a commit: `sha` (hex, optionally followed by ^) and its path from the repository root. */
export interface Revision {
  sha: string;
  path: string;
}

/** A commit name Sunday passes to git: hex only, optionally its parent (^). */
export function isRevisionName(sha: string): boolean {
  return /^[0-9a-f]{4,40}\^?$/.test(sha);
}

/**
 * The file's text at two revisions (before and after a change). A missing
 * side (a file added or deleted by the commit, or the first commit's parent)
 * is ''. Paths are from the repository root, as git log and blame give them.
 */
export async function fileVersions(
  file: string,
  before: Revision | null,
  after: Revision | null,
  run: GitRun,
): Promise<{ ok: true; before: string; after: string } | HistoryFailure> {
  for (const rev of [before, after]) {
    if (rev && (!isRevisionName(rev.sha) || !rev.path || rev.path.startsWith('-'))) {
      return { ok: false, reason: 'error', error: `not a revision Sunday can read: ${rev.sha}:${rev.path}` };
    }
  }
  const top = await run(path.dirname(file), ['rev-parse', '--show-toplevel']);
  if (top.code !== 0) return failure(top);
  const root = top.stdout.trim();
  const show = async (rev: Revision | null): Promise<string> => {
    if (!rev) return '';
    const r = await run(root, ['show', `${rev.sha}:${rev.path}`]);
    return r.code === 0 ? r.stdout : '';
  };
  const [b, a] = await Promise.all([show(before), show(after)]);
  return { ok: true, before: b, after: a };
}
