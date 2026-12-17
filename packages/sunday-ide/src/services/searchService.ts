/**
 * Typed access to the search bridge (`window.sunday.search`).
 * - text: ripgrep-powered literal search (fast, exact).
 * - hybrid: F5 hybrid retrieval (TF-IDF + symbol graph + embeddings via RRF),
 *   with explainable `why` per hit. Falls back to text when no index exists.
 */
import type { SundayAPI, SearchResult, HybridSearchResult } from '../../electron/preload';
import type { ReplaceResult, ReplaceScope } from '../../electron/replaceEngine';
import type { SearchOptions } from './searchQuery';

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

/** "Error invoking remote method 'x': Error: reason" -> "reason". */
export function cleanIpcError(err: unknown): Error {
  const msg = err instanceof Error ? err.message : String(err);
  return new Error(msg.replace(/^Error invoking remote method '[^']*': (?:\w*Error: )?/, ''));
}

export const searchService = {
  text(query: string, dirPath: string, options?: SearchOptions): Promise<SearchResult[]> {
    return bridge()
      .search.text(query, dirPath, options)
      .catch((err: unknown) => {
        throw cleanIpcError(err);
      });
  },
  /** Replace on disk; open files are left to the editor (see openModels). */
  replace(dirPath: string, query: string, options: SearchOptions, replacement: string, scope: ReplaceScope): Promise<ReplaceResult> {
    return bridge()
      .search.replace(dirPath, query, options, replacement, scope)
      .catch((err: unknown) => {
        throw cleanIpcError(err);
      });
  },
  /** F5: hybrid retrieval. Rejects when no workspace index — caller falls back to text(). */
  hybrid(query: string, dirPath: string): Promise<HybridSearchResult[]> {
    return bridge().search.hybrid(query, dirPath);
  },
  /** Which engine answered the last text() call. */
  engine(): Promise<{ last: 'bundled' | 'path' | 'node' | null; bundled: boolean }> {
    return bridge().search.engine();
  },
};

/*
 * Replace in Files (Ctrl+Shift+H): the Search view opens with Replace
 * showing. The request waits here when the view is not mounted yet.
 */
let replaceRequested = false;
const replaceListeners = new Set<() => void>();
export function requestSearchReplace(): void {
  replaceRequested = true;
  for (const l of replaceListeners) l();
}
export function takeSearchReplaceRequest(): boolean {
  const r = replaceRequested;
  replaceRequested = false;
  return r;
}
export function onSearchReplaceRequest(cb: () => void): () => void {
  replaceListeners.add(cb);
  return () => replaceListeners.delete(cb);
}

/** Footer label for the engine that produced the results. */
export function engineLabel(engine: 'index' | 'bundled' | 'path' | 'node' | null): string {
  switch (engine) {
    case 'index':
      return 'workspace index';
    case 'bundled':
      return 'ripgrep (built in)';
    case 'path':
      return 'ripgrep (from PATH)';
    case 'node':
      return 'basic search (ripgrep unavailable)';
    default:
      return '';
  }
}

export type { SearchResult, HybridSearchResult, ReplaceResult };
