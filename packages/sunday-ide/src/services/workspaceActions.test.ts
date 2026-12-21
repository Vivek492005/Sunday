import { describe, expect, it, vi } from 'vitest';
import { createWorkspaceActions, LAST_WORKSPACE_KEY, type WorkspaceAction, type WorkspaceDeps } from './workspaceActions';

/** A tiny store that applies the actions the way ideStore does. */
function setup(over: Partial<WorkspaceDeps> = {}) {
  const st = { root: null as string | null, workspace: { file: null as string | null, extraFolders: [] as string[], names: {} as Record<string, string> } };
  const log: WorkspaceAction[] = [];
  const storage = new Map<string, string>();
  const calls: string[] = [];
  const deps: WorkspaceDeps = {
    dispatch: (a) => {
      log.push(a);
      if (a.type === 'SET_WORKSPACE') {
        st.root = a.folders[0] ?? null;
        st.workspace = { file: a.file, extraFolders: a.folders.slice(1), names: a.names ?? {} };
      } else if (a.type === 'ADD_FOLDER') st.workspace.extraFolders.push(a.folder);
      else if (a.type === 'REMOVE_FOLDER') {
        if (st.root === a.folder) {
          st.root = st.workspace.extraFolders[0] ?? null;
          st.workspace.extraFolders = st.workspace.extraFolders.slice(1);
        } else st.workspace.extraFolders = st.workspace.extraFolders.filter((f) => f !== a.folder);
      } else if (a.type === 'SET_WORKSPACE_FILE') st.workspace.file = a.file;
    },
    state: () => st,
    pickFolder: vi.fn(async () => null),
    enterFolder: vi.fn(async (f: string) => {
      st.root = f;
    }),
    gitBranch: async () => 'main',
    api: {
      workspace: {
        pick: vi.fn(async () => null),
        read: vi.fn(async () => null),
        saveAs: vi.fn(async () => null),
        write: vi.fn(async (file: string, folders: string[]) => {
          calls.push(`write ${file} ${folders.join(',')}`);
          return true;
        }),
      },
      watch: {
        start: vi.fn(async (d: string) => calls.push(`start ${d}`)),
        stop: vi.fn(async () => {
          calls.push('stop');
        }),
        add: vi.fn(async (d: string) => calls.push(`add ${d}`)),
        remove: vi.fn(async (d: string) => {
          calls.push(`remove ${d}`);
        }),
      },
    },
    storage: { getItem: (k) => storage.get(k) ?? null, setItem: (k, v) => void storage.set(k, v), removeItem: (k) => void storage.delete(k) },
    showError: vi.fn(),
    exists: async () => true,
    ...over,
  };
  return { st, log, storage, calls, deps, actions: createWorkspaceActions(deps) };
}

describe('workspace actions', () => {
  it('opens a .code-workspace file: every folder, watched, remembered', async () => {
    const t = setup();
    t.deps.api.workspace.pick = async () => ({ file: '/w/team.code-workspace', text: '{ "folders": [{ "path": "app" }, { "path": "../lib", "name": "Lib" }] }' });
    await t.actions.openWorkspace();
    expect([t.st.root, ...t.st.workspace.extraFolders]).toEqual(['/w/app', '/lib']);
    expect(t.st.workspace.names).toEqual({ '/lib': 'Lib' });
    expect(t.calls).toEqual(['start /w/app', 'add /lib']);
    expect(JSON.parse(t.storage.get(LAST_WORKSPACE_KEY)!)).toEqual({ file: '/w/team.code-workspace', folders: ['/w/app', '/lib'] });
  });

  it('a folder opened while a workspace is still opening wins: its remembered state, branch and watcher stay', async () => {
    const t = setup();
    let release!: () => void;
    t.deps.api.watch.start = vi.fn(
      (d: string) =>
        new Promise<void>((r) => {
          t.calls.push(`start ${d}`);
          release = r;
        }),
    );
    t.deps.api.workspace.pick = async () => ({ file: '/w/team.code-workspace', text: '{ "folders": [{ "path": "app" }, { "path": "../lib" }] }' });
    const opening = t.actions.openWorkspace();
    await new Promise((r) => setTimeout(r, 0));
    // Remembered with the change, before the watcher has started.
    expect(JSON.parse(t.storage.get(LAST_WORKSPACE_KEY)!).file).toBe('/w/team.code-workspace');
    // Meanwhile the user opens one folder (as App's enterFolder does).
    t.st.root = '/other';
    t.st.workspace = { file: null, extraFolders: [], names: {} };
    t.storage.delete(LAST_WORKSPACE_KEY);
    release();
    await opening;
    expect(t.storage.has(LAST_WORKSPACE_KEY)).toBe(false);
    expect(t.log.some((a) => a.type === 'SET_BRANCH')).toBe(false);
    expect(t.calls).toEqual(['start /w/app']);
  });

  it('says what is wrong with a workspace file it cannot open', async () => {
    const t = setup();
    t.deps.api.workspace.pick = async () => ({ file: '/w/x.code-workspace', text: '{ "folders": [] }' });
    await t.actions.openWorkspace();
    expect(t.deps.showError).toHaveBeenCalledWith('This workspace file lists no folders.');
    expect(t.st.root).toBeNull();
  });

  it('adds a folder: watched, written to the open workspace file, remembered', async () => {
    const t = setup();
    t.deps.dispatch({ type: 'SET_WORKSPACE', file: '/w/team.code-workspace', folders: ['/w/app'] });
    t.deps.pickFolder = async () => '/w/lib';
    await t.actions.addFolder();
    expect(t.st.workspace.extraFolders).toEqual(['/w/lib']);
    expect(t.calls).toEqual(['add /w/lib', 'write /w/team.code-workspace /w/app,/w/lib']);
    // The same folder again does nothing.
    await t.actions.addFolder();
    expect(t.st.workspace.extraFolders).toEqual(['/w/lib']);
  });

  it('adding a folder with nothing open just opens it', async () => {
    const t = setup();
    t.deps.pickFolder = async () => '/w/app';
    await t.actions.addFolder();
    expect(t.deps.enterFolder).toHaveBeenCalledWith('/w/app');
  });

  it('removing the primary folder watches the rest from the new primary one', async () => {
    const t = setup();
    t.deps.dispatch({ type: 'SET_WORKSPACE', file: null, folders: ['/a', '/b', '/c'] });
    await t.actions.removeFolder('/a');
    expect([t.st.root, ...t.st.workspace.extraFolders]).toEqual(['/b', '/c']);
    expect(t.calls).toEqual(['start /b', 'add /c']);
    await t.actions.removeFolder('/c');
    expect(t.calls.at(-1)).toBe('remove /c');
    // One folder left and no file: nothing to remember as a workspace.
    expect(t.storage.has(LAST_WORKSPACE_KEY)).toBe(false);
  });

  it('saves the folders as a workspace file and keeps it for later changes', async () => {
    const t = setup();
    t.deps.dispatch({ type: 'SET_WORKSPACE', file: null, folders: ['/w/app', '/w/lib'] });
    t.deps.api.workspace.saveAs = vi.fn(async () => '/w/team.code-workspace');
    await t.actions.saveWorkspaceAs();
    expect(t.deps.api.workspace.saveAs).toHaveBeenCalledWith(['/w/app', '/w/lib'], {}, '/w/app.code-workspace');
    expect(t.st.workspace.file).toBe('/w/team.code-workspace');
  });

  it('reopens the last workspace at start, reading its file again and leaving out folders that are gone', async () => {
    const t = setup({ exists: async (f: string) => f !== '/w/gone' });
    t.storage.set(LAST_WORKSPACE_KEY, JSON.stringify({ file: '/w/team.code-workspace', folders: ['/old'] }));
    t.deps.api.workspace.read = async () => ({ file: '/w/team.code-workspace', text: '{ "folders": [{ "path": "app" }, { "path": "gone" }, { "path": "lib" }] }' });
    expect(await t.actions.restore()).toBe(true);
    expect([t.st.root, ...t.st.workspace.extraFolders]).toEqual(['/w/app', '/w/lib']);
    const none = setup();
    expect(await none.actions.restore()).toBe(false);
  });
});
