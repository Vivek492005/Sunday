import path from 'node:path';
import { lstatSync, realpathSync } from 'node:fs';

export class PathEscapeError extends Error {
  constructor(p: string) {
    super(`path escapes workspace root: ${p}`);
    this.name = 'PathEscapeError';
  }
}

/**
 * Resolve p against root; throw PathEscapeError if it escapes root.
 * All file tools go through this — the model can never reach outside the
 * workspace, even with `..` or absolute paths.
 *
 * Symlinks are canonicalised with `realpath` (per §15.2 "Path rules"): a
 * symlink *inside* the workspace that points *outside* it (e.g. a malicious
 * repo shipping `link -> /etc`) is treated as an escape. Paths that do not
 * exist yet (new files) resolve against their nearest existing ancestor so
 * `write_file` keeps working.
 */
export function resolveWithinRoot(root: string, p: string): string {
  const absRoot = realpathSync(root);
  const abs = path.resolve(absRoot, p);
  const canonical = canonicalizeNearest(abs);
  if (canonical === absRoot) return canonical;
  const rel = path.relative(absRoot, canonical);
  // On Windows, cross-drive relatives come back absolute.
  if (path.isAbsolute(rel) || rel === '..' || rel.startsWith(`..${path.sep}`)) {
    throw new PathEscapeError(p);
  }
  return canonical;
}

/**
 * Canonicalise `abs`, resolving symlinks. When `abs` (or an ancestor) does
 * not exist yet, resolve the nearest existing ancestor and re-append the
 * remaining segments lexically. Throws the fs error when nothing exists.
 */
function canonicalizeNearest(abs: string): string {
  let cur = abs;
  const missing: string[] = [];
  for (;;) {
    try {
      const real = realpathSync(cur);
      return missing.length === 0 ? real : path.join(real, ...missing.reverse());
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
      // A dangling symlink also reports ENOENT. Walking past it would let a
      // write create the link's target wherever it points, so refuse.
      if (lstatOrUndefined(cur)?.isSymbolicLink()) throw new PathEscapeError(abs);
      const parent = path.dirname(cur);
      if (parent === cur) throw e; // filesystem root itself missing — rethrow
      missing.push(path.basename(cur));
      cur = parent;
    }
  }
}

function lstatOrUndefined(p: string): import('node:fs').Stats | undefined {
  try {
    return lstatSync(p);
  } catch {
    return undefined;
  }
}

export class ProtectedPathError extends Error {
  constructor(p: string) {
    super(
      `refusing to write protected path: ${p} — files that make git, the editor or Sunday run commands ` +
        '(.git/, editor task/launch/settings files, MCP and hook configs, dev containers, git hooks) ' +
        'can only be changed by the user. Ask the user to make this change.',
    );
    this.name = 'ProtectedPathError';
  }
}

/**
 * Workspace-relative paths the agent may never write. Each of these can make
 * a *later, seemingly read-only* action execute code: `.git/config`
 * (core.fsmonitor runs on `git status`), `.git/hooks/*`, VS Code tasks with
 * `runOn: folderOpen`, MCP/hook configs that spawn processes, dev containers.
 * Matching is case-insensitive (Windows/macOS file systems are).
 */
const PROTECTED_PATTERNS: RegExp[] = [
  /(^|\/)\.git(\/|$)/i, // any .git dir or submodule .git file, at any depth
  /^\.vscode\/(tasks|launch|settings)\.json$/i,
  /^\.sunday\/(mcp|hooks)\.json$/i,
  /^\.devcontainer(\/|$)/i,
  /^\.husky(\/|$)/i,
  /^\.githooks(\/|$)/i,
];

/** True when a workspace-relative path (any separator) is write-protected. */
export function isProtectedPath(relPath: string): boolean {
  const norm = relPath.replace(/\\/g, '/').replace(/^\.\//, '');
  return PROTECTED_PATTERNS.some((re) => re.test(norm));
}

/**
 * resolveWithinRoot() for *writes*: additionally refuses protected paths.
 * The check runs on the canonical path relative to the real root, so
 * `a/../.git/config` or a differently-cased `.GIT` cannot slip through.
 */
export function resolveWritableWithinRoot(root: string, p: string): string {
  const canonical = resolveWithinRoot(root, p);
  const rel = path.relative(realpathSync(root), canonical);
  if (isProtectedPath(rel)) throw new ProtectedPathError(p);
  return canonical;
}
