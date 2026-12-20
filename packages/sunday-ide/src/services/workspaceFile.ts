/**
 * Multi-root workspaces: VS Code's .code-workspace file, read and written.
 *
 *   { "folders": [{ "path": "app" }, { "path": "../shared", "name": "Shared" }], "settings": {} }
 *
 * Folder paths may be relative to the workspace file's folder (VS Code writes
 * them so when it can) or absolute. Pure and renderer-safe: paths are handled
 * as text, Windows (C:\\x, \\\\server\\share) and POSIX alike.
 */
import { stripJsonc } from './launchConfig.js';

const isWin = (p: string): boolean => /^[A-Za-z]:[\\/]/.test(p) || p.startsWith('\\\\');
const sepOf = (p: string): string => (isWin(p) ? '\\' : '/');

/** Whether a path is absolute (Windows drive or UNC, or POSIX). */
export function isAbsolutePath(p: string): boolean {
  return isWin(p) || p.startsWith('/');
}

/** Normalises . and .. and repeated separators, keeping the path's own separator. */
export function normalizePath(p: string): string {
  const sep = sepOf(p);
  const unc = p.startsWith('\\\\');
  const drive = /^[A-Za-z]:/.exec(p)?.[0] ?? '';
  const rest = p.slice(unc ? 2 : drive.length);
  const parts: string[] = [];
  for (const part of rest.split(/[\\/]+/)) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (parts.length) parts.pop();
      continue;
    }
    parts.push(part);
  }
  const head = unc ? '\\\\' : drive ? `${drive}${sep}` : p.startsWith('/') ? '/' : '';
  return head + parts.join(sep);
}

/** The folder a file is in. */
export function dirOf(file: string): string {
  const n = normalizePath(file);
  const i = Math.max(n.lastIndexOf('/'), n.lastIndexOf('\\'));
  if (i < 0) return '.';
  const d = n.slice(0, i);
  return /^[A-Za-z]:$/.test(d) ? `${d}\\` : d || '/';
}

/** `rel` resolved against folder `base` (an absolute `rel` is kept). */
export function resolveFrom(base: string, rel: string): string {
  if (isAbsolutePath(rel)) return normalizePath(rel);
  return normalizePath(`${base}${sepOf(base)}${rel}`);
}

/** `target` relative to `base` with forward slashes, or null on another drive. */
export function relativeTo(base: string, target: string): string | null {
  const a = normalizePath(base).split(/[\\/]/).filter(Boolean);
  const b = normalizePath(target).split(/[\\/]/).filter(Boolean);
  const win = isWin(base) || isWin(target);
  const eq = (x: string, y: string): boolean => (win ? x.toLowerCase() === y.toLowerCase() : x === y);
  if (win && (!a[0] || !b[0] || !eq(a[0], b[0]))) return null;
  let i = 0;
  while (i < a.length && i < b.length && eq(a[i]!, b[i]!)) i++;
  const up = a.slice(i).map(() => '..');
  return [...up, ...b.slice(i)].join('/') || '.';
}

export interface Workspace {
  /** Absolute folder paths, in order; the first is the primary folder. */
  folders: string[];
  /** Optional display names, by folder path. */
  names: Record<string, string>;
}

/** Reads a .code-workspace file (JSON with comments); folders resolved from the file's folder. */
export function parseWorkspaceFile(text: string, workspaceFile: string): Workspace | { error: string } {
  let doc: unknown;
  try {
    doc = JSON.parse(stripJsonc(text));
  } catch {
    return { error: 'This workspace file is not valid JSON.' };
  }
  const list = (doc as { folders?: unknown })?.folders;
  if (!Array.isArray(list)) return { error: 'This workspace file lists no folders.' };
  const base = dirOf(workspaceFile);
  const folders: string[] = [];
  const names: Record<string, string> = {};
  for (const f of list) {
    const p = (f as { path?: unknown })?.path;
    if (typeof p !== 'string' || !p.trim()) continue;
    const abs = resolveFrom(base, p.trim());
    if (folders.some((x) => x.toLowerCase() === abs.toLowerCase())) continue;
    folders.push(abs);
    const name = (f as { name?: unknown }).name;
    if (typeof name === 'string' && name.trim()) names[abs] = name.trim();
  }
  if (!folders.length) return { error: 'This workspace file lists no folders.' };
  return { folders, names };
}

/** A .code-workspace file for these folders, paths relative to the file where possible. */
export function serializeWorkspace(
  folders: string[],
  workspaceFile: string,
  names: Record<string, string> = {},
  previous?: string,
): string {
  const base = dirOf(workspaceFile);
  const entries = folders.map((f) => {
    const rel = relativeTo(base, f);
    return { path: rel ?? f, ...(names[f] ? { name: names[f] } : {}) };
  });
  // Only the folders change: a team's settings, launch, tasks or extensions
  // in the file are kept (its comments are not).
  let rest: Record<string, unknown> = { settings: {} };
  if (previous !== undefined) {
    try {
      const doc: unknown = JSON.parse(stripJsonc(previous));
      if (doc && typeof doc === 'object' && !Array.isArray(doc)) {
        rest = Object.fromEntries(Object.entries(doc).filter(([k]) => k !== 'folders'));
      }
    } catch {
      /* not JSON: written fresh */
    }
  }
  return `${JSON.stringify({ folders: entries, ...rest }, null, '\t')}\n`;
}

/** The title: the workspace file's name with "(Workspace)", else the primary folder's name. */
export function workspaceTitle(workspaceFile: string | null, folders: string[]): string {
  if (workspaceFile) {
    const name = normalizePath(workspaceFile).split(/[\\/]/).pop() ?? workspaceFile;
    return `${name.replace(/\.code-workspace$/i, '')} (Workspace)`;
  }
  // Several folders not yet saved to a file, as VS Code titles them.
  if (folders.length > 1) return 'Untitled (Workspace)';
  const first = folders[0];
  return first ? normalizePath(first).split(/[\\/]/).filter(Boolean).pop() ?? first : '';
}
