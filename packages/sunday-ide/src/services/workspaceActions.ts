/**
 * Multi-root workspace actions: open a .code-workspace file, add or remove
 * a folder, save the folders as a workspace file, and reopen the last
 * workspace at start. Everything the actions touch is passed in (the store's
 * dispatch, the bridge, storage), so they are unit-tested with fakes.
 */
import { parseWorkspaceFile } from './workspaceFile';

export const LAST_WORKSPACE_KEY = 'sunday.lastWorkspace';

type Names = Record<string, string>;

export type WorkspaceAction =
  | { type: 'SET_WORKSPACE'; file: string | null; folders: string[]; names?: Names }
  | { type: 'ADD_FOLDER'; folder: string }
  | { type: 'REMOVE_FOLDER'; folder: string }
  | { type: 'SET_WORKSPACE_FILE'; file: string | null }
  | { type: 'ADD_RECENT'; folder: string }
  | { type: 'SET_BRANCH'; branch: string | null };

export interface WorkspaceDeps {
  dispatch(action: WorkspaceAction): void;
  /** The store as it is now. */
  state(): { root: string | null; workspace: { file: string | null; extraFolders: string[]; names: Names } };
  pickFolder(): Promise<string | null>;
  /** Opens one folder on its own (ends any workspace). */
  enterFolder(folder: string): Promise<void>;
  gitBranch(folder: string): Promise<string | null>;
  api: {
    workspace: {
      pick(): Promise<{ file: string; text: string } | null>;
      read(file: string): Promise<{ file: string; text: string } | null>;
      saveAs(folders: string[], names: Names, suggested?: string): Promise<string | null>;
      write(file: string, folders: string[], names: Names): Promise<boolean>;
    };
    watch: {
      start(dir: string): Promise<unknown>;
      stop(): Promise<void>;
      add(dir: string): Promise<unknown>;
      remove(dir: string): Promise<void>;
    };
  };
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
  showError(message: string): void;
  /** Whether a folder still exists. */
  exists(folder: string): Promise<boolean>;
}

const same = (a: string, b: string): boolean => a.replace(/\\/g, '/').replace(/\/$/, '').toLowerCase() === b.replace(/\\/g, '/').replace(/\/$/, '').toLowerCase();
const quiet = (p: Promise<unknown>): void => void p.catch(() => undefined);

export function createWorkspaceActions(d: WorkspaceDeps) {
  const folders = (): string[] => {
    const s = d.state();
    return s.root ? [s.root, ...s.workspace.extraFolders] : [];
  };
  /**
   * Whether `list` is still what is open. An action that awaits (the watcher,
   * git) checks this before going on, so a folder the user opened meanwhile
   * keeps its own branch, watcher and remembered state.
   */
  const isCurrent = (list: string[]): boolean => {
    const now = folders();
    return now.length === list.length && now.every((f, i) => same(f, list[i]!));
  };
  const remember = (file: string | null, list: string[]): void => {
    if (file || list.length > 1) d.storage.setItem(LAST_WORKSPACE_KEY, JSON.stringify({ file, folders: list }));
    else d.storage.removeItem(LAST_WORKSPACE_KEY);
  };
  /** An open workspace file follows its folders, as in VS Code. */
  const syncFile = async (list: string[]): Promise<void> => {
    const { file, names } = d.state().workspace;
    if (file && list.length) await d.api.workspace.write(file, list, names).catch(() => false);
  };
  const watchAll = async (list: string[]): Promise<void> => {
    await d.api.watch.start(list[0]!).catch(() => undefined);
    if (!isCurrent(list)) return;
    for (const f of list.slice(1)) quiet(d.api.watch.add(f));
  };
  const showBranch = async (list: string[]): Promise<void> => {
    const branch = await d.gitBranch(list[0]!).catch(() => null);
    if (isCurrent(list)) d.dispatch({ type: 'SET_BRANCH', branch });
  };

  async function enterWorkspace(file: string | null, list: string[], names: Names = {}): Promise<void> {
    d.dispatch({ type: 'SET_WORKSPACE', file, folders: list, names });
    d.dispatch({ type: 'ADD_RECENT', folder: list[0]! });
    // Remembered with the change itself, not after the awaits below: a
    // folder opened while these run must not be overwritten by this workspace.
    remember(file, list);
    await watchAll(list);
    await showBranch(list);
  }

  return {
    /** File > Open Workspace from File… */
    async openWorkspace(): Promise<void> {
      const picked = await d.api.workspace.pick();
      if (!picked) return;
      const ws = parseWorkspaceFile(picked.text, picked.file);
      if ('error' in ws) return d.showError(ws.error);
      await enterWorkspace(picked.file, ws.folders, ws.names);
    },

    /** File > Add Folder to Workspace… */
    async addFolder(): Promise<void> {
      const folder = await d.pickFolder();
      if (!folder) return;
      if (!d.state().root) return d.enterFolder(folder);
      const before = folders();
      if (before.some((f) => same(f, folder))) return;
      d.dispatch({ type: 'ADD_FOLDER', folder });
      quiet(d.api.watch.add(folder));
      const list = [...before, folder];
      remember(d.state().workspace.file, list);
      await syncFile(list);
    },

    /** Explorer: Remove Folder from Workspace (the next folder becomes the primary one). */
    async removeFolder(folder: string): Promise<void> {
      const before = folders();
      if (!before.some((f) => same(f, folder))) return;
      const list = before.filter((f) => !same(f, folder));
      d.dispatch({ type: 'REMOVE_FOLDER', folder });
      remember(d.state().workspace.file, list);
      if (same(before[0]!, folder)) {
        if (list.length) {
          await watchAll(list);
          await showBranch(list);
        } else await d.api.watch.stop().catch(() => undefined);
      } else quiet(d.api.watch.remove(folder));
      await syncFile(list);
    },

    /** File > Save Workspace As… */
    async saveWorkspaceAs(): Promise<void> {
      const list = folders();
      if (!list.length) return;
      const { file, names } = d.state().workspace;
      const first = list[0]!;
      // An open workspace file is offered again (main carries its settings along).
      const suggested = file ?? `${first.replace(/[\\/]+$/, '')}.code-workspace`;
      const saved = await d.api.workspace.saveAs(list, names, suggested);
      if (!saved) return;
      d.dispatch({ type: 'SET_WORKSPACE_FILE', file: saved });
      remember(saved, list);
    },

    /** Opening one folder on its own forgets the workspace. */
    forget(): void {
      d.storage.removeItem(LAST_WORKSPACE_KEY);
    },

    /**
     * At start: reopen the last workspace (its file read again, so changes
     * made outside Sunday count), else false so the caller can reopen the
     * last single folder. Folders that are gone are left out.
     */
    async restore(): Promise<boolean> {
      type Saved = { file?: unknown; folders?: unknown } | null;
      let saved: Saved = null;
      try {
        saved = JSON.parse(d.storage.getItem(LAST_WORKSPACE_KEY) ?? 'null') as Saved;
      } catch {
        saved = null;
      }
      if (!saved) return false;
      let file = typeof saved.file === 'string' ? saved.file : null;
      let list = Array.isArray(saved.folders) ? saved.folders.filter((f): f is string => typeof f === 'string') : [];
      let names: Names = {};
      if (file) {
        const read = await d.api.workspace.read(file).catch(() => null);
        const ws = read ? parseWorkspaceFile(read.text, file) : null;
        if (ws && !('error' in ws)) {
          list = ws.folders;
          names = ws.names;
        } else file = null;
      }
      const present: string[] = [];
      for (const f of list) if (await d.exists(f).catch(() => false)) present.push(f);
      if (!present.length || (!file && present.length < 2)) return false;
      await enterWorkspace(file, present, names);
      return true;
    },
  };
}
