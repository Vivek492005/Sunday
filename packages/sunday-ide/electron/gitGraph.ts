/**
 * Git Graph: the commits of every branch, tag and remote, newest first, with
 * their parents and the refs that point at them; and one commit's details
 * (message, author, changed files). Read with `git log --all` and
 * `git diff-tree`; a commit name goes to git only as full hex.
 */
import type { GitRun } from './gitHistory.js';

const US = '\x1f';
const RS = '\x1e';
/** sha, parents, author, author time, full ref names, subject. */
export const GRAPH_FORMAT = `%H${US}%P${US}%an${US}%at${US}%D${US}%s${RS}`;
export const GRAPH_PAGE = 300;

export type GraphRefKind = 'head' | 'branch' | 'remote' | 'tag';

export interface GraphRef {
  name: string;
  kind: GraphRefKind;
}

export interface GraphCommit {
  sha: string;
  parents: string[];
  author: string;
  /** Seconds since 1970. */
  time: number;
  refs: GraphRef[];
  subject: string;
}

export interface ChangedFile {
  /** A added, M modified, D deleted, R renamed, C copied, T type changed. */
  status: string;
  path: string;
  oldPath?: string;
}

export interface CommitDetails {
  sha: string;
  parents: string[];
  author: string;
  email: string;
  time: number;
  message: string;
  files: ChangedFile[];
}

export type GraphFailure = { ok: false; notRepo: boolean; error: string };

/** A full commit id (SHA-1 or SHA-256), the only kind Sunday passes to git here. */
export function isCommitId(sha: string): boolean {
  return /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(sha);
}

/** `--decorate=full` ref names -> refs: "HEAD -> refs/heads/main" is the branch main with HEAD on it. */
export function parseRefs(decoration: string): GraphRef[] {
  const out: GraphRef[] = [];
  for (const raw of decoration.split(', ').map((s) => s.trim()).filter(Boolean)) {
    if (raw === 'HEAD') {
      out.push({ name: 'HEAD', kind: 'head' });
    } else if (raw.startsWith('HEAD -> ')) {
      const target = raw.slice('HEAD -> '.length);
      out.push({ name: target.replace(/^refs\/heads\//, ''), kind: 'head' });
    } else if (raw.startsWith('tag: ')) {
      out.push({ name: raw.slice('tag: '.length).replace(/^refs\/tags\//, ''), kind: 'tag' });
    } else if (raw.startsWith('refs/heads/')) {
      out.push({ name: raw.slice('refs/heads/'.length), kind: 'branch' });
    } else if (raw.startsWith('refs/remotes/')) {
      const name = raw.slice('refs/remotes/'.length);
      if (!/\/HEAD$/.test(name)) out.push({ name, kind: 'remote' });
    }
    // refs/stash, refs/notes and other refs are not shown.
  }
  return out;
}

export function parseGraphLog(out: string): GraphCommit[] {
  const commits: GraphCommit[] = [];
  for (const rec of out.split(RS)) {
    const f = rec.replace(/^\s+/, '').split(US);
    if (f.length < 6 || !isCommitId(f[0])) continue;
    commits.push({
      sha: f[0],
      parents: f[1].split(' ').filter(isCommitId),
      author: f[2],
      time: Number(f[3]) || 0,
      refs: parseRefs(f[4]),
      subject: f.slice(5).join(US).replace(/\s+$/, ''),
    });
  }
  return commits;
}

/** `git diff-tree --name-status -z` output -> changed files (renames and copies carry their old path). */
export function parseNameStatusZ(out: string): ChangedFile[] {
  const parts = out.split('\0');
  const files: ChangedFile[] = [];
  for (let i = 0; i < parts.length; ) {
    const code = parts[i];
    if (!code) {
      i++;
      continue;
    }
    const status = code[0];
    if (status === 'R' || status === 'C') {
      if (parts[i + 1] !== undefined && parts[i + 2] !== undefined) files.push({ status, oldPath: parts[i + 1], path: parts[i + 2] });
      i += 3;
    } else {
      if (parts[i + 1]) files.push({ status, path: parts[i + 1] });
      i += 2;
    }
  }
  return files;
}

function fail(stderr: string, code: number | null): GraphFailure {
  const text = stderr.trim();
  return { ok: false, notRepo: /not a git repository/i.test(text), error: text.split('\n')[0] || `git exited with code ${code}` };
}

/**
 * One page of the graph: `limit` commits after the first `skip`, whether
 * there are more, and the repository's top folder (changed files' paths are
 * from there).
 */
export async function readGraph(
  folder: string,
  run: GitRun,
  skip = 0,
  limit = GRAPH_PAGE,
): Promise<{ ok: true; top: string; commits: GraphCommit[]; more: boolean } | GraphFailure> {
  const n = Math.max(1, Math.min(2000, Math.floor(limit)));
  const s = Math.max(0, Math.floor(skip));
  const t = await run(folder, ['rev-parse', '--show-toplevel']);
  if (t.code !== 0) return fail(t.stderr, t.code);
  const top = t.stdout.trim();
  const r = await run(top, ['log', '--all', '--date-order', '--decorate=full', `--skip=${s}`, '-n', String(n + 1), `--format=${GRAPH_FORMAT}`]);
  if (r.code !== 0) {
    // A repository with no commits yet has no graph, which is not an error.
    if (/does not have any commits yet|bad default revision/i.test(r.stderr)) return { ok: true, top, commits: [], more: false };
    return fail(r.stderr, r.code);
  }
  const commits = parseGraphLog(r.stdout);
  return { ok: true, top, commits: commits.slice(0, n), more: commits.length > n };
}

/** A commit's message, author and the files it changed (against its first parent). */
export async function commitDetails(root: string, sha: string, run: GitRun): Promise<{ ok: true; details: CommitDetails } | GraphFailure> {
  if (!isCommitId(sha)) return { ok: false, notRepo: false, error: `not a commit id: ${sha}` };
  const meta = await run(root, ['show', '-s', `--format=%P${US}%an${US}%ae${US}%at${US}%B`, sha]);
  if (meta.code !== 0) return fail(meta.stderr, meta.code);
  const f = meta.stdout.split(US);
  const parents = (f[0] ?? '').split(' ').filter(isCommitId);
  const args = parents.length
    ? ['diff-tree', '--no-commit-id', '-r', '-M', '--name-status', '-z', parents[0], sha]
    : ['diff-tree', '--no-commit-id', '-r', '-M', '--root', '--name-status', '-z', sha];
  const diff = await run(root, args);
  if (diff.code !== 0) return fail(diff.stderr, diff.code);
  return {
    ok: true,
    details: {
      sha,
      parents,
      author: f[1] ?? '',
      email: f[2] ?? '',
      time: Number(f[3]) || 0,
      message: f.slice(4).join(US).replace(/\s+$/, ''),
      files: parseNameStatusZ(diff.stdout),
    },
  };
}
