/**
 * The folders of the window (the primary one first, then a workspace's
 * others) and what the views need to show several at once: which folder a
 * path is in, its path for display, and one list from per-folder results.
 * Pure and tested; Search, Quick Open and the Explorer share it.
 */
import type { PickItem } from './quickOpen';
import { filesToPicks } from './quickOpen';

/** Every folder of the window, the primary one first. */
export function workspaceFolders(root: string | null, extra: readonly string[]): string[] {
  return root ? [root, ...extra] : [];
}

const norm = (s: string): string => s.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();

/** The folder that holds a path (the longest one that contains it), or null. */
export function rootOf(roots: readonly string[], p: string): string | null {
  const target = norm(p);
  let best: string | null = null;
  for (const r of roots) {
    const nr = norm(r);
    if ((target === nr || target.startsWith(`${nr}/`)) && (!best || nr.length > norm(best).length)) best = r;
  }
  return best;
}

/** A folder's name: the workspace file's name for it, else its last segment. */
export function folderLabel(root: string, names: Readonly<Record<string, string>> = {}): string {
  return names[root] ?? root.replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? root;
}

/**
 * A path for display, with forward slashes: relative to its folder, and
 * with several folders open, that folder's name first (as VS Code does).
 */
export function displayPath(roots: readonly string[], names: Readonly<Record<string, string>>, p: string): string {
  const root = rootOf(roots, p);
  const slashed = p.replace(/\\/g, '/');
  if (!root) return slashed;
  const base = root.replace(/\\/g, '/').replace(/\/+$/, '');
  const rel = slashed.length > base.length ? slashed.slice(base.length + 1) : '';
  return roots.length > 1 ? (rel ? `${folderLabel(root, names)}/${rel}` : folderLabel(root, names)) : rel;
}

/**
 * The folders to search or list: a folder inside another one is left out,
 * since searching the outer one already covers it (and replacing twice
 * would change a file twice).
 */
export function outermostFolders(roots: readonly string[]): string[] {
  return roots.filter((r, i) => !roots.some((o, j) => j !== i && norm(o) !== norm(r) && norm(r).startsWith(`${norm(o)}/`)));
}

/** What Replace reports for one folder (the shape of the main process's result). */
export interface FolderReplaceResult {
  files: { path: string; count: number }[];
  total: number;
  failed: { path: string; error: string }[];
  open: string[];
}

/** One Replace report from the reports of several folders. */
export function mergeReplaceResults(list: readonly FolderReplaceResult[]): FolderReplaceResult {
  return {
    files: list.flatMap((r) => r.files),
    total: list.reduce((n, r) => n + r.total, 0),
    failed: list.flatMap((r) => r.failed),
    open: list.flatMap((r) => r.open),
  };
}

/** One list from per-folder lists, in folder order, at most `max` items. */
export function mergeLists<T>(lists: readonly (readonly T[])[], max: number): T[] {
  const out: T[] = [];
  for (const list of lists) {
    for (const item of list) {
      if (out.length >= max) return out;
      out.push(item);
    }
  }
  return out;
}

/** Ctrl+P items for every folder; with several, each item's folder name leads its path. */
export function workspaceFilePicks(
  folders: readonly { root: string; files: readonly string[] }[],
  names: Readonly<Record<string, string>> = {},
): PickItem[] {
  if (folders.length === 1) return filesToPicks(folders[0]!.root, folders[0]!.files);
  return folders.flatMap(({ root, files }) => {
    const label = folderLabel(root, names);
    return filesToPicks(root, files).map((p) => ({ ...p, detail: p.detail ? `${label}/${p.detail}` : label }));
  });
}
