import { execFile } from 'node:child_process';
import { stat } from 'node:fs/promises';
import { basename, dirname } from 'node:path';
import { isCredentialFile } from '@sunday/context';
import { resolveWithinRoot } from './paths.js';
import { err, type Tool } from './types.js';

/** Read-only git inspection tools (§7.5). Writes (commit/push) stay behind the
 *  policy gate in sundayd — the agent asks, the user approves. */

const MAX_DIFF_CHARS = 60_000;

/**
 * Leaves out the sections of a diff for credential files (a tracked .env
 * change would otherwise print the secret). The header line stays so the
 * agent knows the file changed. Audit item 8.
 */
export function omitCredentialDiffs(diff: string): { text: string; omitted: string[] } {
  const omitted: string[] = [];
  const parts = diff.split(/^(?=diff --git )/m);
  const text = parts
    .map((part) => {
      const header = part.slice(0, part.indexOf('\n') === -1 ? undefined : part.indexOf('\n'));
      if (!header.startsWith('diff --git ')) return part;
      const paths = header.slice('diff --git '.length).replace(/"/g, '');
      const b = paths.lastIndexOf(' b/');
      const aPath = paths.slice(2, b === -1 ? undefined : b);
      const bPath = b === -1 ? aPath : paths.slice(b + 3);
      if (!isCredentialFile(aPath) && !isCredentialFile(bPath)) return part;
      omitted.push(bPath);
      return `${header}\n[diff omitted: ${bPath} looks like a credential file]\n`;
    })
    .join('');
  return { text, omitted };
}

/**
 * Security: the agent can be steered by untrusted repo content, and a
 * malicious repo can ship its own `.git/config`. Several git config keys
 * execute arbitrary commands during "read-only" operations — notably
 * `core.fsmonitor` on `git status`, `diff.external` and textconv drivers on
 * `git diff`/`log`. Command-line `-c` overrides beat repo config, so every
 * agent git call neutralises them. Hooks never run for status/diff/log, but
 * `core.hooksPath` is pointed at nothing as defense in depth.
 */
export const GIT_SAFETY_ARGS: readonly string[] = [
  '-c', 'core.fsmonitor=false',
  '-c', 'core.hooksPath=/dev/null',
  '-c', 'diff.external=',
  '-c', 'core.pager=cat',
  '-c', 'protocol.ext.allow=never',
];

function git(cwd: string, args: string[]): Promise<string> {
  // Subcommand-level flags that disable external diff/textconv programs.
  const extra = args[0] === 'diff' || args[0] === 'log' ? ['--no-ext-diff', '--no-textconv'] : [];
  const argv = [...GIT_SAFETY_ARGS, args[0], ...extra, ...args.slice(1)];
  return new Promise((resolve, reject) => {
    execFile('git', argv, {
      cwd,
      timeout: 15_000,
      maxBuffer: 4_000_000,
      windowsHide: true,
      // Never let a repo-configured pager or editor run.
      env: { ...process.env, GIT_PAGER: 'cat', GIT_EDITOR: 'true', GIT_TERMINAL_PROMPT: '0' },
    }, (e, stdout, stderr) => {
      if (e) reject(new Error(`git ${args[0]} failed: ${stderr.trim() || (e as Error).message}`));
      else resolve(stdout);
    });
  });
}

export const gitStatusTool: Tool = {
  definition: {
    name: 'git_status',
    description: 'Show git status (branch + porcelain) for the repo containing path.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Workspace-relative path inside the repo (default ".").' },
      },
    },
  },
  async execute(rawArgs, ctx) {
    const args = rawArgs as { path?: string };
    const cwd = resolveWithinRoot(ctx.cwd, args.path ?? '.');
    try {
      // NOTE: -b always prints a `## branch` header, so "clean" means no
      // non-header lines — not empty output.
      const out = await git(cwd, ['status', '--porcelain=v1', '-b']);
      const lines = out.trim().split('\n').filter(Boolean);
      const branch = lines[0]?.startsWith('## ') ? lines[0].slice(3) : '';
      const changes = lines.filter((l) => !l.startsWith('## '));
      return { output: changes.length ? lines.join('\n') : `(clean on ${branch || 'unknown branch'})` };
    } catch (e) {
      return err((e as Error).message);
    }
  },
};

export const gitDiffTool: Tool = {
  definition: {
    name: 'git_diff',
    description: 'Show the working-tree diff (or staged diff with staged:true), optionally limited to a path.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Workspace-relative path to limit the diff to.' },
        staged: { type: 'boolean', description: 'Diff staged changes instead of the working tree.' },
      },
    },
  },
  async execute(rawArgs, ctx) {
    const args = rawArgs as { path?: string; staged?: boolean };
    if (args.path && isCredentialFile(args.path)) {
      return err(`${args.path} looks like a credential file; git_diff does not show those`);
    }
    const target = resolveWithinRoot(ctx.cwd, args.path ?? '.');
    try {
      // git runs in the folder (a file path used to become git's working
      // folder, so limiting the diff to one file always failed).
      const isFile = (await stat(target).catch(() => null))?.isFile() ?? false;
      const cwd = isFile ? dirname(target) : target;
      const argv = ['diff', '--no-color', ...(args.staged ? ['--staged'] : [])];
      if (args.path) argv.push('--', isFile ? basename(target) : '.');
      let out = omitCredentialDiffs(await git(cwd, argv)).text;
      let note = '';
      if (out.length > MAX_DIFF_CHARS) {
        out = out.slice(0, MAX_DIFF_CHARS);
        note = `\n…[truncated to ${MAX_DIFF_CHARS} chars]`;
      }
      return { output: (out.trim() || '(no diff)') + note };
    } catch (e) {
      return err((e as Error).message);
    }
  },
};

export const gitLogTool: Tool = {
  definition: {
    name: 'git_log',
    description: 'Show recent commit history for the repo containing path.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Workspace-relative path inside the repo (default ".").' },
        limit: { type: 'integer', description: 'Number of commits (default 10).', minimum: 1, maximum: 50 },
      },
    },
  },
  async execute(rawArgs, ctx) {
    const args = rawArgs as { path?: string; limit?: number };
    const cwd = resolveWithinRoot(ctx.cwd, args.path ?? '.');
    try {
      const out = await git(cwd, [
        'log',
        `--format=%h %ad %an %s`,
        '--date=short',
        '-n',
        String(args.limit ?? 10),
      ]);
      return { output: out.trim() || '(no commits)' };
    } catch (e) {
      return err((e as Error).message);
    }
  },
};
