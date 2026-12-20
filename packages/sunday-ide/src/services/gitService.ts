/**
 * Typed access to the Sunday git bridge (`window.sunday.git`).
 * Raw git CLI in the main process — no new dependencies.
 */
import type {
  SundayAPI,
  BlameLine,
  FileCommit,
  GitFileChange,
  GitHistoryFailure,
  GitStatusResult,
  Revision,
} from '../../electron/preload';

declare global {
  interface Window {
    sunday?: SundayAPI;
  }
}

function bridge(): SundayAPI {
  const api = window.sunday;
  if (!api) {
    throw new Error(
      'Sunday bridge unavailable — the Sunday IDE renderer must run inside the Electron shell (`pnpm dev`).',
    );
  }
  return api;
}

/** Dispatched after Sunday makes a commit: blame and history may have changed. */
export const GIT_HISTORY_CHANGED_EVENT = 'sunday:git-history-changed';

export const gitService = {
  branch(dirPath: string): Promise<string | null> {
    return bridge().git.branch(dirPath);
  },
  status(dirPath: string): Promise<GitStatusResult> {
    return bridge().git.status(dirPath);
  },
  stage(dirPath: string, paths: string[]): Promise<{ ok: boolean; error?: string }> {
    return bridge().git.stage(dirPath, paths);
  },
  unstage(dirPath: string, paths: string[]): Promise<{ ok: boolean; error?: string }> {
    return bridge().git.unstage(dirPath, paths);
  },
  async commit(dirPath: string, message: string): Promise<{ ok: boolean; error?: string }> {
    const r = await bridge().git.commit(dirPath, message);
    if (r.ok) window.dispatchEvent(new Event(GIT_HISTORY_CHANGED_EVENT));
    return r;
  },
  diff(dirPath: string, filePath: string, staged: boolean): Promise<string> {
    return bridge().git.diff(dirPath, filePath, staged);
  },
  blame(filePath: string, contents: string): Promise<{ ok: true; lines: BlameLine[] } | GitHistoryFailure> {
    return bridge().git.blame(filePath, contents);
  },
  fileLog(filePath: string): Promise<{ ok: true; commits: FileCommit[] } | GitHistoryFailure> {
    return bridge().git.fileLog(filePath);
  },
  fileVersions(filePath: string, before: Revision | null, after: Revision | null): Promise<{ ok: true; before: string; after: string } | GitHistoryFailure> {
    return bridge().git.fileVersions(filePath, before, after);
  },
};

export type { BlameLine, FileCommit, GitFileChange, GitHistoryFailure, GitStatusResult, Revision };
