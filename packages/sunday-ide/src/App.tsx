/**
 * Sunday IDE shell — 100% custom layout.
 * TitleBar / (ActivityRail + Sidebar + EditorArea) / Panel / StatusBar.
 * Command palette overlays everything. No VS Code workbench, no VS Code
 * CSS, no VS Code icons.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { IdeProvider, useIde } from './state/ideStore';
import { fileService } from './services/fileService';
import { createWorkspaceActions, LAST_WORKSPACE_KEY } from './services/workspaceActions';
import { settingsService, applySettings, withDefaults } from './services/settingsService';
import { registerCommand } from './services/commands';
import { TitleBar } from './components/TitleBar';
import { ActivityBar } from './components/ActivityBar';
import { Explorer } from './components/Sidebar/Explorer';
import { Search } from './components/Sidebar/Search';
import { SourceControl } from './components/Sidebar/SourceControl';
import { Extensions } from './components/Sidebar/Extensions';
import { Debug } from './components/Sidebar/Debug';
import { Testing } from './components/Sidebar/Testing';
import { SettingsModal } from './components/Settings/SettingsModal';
import { ImportModal } from './components/Import/ImportModal';
import { AgentPanel } from './components/Agent/AgentPanel';
import { MissionControl } from './components/Missions/MissionControl';
import { OpsView } from './components/Ops/OpsView';
import { OPS_TABS, requestOpsTab } from './components/Ops/opsTabs';
import { EditorArea } from './components/Editor/EditorArea';
import { Panel, type PanelView } from './components/Panel/Panel';
import { toggleTerminal } from './components/Panel/panelToggle';
import { requestTerminal, type TerminalRequest } from './components/Panel/terminalRequests';
import { taskService, getTaskRuns } from './services/taskService';
import { defaultBuildTask } from './services/taskPick';
import { installTaskMarkers } from './services/taskMarkers';
import { CommandPalette } from './components/CommandPalette';
import { ThemePicker, SHOW_THEME_PICKER_EVENT } from './components/ThemePicker';
import { StreakPanel, SHOW_STREAK_PANEL_EVENT } from './components/Streak/StreakPanel';
import { StatusBar } from './components/StatusBar';
import { QuickPick, openQuickPick } from './components/QuickPick';
import { Sash } from './components/Sash';
import { ErrorBoundary } from './components/ErrorBoundary';
import { PANEL, SIDEBAR, readSize } from './services/layoutSizes';
import { KEYBINDINGS, matchKeybinding } from './services/keybindings';
import { requestSearchReplace } from './services/searchService';
import { WORKBENCH_ACTION_EVENT, runAction } from './services/workbench';
import { LIVE_CHANGED_EVENT, isWebPage, lastDevServerUrl } from './services/liveService';
import { outermostFolders, workspaceFilePicks, workspaceFolders } from './services/workspaceRoots';
import { PANEL_SHOW_EVENT, isShowablePanelView, showPanelView } from './services/panelEvents';
import { monaco } from './services/monacoSetup';
import './theme/sunday.css';

function Shell() {
  const { state, dispatch } = useIde();
  const [panelOpen, setPanelOpen] = useState(false);
  const [panelView, setPanelView] = useState<PanelView>('terminal');
  const showPanel = useCallback((view: PanelView) => {
    setPanelView(view);
    setPanelOpen(true);
  }, []);
  // Ctrl+`: the terminal, as in VS Code (not whichever panel tab was last open).
  const panelRef = useRef({ open: panelOpen, view: panelView });
  panelRef.current = { open: panelOpen, view: panelView };
  const toggleTerminalPanel = useCallback(() => {
    const next = toggleTerminal(panelRef.current);
    setPanelView(next.view);
    setPanelOpen(next.open);
  }, []);

  useEffect(() => installTaskMarkers(), []);

  /** Ctrl+Shift+B: the default build task, else a "build" script. */
  const runBuildTask = useCallback(async () => {
    showPanel('tasks');
    const root = state.rootFolder;
    if (!root) return;
    const { tasks } = await taskService.list(root);
    const build = defaultBuildTask(tasks);
    if (build && !getTaskRuns().some((r) => r.taskId === build.id && r.status === 'running')) await taskService.run(root, build);
  }, [showPanel, state.rootFolder]);
  /** Run > Run Task…: every task (tasks.json, package.json scripts) in a picker, as in VS Code. */
  const showRunTask = useCallback(() => {
    const root = state.rootFolder;
    openQuickPick({
      placeholder: 'Select the task to run',
      emptyText: root ? 'No tasks: add scripts to package.json or a .vscode/tasks.json' : 'Open a folder first',
      load: async () => {
        if (!root) return [];
        const { tasks } = await taskService.list(root);
        return tasks.map((t) => ({
          id: t.id,
          label: t.label,
          detail: t.detail ?? (t.source === 'package.json' ? `npm: ${t.command}` : t.command),
        }));
      },
      onPick: (item) => {
        if (!root) return;
        showPanel('tasks');
        void taskService.run(root, { id: item.id, label: item.label });
      },
    });
  }, [showPanel, state.rootFolder]);
  const [paletteOpen, setPaletteOpen] = useState(false);
  // Drag the sidebar edge and the panel top to resize; the sizes are kept.
  const [sidebarWidth, setSidebarWidth] = useState(() => readSize(window.localStorage, SIDEBAR.key, SIDEBAR.fallback, SIDEBAR.min));
  const [panelHeight, setPanelHeight] = useState(() => readSize(window.localStorage, PANEL.key, PANEL.fallback, PANEL.min));
  useEffect(() => window.localStorage.setItem(SIDEBAR.key, String(sidebarWidth)), [sidebarWidth]);
  useEffect(() => window.localStorage.setItem(PANEL.key, String(panelHeight)), [panelHeight]);

  const enterFolder = useCallback(
    async (folder: string) => {
      dispatch({ type: 'SET_ROOT', folder });
      dispatch({ type: 'ADD_RECENT', folder });
      // One folder on its own ends any workspace, also at the next start.
      window.localStorage.removeItem(LAST_WORKSPACE_KEY);
      void fileService.watchStart(folder).catch(() => undefined);
      const branch = await fileService.gitBranch(folder).catch(() => null);
      dispatch({ type: 'SET_BRANCH', branch });
    },
    [dispatch],
  );
  const openFolder = useCallback(async () => {
    try {
      const folder = await fileService.openFolder();
      if (folder) await enterFolder(folder);
    } catch (err) {
      console.error('open folder failed', err);
    }
  }, [enterFolder]);

  // The open folder, for checks made after an await.
  const rootRef = useRef(state.rootFolder);
  rootRef.current = state.rootFolder;
  // At start: the last folder used, to reopen it (Settings > Window).
  const lastFolderAtStart = useRef(state.recentFolders[0] ?? null);
  const workspaceRef = useRef(state.workspace);
  workspaceRef.current = state.workspace;
  // Multi-root: add or remove folders, open or save a .code-workspace file.
  const workspaceActions = useMemo(
    () =>
      createWorkspaceActions({
        dispatch,
        state: () => ({ root: rootRef.current, workspace: workspaceRef.current }),
        pickFolder: () => fileService.openFolder(),
        enterFolder,
        gitBranch: (folder) => fileService.gitBranch(folder),
        api: {
          workspace: {
            pick: () => fileService.workspace().pick(),
            read: (file) => fileService.workspace().read(file),
            saveAs: (folders, names, suggested) => fileService.workspace().saveAs(folders, names, suggested),
            write: (file, folders, names) => fileService.workspace().write(file, folders, names),
          },
          watch: {
            start: (dir) => fileService.watchStart(dir),
            stop: () => fileService.watchStop(),
            add: (dir) => fileService.watchAdd(dir),
            remove: (dir) => fileService.watchRemove(dir),
          },
        },
        storage: window.localStorage,
        showError: (message) =>
          void window.sunday?.dialog.ask({ message, buttons: ['OK'] }).catch(() => undefined),
        exists: (folder) => fileService.readDir(folder).then(
          () => true,
          () => false,
        ),
      }),
    [dispatch, enterFolder],
  );

  // Explorer: Remove Folder from Workspace.
  useEffect(() => {
    const onRemove = (e: Event) => {
      const folder = (e as CustomEvent<unknown>).detail;
      if (typeof folder === 'string') void workspaceActions.removeFolder(folder);
    };
    window.addEventListener('sunday:workspace-remove-folder', onRemove);
    return () => window.removeEventListener('sunday:workspace-remove-folder', onRemove);
  }, [workspaceActions]);

  // A change saved anywhere (another window, a command) is applied here too.
  useEffect(() => window.sunday?.settings.onChanged?.((s) => applySettings(withDefaults(s))), []);

  // Wave 3: load persisted settings once and apply (theme + editor options).
  useEffect(() => {
    void settingsService
      .get()
      .then((s) => {
        applySettings(s);
        // Reopen the last workspace or folder, as VS Code does, if it is
        // still there and nothing else was opened meanwhile.
        const last = lastFolderAtStart.current;
        if (!s.windowRestoreFolder || rootRef.current) return;
        void workspaceActions
          .restore()
          .catch(() => false)
          .then((restored) => {
            if (restored || !last || rootRef.current) return;
            return fileService.readDir(last).then(() => {
              if (!rootRef.current) void enterFolder(last);
            });
          })
          .catch(() => undefined);
      })
      .catch(() => undefined);
    // Once, at start.
  }, []);

  // Register palette commands once.
  useEffect(() => {
    registerCommand({
      id: 'sunday.gitGraph',
      title: 'Git: View Git Graph',
      hint: 'Every branch and commit of the repository',
      run: () => showPanelView('graph'),
    });
    registerCommand({
      id: 'sunday.openFolder',
      title: 'Open Folder…',
      hint: 'Ctrl+O',
      run: () => void openFolder(),
    });
    registerCommand({
      id: 'sunday.addFolderToWorkspace',
      title: 'Workspaces: Add Folder to Workspace…',
      run: () => void workspaceActions.addFolder(),
    });
    registerCommand({
      id: 'sunday.openWorkspace',
      title: 'Workspaces: Open Workspace from File…',
      run: () => void workspaceActions.openWorkspace(),
    });
    registerCommand({
      id: 'sunday.saveWorkspaceAs',
      title: 'Workspaces: Save Workspace As…',
      run: () => void workspaceActions.saveWorkspaceAs(),
    });
    registerCommand({
      id: 'sunday.saveAll',
      title: 'File: Save All',
      run: () => void window.dispatchEvent(new CustomEvent('sunday:save-all')),
    });
    registerCommand({
      id: 'sunday.toggleSidebar',
      title: 'Toggle Sidebar',
      hint: 'Ctrl+B',
      run: () => dispatch({ type: 'TOGGLE_SIDEBAR' }),
    });
    registerCommand({
      id: 'sunday.runBuildTask',
      title: 'Tasks: Run Build Task',
      hint: 'Ctrl+Shift+B',
      run: () => void runBuildTask(),
    });
    registerCommand({
      id: 'sunday.runDevServer',
      title: 'Run: Run Dev Server (npm run dev)',
      run: () => runAction('run.devServer'),
    });
    registerCommand({
      id: 'sunday.runTask',
      title: 'Tasks: Run Task…',
      run: () => showRunTask(),
    });
    registerCommand({
      id: 'sunday.showProblems',
      title: 'View: Problems',
      hint: 'Ctrl+Shift+M',
      run: () => showPanel('problems'),
    });
    registerCommand({
      id: 'sunday.togglePanel',
      title: 'Toggle Terminal Panel',
      hint: 'Ctrl+`',
      run: toggleTerminalPanel,
    });
    registerCommand({
      id: 'sunday.viewExplorer',
      title: 'View: Explorer',
      run: () => dispatch({ type: 'SET_RAIL_VIEW', view: 'explorer' }),
    });
    registerCommand({
      id: 'sunday.viewSearch',
      title: 'View: Search',
      run: () => dispatch({ type: 'SET_RAIL_VIEW', view: 'search' }),
    });
    registerCommand({
      id: 'sunday.searchReplace',
      title: 'Search: Replace in Files',
      hint: 'Ctrl+Shift+H',
      run: () => {
        requestSearchReplace();
        dispatch({ type: 'SET_RAIL_VIEW', view: 'search' });
      },
    });
    registerCommand({
      id: 'sunday.viewAgent',
      title: 'View: Sunday Agent',
      run: () => dispatch({ type: 'SET_RAIL_VIEW', view: 'agent' }),
    });
    registerCommand({
      id: 'sunday.viewMissions',
      title: 'View: Mission Control',
      run: () => dispatch({ type: 'SET_RAIL_VIEW', view: 'missions' }),
    });
    registerCommand({
      id: 'sunday.openChat',
      title: 'Sunday: Open Chat Window',
      run: () => void window.sunday?.chat.open(),
    });
    registerCommand({
      id: 'sunday.checkForUpdates',
      title: 'Sunday: Check for Updates',
      run: () => {
        window.dispatchEvent(new CustomEvent('sunday:update:open-dialog'));
      },
    });
    registerCommand({
      id: 'sunday.viewSource',
      title: 'View: Source Control',
      run: () => dispatch({ type: 'SET_RAIL_VIEW', view: 'source' }),
    });
    registerCommand({
      id: 'sunday.viewExtensions',
      title: 'View: Extensions',
      run: () => dispatch({ type: 'SET_RAIL_VIEW', view: 'extensions' }),
    });
    registerCommand({
      id: 'sunday.viewDebug',
      title: 'View: Run & Debug',
      run: () => dispatch({ type: 'SET_RAIL_VIEW', view: 'debug' }),
    });
    registerCommand({
      id: 'sunday.viewOps',
      title: 'View: Sunday Ops',
      run: () => dispatch({ type: 'SET_RAIL_VIEW', view: 'ops' }),
    });
    for (const t of OPS_TABS) {
      registerCommand({
        id: `sunday.ops${t.label}`,
        title: `Sunday Ops: ${t.label}`,
        run: () => {
          dispatch({ type: 'SET_RAIL_VIEW', view: 'ops' });
          requestOpsTab(t.id);
        },
      });
    }
    registerCommand({
      id: 'sunday.colorTheme',
      title: 'Preferences: Color Theme',
      hint: 'Ctrl+K Ctrl+T',
      run: () => void window.dispatchEvent(new CustomEvent(SHOW_THEME_PICKER_EVENT)),
    });
    registerCommand({
      id: 'sunday.showStreak',
      title: 'Sunday: Show Streak',
      hint: 'Heatmap, freezes, vacation',
      run: () => void window.dispatchEvent(new CustomEvent(SHOW_STREAK_PANEL_EVENT)),
    });
    registerCommand({
      id: 'sunday.openSettings',
      title: 'Open Settings',
      hint: 'Ctrl+,',
      run: () => dispatch({ type: 'SET_SETTINGS_OPEN', open: true }),
    });
    registerCommand({
      id: 'sunday.importFromTools',
      title: 'Sunday: Import from other tools',
      hint: 'Claude · Cursor · VS Code',
      run: () => dispatch({ type: 'SET_IMPORT_OPEN', open: true }),
    });
    registerCommand({
      id: 'sunday.commandPalette',
      title: 'Show Command Palette…',
      hint: 'Ctrl+Shift+P',
      run: () => setPaletteOpen(true),
    });
  }, [dispatch, openFolder, runBuildTask, showPanel, showRunTask, workspaceActions]);

  // Ctrl+K Ctrl+T: colour theme picker. Capture phase, so it also works
  // while the editor has focus (Monaco would otherwise swallow the chord).
  useEffect(() => {
    let armedUntil = 0;
    const onChord = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      const key = e.key.toLowerCase();
      if (mod && !e.shiftKey && !e.altKey && key === 'k') {
        armedUntil = Date.now() + 1500;
        return;
      }
      if (mod && key === 't' && Date.now() < armedUntil) {
        armedUntil = 0;
        e.preventDefault();
        e.stopPropagation();
        window.dispatchEvent(new CustomEvent(SHOW_THEME_PICKER_EVENT));
        return;
      }
      if (!['Control', 'Meta', 'Shift', 'Alt'].includes(e.key)) armedUntil = 0;
    };
    window.addEventListener('keydown', onChord, true);
    return () => window.removeEventListener('keydown', onChord, true);
  }, []);

  /** File > New File: inline in the Explorer with a folder open, else pick a path. */
  const newFile = async () => {
    if (state.rootFolder) {
      dispatch({ type: 'SET_RAIL_VIEW', view: 'explorer' });
      window.setTimeout(() => window.dispatchEvent(new CustomEvent('sunday:new-file')), 50);
      return;
    }
    const target = await window.sunday?.dialog.saveFile().catch(() => null);
    if (!target) return;
    try {
      await fileService.writeFile(target, '');
      dispatch({ type: 'OPEN_FILE', path: target });
    } catch (err) {
      console.error('new file failed', err);
    }
  };

  /** File > Open File…: one or more files as tabs. */
  const openFiles = async () => {
    const paths = (await window.sunday?.dialog.openFiles().catch(() => [])) ?? [];
    for (const p of paths) dispatch({ type: 'OPEN_FILE', path: p });
  };

  const zoomBy = (step: number) => {
    const z = window.sunday?.zoom;
    if (z) z.set(z.get() + step * 0.5);
  };

  /** Ctrl+P: fuzzy file list of the open folder, or of every workspace folder. */
  const goToFile = () => {
    const roots = workspaceFolders(state.rootFolder, state.workspace.extraFolders);
    const names = state.workspace.names;
    openQuickPick({
      placeholder: 'Go to file (type part of a name)',
      emptyText: roots.length ? (roots.length > 1 ? 'No files in these folders' : 'No files in this folder') : 'Open a folder first (Ctrl+O)',
      load: async () =>
        workspaceFilePicks(
          await Promise.all(outermostFolders(roots).map(async (root) => ({ root, files: (await window.sunday?.fs.listFiles(root).catch(() => [])) ?? [] }))),
          names,
        ),
      onPick: (item) => dispatch({ type: 'OPEN_FILE', path: item.id }),
    });
  };

  /** Change Language Mode for the active tab. */
  const changeLanguage = () => {
    if (!state.activePath) return;
    openQuickPick({
      placeholder: 'Select language mode',
      load: () =>
        monaco.languages
          .getLanguages()
          .map((l) => ({ id: l.id, label: l.aliases?.[0] ?? l.id, detail: l.id }))
          .sort((a, b) => a.label.localeCompare(b.label)),
      onPick: (item) => window.dispatchEvent(new CustomEvent('sunday:set-language', { detail: { language: item.id } })),
    });
  };

  /** Run > Run File: compile (if needed) and run the open file in a new terminal. */
  const runFile = async () => {
    const filePath = state.activePath;
    const file = state.openFiles.find((f) => f.path === filePath);
    if (!filePath || !file) {
      showInTerminal({ title: 'Run File', notice: 'Open a file to run it. Run File (Ctrl+Alt+N) compiles and runs the file in the editor.' });
      return;
    }
    // A web page has no program to run: its project's dev server, or Sunday Preview.
    if (isWebPage(file.language, file.path)) {
      const project = await window.sunday?.run.webProject(file.path, state.rootFolder ?? null).catch(() => null);
      return void (project ? runDevServer() : goLive('preview'));
    }
    ev('sunday:save-active');
    const plan = await window.sunday?.run.plan(filePath, file.language).catch(() => null);
    if (!plan) return;
    showInTerminal(
      plan.ok
        ? { title: plan.title, command: plan.command }
        : {
            title: `Run: ${file.name}`,
            notice: plan.message,
            ...(plan.installCommand ? { noticeAction: { label: 'Install', command: plan.installCommand } } : {}),
          },
    );
  };

  /**
   * Run Dev Server: the project's own dev script (npm run dev, after npm
   * install when its packages are missing) in a terminal in the project's
   * folder, and Sunday Preview once the server prints its address. For
   * React, Vue, Svelte or TypeScript pages, which show nothing when their
   * files are served as they are.
   */
  const runDevServer = async () => {
    const file = state.openFiles.find((f) => f.path === state.activePath);
    const from = file?.path ?? (state.rootFolder ? `${state.rootFolder}/package.json` : null);
    const project = from ? await window.sunday?.run.webProject(from, state.rootFolder ?? null).catch(() => null) : null;
    if (!project) {
      showInTerminal({
        title: 'Run Dev Server',
        notice:
          'No dev server here. Run Dev Server needs a package.json with a dev (or start) script and a dev tool such as Vite, Next.js or Create React App. For a plain HTML page, use Go Live.',
      });
      return;
    }
    if (file?.dirty) ev('sunday:save-active');
    showInTerminal({ title: `Dev server: ${project.name}`, command: project.command, cwd: project.dir, previewOnServer: true });
  };

  /**
   * Go Live: serve the open folder (or the file's own folder) on 127.0.0.1 and
   * show the open page in Sunday Preview or the browser. Saving reloads it.
   */
  const goLive = async (target: 'preview' | 'browser') => {
    const file = state.openFiles.find((f) => f.path === state.activePath);
    const root = state.rootFolder ?? file?.path;
    if (!root) {
      showInTerminal({ title: 'Go Live', notice: 'Open a folder or an HTML file first. Go Live serves it on this computer and reloads the page when you save.' });
      return;
    }
    if (file?.dirty) ev('sunday:save-active');
    const page = file && isWebPage(file.language, file.path) ? file.path : undefined;
    const r = await window.sunday?.live.start(root, page).catch((e: unknown) => ({ ok: false as const, error: String(e) }));
    if (!r) return;
    if (!r.ok) {
      showInTerminal({ title: 'Go Live', notice: r.error });
      return;
    }
    window.dispatchEvent(new CustomEvent(LIVE_CHANGED_EVENT, { detail: { running: true, url: r.url, root: r.root } }));
    if (target === 'preview') await window.sunday?.live.openPreview(r.pageUrl);
    else await window.sunday?.live.openExternal(r.pageUrl);
  };

  const stopLive = async () => {
    await window.sunday?.live.stop().catch(() => undefined);
    window.dispatchEvent(new CustomEvent(LIVE_CHANGED_EVENT, { detail: { running: false } }));
  };

  /** Run > Open URL in Preview: a dev server's page (default: the last one a terminal printed). */
  const previewUrl = () =>
    openQuickPick({
      placeholder: 'Address to preview, e.g. http://localhost:5173',
      load: () => {
        const last = lastDevServerUrl();
        return last ? [{ id: last, label: last, detail: 'Printed by a terminal' }] : [];
      },
      acceptInput: true,
      emptyText: 'Type an address or a port, then press Enter',
      onPick: (item) => {
        let url = item.id.trim();
        if (/^\d{2,5}$/.test(url)) url = `http://localhost:${url}`;
        else if (!/^https?:\/\//i.test(url)) url = `http://${url}`;
        void window.sunday?.live.openPreview(url);
      },
    });

  /** Open the terminal panel, then a new tab that runs a command or shows a notice. */
  const showInTerminal = (detail: TerminalRequest) => {
    setPanelView('terminal');
    setPanelOpen(true);
    // The panel may mount only after this render paints: the request waits for it.
    requestTerminal(detail);
  };
  const showInTerminalRef = useRef(showInTerminal);
  showInTerminalRef.current = showInTerminal;
  useEffect(() => {
    const onShow = (e: Event) => {
      const d = (e as CustomEvent<{ title: string; command?: string; notice?: string }>).detail;
      if (d?.title) showInTerminalRef.current(d);
    };
    window.addEventListener('sunday:terminal-show', onShow);
    return () => window.removeEventListener('sunday:terminal-show', onShow);
  }, []);
  // Services (REST Client, Git Graph command) open a panel view by event.
  useEffect(() => {
    const onPanel = (e: Event) => {
      const v = (e as CustomEvent<{ view?: unknown }>).detail?.view;
      if (isShowablePanelView(v)) showPanel(v);
    };
    window.addEventListener(PANEL_SHOW_EVENT, onPanel);
    return () => window.removeEventListener(PANEL_SHOW_EVENT, onPanel);
  }, [showPanel]);

  /** Run > Start Debugging: the Run and Debug view, then its saved configuration. */
  const startDebug = (noDebug: boolean) => {
    dispatch({ type: 'SET_RAIL_VIEW', view: 'debug' });
    window.setTimeout(() => window.dispatchEvent(new CustomEvent('sunday:debug-start', { detail: { noDebug } })), 50);
  };

  /** Help > Keyboard Shortcuts: every binding; picking one runs it. */
  const showShortcuts = () =>
    openQuickPick({
      placeholder: 'Keyboard shortcuts (type to filter, Enter to run)',
      load: () => KEYBINDINGS.map((k) => ({ id: k.action, label: k.title, detail: k.keys })),
      onPick: (item) => window.setTimeout(() => actionsRef.current[item.id]?.(), 0),
    });

  const showAbout = async () => {
    await window.sunday?.app.about().catch(() => undefined);
  };

  /** Help > Third-Party Notices: the licences of what Sunday bundles, in an editor tab. */
  const showNotices = async () => {
    const p = await window.sunday?.app.noticesPath().catch(() => null);
    if (p) dispatch({ type: 'OPEN_FILE', path: p });
  };

  // Workbench actions: one table behind the menus, the shortcuts
  // (services/keybindings.ts) and the palette. Rebuilt each render so every
  // action sees current state; listeners read it through a ref.
  const ev = (name: string, detail?: unknown) => window.dispatchEvent(new CustomEvent(name, { detail }));
  const editorCmd = (id: string) => ev('sunday:editor-command', { id });
  const actions: Record<string, () => void> = {
    'file.newFile': () => void newFile(),
    'file.openFile': () => void openFiles(),
    'file.openFolder': () => void openFolder(),
    'file.addFolder': () => void workspaceActions.addFolder(),
    'file.openWorkspace': () => void workspaceActions.openWorkspace(),
    'file.saveWorkspaceAs': () => void workspaceActions.saveWorkspaceAs(),
    'file.save': () => ev('sunday:save-active'),
    'file.saveAs': () => ev('sunday:save-as'),
    'file.saveAll': () => ev('sunday:save-all'),
    'file.toggleAutoSave': () =>
      void settingsService.get().then((s) => settingsService.set({ autoSave: !s.autoSave })),
    'file.closeEditor': () => ev('sunday:close-editor'),
    'file.closeWindow': () => void window.sunday?.window.close(),
    'file.import': () => dispatch({ type: 'SET_IMPORT_OPEN', open: true }),
    'edit.undo': () => editorCmd('undo'),
    'edit.redo': () => editorCmd('redo'),
    'edit.find': () => ev('sunday:editor-find'),
    'edit.replace': () => ev('sunday:editor-replace'),
    'edit.toggleComment': () => editorCmd('editor.action.commentLine'),
    'edit.format': () => editorCmd('editor.action.formatDocument'),
    'edit.rename': () => editorCmd('editor.action.rename'),
    'edit.quickFix': () => editorCmd('editor.action.quickFix'),
    'sel.selectAll': () => editorCmd('editor.action.selectAll'),
    'sel.expand': () => editorCmd('editor.action.smartSelect.expand'),
    'sel.addCursorBelow': () => editorCmd('editor.action.insertCursorBelow'),
    'sel.copyLineDown': () => editorCmd('editor.action.copyLinesDownAction'),
    'view.palette': () => setPaletteOpen((v) => !v),
    'view.sidebar': () => dispatch({ type: 'TOGGLE_SIDEBAR' }),
    'view.explorer': () => dispatch({ type: 'SET_RAIL_VIEW', view: 'explorer' }),
    'view.search': () => dispatch({ type: 'SET_RAIL_VIEW', view: 'search' }),
    'view.searchReplace': () => {
      requestSearchReplace();
      dispatch({ type: 'SET_RAIL_VIEW', view: 'search' });
    },
    'view.source': () => dispatch({ type: 'SET_RAIL_VIEW', view: 'source' }),
    'view.agent': () => dispatch({ type: 'SET_RAIL_VIEW', view: 'agent' }),
    'view.missions': () => dispatch({ type: 'SET_RAIL_VIEW', view: 'missions' }),
    'chat.open': () => void window.sunday?.chat.open(),
    'view.extensions': () => dispatch({ type: 'SET_RAIL_VIEW', view: 'extensions' }),
    'view.debug': () => dispatch({ type: 'SET_RAIL_VIEW', view: 'debug' }),
    'view.ops': () => dispatch({ type: 'SET_RAIL_VIEW', view: 'ops' }),
    'view.problems': () => showPanel('problems'),
    'view.gitGraph': () => showPanel('graph'),
    'view.terminal': toggleTerminalPanel,
    'view.settings': () => dispatch({ type: 'SET_SETTINGS_OPEN', open: true }),
    'view.theme': () => ev(SHOW_THEME_PICKER_EVENT),
    'view.zoomIn': () => zoomBy(1),
    'view.zoomOut': () => zoomBy(-1),
    'view.zoomReset': () => window.sunday?.zoom.set(0),
    'view.minimap': () =>
      void settingsService.get().then((s) => settingsService.set({ editorMinimap: !s.editorMinimap })),
    'view.wordWrap': () =>
      void settingsService.get().then((s) => settingsService.set({ editorWordWrap: !s.editorWordWrap })),
    'go.file': () => goToFile(),
    'go.line': () => ev('sunday:editor-goto-line'),
    'go.symbol': () => editorCmd('editor.action.quickOutline'),
    'go.definition': () => editorCmd('editor.action.revealDefinition'),
    'go.references': () => editorCmd('editor.action.goToReferences'),
    'lang.change': () => changeLanguage(),
    'run.debug': () => startDebug(false),
    // Ctrl+F5: JavaScript and TypeScript run under js-debug; other languages use Run File.
    'run.noDebug': () => {
      const lang = state.openFiles.find((f) => f.path === state.activePath)?.language;
      if (lang && lang !== 'javascript' && lang !== 'typescript') void runFile();
      else startDebug(true);
    },
    'run.file': () => void runFile(),
    'live.preview': () => void goLive('preview'),
    'run.devServer': () => void runDevServer(),
    'live.browser': () => void goLive('browser'),
    'live.stop': () => void stopLive(),
    'preview.url': () => previewUrl(),
    'run.buildTask': () => void runBuildTask(),
    'run.task': () => showRunTask(),
    'terminal.new': () => {
      setPanelView('terminal');
      setPanelOpen(true);
      window.setTimeout(() => ev('sunday:terminal-new'), 0);
    },
    'help.shortcuts': () => showShortcuts(),
    'help.about': () => void showAbout(),
    'help.notices': () => void showNotices(),
    'help.github': () => void window.open('https://github.com/Vivek492005/Sunday', '_blank'),
    'help.devtools': () => void window.sunday?.window.toggleDevTools(),
  };
  const actionsRef = useRef(actions);
  actionsRef.current = actions;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Already handled (e.g. F5 = Continue while the debugger is paused).
      if (e.defaultPrevented) return;
      const kb = matchKeybinding(e);
      if (!kb) return;
      const run = actionsRef.current[kb.action];
      if (!run) return;
      // Workbench shortcuts win over the focused editor or terminal (as in
      // VS Code): Monaco must not also see the key, or it takes focus back
      // from the picker this opens.
      e.preventDefault();
      e.stopPropagation();
      run();
    };
    const onAction = (e: Event) => {
      const id = (e as CustomEvent<{ id: string }>).detail?.id;
      if (id) actionsRef.current[id]?.();
    };
    window.addEventListener('keydown', onKey, true);
    window.addEventListener(WORKBENCH_ACTION_EVENT, onAction);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener(WORKBENCH_ACTION_EVENT, onAction);
    };
  }, []);

  // TitleBar menu event router — every menu item must do something real.
  useEffect(() => {
    const on = (name: string, fn: () => void) => {
      const h = () => fn();
      window.addEventListener(name, h);
      return () => window.removeEventListener(name, h);
    };
    const offs = [
      on('sunday:show-palette', () => setPaletteOpen(true)),
      on('sunday:toggle-terminal', toggleTerminalPanel),
      on('sunday:show-settings', () => dispatch({ type: 'SET_SETTINGS_OPEN', open: true })),
      on('sunday:show-import', () => dispatch({ type: 'SET_IMPORT_OPEN', open: true })),
      on('sunday:show-agent', () => dispatch({ type: 'SET_RAIL_VIEW', view: 'agent' })),
      // Auto-update: the installer has been launched (detached) from the
      // update dialog — quit so it can replace the app files.
      on('sunday:update:installing', () => {
        void window.sunday?.window.close().catch(() => undefined);
      }),
      on('sunday:about', () => void window.sunday?.app.about().catch(() => undefined)),
    ];
    return () => offs.forEach((off) => off());
  }, [dispatch]);

  return (
    <div className="sunday-app">
      <TitleBar />
      <div className="sunday-body">
        <ActivityBar />
        <div
          className={`sunday-sidebar${state.sidebarVisible ? '' : ' hidden'}`}
          style={{ width: sidebarWidth, flexBasis: sidebarWidth }}
        >
          <ErrorBoundary key={state.railView} area="This view">
            {state.railView === 'explorer' && <Explorer />}
            {state.railView === 'search' && <Search />}
            {state.railView === 'source' && <SourceControl />}
            {state.railView === 'agent' && <AgentPanel />}
            {state.railView === 'missions' && <MissionControl />}
            {state.railView === 'extensions' && <Extensions />}
            {state.railView === 'debug' && <Debug />}
            {state.railView === 'testing' && <Testing />}
            {state.railView === 'ops' && <OpsView />}
          </ErrorBoundary>
          <Sash
            orientation="vertical"
            label="Resize the side bar"
            size={sidebarWidth}
            min={SIDEBAR.min}
            max={() => window.innerWidth - 360}
            reset={SIDEBAR.fallback}
            onSize={setSidebarWidth}
          />
        </div>
        <ErrorBoundary area="The editor">
          <EditorArea />
        </ErrorBoundary>
      </div>
      {panelOpen && (
        <div className="sunday-panel-wrap" style={{ flexBasis: panelHeight }}>
          <Sash
            orientation="horizontal"
            label="Resize the panel"
            size={panelHeight}
            min={PANEL.min}
            max={() => window.innerHeight - 220}
            reset={PANEL.fallback}
            onSize={setPanelHeight}
          />
          <ErrorBoundary area="The panel">
            <Panel open={panelOpen} onClose={() => setPanelOpen(false)} view={panelView} onView={setPanelView} />
          </ErrorBoundary>
        </div>
      )}
      <StatusBar />
      <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} />
      <ThemePicker />
      <StreakPanel />
      <QuickPick />
      <SettingsModal />
      <ImportModal />
    </div>
  );
}

export function App() {
  return (
    <IdeProvider>
      <Shell />
    </IdeProvider>
  );
}
