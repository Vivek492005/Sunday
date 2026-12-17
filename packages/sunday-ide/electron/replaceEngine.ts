/**
 * Replace across the folder, on disk, for files that are not open in the
 * editor (open files are changed in their editor, where Ctrl+Z works).
 *
 * The files come from ripgrep with the same options as the search, so
 * Replace All changes exactly what Search found, not only the capped list
 * of results shown. No Electron imports: tested with real files.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { globList, replaceInText, type SearchOptions } from '../src/services/searchQuery.js';
import { SEARCH_EXCLUDES } from './searchEngine.js';

export interface ReplaceScope {
  /** Only these files (Replace in this file). */
  only?: string[];
  /** Never these (files open in the editor, changed there instead). */
  skip?: string[];
}

export interface ReplaceResult {
  files: { path: string; count: number }[];
  total: number;
  /** Files that matched but could not be written. */
  failed: { path: string; error: string }[];
  /** Matching files in `scope.skip` (open in the editor): the editor replaces in these. */
  open: string[];
}

/** Searched files are at most this big (ripgrep --max-filesize 1M), so replaced ones are too. */
const MAX_FILE_BYTES = 1024 * 1024;

/** Inside the folder (not the folder itself, not above it). */
export function isInside(root: string, file: string): boolean {
  const rel = path.relative(path.resolve(root), path.resolve(file));
  return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel);
}

function key(p: string): string {
  const n = path.resolve(p);
  // Windows and macOS disks ignore case by default (VS Code treats both so);
  // Linux paths that differ only in case are different files.
  return process.platform === 'linux' ? n : n.toLowerCase();
}

/** Files to visit without ripgrep: every file under the folder, minus the usual heavy folders. */
async function walk(root: string): Promise<string[]> {
  const out: string[] = [];
  const visit = async (dir: string): Promise<void> => {
    let entries: import('node:fs').Dirent[];
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      if (SEARCH_EXCLUDES.includes(ent.name)) continue;
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) await visit(full);
      else if (ent.isFile()) out.push(full);
    }
  };
  await visit(root);
  return out;
}

/**
 * Replaces every match in the folder's files. `listMatching` is ripgrep
 * (null when it cannot run: then every file is read, which cannot honour
 * files to include / exclude, so that combination is refused).
 */
export async function replaceInFolder(
  root: string,
  query: string,
  o: SearchOptions,
  replacement: string,
  scope: ReplaceScope,
  listMatching: () => Promise<string[] | null>,
): Promise<ReplaceResult> {
  const result: ReplaceResult = { files: [], total: 0, failed: [], open: [] };
  if (!query || !root) return result;
  let candidates: string[];
  if (scope.only) candidates = scope.only;
  else {
    const listed = await listMatching();
    if (listed) candidates = listed;
    else {
      if (globList(o.include).length || globList(o.exclude).length) {
        throw new Error('Files to include and exclude need ripgrep, which is not available.');
      }
      candidates = await walk(root);
    }
  }
  const skip = new Set((scope.skip ?? []).map(key));
  for (const file of candidates) {
    if (!isInside(root, file)) continue;
    if (skip.has(key(file))) {
      result.open.push(file);
      continue;
    }
    let buf: Buffer;
    try {
      const st = await fs.stat(file);
      if (!st.isFile() || st.size > MAX_FILE_BYTES) continue;
      buf = await fs.readFile(file);
    } catch {
      continue;
    }
    if (buf.subarray(0, 8192).includes(0)) continue; // binary
    const before = buf.toString('utf8');
    const { text, count } = replaceInText(before, query, o, replacement);
    if (!count) continue;
    // Text in another encoding would be rewritten with U+FFFD in place of
    // its bytes: leave it alone and say so.
    if (!Buffer.from(before, 'utf8').equals(buf)) {
      result.failed.push({ path: file, error: 'not UTF-8 text, left unchanged' });
      continue;
    }
    try {
      await fs.writeFile(file, text, 'utf8');
      result.files.push({ path: file, count });
      result.total += count;
    } catch (err) {
      result.failed.push({ path: file, error: err instanceof Error ? err.message : String(err) });
    }
  }
  return result;
}
