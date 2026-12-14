/**
 * Recursive folder watching through @parcel/watcher, the watcher VS Code
 * uses (native: ReadDirectoryChangesW, FSEvents, inotify). Node's fs.watch
 * is not recursive on Linux, so edits in subfolders went unseen there.
 *
 * Events are batched (300 ms, at most 200 paths) because a busy tree
 * (npm install, git checkout) fires thousands per second. If the native
 * module cannot load, fs.watch is used as before.
 */
import { watch as fsWatch } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

export interface WatchBatch {
  dirPath: string;
  /** Absolute paths that changed. */
  paths: string[];
}

export interface FolderWatcher {
  backend: 'parcel' | 'fs.watch';
  close(): Promise<void>;
}

/** Never reported: dependency trees, git's object store, build output. */
export const WATCH_IGNORE = ['**/node_modules/**', '**/.git/objects/**', '**/dist/**', '**/dist-electron/**'];

const BATCH_MS = 300;
const BATCH_MAX = 200;

/** Collects paths and flushes them once per window. */
export function createBatcher(flush: (paths: string[]) => void, ms = BATCH_MS, max = BATCH_MAX) {
  let pending = new Set<string>();
  let timer: NodeJS.Timeout | null = null;
  const fire = (): void => {
    timer = null;
    if (pending.size === 0) return;
    const paths = [...pending].slice(0, max);
    pending = new Set();
    flush(paths);
  };
  return {
    add(p: string): void {
      pending.add(p);
      if (!timer) timer = setTimeout(fire, ms);
    },
    cancel(): void {
      if (timer) clearTimeout(timer);
      timer = null;
      pending.clear();
    },
  };
}

/** True for paths fs.watch reports that @parcel/watcher would have ignored. */
export function isIgnored(rel: string): boolean {
  const parts = rel.split(/[\\/]/);
  if (parts.includes('node_modules') || parts.includes('dist') || parts.includes('dist-electron')) return true;
  const g = parts.indexOf('.git');
  return g >= 0 && parts[g + 1] === 'objects';
}

type ParcelWatcher = {
  subscribe(
    dir: string,
    fn: (err: Error | null, events: { path: string; type: string }[]) => void,
    opts?: { ignore?: string[] },
  ): Promise<{ unsubscribe(): Promise<void> }>;
};

function loadParcel(appPackageJson?: string): ParcelWatcher | null {
  try {
    const req = createRequire(appPackageJson ?? path.join(process.cwd(), 'package.json'));
    return req('@parcel/watcher') as ParcelWatcher;
  } catch {
    return null;
  }
}

export async function watchFolder(
  dirPath: string,
  onBatch: (batch: WatchBatch) => void,
  onError: (err: unknown) => void,
  opts: { appPackageJson?: string; forceFsWatch?: boolean } = {},
): Promise<FolderWatcher> {
  const batcher = createBatcher((paths) => onBatch({ dirPath, paths }));
  const parcel = opts.forceFsWatch ? null : loadParcel(opts.appPackageJson);
  if (parcel) {
    try {
      const sub = await parcel.subscribe(
        dirPath,
        (err, events) => {
          if (err) return onError(err);
          for (const e of events) batcher.add(path.normalize(e.path));
        },
        { ignore: WATCH_IGNORE },
      );
      return {
        backend: 'parcel',
        async close() {
          batcher.cancel();
          await sub.unsubscribe().catch(() => undefined);
        },
      };
    } catch (err) {
      onError(err);
      // fall through to fs.watch
    }
  }
  const recursive = process.platform === 'darwin' || process.platform === 'win32';
  const w = fsWatch(dirPath, { recursive }, (_event, filename) => {
    if (filename && !isIgnored(filename)) batcher.add(path.join(dirPath, filename));
  });
  w.on('error', onError);
  return {
    backend: 'fs.watch',
    async close() {
      batcher.cancel();
      w.close();
    },
  };
}
