/**
 * The editor's open files, for Replace All in the Search view. A file open
 * in a tab is changed in its editor (so Ctrl+Z undoes it), never behind its
 * back on disk. EditorArea registers the host; the Search view uses it.
 */
import type { SearchOptions } from './searchQuery';

export interface OpenModelsHost {
  /** Files open in tabs. */
  openPaths(): string[];
  /** Replaces in an open file's editor (one undo step). Returns the count. */
  replaceIn(path: string, query: string, options: SearchOptions, replacement: string): number;
  /** True when the file has edits that are not saved. */
  isDirty(path: string): boolean;
  /** Saves open files (used for the ones that had no unsaved edits before). */
  save(paths: string[]): Promise<void>;
  /** These files changed on disk: drop cached copies the editor loaded for the language server. */
  forget(paths: string[]): void;
}

let host: OpenModelsHost | null = null;

export function setOpenModelsHost(h: OpenModelsHost | null): void {
  host = h;
}

export function openModelsHost(): OpenModelsHost | null {
  return host;
}
