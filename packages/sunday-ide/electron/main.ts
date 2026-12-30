/**
 * Sunday IDE — Electron main process.
 * Frameless window, custom Sunday chrome. IPC: window controls, dialogs,
 * filesystem access, folder watching, git branch. No VS Code code anywhere.
 *
 * DAEMON MODE: if --sundayd-daemon is in argv, this process runs as the
 * headless sundayd daemon (JSON-RPC over stdio) instead of the IDE.
 * daemonClient.ts spawns the daemon this way in the packaged app, where
 * process.execPath is the Electron binary (not Node.js).
 */
import { app, BrowserWindow, ipcMain, dialog, shell, clipboard, Menu, session, safeStorage, systemPreferences, type IpcMainEvent, type IpcMainInvokeEvent } from 'electron';
import { mediaPermission } from './mediaPermission.js';
import { VoiceService } from './voiceService.js';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { CHAT_PAGE, chatMessage, chatPageMatcher } from './chatWindow.js';
import { createChatHistory } from './chatHistory.js';
import { findWebProject, type WebProject } from './webProject.js';
import { devServerUp } from './devServerProbe.js';
import {
  appPageMatcher,
  guardIpc,
  hardenWebview,
  isTrustedIpcSender,
  isWebLink,
  userLanguageServer,
  withoutProgramSettings,
} from './windowSecurity.js';
import fs from 'node:fs/promises';
import { constants as fsConstants } from 'node:fs';
import { appendFileSync, mkdirSync, readdirSync, renameSync, statSync } from 'node:fs';
import { execFile, spawn, type ChildProcess } from 'node:child_process';

// --- Daemon mode: run sundayd instead of the IDE ---
// (Blocking promise prevents ALL IDE code below from running in daemon mode.)
if (process.argv.includes('--sundayd-daemon')) {
  void (async () => {
    const daemonPath = path.join(__dirname, 'sundayd.cjs');
    try {
      await import(daemonPath);
    } catch (e) {
      // Never hang silently — a dead daemon must fail fast so the circuit
      // breaker in daemonClient.ts sees the exit instead of a zombie process.
      process.stderr.write(`[sundayd-daemon] failed to load ${daemonPath}: ${e}\n`);
      process.exit(1);
    }
    process.stdin.resume();
    process.stdin.on('end', () => process.exit(0));
    await new Promise(() => {}); // block forever; daemon speaks over stdio
  })();
  // Fall through to a permanent block below (see bottom of this block).
}

// --- Extension-host mode: run the extension host instead of the IDE ---
if (process.argv.includes('--sunday-extension-host')) {
  void (async () => {
    const hostPath = path.join(__dirname, 'exthost.cjs');
    try {
      await import(hostPath);
    } catch (e) {
      process.stderr.write(`[sunday-exthost] failed to load ${hostPath}: ${e}\n`);
      process.exit(1);
    }
    process.stdin.resume();
    process.stdin.on('end', () => process.exit(0));
    await new Promise(() => {}); // block forever; host speaks over stdio
  })();
}

// In either headless mode the async IIFE above owns the process. The
// IDE bootstrap below still registers IPC handlers (harmless — no window or
// renderer ever exists in headless mode), but window creation is guarded
// by HEADLESS so no IDE window can ever appear from a daemon/host process.
const HEADLESS_MODE =
  process.argv.includes('--sundayd-daemon') || process.argv.includes('--sunday-extension-host');
if (HEADLESS_MODE) {
  setInterval(() => {}, 1 << 30); // keep event loop alive for stdio RPC
}

// ---------------------------------------------------------------------------
// Last-resort crash safety net (audit M5 / H2)
// ---------------------------------------------------------------------------
// The IDE's main process is heavily event-driven (daemon notifications, fs
// watcher, streams, timers): one stray throw in any callback must be
// logged and survived, not terminate the app. uncaughtException /
// unhandledRejection are logged — full stack, to stderr AND
// ~/.sunday-ide/logs/main.log — and the app keeps running.
// Headless daemon / extension-host processes are deliberately EXCLUDED:
// they keep fail-fast semantics so the parent's circuit breaker sees the
// exit and can respawn them (a swallowed crash there = zombie child).
const MAIN_LOG_FILE = path.join(os.homedir(), '.sunday-ide', 'logs', 'main.log');

function logMainProcessError(kind: string, err: unknown): void {
  const detail = err instanceof Error ? (err.stack ?? err.message) : String(err);
  const line = `[${new Date().toISOString()}] ${kind}: ${detail}\n`;
  try {
    process.stderr.write(`[sunday] ${line}`);
  } catch {
    // stderr gone — nothing more we can do
  }
  try {
    mkdirSync(path.dirname(MAIN_LOG_FILE), { recursive: true });
    appendFileSync(MAIN_LOG_FILE, line, 'utf8');
  } catch {
    // Logging must never throw.
  }
}

if (!HEADLESS_MODE) {
  try {
    // Keep the log bounded: roll it once when it grows past ~5MB.
    if (statSync(MAIN_LOG_FILE).size > 5 * 1024 * 1024) {
      renameSync(MAIN_LOG_FILE, `${MAIN_LOG_FILE}.old`);
    }
  } catch {
    // no log yet — fine
  }
  process.on('uncaughtException', (e) => logMainProcessError('uncaughtException', e));
  process.on('unhandledRejection', (r) => logMainProcessError('unhandledRejection', r));
}

const isDev = process.env.SUNDAY_DEV === '1';

let mainWindow: BrowserWindow | null = null;

// Audit item 2: only the IDE window's own page may use the bridge. Every IPC
// handler below is registered through `ipc`, which checks the sender first
// (electron/windowSecurity.ts; a test keeps raw ipcMain registrations out).
const DEV_ORIGIN = 'http://localhost:5173';
const APP_INDEX_FILE = path.join(__dirname, '../dist/index.html');
const isAppPage = appPageMatcher({ isDev, devOrigin: DEV_ORIGIN, indexFileUrl: pathToFileURL(APP_INDEX_FILE).href });
const windowContents = () => (mainWindow && !mainWindow.isDestroyed() ? mainWindow.webContents : null);
const ipc = guardIpc<IpcMainInvokeEvent, IpcMainEvent>(
  ipcMain,
  (event) => isTrustedIpcSender(event, windowContents(), isAppPage),
  (channel, event) => logMainProcessError('ipc-refused', `${channel} from ${event.senderFrame?.url ?? 'a closed frame'}`),
);

/** Open a web link in the system browser; anything else is ignored. */
function openWebLink(url: string): void {
  if (isWebLink(url)) void shell.openExternal(url);
}

// <webview> guests (Design Mode preview) and any other web contents: no
// preload, no Node, sandboxed, http(s) only; their links and popups go to
// the system browser instead of new Electron windows.
app.on('web-contents-created', (_e, contents) => {
  contents.on('will-attach-webview', (event, webPreferences, params) => {
    if (!hardenWebview(webPreferences as unknown as Record<string, unknown>, params)) event.preventDefault();
  });
  contents.setWindowOpenHandler(({ url }) => {
    openWebLink(url);
    return { action: 'deny' };
  });
});

let folderWatcher: FolderWatcher | null = null;
let watcherToken = 0;

/** Where a bundled language server would launch from, or why it cannot. */
function resolveBuiltin(key: string): ReturnType<typeof resolveBuiltinLaunch> {
  const spec = builtinServerByKey(key);
  if (!spec) return { ok: false, error: `unknown built-in language server: ${key}` };
  const resolvePaths = createRequire(path.join(app.getAppPath(), 'package.json')).resolve.paths;
  return resolveBuiltinLaunch(spec, {
    packageDir: (pkg) => findPackageDir(pkg, (p) => resolvePaths(p) ?? [], existsSync),
    execPath: process.execPath,
    exists: existsSync,
    bundleDir: __dirname,
    langServersDir: app.isPackaged ? path.join(process.resourcesPath, 'lang-servers') : path.join(app.getAppPath(), 'vendor', 'lang-servers'),
  });
}

/** Languages a server will own in the new window (see plannedLspLanguages). */
function lspOwnedLanguagesAtStartup(): string[] {
  let settings: { lspServers?: Record<string, string[]>; builtinLanguageServers?: boolean } = {};
  try {
    settings = JSON.parse(readFileSync(SETTINGS_FILE, 'utf-8'));
  } catch {
    // no settings yet: defaults apply
  }
  return plannedLspLanguages(settings, (key) => resolveBuiltin(key).ok);
}

/**
 * Sunday draws its own menus in the title bar. Electron would otherwise keep
 * its default (hidden) menu, whose accelerators still fire: Ctrl+R reloaded
 * the IDE and Ctrl+W closed the whole window instead of the editor tab.
 * macOS keeps a minimal menu, because copy/paste shortcuts there go through
 * the Edit menu roles.
 */
function installAppMenu(): void {
  if (process.platform !== 'darwin') {
    Menu.setApplicationMenu(null);
    return;
  }
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      { role: 'appMenu' },
      {
        label: 'Edit',
        submenu: [
          { role: 'undo' },
          { role: 'redo' },
          { type: 'separator' },
          { role: 'cut' },
          { role: 'copy' },
          { role: 'paste' },
          { role: 'selectAll' },
        ],
      },
      { label: 'Window', submenu: [{ role: 'minimize' }, { role: 'togglefullscreen' }] },
    ]),
  );
}

/** Background of the saved theme, so the window never flashes the wrong colour. */
function savedThemeBackground(): string {
  let theme: string | undefined;
  try {
    theme = (JSON.parse(readFileSync(SETTINGS_FILE, 'utf-8')) as { theme?: string }).theme;
  } catch {
    // no settings yet: default theme
  }
  return themeById(theme).palette.bg;
}

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 900,
    minHeight: 600,
    frame: false,
    titleBarStyle: 'hidden',
    backgroundColor: savedThemeBackground(),
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      // The preload only uses electron's contextBridge/ipcRenderer/webFrame
      // and process.argv, which a sandboxed preload has.
      sandbox: true,
      // Design Mode (Ops → Browser) embeds a page preview in a <webview>.
      // will-attach-webview (above) strips any preload and forces a sandbox.
      webviewTag: true,
      // Read by preload once; Monaco needs it before its TypeScript mode starts.
      additionalArguments: [`${LSP_OWNS_ARG}${lspOwnedLanguagesAtStartup().join(',')}`],
    },
  });

  if (isDev) {
    const win = mainWindow;
    if (win) void loadDevWithRetry(win, 60);
  } else {
    void mainWindow.loadFile(path.join(__dirname, '../dist/index.html'));
  }

  // The window never leaves the app's page: a web link opens in the system
  // browser, anything else is refused.
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (isAppPage(url)) return;
    event.preventDefault();
    openWebLink(url);
  });
  mainWindow.webContents.on('will-redirect', (details) => {
    if (details.isMainFrame && !isAppPage(details.url)) details.preventDefault();
  });

  mainWindow.once('ready-to-show', () => {
    const win = mainWindow;
    win?.show();
    if (process.env.SUNDAY_SMOKE === '1' && win) void runSmokeCheck(win);
  });
  mainWindow.on('closed', () => {
    mainWindow = null;
    void stopWatcher();
    // The preview shows this window's Go Live or dev server: it goes with it.
    // (Sunday Chat is a window of its own and stays open.)
    previews.close();
    void stopLive();
  });
  // Unsaved files: the renderer blocks the unload, and we ask, like VS Code.
  // Save All saves in the renderer and then closes; Don't Save closes now.
  mainWindow.webContents.on('will-prevent-unload', (event) => {
    const win = mainWindow;
    if (!win) return;
    const scripted = testDialogs?.unsaved?.shift();
    const choice = scripted !== undefined ? ['save', 'dontsave', 'cancel'].indexOf(scripted) : dialog.showMessageBoxSync(win, {
      type: 'warning',
      buttons: ['Save All', "Don't Save", 'Cancel'],
      defaultId: 0,
      cancelId: 2,
      noLink: true,
      title: 'Sunday',
      message: 'Do you want to save your changes before closing?',
      detail: "Your changes will be lost if you don't save them.",
    });
    if (choice === 1) event.preventDefault();
    else if (choice === 0) win.webContents.send('sunday:save-all-and-close');
  });
}

async function loadDevWithRetry(win: BrowserWindow, attempts: number): Promise<void> {
  for (let i = 0; i < attempts; i++) {
    try {
      await win.loadURL(DEV_ORIGIN);
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 500));
    }
  }
  console.error('Sunday IDE: dev server not reachable on :5173');
}

// ---------------------------------------------------------------- auto-update
// Feed: hosted gateway /updates/check first, GitHub Releases fallback
// (electron/updateManager.ts). Check runs on demand (palette / dialog)
// and once ~30s after startup; results are pushed to the renderer pill.
// Install happens ONLY from an explicit user click in the dialog — the
// manager refuses any path it did not download itself this session.

import {
  checkForUpdates,
  downloadUpdate,
  installUpdate,
  DEFAULT_GATEWAY_URL,
  shouldCheckOnStartup,
  type UpdateCheckResult,
} from './updateManager.js';

/**
 * The last update the main process itself found. The renderer may only ask
 * to download exactly that installer: it cannot name another URL, and the
 * checksum always comes from the release, never from the renderer.
 */
let lastUpdateCheck: UpdateCheckResult | null = null;
const checkAndRemember = async (): Promise<UpdateCheckResult> => {
  const result = await checkForUpdates({
    gatewayUrl: DEFAULT_GATEWAY_URL,
    currentVersion: app.getVersion(),
    platform: process.platform,
  });
  lastUpdateCheck = result;
  return result;
};

ipc.handle('sunday:update:check', async () => checkAndRemember());

ipc.handle('sunday:update:download', async (_e, url: string) => {
  const found = lastUpdateCheck;
  if (!found?.available || !found.downloadUrl || url !== found.downloadUrl) {
    throw new Error('refusing to download: this is not the update Sunday found — check for updates again');
  }
  const filePath = await downloadUpdate({ expectedSha256: found.sha256 }, found.downloadUrl);
  const stat = await fs.stat(filePath);
  return { path: filePath, sizeBytes: stat.size };
});

ipc.handle('sunday:update:install', async (_e, filePath: string) => {
  await installUpdate({}, filePath);
});

// ---------------------------------------------------------------- streaks + memory
// Streaks run on the REAL ext-agent engagement engine (streakService wraps
// StreakStore/ActivityStore over ~/.sunday/engagement). Memory runs on the
// real @sunday/skills Second Brain store (~/.sunday/memory/memories.jsonl).

import {
  getStreakInfo,
  noteEditActivity,
  recordAgentTaskCompleted,
  recordCommitMade,
  recordTestsRan,
  recordTestOutcomes,
  streakWeekXp,
  streakActivity,
  startStreakVacation,
  markStreakRiskShown,
  currentStreakDays,
  streakProgress,
} from './streakService.js';
import {
  listMemories,
  searchMemories,
  saveMemory,
  deleteMemory,
  type SaveMemoryInput,
} from './memoryService.js';

ipc.handle('sunday:streak:get', async () => getStreakInfo());
/** Tell the window the streak changed, so the flame updates at once (not on its 60 s poll). */
function notifyStreakChanged(): void {
  mainWindow?.webContents.send('sunday:streak-changed');
  scheduleLeagueReport();
}
ipc.handle('sunday:streak:note-edit', async () => {
  noteEditActivity();
});
ipc.handle('sunday:streak:activity', async (_e, days: unknown) => streakActivity(Number(days) || 84));
ipc.handle('sunday:streak:vacation', async (_e, days: unknown) => startStreakVacation(Number(days)));
ipc.handle('sunday:streak:risk-shown', async () => {
  markStreakRiskShown();
});
ipc.handle('sunday:streak:progress', async () => streakProgress());

// ---------------------------------------------------------------- mission control
// Kanban over the daemon's REAL orchestrate/* RPCs (electron/missionService.ts).
// State persists in ~/.sunday-ide/missions.json; orchestrate/event
// notifications feed each card's live log tail.

import {
  listMissions,
  createMission,
  startMission,
  refreshMission,
  stopMission,
  initMissionService,
  flushMissions,
  type CreateMissionInput,
} from './missionService.js';

initMissionService();
// Daemon events are saved in batches; write the last batch before quitting.
app.on('before-quit', () => flushMissions());

// ---------------------------------------------------------------- account
// Google OAuth loopback -> hosted-gateway session (~/.sunday-ide/session.json,
// 0600, tokens never logged). On sign-in the daemon is configured with the
// session token (daemon/configure sundayApiToken) so the hosted free tier
// works in agent chat — the same path the VS Code extension uses.

import {
  signIn as accountSignIn,
  signOut as accountSignOut,
  getAccountStatus,
  getQuota as getAccountQuota,
  gatewayCall,
  googleClientSecret,
  configureDaemonWithSession,
  type AccountManagerDeps,
} from './accountManager.js';
import { LeagueService } from './leagueService.js';
import { runSync, syncStatus, type SyncCall } from './syncService.js';
import { daemonBootToken, daemonRpc, setDaemonBrowserEnabled } from './daemonClient.js';

const accountDeps: AccountManagerDeps = {
  streakDays: () => currentStreakDays(),
  openUrl: async (url: string) => {
    await shell.openExternal(url);
  },
  daemonConfigure: async (token: string) => {
    // daemon/configure requires a workspaceRoot; the token itself is
    // daemon-global (SUNDAY_API_TOKEN). The user's home dir is the
    // always-valid root here.
    await configureDaemonWithSession(os.homedir(), token);
  },
};

ipc.handle('sunday:account:status', async () => getAccountStatus(accountDeps));
/** Every window refreshes its account state (the IDE and the Chat window). */
function notifyAccountChanged(): void {
  for (const w of BrowserWindow.getAllWindows()) {
    if (!w.isDestroyed()) w.webContents.send('sunday:account-changed');
  }
}
ipc.handle('sunday:account:sign-in', async () => {
  const s = await accountSignIn(accountDeps);
  notifyAccountChanged();
  return s;
});
ipc.handle('sunday:account:sign-out', async () => {
  await accountSignOut(accountDeps);
  notifyAccountChanged();
});
ipc.handle('sunday:account:quota', async () => getAccountQuota(accountDeps));

// ---------------------------------------------------------------- leagues (E.4)
// Opt-in weekly leagues and squads (electron/leagueService.ts). Nothing is
// sent until the user joins from the League tab; then only the display name
// they typed and this week's XP total. Ranks and activity stay on this PC.
const leagues = new LeagueService({
  call: (method, route, body) => gatewayCall(method, route, body, accountDeps),
  weekXp: (week) => streakWeekXp(week),
});
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
ipc.handle('sunday:league:get', async () => leagues.get());
ipc.handle('sunday:league:join', async (_e, name: unknown) => leagues.join(str(name)));
ipc.handle('sunday:league:leave', async () => leagues.leave());
ipc.handle('sunday:league:squad-create', async (_e, name: unknown) => leagues.createSquad(str(name)));
ipc.handle('sunday:league:squad-join', async (_e, code: unknown) => leagues.joinSquad(str(code)));
ipc.handle('sunday:league:squad-leave', async () => leagues.leaveSquad());

// ---------------------------------------------------------------- session sync
// The account menu's "Sync with your account…" (electron/syncService.ts): the
// passphrase arrives with each request and is dropped after the key is made.
// A 5 MiB upload gets a minute instead of the usual 10 s.
const syncCall: SyncCall = (method, route, body) => gatewayCall(method, route, body, accountDeps, 60_000);
ipc.handle('sunday:sync:status', async () => syncStatus(syncCall));
ipc.handle('sunday:sync:run', async (_e, input: unknown) => {
  const i = (input && typeof input === 'object' ? input : {}) as { passphrase?: unknown; includeSessions?: unknown };
  return runSync({ passphrase: i.passphrase, includeSessions: i.includeSessions }, { call: syncCall });
});

let leagueReportTimer: NodeJS.Timeout | null = null;
/** After work changed the XP, report this week's total once things settle (joined PCs only). */
function scheduleLeagueReport(): void {
  if (leagueReportTimer) clearTimeout(leagueReportTimer);
  leagueReportTimer = setTimeout(() => {
    leagueReportTimer = null;
    void leagues.report().catch(() => undefined);
  }, 30_000);
  leagueReportTimer.unref?.();
}

/** Can the built-in agent answer? Signed in, or the user's own provider key. */
ipc.handle('sunday:agent:access', async (): Promise<AgentAccess> => agentAccess());
async function agentAccess(): Promise<AgentAccess> {
  const status = await getAccountStatus(accountDeps).catch(() => ({ signedIn: false }));
  return {
    signedIn: status.signedIn,
    // Credentials the daemon reads from the environment: the user's own
    // provider key, or a Sunday token (CI, self-hosted gateways).
    ownKey: ['OPENROUTER_API_KEY', 'GROQ_API_KEY', 'ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'SUNDAY_API_TOKEN'].some(
      (k) => !!process.env[k]?.trim(),
    ),
    signInAvailable: !!googleClientSecret(),
  };
}

/** Notify the renderer that mission state changed (preload relays this
 *  to the 'sunday:missions:changed' DOM event MissionControl listens to;
 *  the component ALSO polls while runs are in flight). */
function broadcastMissionsChanged(): void {
  mainWindow?.webContents.send('sunday:missions:changed');
}

ipc.handle('sunday:missions:list', async () => listMissions());
ipc.handle('sunday:missions:create', async (_e, input: CreateMissionInput) => {
  const m = await createMission(input);
  broadcastMissionsChanged();
  return m;
});
ipc.handle('sunday:missions:start', async (_e, id: string) => {
  const m = await startMission(id);
  broadcastMissionsChanged();
  return m;
});
ipc.handle('sunday:missions:refresh', async (_e, id: string) => {
  const m = await refreshMission(id);
  broadcastMissionsChanged();
  return m;
});
ipc.handle('sunday:missions:stop', async (_e, id: string) => {
  const m = await stopMission(id);
  broadcastMissionsChanged();
  return m;
});

ipc.handle('sunday:memory:list', async (_e, limit?: number) => listMemories(limit));
ipc.handle('sunday:memory:search', async (_e, query: string, limit?: number) =>
  searchMemories(query ?? '', limit),
);
ipc.handle('sunday:memory:save', async (_e, input: SaveMemoryInput) => saveMemory(input));
ipc.handle('sunday:memory:remove', async (_e, id: string) => deleteMemory(id));

// ---------------------------------------------------------------- window IPC

ipc.handle('sunday:window:minimize', () => mainWindow?.minimize());
ipc.handle('sunday:window:maximize', () => {
  if (!mainWindow) return;
  if (mainWindow.isMaximized()) mainWindow.unmaximize();
  else mainWindow.maximize();
});
ipc.handle('sunday:window:close', () => mainWindow?.close());
ipc.handle('sunday:window:isMaximized', () => mainWindow?.isMaximized() ?? false);

// ---------------------------------------------------------------- dialog IPC

/**
 * Test answers for native dialogs (the real-app feature check cannot click
 * OS dialogs). Read from SUNDAY_TEST_DIALOGS, a JSON object set only by the
 * test harness's environment: { openFiles: string[], saveFile: string[],
 * unsaved: ("save"|"dontsave"|"cancel")[], ask: button label[] }, each
 * answered in order.
 */
const testDialogs: { openFiles?: string[][]; saveFile?: string[]; unsaved?: string[]; ask?: string[] } | null = (() => {
  try {
    return process.env.SUNDAY_TEST_DIALOGS ? JSON.parse(process.env.SUNDAY_TEST_DIALOGS) : null;
  } catch {
    return null;
  }
})();

// A question with a few answers (Replace All, a save that would overwrite
// newer text on disk). Resolves the index of the button chosen.
ipc.handle(
  'sunday:dialog:ask',
  async (_e, raw: { message?: unknown; detail?: unknown; buttons?: unknown; cancelId?: unknown }): Promise<number> => {
    const buttons = Array.isArray(raw?.buttons) ? raw.buttons.map(String).slice(0, 4) : ['OK', 'Cancel'];
    const cancelId = typeof raw?.cancelId === 'number' ? raw.cancelId : buttons.length - 1;
    if (testDialogs) {
      // Under test: answer from the script, and never block on a real dialog.
      const scripted = testDialogs.ask?.shift();
      const i = scripted === undefined ? -1 : buttons.indexOf(scripted);
      return i >= 0 ? i : cancelId;
    }
    if (!mainWindow) return cancelId;
    const res = await dialog.showMessageBox(mainWindow, {
      type: 'question',
      title: 'Sunday',
      message: String(raw?.message ?? ''),
      detail: raw?.detail ? String(raw.detail) : undefined,
      buttons,
      defaultId: 0,
      cancelId,
      noLink: true,
    });
    return res.response;
  },
);

// File > Open File… : one or more files, opened as tabs.
ipc.handle('sunday:dialog:openFiles', async (): Promise<string[]> => {
  if (testDialogs?.openFiles) return testDialogs.openFiles.shift() ?? [];
  if (!mainWindow) return [];
  const res = await dialog.showOpenDialog(mainWindow, { properties: ['openFile', 'multiSelections'], title: 'Open File' });
  return res.canceled ? [] : res.filePaths;
});

// File > Save As… and New File without a folder: pick where to write.
ipc.handle('sunday:dialog:saveFile', async (_e, defaultPath?: string): Promise<string | null> => {
  if (testDialogs?.saveFile) return testDialogs.saveFile.shift() ?? null;
  if (!mainWindow) return null;
  const res = await dialog.showSaveDialog(mainWindow, { title: 'Save As', defaultPath: defaultPath || undefined });
  return res.canceled || !res.filePath ? null : res.filePath;
});

// Help > About: the real versions, not a hard-coded string.
function appInfo() {
  return {
    version: app.getVersion(),
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    node: process.versions.node,
    platform: `${process.platform} ${process.arch}`,
  };
}
ipc.handle('sunday:app:info', () => appInfo());
// Help > Third-Party Notices: the notices file shipped with this build, or null if it is missing.
ipc.handle('sunday:app:notices', () => {
  const p = noticesPath({ packaged: app.isPackaged, resourcesPath: process.resourcesPath, appPath: app.getAppPath() });
  return existsSync(p) ? p : null;
});
ipc.handle('sunday:app:about', async () => {
  if (!mainWindow) return;
  const i = appInfo();
  const versions = `Version: ${i.version}\nElectron: ${i.electron}\nChromium: ${i.chrome}\nNode.js: ${i.node}\nOS: ${i.platform}`;
  const detail = `${versions}\n\n${CREDITS_LINE}`;
  const res = await dialog.showMessageBox(mainWindow, {
    type: 'info',
    title: 'About Sunday',
    message: 'Sunday',
    detail,
    buttons: ['Copy', 'OK'],
    defaultId: 1,
    cancelId: 1,
    noLink: true,
  });
  if (res.response === 0) clipboard.writeText(versions);
});
ipc.handle('sunday:window:toggleDevTools', () => mainWindow?.webContents.toggleDevTools());

ipc.handle('sunday:dialog:openFolder', async () => {
  if (!mainWindow) return null;
  const res = await dialog.showOpenDialog(mainWindow, {
    properties: ['openDirectory', 'createDirectory'],
    title: 'Open Folder in Sunday',
  });
  if (res.canceled || res.filePaths.length === 0) return null;
  return res.filePaths[0];
});

// ---------------------------------------------------------------- fs IPC

export interface FsEntry {
  name: string;
  path: string;
  isDirectory: boolean;
}

async function pathExists(p: string): Promise<boolean> {
  try {
    await fs.access(p, fsConstants.F_OK);
    return true;
  } catch {
    return false;
  }
}

ipc.handle('sunday:fs:readDir', async (_e, dirPath: string): Promise<FsEntry[]> => {
  const names = await fs.readdir(dirPath);
  const entries: FsEntry[] = [];
  for (const name of names) {
    const full = path.join(dirPath, name);
    try {
      const st = await fs.stat(full);
      entries.push({ name, path: full, isDirectory: st.isDirectory() });
    } catch {
      // unreadable entry — skip
    }
  }
  entries.sort((a, b) =>
    a.isDirectory !== b.isDirectory
      ? a.isDirectory
        ? -1
        : 1
      : a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }),
  );
  return entries;
});

ipc.handle(
  'sunday:fs:readFile',
  async (_e, filePath: string): Promise<{ content: string; isBinary: boolean; truncated?: boolean }> => {
    // SAFETY: never load a giant file fully into memory — 10MB cap,
    // enforced on the READ itself. (Audit H1: the old code buffered the
    // ENTIRE file and only then sliced to 10MB — clicking a 1-2GB log /
    // CSV / database dump in the Explorer OOM-killed the main process.)
    // Stat first, then a bounded ranged read of at most MAX bytes.
    const st = await fs.stat(filePath);
    const MAX = 10 * 1024 * 1024;
    const want = Math.min(st.size, MAX);
    let buf = Buffer.alloc(want);
    if (want > 0) {
      const fh = await fs.open(filePath, 'r');
      try {
        let off = 0;
        while (off < want) {
          const { bytesRead } = await fh.read(buf, off, want - off, off);
          if (bytesRead === 0) break; // file shrank mid-read
          off += bytesRead;
        }
        buf = buf.subarray(0, off);
      } finally {
        await fh.close();
      }
    }
    const head = buf.subarray(0, 8192);
    if (head.includes(0)) return { content: '', isBinary: true };
    return { content: buf.toString('utf-8'), isBinary: false, truncated: st.size > MAX };
  },
);

ipc.handle('sunday:fs:writeFile', async (_e, filePath: string, content: string) => {
  await fs.writeFile(filePath, content, 'utf-8');
});

ipc.handle('sunday:fs:createFile', async (_e, filePath: string) => {
  if (await pathExists(filePath)) throw new Error('File already exists');
  await fs.writeFile(filePath, '', 'utf-8');
});

ipc.handle('sunday:fs:createDir', async (_e, dirPath: string) => {
  await fs.mkdir(dirPath, { recursive: true });
});

// Delete moves to the Recycle Bin / Trash, as in VS Code; permanent only when asked.
ipc.handle(
  'sunday:fs:deletePath',
  async (_e, targetPath: string, opts?: { permanent?: boolean }): Promise<{ ok: boolean; trashed: boolean; error?: string }> => {
    if (opts?.permanent !== true) {
      try {
        await shell.trashItem(targetPath);
        return { ok: true, trashed: true };
      } catch (err) {
        return { ok: false, trashed: false, error: err instanceof Error ? err.message : String(err) };
      }
    }
    const st = await fs.stat(targetPath);
    if (st.isDirectory()) await fs.rm(targetPath, { recursive: true, force: true });
    else await fs.unlink(targetPath);
    return { ok: true, trashed: false };
  },
);

ipc.handle('sunday:fs:renamePath', async (_e, oldPath: string, newPath: string) => {
  if (await pathExists(newPath)) throw new Error('A file with that name already exists');
  await fs.rename(oldPath, newPath);
});

// ---------------------------------------------------------------- watch IPC

ipc.handle('sunday:watch:start', async (_e, dirPath: string) => {
  await stopWatcher();
  const token = ++watcherToken;
  const w = await watchFolder(
    dirPath,
    ({ paths }) => {
      // filename keeps the old contract (names relative to the folder);
      // paths carries the absolute ones.
      const rel = paths.map((p) => path.relative(dirPath, p));
      mainWindow?.webContents.send('sunday:fs-changed', { dirPath, filename: rel.join('\n'), paths });
    },
    (e) => {
      // Audit M3: the watched root being deleted or a drive going away must
      // only cost live watching, never crash main.
      logMainProcessError('fs watcher error', e);
    },
    { appPackageJson: path.join(app.getAppPath(), 'package.json') },
  );
  // A newer start (or a stop) won the race while this one was subscribing.
  if (token !== watcherToken) return void w.close();
  folderWatcher = w;
  return { backend: w.backend };
});

ipc.handle('sunday:watch:stop', () => stopWatcher());

// The other folders of a multi-root workspace, watched the same way. Starting
// a new primary folder (watch:start) stops them all.
const extraWatchers = new Map<string, FolderWatcher>();
/** One key per folder; Windows paths differ only in case for the same folder. */
const watcherKey = (dirPath: string): string => {
  const p = path.resolve(dirPath);
  return process.platform === 'win32' ? p.toLowerCase() : p;
};
ipc.handle('sunday:watch:add', async (_e, dirPath: unknown) => {
  if (typeof dirPath !== 'string' || !path.isAbsolute(dirPath)) return undefined;
  const key = watcherKey(dirPath);
  if (extraWatchers.has(key)) return { backend: extraWatchers.get(key)!.backend };
  const token = watcherToken;
  const w = await watchFolder(
    dirPath,
    ({ paths }) => {
      const rel = paths.map((p) => path.relative(dirPath, p));
      mainWindow?.webContents.send('sunday:fs-changed', { dirPath, filename: rel.join('\n'), paths });
    },
    (e) => logMainProcessError('fs watcher error', e),
    { appPackageJson: path.join(app.getAppPath(), 'package.json') },
  );
  // The workspace changed (watch:start or stop) while this one was subscribing.
  if (token !== watcherToken || extraWatchers.has(key)) return void w.close();
  extraWatchers.set(key, w);
  return { backend: w.backend };
});
ipc.handle('sunday:watch:remove', async (_e, dirPath: unknown) => {
  if (typeof dirPath !== 'string') return;
  const key = watcherKey(dirPath);
  const w = extraWatchers.get(key);
  extraWatchers.delete(key);
  await w?.close().catch(() => undefined);
});

async function stopWatcher(): Promise<void> {
  watcherToken++;
  const w = folderWatcher;
  folderWatcher = null;
  const extras = [...extraWatchers.values()];
  extraWatchers.clear();
  await Promise.all([w, ...extras].map((x) => x?.close().catch(() => undefined)));
}

// ---------------------------------------------------------------- workspace files (.code-workspace)
const WORKSPACE_FILTER = [{ name: 'Code Workspace', extensions: ['code-workspace'] }];
const isWorkspaceFile = (f: unknown): f is string => typeof f === 'string' && path.isAbsolute(f) && /\.code-workspace$/i.test(f);
ipc.handle('sunday:workspace:pick', async () => {
  if (!mainWindow) return null;
  const res = await dialog.showOpenDialog(mainWindow, { title: 'Open Workspace from File', properties: ['openFile'], filters: WORKSPACE_FILTER });
  const file = res.canceled ? undefined : res.filePaths[0];
  if (!file) return null;
  return { file, text: await fs.readFile(file, 'utf-8') };
});
ipc.handle('sunday:workspace:read', async (_e, file: unknown) => {
  if (!isWorkspaceFile(file)) return null;
  try { return { file, text: await fs.readFile(file, 'utf-8') }; } catch { return null; }
});
const folderList = (x: unknown): string[] | null => (Array.isArray(x) && x.length && x.every((f) => typeof f === 'string' && path.isAbsolute(f)) ? (x as string[]) : null);
const nameMap = (x: unknown): Record<string, string> =>
  x && typeof x === 'object' ? Object.fromEntries(Object.entries(x as Record<string, unknown>).filter((e): e is [string, string] => typeof e[1] === 'string')) : {};
// The file's text is written here, for the path actually chosen: folder paths are relative to it.
ipc.handle('sunday:workspace:saveAs', async (_e, folders: unknown, names: unknown, suggested: unknown) => {
  const list = folderList(folders);
  if (!mainWindow || !list) return null;
  const res = await dialog.showSaveDialog(mainWindow, {
    title: 'Save Workspace As',
    defaultPath: typeof suggested === 'string' ? suggested : undefined,
    filters: WORKSPACE_FILTER,
  });
  if (res.canceled || !res.filePath) return null;
  const file = /\.code-workspace$/i.test(res.filePath) ? res.filePath : `${res.filePath}.code-workspace`;
  // Saving an open workspace file elsewhere carries its settings along.
  const previous = isWorkspaceFile(suggested) ? await fs.readFile(suggested, 'utf-8').catch(() => undefined) : undefined;
  await fs.writeFile(file, serializeWorkspace(list, file, nameMap(names), previous), 'utf-8');
  return file;
});
// Keeps an open workspace file in step when folders are added or removed, as VS Code does.
ipc.handle('sunday:workspace:write', async (_e, file: unknown, folders: unknown, names: unknown) => {
  const list = folderList(folders);
  if (!isWorkspaceFile(file) || !list) return false;
  const previous = await fs.readFile(file, 'utf-8').catch(() => undefined);
  await fs.writeFile(file, serializeWorkspace(list, file, nameMap(names), previous), 'utf-8');
  return true;
});

// ---------------------------------------------------------------- git IPC

ipc.handle('sunday:git:branch', async (_e, dirPath: string): Promise<string | null> => {
  return new Promise((resolve) => {
    // By its absolute path, as gitRunner does: never a git.exe the folder contains.
    const git = programPath('git');
    if (!git) return resolve(null);
    execFile(
      git,
      ['-C', dirPath, 'rev-parse', '--abbrev-ref', 'HEAD'],
      { timeout: 5000 },
      (err, stdout) => {
        if (err) return resolve(null);
        resolve(stdout.trim() || null);
      },
    );
  });
});

// ---------------------------------------------------------------- pty IPC

import type { IPty } from '@lydell/node-pty';

interface PtyEntry {
  proc: IPty;
}

const ptySessions = new Map<string, PtyEntry>();

function defaultShell(): string {
  if (process.platform === 'win32') return process.env.COMSPEC ?? 'cmd.exe';
  return process.env.SHELL ?? '/bin/bash';
}

ipc.handle(
  'sunday:pty:spawn',
  async (_e, id: string, cwd: string, cols: number, rows: number): Promise<{ ok: boolean; error?: string }> => {
    try {
      if (ptySessions.has(id)) {
        try { ptySessions.get(id)?.proc.kill(); } catch { /* already dead */ }
        ptySessions.delete(id);
      }
      // Lazy require so a missing native module never breaks startup.
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const pty = require('@lydell/node-pty') as typeof import('@lydell/node-pty');
      const shell = defaultShell();
      // Fall back to the user's home dir when no folder is open.
      let spawnCwd = cwd;
      if (!spawnCwd) {
        try {
          spawnCwd = (await import('node:os')).homedir();
        } catch {
          spawnCwd = process.cwd();
        }
      }
      const proc: IPty = pty.spawn(shell, [], {
        name: 'xterm-256color',
        cols: Math.max(20, cols || 80),
        rows: Math.max(10, rows || 24),
        cwd: spawnCwd,
        env: { ...process.env, TERM: 'xterm-256color', COLORTERM: 'truecolor' } as Record<string, string>,
      });
      ptySessions.set(id, { proc });
      proc.onData((data: string) => {
        mainWindow?.webContents.send('sunday:pty-data', { id, data });
      });
      proc.onExit(({ exitCode }: { exitCode: number }) => {
        ptySessions.delete(id);
        mainWindow?.webContents.send('sunday:pty-exit', { id, exitCode });
      });
      return { ok: true };
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  },
);

ipc.handle('sunday:pty:write', async (_e, id: string, data: string) => {
  ptySessions.get(id)?.proc.write(data);
});

ipc.handle('sunday:pty:resize', async (_e, id: string, cols: number, rows: number) => {
  try {
    ptySessions.get(id)?.proc.resize(Math.max(20, cols), Math.max(10, rows));
  } catch {
    // resize on a dead pty — ignore
  }
});

ipc.handle('sunday:pty:kill', async (_e, id: string) => {
  try {
    ptySessions.get(id)?.proc.kill();
  } catch {
    // already dead
  }
  ptySessions.delete(id);
});

// ---------------------------------------------------------------- search IPC

export interface SearchResult {
  path: string;
  line: number;
  column: number;
  text: string;
}

const SEARCH_MAX_RESULTS = 200;

function nodeSearchFallback(query: string, dirPath: string, o: SearchOptions = {}): Promise<SearchResult[]> {
  // Pure-Node recursive search used when ripgrep is unavailable.
  // Skips binary files, node_modules, .git, and dist folders.
  return (async () => {
    const results: SearchResult[] = [];
    const skip = new Set(['node_modules', '.git', 'dist', 'dist-electron', '.hg', '__pycache__']);
    const re = searchRegExp(query, o);
    async function walk(dir: string): Promise<void> {
      if (results.length >= SEARCH_MAX_RESULTS) return;
      let names: string[];
      try {
        names = await fs.readdir(dir);
      } catch {
        return;
      }
      for (const name of names) {
        if (results.length >= SEARCH_MAX_RESULTS) return;
        if (skip.has(name)) continue;
        const full = path.join(dir, name);
        let st;
        try {
          st = await fs.stat(full);
        } catch {
          continue;
        }
        if (st.isDirectory()) {
          await walk(full);
        } else if (st.isFile() && st.size < 1024 * 1024) {
          let buf;
          try {
            buf = await fs.readFile(full);
          } catch {
            continue;
          }
          if (buf.subarray(0, 8192).includes(0)) continue; // binary
          const text = buf.toString('utf-8');
          const lines = text.split('\n');
          for (let i = 0; i < lines.length; i++) {
            re.lastIndex = 0;
            const m = re.exec(lines[i].replace(/\r$/, ''));
            const idx = m ? m.index : -1;
            if (idx >= 0) {
              results.push({ path: full, line: i + 1, column: idx + 1, text: lines[i].replace(/\r$/, '').slice(0, MAX_LINE_CHARS) });
              if (results.length >= SEARCH_MAX_RESULTS) return;
            }
          }
        }
      }
    }
    await walk(dirPath);
    return results;
  })();
}

/** The rg binary Sunday ships (null in a build without it), found once. */
let bundledRg: string | null | undefined;
function bundledRgPath(): string | null {
  if (bundledRg === undefined) bundledRg = bundledRipgrep(path.join(app.getAppPath(), 'package.json'));
  return bundledRg;
}
let lastSearchEngine: SearchEngine['kind'] | null = null;

/** Plain-object options from the renderer, with only the fields search knows. */
function searchOptions(raw: unknown): SearchOptions {
  const o = (raw ?? {}) as Record<string, unknown>;
  return {
    regex: o.regex === true,
    caseSensitive: o.caseSensitive === true,
    wholeWord: o.wholeWord === true,
    include: typeof o.include === 'string' ? o.include : undefined,
    exclude: typeof o.exclude === 'string' ? o.exclude : undefined,
  };
}

ipc.handle(
  'sunday:search:text',
  async (_e, query: string, dirPath: string, rawOptions?: unknown): Promise<SearchResult[]> => {
    const q = String(query ?? '');
    if (!q.trim() || !dirPath) return [];
    const o = searchOptions(rawOptions);
    const bad = queryError(q, o);
    if (bad) throw new Error(bad);
    // ripgrep (bundled, then PATH): fast and respects .gitignore.
    const found = await searchText(q, dirPath, SEARCH_MAX_RESULTS, bundledRgPath(), o);
    if (found) {
      lastSearchEngine = found.engine.kind;
      return found.results;
    }
    if (globList(o.include).length || globList(o.exclude).length) {
      throw new Error('Files to include and exclude need ripgrep, which is not available.');
    }
    lastSearchEngine = 'node';
    return nodeSearchFallback(q, dirPath, o);
  },
);

// Replace in the folder's files on disk. The renderer changes open files in
// their editors and passes them in skip; the query is checked again here.
ipc.handle(
  'sunday:search:replace',
  async (_e, dirPath: string, query: string, rawOptions: unknown, replacement: string, rawScope?: unknown): Promise<ReplaceResult> => {
    const q = String(query ?? '');
    if (!q.trim() || !dirPath) return { files: [], total: 0, failed: [], open: [] };
    const o = searchOptions(rawOptions);
    const bad = queryError(q, o);
    if (bad) throw new Error(bad);
    const sc = (rawScope ?? {}) as { only?: unknown; skip?: unknown };
    const list = (v: unknown): string[] | undefined => (Array.isArray(v) ? v.filter((p): p is string => typeof p === 'string') : undefined);
    return replaceInFolder(dirPath, q, o, String(replacement ?? ''), { only: list(sc.only), skip: list(sc.skip) }, () =>
      matchingFiles(q, dirPath, bundledRgPath(), o),
    );
  },
);

/** Every file under the workspace, for Go to File (Ctrl+P). Capped. */
const LIST_FILES_MAX = 20000;
ipc.handle('sunday:fs:listFiles', async (_e, dirPath: string): Promise<string[]> => {
  if (!dirPath) return [];
  const fromRg = await listFiles(dirPath, LIST_FILES_MAX, bundledRgPath());
  if (fromRg) return fromRg;
  // No usable ripgrep: a plain walk that skips the usual heavy folders.
  const out: string[] = [];
  const walk = async (dir: string): Promise<void> => {
    if (out.length >= LIST_FILES_MAX) return;
    let entries: import('node:fs').Dirent[];
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      if (out.length >= LIST_FILES_MAX) return;
      if (SEARCH_EXCLUDES.includes(ent.name)) continue;
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) await walk(full);
      else if (ent.isFile()) out.push(full);
    }
  };
  await walk(dirPath);
  return out;
});

/** Which engine the last search used, for the Search view's footer. */
ipc.handle('sunday:search:engine', () => ({ last: lastSearchEngine, bundled: bundledRgPath() !== null }));

// ---------------------------------------------------------------- agent IPC
//
// INTEGRATION WAVE: real wiring — F1 estimator/ledger/budgets, F2 loop
// guard, F4 context cockpit, F5 hybrid search, F6 daemon sessions, F7
// policy, F8 hooks, F9 evidence. Implemented in ./agentBackend.ts.
// NO STUBS below — every handler calls real backend code.

import {
  getRealEstimate,
  getRealUsage,
  realAgentSend,
  resetChatSession,
  cancelChatTurn,
  resumeChatSession,
  currentChatSessionId,
  deleteChatSession,
  approveAgentTool,
  agentWorkdir,
  continueBudget,
  getLoopGuardStatus,
  getContextUsage,
  trackTurn,
  pinFact,
  unpinFact,
  listPins,
  previewCompactionOut,
  hybridSearchOut,
  sessionRewind,
  sessionBranch,
  sessionExport,
  evaluatePolicy,
  listHooksOut,
  evidenceForDiff,
  getAgentTrace,
  type BudgetScope,
} from './agentBackend.js';

// ---------------------------------------------------------------- models and keys
//
// The user's own provider keys (Settings > AI models): encrypted on this
// computer, loaded into the environment before the daemon starts (it
// inherits them), and pushed to a running daemon when they change. The
// renderer only ever learns whether a key is set.
const keyStore = createKeyStore({
  file: path.join(os.homedir(), '.sunday-ide', 'provider-keys.json'),
  env: process.env,
  encryptionAvailable: () => {
    // macOS: the Keychain is part of the system. Asking safeStorage here
    // would open it (a locked keychain blocks the whole app), so it is first
    // used when the user saves a key or a saved key is read at startup.
    if (process.platform === 'darwin') return true;
    try {
      if (!safeStorage.isEncryptionAvailable()) return false;
      // Linux without a secret service falls back to a fixed password
      // ('basic_text'): that is not real protection, so keys are not saved.
      return process.platform !== 'linux' || safeStorage.getSelectedStorageBackend() !== 'basic_text';
    } catch {
      return false;
    }
  },
  encrypt: (plain) => safeStorage.encryptString(plain),
  decrypt: (data) => safeStorage.decryptString(data),
});
let keysLoaded = false;
/** Saved keys into the environment, once, after app ready (safeStorage needs it on Linux). */
function loadProviderKeys(): void {
  if (keysLoaded) return;
  keysLoaded = true;
  try {
    keyStore.load();
  } catch (err) {
    logMainProcessError('provider-keys', err instanceof Error ? err.message : String(err));
  }
}
const geminiModels = new GeminiProvider();

/** The cloud models every picker offers right now (free; paid with the user's own keys). */
async function agentModelOptions(): Promise<AgentModelOption[]> {
  const keys = modelKeysFromEnv();
  const gemini = keys.gemini ? await geminiModels.listModels().catch(() => []) : [];
  return availableAgentModels(keys, gemini);
}

function notifyKeysChanged(): void {
  for (const w of BrowserWindow.getAllWindows()) {
    if (!w.isDestroyed()) w.webContents.send('sunday:keys-changed');
  }
}

/** A running daemon gets the new keys at once (it reads them per request). */
async function pushKeysToDaemon(): Promise<void> {
  try {
    await daemonRpc('daemon/configure', { workspaceRoot: os.homedir(), providerKeys: keyStore.daemonKeys(), bootToken: daemonBootToken() }, 15000);
  } catch {
    // No daemon yet: the next one starts with the environment, keys included.
  }
}

const isKeyProvider = (p: unknown): p is KeyProvider => typeof p === 'string' && (KEY_PROVIDERS as readonly string[]).includes(p);

ipc.handle('sunday:keys:status', async () => {
  loadProviderKeys();
  return keyStore.status();
});
/** Saving goes through the store's checks, then (for Gemini) Google's, then the encrypted save. */
const keyConnectDeps = () => ({ store: keyStore, checkGemini: (k: string) => checkGeminiKey(k), readClipboard: () => clipboard.readText() });
async function afterKeySaved(r: KeySaveResult): Promise<KeySaveResult> {
  if (r.ok) {
    await pushKeysToDaemon();
    notifyKeysChanged();
  }
  return r;
}
ipc.handle('sunday:keys:save', async (_e, provider: unknown, key: unknown) => {
  loadProviderKeys();
  if (!isKeyProvider(provider) || typeof key !== 'string') return { ok: false, error: 'Unknown provider.' };
  return afterKeySaved(await connectKey(keyConnectDeps(), provider, key));
});
/** "Paste key and connect": the clipboard is read here, on click, and its text never goes back. */
ipc.handle('sunday:keys:save-clipboard', async (_e, provider: unknown) => {
  loadProviderKeys();
  if (!isKeyProvider(provider)) return { ok: false, error: 'Unknown provider.' };
  return afterKeySaved(await connectKeyFromClipboard(keyConnectDeps(), provider));
});
ipc.handle('sunday:keys:remove', async (_e, provider: unknown) => {
  loadProviderKeys();
  if (!isKeyProvider(provider)) return keyStore.status();
  const status = keyStore.remove(provider);
  await pushKeysToDaemon();
  notifyKeysChanged();
  return status;
});
ipc.handle('sunday:agent:models', async () => ({ cloud: await agentModelOptions() }));

// F1: real pre-run estimate via ext-agent's estimator.
ipc.handle('sunday:agent:estimate', async (_e, message: string, model?: string) => {
  const e = getRealEstimate(message ?? '', model);
  return { min: e.min, max: e.max, confidence: e.confidence, rationale: e.rationale };
});

// F1: real usage from the ledger + budget tracker.
ipc.handle('sunday:agent:usage', async () => {
  const u = getRealUsage();
  return {
    used: u.used,
    limit: u.limit,
    resetAt: u.resetAt,
    taskSpend: u.taskSpend,
    costPerSuccessfulTask: u.costPerSuccessfulTask,
    pausedScopes: u.pausedScopes,
  };
});

// Activity trace: real per-tool-call timings collected by realAgentSend
// from the daemon's chat/event stream (see agentBackend.ts).
ipc.handle('sunday:agent:trace', async () => getAgentTrace());

// The user clicked Allow on a tool the agent was refused (only a refused one).
ipc.handle('sunday:agent:approveTool', async (_e, tool: unknown) => {
  try {
    return await approveAgentTool(tool);
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
});

// REAL agent send: F1 budget gate → sundayd daemon (AgentLoop with
// F2/F7/F8 inside) → collect turn. Throws real errors when unavailable.
ipc.handle(
  'sunday:agent:send',
  async (
    _e,
    req: {
      message: string;
      mode: string;
      model: string;
      history: { role: string; content: string }[];
      cwd?: string;
    },
  ) => {
    // A local model never leaves the machine; Local-only refuses cloud models.
    const choice = chooseAgentModel(req.model, { cloudModels: cloudModelIds(modelKeysFromEnv(), req.model), localOnly: getLocalOnlyMode() });
    if (!choice.ok) return { content: choice.message, budgetPaused: false, requestsUsed: 0, errorKind: 'local' as const };
    try {
      const r = await realAgentSend({
        message: req.message,
        mode: req.mode ?? 'auto',
        model: daemonModelFor(choice.model, modelKeysFromEnv()),
        ...(choice.privacy ? { privacy: choice.privacy } : {}),
        // The open folder (checked), else a scratch folder: never the IDE's own cwd.
        cwd: agentWorkdir(req.cwd),
      });
      // Engagement: a completed AI task is a real streak-day signal.
      recordAgentTaskCompleted();
      notifyStreakChanged();
      return {
        content: r.content,
        budgetPaused: r.budgetPaused,
        requestsUsed: r.requestsUsed,
        ...(r.approval ? { approval: r.approval } : {}),
      };
    } catch (err) {
      // Honest error — never a mock — said as one plain next step: Sign in,
      // check the connection, restart. No environment variables.
      const msg = err instanceof Error ? err.message : String(err);
      const view = agentErrorView(msg, { packaged: app.isPackaged, local: choice.privacy === 'local-only' });
      return {
        content: view.text,
        budgetPaused: view.kind === 'budget',
        requestsUsed: 0,
        error: msg,
        errorKind: view.kind,
      };
    }
  },
);

// ---------------------------------------------------------------- Sunday Chat window
//
// A plain conversation with Sunday's AI in its own window (like a chat app),
// beside the IDE. Its page (chat.html) has its own small bridge
// (chatPreload.ts) and its own IPC guard: the chat channels answer that
// window only, and it cannot use any IDE channel (those answer the IDE
// window only). Its daemon session is kind 'chat': no tools at all.

let chatWindow: BrowserWindow | null = null;
const CHAT_INDEX_FILE = path.join(__dirname, '../dist', CHAT_PAGE);
const isChatPage = chatPageMatcher({ isDev, devOrigin: DEV_ORIGIN, chatFileUrl: pathToFileURL(CHAT_INDEX_FILE).href });
const chatContents = () => (chatWindow && !chatWindow.isDestroyed() ? chatWindow.webContents : null);
const chatIpc = guardIpc<IpcMainInvokeEvent, IpcMainEvent>(
  ipcMain,
  (event) => isTrustedIpcSender(event, chatContents(), isChatPage),
  (channel, event) => logMainProcessError('ipc-refused', `${channel} from ${event.senderFrame?.url ?? 'a closed frame'}`),
);

function openChatWindow(): void {
  if (chatWindow && !chatWindow.isDestroyed()) {
    if (chatWindow.isMinimized()) chatWindow.restore();
    chatWindow.focus();
    return;
  }
  const win = new BrowserWindow({
    width: 1120,
    height: 820,
    minWidth: 420,
    minHeight: 480,
    title: 'Sunday Chat',
    backgroundColor: savedThemeBackground(),
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'chatPreload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  chatWindow = win;
  win.removeMenu();
  if (isDev) void win.loadURL(`${DEV_ORIGIN}/${CHAT_PAGE}`);
  else void win.loadFile(CHAT_INDEX_FILE);
  // The window never leaves its page: a web link opens in the system browser.
  win.webContents.on('will-navigate', (event, url) => {
    if (isChatPage(url)) return;
    event.preventDefault();
    openWebLink(url);
  });
  win.webContents.on('will-redirect', (details) => {
    if (details.isMainFrame && !isChatPage(details.url)) details.preventDefault();
  });
  win.once('ready-to-show', () => win.show());
  win.on('closed', () => {
    if (chatWindow === win) chatWindow = null;
    // Closing the window ends the conversation; the next one starts fresh.
    void cancelChatTurn();
    resetChatSession();
  });
}

ipc.handle('sunday:chat:open', async () => openChatWindow());

chatIpc.handle('sunday:chat:send', async (e, req: unknown) => {
  const r = (req ?? {}) as { message?: unknown; model?: unknown };
  const msg = chatMessage(r.message);
  if (!msg.ok) return { content: msg.error, errorKind: 'input' };
  const requested = typeof r.model === 'string' ? r.model : 'auto';
  // Settings > Local-only holds here too: never a cloud model when it is on.
  const choice = chooseAgentModel(requested, { cloudModels: cloudModelIds(modelKeysFromEnv(), requested), localOnly: getLocalOnlyMode() });
  if (!choice.ok) return { content: choice.message, errorKind: 'local' };
  try {
    const reply = await realAgentSend({
      message: msg.text,
      mode: 'auto',
      model: daemonModelFor(choice.model, modelKeysFromEnv()),
      ...(choice.privacy ? { privacy: choice.privacy } : {}),
      // No folder: a chat has no tools, and its session starts in Sunday's scratch folder.
      cwd: agentWorkdir(undefined),
      kind: 'chat',
      onDelta: (text) => {
        if (!e.sender.isDestroyed()) e.sender.send('sunday:chat-delta', text);
      },
    });
    return { content: reply.content, budgetPaused: reply.budgetPaused, sessionId: currentChatSessionId() ?? undefined };
  } catch (err) {
    const raw = err instanceof Error ? err.message : String(err);
    const view = agentErrorView(raw, { packaged: app.isPackaged, local: choice.privacy === 'local-only' });
    return { content: view.text, error: raw, errorKind: view.kind, budgetPaused: view.kind === 'budget' };
  }
});
chatIpc.handle('sunday:chat:cancel', async () => cancelChatTurn());

// Saved chats (chatHistory.ts): on this computer only, listed in the chat
// window's sidebar. A chat reopened continues its daemon session.
const chatHistory = createChatHistory({ dir: path.join(os.homedir(), '.sunday-ide', 'chats') });
chatIpc.handle('sunday:chat:list', async () => chatHistory.list());
chatIpc.handle('sunday:chat:search', async (_e, query: unknown) => chatHistory.search(query));
chatIpc.handle('sunday:chat:save', async (_e, req: unknown) => {
  const r = (req ?? {}) as { id?: unknown; messages?: unknown };
  return chatHistory.save({ id: r.id, messages: r.messages, sessionId: currentChatSessionId() ?? undefined });
});
chatIpc.handle('sunday:chat:open-saved', async (_e, id: unknown) => {
  const chat = chatHistory.get(id);
  if (!chat) return null;
  await cancelChatTurn();
  const resumed = chat.sessionId ? await resumeChatSession(chat.sessionId, agentWorkdir(undefined)) : false;
  if (!resumed) resetChatSession();
  return { chat, resumed };
});
chatIpc.handle('sunday:chat:rename', async (_e, id: unknown, title: unknown) => chatHistory.rename(id, title));
chatIpc.handle('sunday:chat:pin', async (_e, id: unknown, pinned: unknown) => chatHistory.setPinned(id, pinned));
chatIpc.handle('sunday:chat:delete', async (_e, id: unknown) => {
  const r = chatHistory.remove(id);
  if (r.sessionId) await deleteChatSession(r.sessionId);
  return r.removed;
});
chatIpc.handle('sunday:chat:new', async () => {
  await cancelChatTurn();
  resetChatSession();
});
chatIpc.handle('sunday:chat:models', async () => ({
  cloud: await agentModelOptions(),
  local: (await listLocalModels().catch(() => [])).map((m) => ({ id: m.id, label: m.label })),
  localOnly: getLocalOnlyMode(),
}));
chatIpc.handle('sunday:chat:access', async () => {
  const [access, status] = await Promise.all([agentAccess(), getAccountStatus(accountDeps).catch(() => ({ signedIn: false as const, user: undefined }))]);
  // The greeting uses the name the account gives (Google's display name).
  const name = status.signedIn ? status.user?.displayName?.replace(/\s+/g, ' ').trim().slice(0, 40) : undefined;
  return { ...access, ...(name ? { name } : {}) };
});
chatIpc.handle('sunday:chat:sign-in', async () => {
  const s = await accountSignIn(accountDeps);
  notifyAccountChanged();
  return s;
});
chatIpc.handle('sunday:chat:settings', async () => readSettings());

// ---------------------------------------------------------------- voice input
// whisper-tiny on this computer (vendor/speech-model, fetched pinned by
// scripts/fetch-speech-model.mjs), in a worker process so a transcription
// never blocks the IDE. It shares onnxruntime-web's WebAssembly with memory
// search's model folder. The microphone is allowed only to Sunday's own
// pages (mediaPermission.ts, set up when the app is ready).
let voiceService: VoiceService | null = null;
function voice(): VoiceService {
  voiceService ??= new VoiceService({
    workerPath: path.join(__dirname, 'speech-worker.cjs'),
    modelDir: app.isPackaged ? path.join(process.resourcesPath, 'speech-model') : path.join(app.getAppPath(), 'vendor', 'speech-model'),
    wasmDir: process.env.SUNDAY_EMBED_MODEL_DIR ?? (app.isPackaged ? path.join(process.resourcesPath, 'embed-model') : path.join(app.getAppPath(), 'vendor', 'embed-model')),
  });
  return voiceService;
}
/** macOS asks the user once before an app may record; elsewhere the OS settings decide. */
async function voicePrepare(): Promise<boolean> {
  if (process.platform !== 'darwin') return true;
  try {
    return await systemPreferences.askForMediaAccess('microphone');
  } catch {
    return false;
  }
}
async function voiceTranscribe(samples: unknown) {
  return voice().transcribe(samples, (await readSettings()).voiceLanguage);
}
ipc.handle('sunday:voice:status', async () => voice().status());
ipc.handle('sunday:voice:prepare', async () => voicePrepare());
ipc.handle('sunday:voice:transcribe', async (_e, samples: unknown) => voiceTranscribe(samples));
chatIpc.handle('sunday:chat:voice-status', async () => voice().status());
chatIpc.handle('sunday:chat:voice-prepare', async () => voicePrepare());
chatIpc.handle('sunday:chat:transcribe', async (_e, samples: unknown) => voiceTranscribe(samples));
app.on('before-quit', () => voiceService?.dispose());

// F1: one-click "continue +N" budget resume (real).
ipc.handle(
  'sunday:budget:continue',
  async (_e, scope: string, n: number) => {
    continueBudget(scope as BudgetScope, n);
    return getRealUsage();
  },
);

// F2: real loop-guard status.
ipc.handle('sunday:loopguard:status', async () => getLoopGuardStatus());

// F4: real context cockpit.
ipc.handle('sunday:context:meter', async () => getContextUsage());
ipc.handle('sunday:context:pin', async (_e, text: string) => pinFact(text));
ipc.handle('sunday:context:unpin', async (_e, id: string) => unpinFact(id));
ipc.handle('sunday:context:pins', async () => listPins());
ipc.handle(
  'sunday:context:compact-preview',
  async (_e, messages: { role: string; content: string }[]) =>
    previewCompactionOut(messages ?? []),
);
ipc.handle(
  'sunday:context:track',
  async (_e, userText: string, assistantText: string) => {
    trackTurn(userText ?? '', assistantText ?? '');
    return getContextUsage();
  },
);

// F5: real hybrid search (falls back to ripgrep when no index — caller handles).
ipc.handle('sunday:search:hybrid', async (_e, query: string, dirPath: string) =>
  hybridSearchOut(dirPath, query),
);

// F6: real daemon session ops.
ipc.handle('sunday:session:rewind', async (_e, sessionId: string, entryId: string) =>
  sessionRewind(sessionId, entryId),
);
ipc.handle(
  'sunday:session:branch',
  async (_e, sessionId: string, entryId?: string, title?: string) =>
    sessionBranch(sessionId, entryId, title),
);
ipc.handle(
  'sunday:session:export',
  async (_e, sessionId: string, format: 'jsonl' | 'markdown') =>
    sessionExport(sessionId, format),
);

// F7: real policy evaluation.
ipc.handle('sunday:policy:evaluate', async (_e, command: string, cwd: string) =>
  evaluatePolicy(command ?? '', cwd ?? process.cwd()),
);

// F8: real hooks list.
ipc.handle('sunday:hooks:list', async (_e, workspaceDir?: string) =>
  listHooksOut(workspaceDir),
);

// F9: real evidence summary for a diff.
ipc.handle('sunday:evidence:get', async (_e, diffText: string, goal: string) =>
  evidenceForDiff(diffText ?? '', goal ?? ''),
);

// ---------------------------------------------------------------- F14/F15 IPC
//
// INTEGRATION WAVE: F14 Local-first Chat (Ollama) + F15 Team Governance
// (org policy bundles). Implemented in ./localOrgBackend.ts. NO STUBS —
// every handler calls real backend code.
import {
  getLocalChatStatus,
  listLocalModels,
  probeLocalChat,
  getLocalOnlyMode,
  setLocalOnlyMode,
  loadOrgPolicySummary,
  isOrgSettingLocked,
  getOrgAuditEvents,
} from './localOrgBackend.js';

// F14: real Ollama status (live /api/tags health check).
ipc.handle('sunday:local:status', async () => getLocalChatStatus());

// F14: real model discovery (live when Ollama is up, static fallback when down).
ipc.handle('sunday:local:models', async () => listLocalModels());

// F14: real capability probe (3 model calls; can take ~30-90s — UI shows progress).
ipc.handle('sunday:local:probe', async () => probeLocalChat());

// F14: local-only privacy toggle (IDE-persisted; UI offers only local models when on).
ipc.handle('sunday:local:privacy', async () => getLocalOnlyMode());
ipc.handle('sunday:local:set-privacy', async (_e, on: boolean) => setLocalOnlyMode(!!on));

// F15: load + signature-verify the active org bundle; honest error reporting.
ipc.handle('sunday:org:load', async (_e, workspaceDir?: string) =>
  loadOrgPolicySummary(workspaceDir),
);

// F15: is this setting key org-locked? Real pattern matching.
ipc.handle('sunday:org:locked', async (_e, key: string, workspaceDir?: string) =>
  isOrgSettingLocked(key, workspaceDir),
);

// F15: recent audit events, newest first. Real JSONL audit trail.
ipc.handle('sunday:org:audit', async (_e, limit?: number) =>
  getOrgAuditEvents(typeof limit === 'number' ? limit : 20),
);

// ---------------------------------------------------------------- OPS IPC
//
// UI WAVE: the "Sunday Ops" view — one visible panel per F that had a
// working backend but no IDE UI. Implemented in ./opsBackend.ts. NO STUBS.

import {
  getRoutePolicies,
  getRoutingRecent,
  listSessions,
  sessionLogEntries,
  getPolicyInfo,
  getHooksConsent,
  getSecurityStatus,
  browserVisualDiff,
  browserScreenshot,
  browserOpen,
  browserA11yScan,
  browserViewportMatrix,
  getScoreboard,
} from './opsBackend.js';

// F3: real route policy table.
ipc.handle('sunday:routing:policies', async () => getRoutePolicies());

// F3: recent routing decisions (honest "unavailable" when the daemon lacks the RPC).
ipc.handle('sunday:routing:recent', async () => getRoutingRecent());

// F6: real daemon session list + event log.
ipc.handle('sunday:session:list', async () => listSessions());
ipc.handle('sunday:session:log', async (_e, sessionId: string) =>
  sessionLogEntries(sessionId),
);

// F7: real tier table + profile matrix + current profile.
ipc.handle('sunday:policy:info', async () => getPolicyInfo());

// F8: real hash-pinned hook consents.
ipc.handle('sunday:hooks:consent', async () => getHooksConsent());

// F10: real firewall config.
ipc.handle('sunday:security:status', async () => getSecurityStatus());

// F11: real browser-verified UI loop.
ipc.handle('sunday:browser:open', async (_e, url: string) => browserOpen(url));
ipc.handle('sunday:browser:screenshot', async () => browserScreenshot());
ipc.handle(
  'sunday:browser:visual-diff',
  async (_e, beforePng: string, afterPng: string, threshold?: number) =>
    browserVisualDiff(beforePng, afterPng, threshold),
);
ipc.handle('sunday:browser:a11y-scan', async () => browserA11yScan());
ipc.handle('sunday:browser:viewport-matrix', async (_e, url: string) =>
  browserViewportMatrix(url),
);

// F12: real eval scoreboard (parsed docs/SCOREBOARD.md).
ipc.handle('sunday:eval:scoreboard', async () => getScoreboard());

// ---------------------------------------------------------------- settings IPC
//
// Persisted at ~/.sunday-ide/settings.json. Wave 3: Editor, Terminal,
// Agent, Appearance groups.

import os from 'node:os';

export interface SundaySettings {
  /** A theme id from src/theme/themes.ts; unknown ids fall back to Sunday Dark. */
  theme: string;
  editorFontSize: number;
  editorFontFamily: string;
  editorTabSize: number;
  editorWordWrap: boolean;
  /** Code overview strip on the right of the editor. */
  editorMinimap: boolean;
  /** Write files a second after typing stops. */
  autoSave: boolean;
  lspServers?: Record<string, string[]>;
  detectLanguageServers?: boolean;
  builtinLanguageServers?: boolean;
  terminalFontSize: number;
  /** One update check ~30s after startup (see docs/PRIVACY.md). */
  checkForUpdatesOnStartup: boolean;
  /** Streak flame in the status bar. */
  showStreak?: boolean;
  /** One "streak at risk" reminder a day. */
  streakReminders?: boolean;
  /** A notice when a daily quest is done or a badge is earned (after agent use). */
  progressNotices?: boolean;
  /** Whisper language code for voice input, or "auto" to detect it. */
  voiceLanguage?: string;
  /** Settings > Agent > Agent browser: the daemon may start Chrome or Edge for the agent. */
  agentBrowser?: boolean;
}

export const DEFAULT_SETTINGS: SundaySettings = {
  theme: 'sunday-dark',
  editorFontSize: 13.5,
  editorFontFamily: "'JetBrains Mono', 'Cascadia Code', ui-monospace, Menlo, Consolas, monospace",
  editorTabSize: 2,
  editorWordWrap: false,
  editorMinimap: true,
  autoSave: false,
  terminalFontSize: 13,
  checkForUpdatesOnStartup: true,
};

const SUNDAY_HOME = path.join(os.homedir(), '.sunday-ide');
const SETTINGS_FILE = path.join(SUNDAY_HOME, 'settings.json');

async function readSettings(): Promise<SundaySettings> {
  try {
    const raw = await fs.readFile(SETTINGS_FILE, 'utf-8');
    const parsed = JSON.parse(raw) as Partial<SundaySettings>;
    return { ...DEFAULT_SETTINGS, ...parsed };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

ipc.handle('sunday:settings:get', async (): Promise<SundaySettings> => {
  return readSettings();
});

ipc.handle(
  'sunday:settings:set',
  async (_e, patch: Partial<SundaySettings>): Promise<SundaySettings> => {
    const current = await readSettings();
    // Which programs Sunday starts is set in settings.json by hand, never by
    // the window (audit item 2): a page that got hold of the bridge could
    // otherwise save a command and then start it.
    const next: SundaySettings = { ...current, ...withoutProgramSettings(patch) };
    await fs.mkdir(SUNDAY_HOME, { recursive: true });
    await fs.writeFile(SETTINGS_FILE, JSON.stringify(next, null, 2), 'utf-8');
    // Every open window applies the change (the IDE and the Chat window), not
    // only the one that saved it.
    for (const w of BrowserWindow.getAllWindows()) {
      if (!w.isDestroyed()) w.webContents.send('sunday:settings-changed', next);
    }
    if (patch.agentBrowser !== undefined && (patch.agentBrowser === true) !== (current.agentBrowser === true)) {
      await applyAgentBrowser(next.agentBrowser === true);
    }
    return next;
  },
);

// ---------------------------------------------------------------- git IPC (Wave 3: source control)
//
// Raw git CLI — no new dependencies. Porcelain parsing lives in
// src/services/gitParse.ts so it stays unit-testable.

import { classifyRepoProbe, parseGitPorcelain, type GitFileChange } from '../src/services/gitParse.js';
import { blameFile, fileLog, fileVersions, GIT_NOT_FOUND, gitRunner, type Revision } from './gitHistory.js';
import { programPath } from './programPath.js';
import { commitDetails, readGraph } from './gitGraph.js';
import { sendHttpRequest, type HttpSendRequest } from './httpClient.js';
import { serializeWorkspace } from '../src/services/workspaceFile.js';
import { discoverTests, runTests, type TestServiceDeps } from './testService.js';
import type { TestFramework } from './testRunners.js';
import { findOnPath as findOnPathIn } from './detectedLanguageServers.js';
import { NotebookKernels, type KernelEvent } from './notebookKernel.js';
import { CREDITS_LINE, noticesPath } from './notices.js';

function gitRun(
  dirPath: string,
  args: string[],
  timeoutMs = 30000,
): Promise<{ ok: boolean; stdout: string; stderr: string; missing?: boolean }> {
  return new Promise((resolve) => {
    const git = programPath('git');
    if (!git) return resolve({ ok: false, stdout: '', stderr: GIT_NOT_FOUND, missing: true });
    execFile(git, ['-C', dirPath, ...args], { timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024 }, (err, stdout, stderr) => {
      const missing = (err as NodeJS.ErrnoException | null)?.code === 'ENOENT';
      resolve({ ok: !err, stdout: stdout ?? '', stderr: (stderr ?? '').trim(), ...(missing ? { missing } : {}) });
    });
  });
}

export interface GitStatusResult {
  isRepo: boolean;
  /**
   * The repository's top folder (null outside a repository). File paths are
   * relative to it, and git commands about them must run there: the open
   * folder may be a folder inside the repository.
   */
  root: string | null;
  branch: string | null;
  staged: GitFileChange[];
  unstaged: GitFileChange[];
  error?: string;
  /** git did not answer (it timed out or failed): whether this is a repository is not known. */
  unknown?: boolean;
}

ipc.handle('sunday:git:status', async (_e, dirPath: string): Promise<GitStatusResult> => {
  if (!dirPath) return { isRepo: false, root: null, branch: null, staged: [], unstaged: [] };
  // Only git's own answer makes a folder "not a repository": a run that timed
  // out on a busy machine is tried once more, then reported as unknown, and
  // Source Control keeps the repository it already showed.
  const probe = async () => {
    const run = await gitRun(dirPath, ['rev-parse', '--is-inside-work-tree', '--show-toplevel'], 15000);
    return run.missing ? ({ kind: 'not-repo' } as const) : classifyRepoProbe(run);
  };
  let inside = await probe();
  if (inside.kind === 'unknown') {
    console.warn(`[git] no answer about ${dirPath} (${inside.error}); trying again`);
    inside = await probe();
  }
  if (inside.kind === 'unknown') return { isRepo: false, unknown: true, root: null, branch: null, staged: [], unstaged: [], error: inside.error };
  if (inside.kind === 'not-repo') return { isRepo: false, root: null, branch: null, staged: [], unstaged: [] };
  const top = inside.top;
  const [branchRes, statusRes] = await Promise.all([
    gitRun(dirPath, ['rev-parse', '--abbrev-ref', 'HEAD'], 5000),
    gitRun(dirPath, ['status', '--porcelain=v1', '-uall']),
  ]);
  const { staged, unstaged } = parseGitPorcelain(statusRes.stdout);
  return {
    isRepo: true,
    // git prints C:/x/y on Windows: use the platform's own spelling.
    root: path.resolve(top),
    branch: branchRes.ok ? branchRes.stdout.trim() || null : null,
    staged,
    unstaged,
    error: statusRes.ok ? undefined : statusRes.stderr,
  };
});

ipc.handle(
  'sunday:git:stage',
  async (_e, dirPath: string, paths: string[]): Promise<{ ok: boolean; error?: string }> => {
    if (!dirPath || paths.length === 0) return { ok: true };
    const r = await gitRun(dirPath, ['add', '--', ...paths]);
    return r.ok ? { ok: true } : { ok: false, error: r.stderr || 'git add failed' };
  },
);

ipc.handle(
  'sunday:git:unstage',
  async (_e, dirPath: string, paths: string[]): Promise<{ ok: boolean; error?: string }> => {
    if (!dirPath || paths.length === 0) return { ok: true };
    const r = await gitRun(dirPath, ['restore', '--staged', '--', ...paths]);
    return r.ok ? { ok: true } : { ok: false, error: r.stderr || 'git restore failed' };
  },
);

ipc.handle(
  'sunday:git:commit',
  async (_e, dirPath: string, message: string): Promise<{ ok: boolean; error?: string }> => {
    const msg = (message ?? '').trim();
    if (!dirPath || !msg) return { ok: false, error: 'Commit message is empty' };
    const r = await gitRun(dirPath, ['commit', '-m', msg]);
    if (r.ok) {
      recordCommitMade(); // engagement: a commit is a streak-day signal
      notifyStreakChanged();
    }
    return r.ok ? { ok: true } : { ok: false, error: r.stderr || 'git commit failed' };
  },
);

ipc.handle(
  'sunday:git:diff',
  async (_e, dirPath: string, filePath: string, staged: boolean): Promise<string> => {
    if (!dirPath || !filePath) return '';
    const args = staged ? ['diff', '--cached', '--', filePath] : ['diff', '--', filePath];
    const r = await gitRun(dirPath, args);
    if (r.ok && r.stdout.trim()) return r.stdout;
    // Untracked file: diff against /dev/null so new files show their content.
    if (!staged) {
      const r2 = await gitRun(dirPath, ['diff', '--no-index', '--', '/dev/null', filePath]);
      return r2.stdout || '';
    }
    return '';
  },
);

// File history for the editor (electron/gitHistory.ts): blame of the text being
// edited, the commits that changed a file, and the file around one commit.
const gitHistoryRun = gitRunner();
ipc.handle('sunday:git:blame', async (_e, filePath: unknown, contents: unknown) => {
  if (typeof filePath !== 'string' || !path.isAbsolute(filePath) || typeof contents !== 'string') {
    return { ok: false, reason: 'error', error: 'Open a saved file to see who changed it.' };
  }
  return blameFile(filePath, contents, gitHistoryRun);
});
ipc.handle('sunday:git:fileLog', async (_e, filePath: unknown) => {
  if (typeof filePath !== 'string' || !path.isAbsolute(filePath)) return { ok: false, reason: 'error', error: 'Open a saved file to see its history.' };
  return fileLog(filePath, gitHistoryRun);
});
ipc.handle('sunday:git:fileVersions', async (_e, filePath: unknown, before: unknown, after: unknown) => {
  const rev = (r: unknown): Revision | null =>
    r && typeof r === 'object' && typeof (r as Revision).sha === 'string' && typeof (r as Revision).path === 'string'
      ? { sha: (r as Revision).sha, path: (r as Revision).path }
      : null;
  if (typeof filePath !== 'string' || !path.isAbsolute(filePath)) return { ok: false, reason: 'error', error: 'No file' };
  return fileVersions(filePath, rev(before), rev(after), gitHistoryRun);
});
ipc.handle('sunday:git:graph', async (_e, folder: unknown, skip: unknown) => {
  if (typeof folder !== 'string' || !path.isAbsolute(folder)) return { ok: false, notRepo: false, error: 'No folder' };
  const from = typeof skip === 'number' && Number.isFinite(skip) && skip >= 0 ? skip : 0;
  return readGraph(folder, gitHistoryRun, from);
});
ipc.handle('sunday:git:commitDetails', async (_e, root: unknown, sha: unknown) => {
  if (typeof root !== 'string' || !path.isAbsolute(root) || typeof sha !== 'string') return { ok: false, notRepo: false, error: 'No commit' };
  return commitDetails(root, sha, gitHistoryRun);
});

// REST Client: a request from a .http file is sent from here, as VS Code's
// REST Client does, so the page's CORS rules do not apply. Only when the
// person clicks Send Request; one request per id, cancellable.
const httpInFlight = new Map<string, AbortController>();
function asHttpRequest(v: unknown): HttpSendRequest | null {
  if (!v || typeof v !== 'object') return null;
  const r = v as Record<string, unknown>;
  if (typeof r.method !== 'string' || typeof r.url !== 'string' || !Array.isArray(r.headers)) return null;
  if (r.body !== undefined && typeof r.body !== 'string') return null;
  const headers: [string, string][] = [];
  for (const h of r.headers as unknown[]) {
    if (!Array.isArray(h) || h.length !== 2 || typeof h[0] !== 'string' || typeof h[1] !== 'string') return null;
    headers.push([h[0], h[1]]);
  }
  return { method: r.method, url: r.url, headers, body: r.body as string | undefined };
}
ipc.handle('sunday:http:send', async (_e, id: unknown, req: unknown) => {
  const request = asHttpRequest(req);
  if (typeof id !== 'string' || !id || id.length > 100 || !request) return { ok: false, error: 'Not a request', timeMs: 0 };
  httpInFlight.get(id)?.abort();
  const controller = new AbortController();
  httpInFlight.set(id, controller);
  try {
    return await sendHttpRequest(request, { signal: controller.signal });
  } finally {
    if (httpInFlight.get(id) === controller) httpInFlight.delete(id);
  }
});
ipc.handle('sunday:http:cancel', async (_e, id: unknown) => {
  if (typeof id === 'string') httpInFlight.get(id)?.abort();
});

// Test Explorer (electron/testService.ts): list and run the folder's tests with
// its own runners. The saved PATH is used, so a runner installed while Sunday
// is open counts; vitest/jest run on the Node.js on PATH, else Sunday's runtime.
async function testDeps(): Promise<TestServiceDeps> {
  const pathValue = process.platform === 'win32' ? await freshWindowsPath() : (process.env.PATH ?? process.env.Path ?? '');
  const isFile = (p: string): boolean => { try { return statSync(p).isFile(); } catch { return false; } };
  const which = (name: string): string | null =>
    findOnPathIn(name, { path: pathValue, pathext: process.env.PATHEXT, platform: process.platform, isFile });
  const node = which('node');
  return {
    fs: {
      read: (f) => { try { return statSync(f).size < 20_000_000 ? readFileSync(f, 'utf8') : null; } catch { return null; } },
      list: (d) => { try { return readdirSync(d); } catch { return []; } },
      isFile,
    },
    which,
    node: node ? { command: node, env: {} } : { command: process.execPath, env: { ELECTRON_RUN_AS_NODE: '1' } },
    env: withEnv(process.env, pathOverride(process.env, pathValue)),
    platform: process.platform,
  };
}
ipc.handle('sunday:tests:discover', async (_e, root: unknown) => {
  if (typeof root !== 'string' || !path.isAbsolute(root)) return { frameworks: [], tests: [], problems: [] };
  return discoverTests(root, await testDeps());
});
ipc.handle('sunday:tests:run', async (_e, root: unknown, framework: unknown, only: unknown) => {
  const frameworks: TestFramework[] = ['vitest', 'jest', 'pytest', 'go'];
  if (typeof root !== 'string' || !path.isAbsolute(root) || !frameworks.includes(framework as TestFramework)) {
    return { tests: [], output: '', exitCode: null, error: 'Nothing to run' };
  }
  const sel =
    only && typeof only === 'object' && typeof (only as { file?: unknown }).file === 'string' && path.isAbsolute((only as { file: string }).file)
      ? { file: (only as { file: string }).file, name: typeof (only as { name?: unknown }).name === 'string' ? (only as { name: string }).name : undefined }
      : undefined;
  const result = await runTests(root, framework as TestFramework, await testDeps(), sel);
  // Proficiency rank: a test that goes from failing to passing, or a new
  // test that passes, earns points (electron/streakService.ts).
  if (result.tests.length > 0) {
    recordTestOutcomes(root, result.tests);
    notifyStreakChanged();
  }
  return result;
});

// Notebooks (electron/notebookKernel.ts): each open .ipynb gets its own Python
// process, started on the first run with the Python on the saved PATH (no
// Jupyter needed). Outputs stream to the window as they come.
const notebookKernels = new NotebookKernels(
  async () => {
    const pathValue = process.platform === 'win32' ? await freshWindowsPath() : (process.env.PATH ?? process.env.Path ?? '');
    const isFile = (p: string): boolean => { try { return statSync(p).isFile(); } catch { return false; } };
    return {
      which: (name: string) => findOnPathIn(name, { path: pathValue, pathext: process.env.PATHEXT, platform: process.platform, isFile }),
      env: withEnv(process.env, pathOverride(process.env, pathValue)),
      platform: process.platform,
    };
  },
  (notebookPath, ev: KernelEvent) => mainWindow?.webContents.send('sunday:notebook-event', { path: notebookPath, ...ev }),
);
const isNotebookPath = (p: unknown): p is string => typeof p === 'string' && path.isAbsolute(p) && /\.ipynb$/i.test(p);
ipc.handle('sunday:notebook:run', async (_e, notebookPath: unknown, cellId: unknown, code: unknown) => {
  if (!isNotebookPath(notebookPath) || typeof cellId !== 'string' || typeof code !== 'string' || code.length > 2_000_000) {
    return { status: 'error', executionCount: null, error: 'Nothing to run' };
  }
  return (await notebookKernels.get(notebookPath)).run(cellId, code);
});
ipc.handle('sunday:notebook:interrupt', (_e, notebookPath: unknown) =>
  isNotebookPath(notebookPath) ? (notebookKernels.existing(notebookPath)?.interrupt() ?? { restarted: false }) : { restarted: false },
);
ipc.handle('sunday:notebook:restart', async (_e, notebookPath: unknown) => {
  if (!isNotebookPath(notebookPath)) return { ok: false, error: 'Not a notebook' };
  return (await notebookKernels.get(notebookPath)).restart();
});
ipc.handle('sunday:notebook:shutdown', (_e, notebookPath: unknown) => {
  if (isNotebookPath(notebookPath)) notebookKernels.shutdown(notebookPath);
});
app.on('before-quit', () => notebookKernels.shutdownAll());

// ---------------------------------------------------------------- extensions IPC (Wave 3)
//
// Open VSX registry browsing + VSIX install into ~/.sunday-ide/extensions.
// NOTE: there is no extension host yet — installed extensions are inert
// until the host lands (follow-up). This wave ships the full UI +
// install/uninstall mechanics.

const EXTENSIONS_DIR = path.join(SUNDAY_HOME, 'extensions');
const EXT_MANIFEST = 'sunday-ext.json';

/** Icons as data: URLs (the page shows no remote images), cached for the session. */
// Open VSX icons, a few at a time; a failure that may pass is tried again later.
const fetchExtensionIcon = createIconFetcher({
  load: async (url: string): Promise<IconLoad> => {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15_000);
    try {
      const res = await fetch(url, { headers: { 'User-Agent': 'SundayIDE/1.0' }, signal: controller.signal });
      if (!res.ok) return { data: null, retry: res.status >= 500 || res.status === 429 };
      if (Number(res.headers.get('content-length') ?? '0') > MAX_ICON_BYTES) return { data: null, retry: false };
      return { data: imageDataUrl(new Uint8Array(await res.arrayBuffer()), res.headers.get('content-type')), retry: false };
    } catch {
      return { data: null, retry: true };
    } finally {
      clearTimeout(timeout);
    }
  },
});

/** The icon an installed extension ships, from its own folder, as a data: URL. */
async function installedExtensionIcon(installDir: string): Promise<string | null> {
  try {
    const dir = extensionPackageDir(installDir);
    if (!dir) return null;
    const pkg: unknown = JSON.parse(await fs.readFile(path.join(dir, 'package.json'), 'utf-8'));
    const file = localIconPath(dir, pkg);
    if (!file) return null;
    const stat = await fs.stat(file);
    if (!stat.isFile() || stat.size > MAX_ICON_BYTES) return null;
    return imageDataUrl(await fs.readFile(file), imageTypeForFile(file));
  } catch {
    return null;
  }
}

ipc.handle('sunday:extensions:search', async (_e, query: string): Promise<OpenVsxExtension[]> => {
  // No query: the most downloaded, as VS Code's view shows popular ones.
  const url = openVsxSearchUrl(typeof query === 'string' ? query : '');
  // Audit M4: the fetch had no timeout — a stalled registry could hang
  // the search (and the install below) indefinitely.
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15_000);
  try {
    const res = await fetch(url, { headers: { 'User-Agent': 'SundayIDE/1.0' }, signal: controller.signal });
    if (!res.ok) return [];
    const json: unknown = await res.json();
    return parseOpenVsxSearch(json);
  } catch {
    return [];
  } finally {
    clearTimeout(timeout);
  }
});

ipc.handle('sunday:extensions:list', async (): Promise<InstalledExtension[]> => {
  try {
    const names = await fs.readdir(EXTENSIONS_DIR);
    const out: InstalledExtension[] = [];
    for (const name of names) {
      try {
        const raw = await fs.readFile(path.join(EXTENSIONS_DIR, name, EXT_MANIFEST), 'utf-8');
        const ext = JSON.parse(raw) as InstalledExtension;
        out.push({ ...ext, iconData: await installedExtensionIcon(path.join(EXTENSIONS_DIR, name)) });
      } catch {
        // not a Sunday-managed extension dir — skip
      }
    }
    out.sort((a, b) => a.displayName.localeCompare(b.displayName, undefined, { sensitivity: 'base' }));
    return out;
  } catch {
    return [];
  }
});

ipc.handle(
  'sunday:extensions:install',
  async (_e, ext: OpenVsxExtension): Promise<{ ok: boolean; error?: string }> => {
    if (!ext || !ext.id || !ext.downloadUrl) return { ok: false, error: 'Invalid extension' };
    const targetDir = path.join(EXTENSIONS_DIR, ext.id);
    const tmpFile = path.join(os.tmpdir(), `sunday-ext-${Date.now()}.vsix`);
    try {
      // Audit M4: stream the VSIX to disk with a hard size cap and a
      // timeout. The old code buffered the whole download via
      // arrayBuffer() with no cap and no timeout — a huge or hostile
      // registry response could blow up main-process memory or hang
      // the install forever.
      const MAX_VSIX_BYTES = 200 * 1024 * 1024;
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 120_000);
      try {
        const res = await fetch(ext.downloadUrl, {
          headers: { 'User-Agent': 'SundayIDE/1.0' },
          signal: controller.signal,
        });
        if (!res.ok) return { ok: false, error: `Download failed (${res.status})` };
        if (!res.body) return { ok: false, error: 'Download failed (empty response body)' };
        const { createWriteStream } = await import('node:fs');
        const out = createWriteStream(tmpFile);
        let streamError: Error | null = null;
        out.on('error', (e: Error) => {
          streamError = e;
        });
        const reader = res.body.getReader();
        let total = 0;
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          total += value.byteLength;
          if (total > MAX_VSIX_BYTES) {
            await reader.cancel().catch(() => {});
            out.destroy();
            return { ok: false, error: 'Extension package is too large (>200MB) — install refused' };
          }
          if (!out.write(Buffer.from(value))) {
            // Wait for drain — or for the stream to die, in which case
            // the streamError check below bails out of the loop.
            await new Promise<void>((resolve) => {
              out.once('drain', resolve);
              out.once('error', () => resolve());
            });
          }
          if (streamError) throw streamError;
        }
        await new Promise<void>((resolve) => out.end(() => resolve()));
        if (streamError) throw streamError;
      } finally {
        clearTimeout(timeout);
      }
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const AdmZip = require('adm-zip') as new (p: string) => {
        extractAllTo(d: string, o: boolean): void;
        getEntries(): { entryName: string }[];
      };
      const zip = new AdmZip(tmpFile);
      // Zip-slip guard (audit M4): every entry must resolve INSIDE the
      // target dir before anything is extracted.
      const targetRoot = path.resolve(targetDir);
      for (const entry of zip.getEntries()) {
        const dest = path.resolve(targetRoot, entry.entryName);
        if (dest !== targetRoot && !dest.startsWith(targetRoot + path.sep)) {
          return { ok: false, error: `Unsafe path in extension package: ${entry.entryName}` };
        }
      }
      await fs.mkdir(targetDir, { recursive: true });
      zip.extractAllTo(targetDir, true);
      const { iconData: _icon, ...listed } = ext as InstalledExtension;
      void _icon;
      const manifest: InstalledExtension = {
        ...listed,
        enabled: true,
        installedAt: new Date().toISOString(),
      };
      await fs.writeFile(path.join(targetDir, EXT_MANIFEST), JSON.stringify(manifest, null, 2), 'utf-8');
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    } finally {
      try {
        await fs.unlink(tmpFile);
      } catch {
        // best effort
      }
    }
  },
);

ipc.handle(
  'sunday:extensions:uninstall',
  async (_e, id: string): Promise<{ ok: boolean; error?: string }> => {
    if (!id) return { ok: false, error: 'Invalid extension id' };
    try {
      await fs.rm(path.join(EXTENSIONS_DIR, id), { recursive: true, force: true });
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  },
);

ipc.handle('sunday:extensions:icon', async (_e, url: unknown): Promise<string | null> =>
  isOpenVsxIconUrl(url) ? fetchExtensionIcon(url) : null,
);

ipc.handle('sunday:extensions:setEnabled', async (_e, id: string, enabled: boolean) => {
  if (!id) return;
  const manifestPath = path.join(EXTENSIONS_DIR, id, EXT_MANIFEST);
  try {
    const raw = await fs.readFile(manifestPath, 'utf-8');
    const manifest = JSON.parse(raw) as InstalledExtension;
    manifest.enabled = enabled;
    await fs.writeFile(manifestPath, JSON.stringify(manifest, null, 2), 'utf-8');
  } catch {
    // missing manifest — ignore
  }
});

// What the enabled extensions add without running code: colour themes,
// snippets, languages and their settings, and TextMate grammars. Read fresh
// on each call; the renderer asks again after an install, uninstall or
// enable change. Files outside an extension's own folder are refused (see
// extensionContributions.ts).
ipc.handle('sunday:extensions:contributions', async (): Promise<ExtensionContributions> => {
  let names: string[] = [];
  try {
    names = await fs.readdir(EXTENSIONS_DIR);
  } catch {
    names = [];
  }
  const sources: ExtensionSource[] = [];
  for (const name of names.sort()) {
    const installDir = path.join(EXTENSIONS_DIR, name);
    try {
      const meta = JSON.parse(await fs.readFile(path.join(installDir, EXT_MANIFEST), 'utf-8')) as Partial<InstalledExtension>;
      if (meta.enabled === false) continue;
      const dir = extensionPackageDir(installDir);
      if (dir) sources.push({ id: typeof meta.id === 'string' && meta.id ? meta.id : name, dir });
    } catch {
      // not a Sunday-managed extension folder
    }
  }
  return readContributions(sources);
});

// The Oniguruma regex engine (vscode-oniguruma, MIT) that TextMate grammars
// need, as WebAssembly bytes. Sent over IPC because the packaged renderer is
// a file:// page, where fetch() cannot read files.
ipc.handle('sunday:extensions:onigWasm', async (): Promise<Uint8Array | null> => {
  try {
    const resolvePaths = createRequire(path.join(app.getAppPath(), 'package.json')).resolve.paths;
    const dir = findPackageDir('vscode-oniguruma', (p) => resolvePaths(p) ?? [], existsSync);
    return new Uint8Array(await fs.readFile(path.join(dir, 'release', 'onig.wasm')));
  } catch {
    return null;
  }
});

// ---------------------------------------------------------------- extension host IPC
//
// Real extension host: scans + activates installed extensions, runs their
// contributed commands. vscode window.* bridge calls land back here and are
// forwarded to the renderer (toast/input/quickpick) via webContents events.

import { extHostRpc, setExtensionHostNotifier } from './extensionHostManager.js';

setExtensionHostNotifier(async (method, params) => {
  if (!mainWindow) return null;
  if (method === 'window.showMessage') {
    mainWindow.webContents.send('sunday:ext:message', params);
    return null;
  }
  if (method === 'window.outputAppend' || method === 'window.outputShow' || method === 'window.outputClear') {
    mainWindow.webContents.send('sunday:ext:output', { method, ...params });
    return null;
  }
  if (method === 'window.statusBar') {
    mainWindow.webContents.send('sunday:ext:statusbar', params);
    return null;
  }
  if (method === 'window.showTextDocument') {
    mainWindow.webContents.send('sunday:ext:open', params);
    return null;
  }
  return null;
});

ipc.handle('sunday:extensions:hostScan', async () => {
  try {
    return await extHostRpc('extHost/scan', {});
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
});

ipc.handle('sunday:extensions:hostActivate', async (_e, rootPath: string | null) => {
  try {
    return await extHostRpc('extHost/activateAll', {
      roots: rootPath ? [rootPath] : [],
      config: {},
    });
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
});

ipc.handle('sunday:extensions:executeCommand', async (_e, id: string, args: unknown[]) => {
  return extHostRpc('extHost/executeCommand', { id, args: args ?? [] });
});

// ---------------------------------------------------------------- debug IPC (js-debug over DAP)
//
// Breakpoints, stepping, call stack and variables through Microsoft's
// js-debug (electron/debugManager.ts). The server and the debuggee run on a
// real Node: `node` from PATH when installed, otherwise Electron's own Node
// (ELECTRON_RUN_AS_NODE), so debugging works on machines without Node.

let debugSession: DebugSession | null = null;
let plainRun: ChildProcess | null = null;

/**
 * Folder with the local embedding model for meaning-based memory search
 * (scripts/fetch-embed-model.mjs). Set once here so the Memory panel and
 * the daemon, which inherits this environment, read the same folder.
 * An inherited value wins, so a test run can point elsewhere.
 */
process.env.SUNDAY_EMBED_MODEL_DIR ??= app.isPackaged
  ? path.join(process.resourcesPath, 'embed-model')
  : path.join(app.getAppPath(), 'vendor', 'embed-model');

// ---------------------------------------------------------------- agent browser
// browserd (bundled as dist-electron/browserd.cjs, started by the daemon)
// drives the Chrome or Edge already installed through playwright-core, and
// scans pages with axe-core: both ship in resources/browser-runtime
// (scripts/copy-browser-runtime.mjs). The daemon and browserd inherit these.
const browserRuntimeDir = app.isPackaged
  ? path.join(process.resourcesPath, 'browser-runtime')
  : path.join(app.getAppPath(), 'vendor', 'browser-runtime');
process.env.SUNDAY_PLAYWRIGHT_CORE ??= path.join(browserRuntimeDir, 'playwright-core');
process.env.SUNDAY_AXE_CORE ??= path.join(browserRuntimeDir, 'axe-core');

/**
 * Settings > Agent > Agent browser, off until the user turns it on. The next
 * daemon starts with it; a running one is told now (turning it on carries the
 * boot token; turning it off also closes the browser).
 */
async function applyAgentBrowser(on: boolean): Promise<void> {
  if (!setDaemonBrowserEnabled(on)) return;
  try {
    await daemonRpc('daemon/configure', { workspaceRoot: os.homedir(), browserEnabled: on, bootToken: daemonBootToken() }, 15000);
  } catch (e) {
    console.error(`[agent browser] could not update the daemon: ${e instanceof Error ? e.message : String(e)}`);
  }
}

function jsDebugEntry(): string {
  return app.isPackaged
    ? path.join(process.resourcesPath, 'js-debug', 'src', 'dapDebugServer.js')
    : path.join(app.getAppPath(), 'vendor', 'js-debug', 'src', 'dapDebugServer.js');
}

function stopDebugSession(): void {
  const s = debugSession;
  debugSession = null;
  void s?.stop();
  try {
    plainRun?.kill();
  } catch {
    // already gone
  }
  plainRun = null;
}

function sendDebugEvent(ev: DebugEvent): void {
  mainWindow?.webContents.send('sunday:debug-event', ev);
  if (ev.type === 'output') {
    mainWindow?.webContents.send('sunday:debug-output', { stream: ev.category === 'stderr' ? 'stderr' : 'stdout', text: ev.text });
  }
  if (ev.type === 'terminated') {
    mainWindow?.webContents.send('sunday:debug-exit', { exitCode: ev.error ? -1 : 0, error: ev.error });
  }
}

/**
 * "Run" on a machine without Node.js: the IDE binary as plain Node
 * (ELECTRON_RUN_AS_NODE, as the language servers run). Not utilityProcess:
 * that one stays alive after the program finishes, so the run never ended.
 * No breakpoints in this mode.
 */
function runWithoutNode(cwd: string, program: string, args: string[]): void {
  const proc = spawn(process.execPath, [path.resolve(cwd || '.', program), ...args], {
    cwd: cwd || undefined,
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', FORCE_COLOR: '0' },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  proc.on('error', (err) => sendDebugEvent({ type: 'output', category: 'stderr', text: `${String(err)}\n` }));
  plainRun = proc;
  proc.stdout?.on('data', (d: Buffer) => sendDebugEvent({ type: 'output', category: 'stdout', text: d.toString('utf-8') }));
  proc.stderr?.on('data', (d: Buffer) => sendDebugEvent({ type: 'output', category: 'stderr', text: d.toString('utf-8') }));
  proc.on('exit', (code) => {
    if (plainRun !== proc) return;
    plainRun = null;
    sendDebugEvent({ type: 'exited', exitCode: code ?? -1 });
    sendDebugEvent({ type: 'terminated' });
  });
}

/** Shown when Debug cannot use Sunday's own runtime for a program, so Node.js is needed. */
function needsNodeMessage(reason: string): string {
  return `${reason} Install Node.js from https://nodejs.org and restart Sunday to debug it. "Run" works without it.`;
}

/** First line of `command --version`, or null when it cannot run (5 s limit). */
function versionLine(command: string): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(command, ['--version'], { timeout: 5_000, windowsHide: true }, (err, stdout) => resolve(err ? null : String(stdout).split(/\r?\n/)[0] ?? null));
  });
}

/** C, C++, Rust and Go with the debugger already installed (electron/nativeDebug.ts). */
async function launchNative(
  cwd: string,
  program: string,
  args: string[],
  opts: { breakpoints?: BreakpointSet[]; noDebug?: boolean },
): Promise<{ ok: boolean; error?: string; runtime?: string }> {
  const target = path.resolve(cwd || '.', program);
  // Windows: the saved PATH, so a debugger or compiler installed while Sunday is open counts.
  const pathValue = process.platform === 'win32' ? await freshWindowsPath() : (process.env.PATH ?? process.env.Path ?? '');
  const isFile = (p: string): boolean => { try { return statSync(p).isFile(); } catch { return false; } };
  const base = { platform: process.platform, path: pathValue, pathext: process.env.PATHEXT, isFile };
  let isDir = false;
  try { isDir = statSync(target).isDirectory(); } catch { /* a missing file is reported by the build or the debugger */ }
  const source = nativeLanguageOf(target);
  // A folder is a Go package; any other non-source program is a built binary.
  const language = source ?? (isDir ? 'go' : 'cpp');
  const found = await findNativeDebugger(language, {
    ...base,
    gdbVersion: versionLine,
    xcrunFind: (tool) => new Promise((resolve) => {
      execFile('xcrun', ['-f', tool], { timeout: 10_000 }, (err, stdout) => resolve(err ? null : String(stdout).trim() || null));
    }),
    goBinDirs: [...(process.env.GOPATH ?? '').split(path.delimiter).filter(Boolean).map((d) => path.join(d, 'bin')), path.join(os.homedir(), 'go', 'bin')],
  });
  if (!found.ok) return { ok: false, error: found.error };
  const childEnv = pathOverride(process.env, pathValue);
  let runProgram = target;
  let runCwd = isDir ? target : cwd || path.dirname(target);
  if (source) {
    const outDir = path.join(os.tmpdir(), 'sunday-run');
    try { mkdirSync(outDir, { recursive: true }); } catch { /* the compiler reports it */ }
    const plan = planDebugBuild(target, source, found.debugger.kind, {
      ...base,
      outDir,
      readFile: (p) => { try { return readFileSync(p, 'utf8'); } catch { return null; } },
      // Compiled by its real path: the one DebugSession sends breakpoints with.
      realpath: (p) => realpathSync.native(p),
    });
    if (!plan.ok) return { ok: false, error: plan.error };
    if (plan.build) {
      const built = await runBuildStep(plan.build, withEnv(process.env, { ...childEnv, ELECTRON_RUN_AS_NODE: null }), (text, category) =>
        sendDebugEvent({ type: 'output', category, text }),
      );
      if (built.code !== 0) {
        return { ok: false, error: `The build failed${built.error ? `: ${built.error}` : built.code === null ? '' : ` (exit code ${built.code})`}. The compiler's output is in the Debug Console.` };
      }
    }
    runProgram = plan.program;
    runCwd = plan.cwd;
  }
  // The folder the user opened, for mapping the debugger's real paths back to open tabs.
  const sessionCwd = isDir ? target : cwd || path.dirname(target);
  return startDebugSession(
    new DebugSession({
      adapter: 'native',
      native: { debugger: found.debugger, launch: nativeLaunchArgs(found.debugger.kind, runProgram, runCwd, args) },
      serverEntry: '',
      serverRuntime: '',
      program: runProgram,
      cwd: sessionCwd,
      args,
      breakpoints: opts.noDebug ? [] : opts.breakpoints ?? [],
      noDebug: !!opts.noDebug,
      runtimeEnv: { ...childEnv, ELECTRON_RUN_AS_NODE: null },
    }),
    found.debugger.kind,
  );
}

ipc.handle(
  'sunday:debug:launch',
  async (
    _e,
    cwd: string,
    program: string,
    args: string[],
    opts?: { breakpoints?: BreakpointSet[]; noDebug?: boolean; kind?: 'node' | 'python' | 'native' },
  ): Promise<{ ok: boolean; error?: string; runtime?: string }> => {
    if (!program) return { ok: false, error: 'No program to launch' };
    stopDebugSession();
    if (opts?.kind === 'native') return launchNative(cwd, program, args ?? [], opts);
    if (opts?.kind === 'python') {
      // debugpy from the user's own Python; nothing is downloaded.
      const py = await findPythonForDebug();
      if (!py.ok) return { ok: false, error: py.error };
      return startDebugSession(
        new DebugSession({
          adapter: 'debugpy',
          python: py.python,
          serverEntry: '',
          serverRuntime: '',
          program,
          cwd: cwd || undefined,
          args: args ?? [],
          breakpoints: opts?.breakpoints ?? [],
          noDebug: !!opts?.noDebug,
          runtimeEnv: { ELECTRON_RUN_AS_NODE: null },
        }),
        'python',
      );
    }
    const node = findOnPath('node');
    if (!node && opts?.noDebug) {
      try {
        runWithoutNode(cwd, program, args ?? []);
        return { ok: true, runtime: 'electron' };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    }
    // Without Node.js, debug on Sunday's own runtime through a small wrapper:
    // js-debug clears ELECTRON_RUN_AS_NODE for the program, the wrapper sets it.
    let runtimeExecutable = node;
    if (!runtimeExecutable) {
      const argv = [path.resolve(cwd || '.', program), ...(args ?? [])];
      const unsafe = process.platform === 'win32' ? cmdUnsafeArg(argv) : null;
      if (unsafe !== null) {
        return {
          ok: false,
          error: needsNodeMessage(
            `No Node.js was found on PATH, and Sunday's own runtime cannot be given ${unsafe ? `"${unsafe}"` : 'an empty argument'} on Windows.`,
          ),
        };
      }
      try {
        runtimeExecutable = ensureNodeShim(path.join(app.getPath('userData'), 'runtime'));
      } catch (err) {
        return { ok: false, error: needsNodeMessage(`No Node.js was found on PATH (${err instanceof Error ? err.message : String(err)}).`) };
      }
    }
    return startDebugSession(
      new DebugSession({
        serverEntry: jsDebugEntry(),
        serverRuntime: process.execPath,
        program,
        cwd: cwd || undefined,
        args: args ?? [],
        breakpoints: opts?.breakpoints ?? [],
        noDebug: !!opts?.noDebug,
        runtimeExecutable,
        // The IDE runs with it set for its child processes; the program must not
        // (the wrapper sets it again for Sunday's own runtime).
        runtimeEnv: { ELECTRON_RUN_AS_NODE: null },
      }),
      node ? 'node' : 'electron',
    );
  },
);

async function startDebugSession(
  session: DebugSession,
  runtime: 'node' | 'electron' | 'python' | NativeDebuggerKind,
): Promise<{ ok: boolean; error?: string; runtime?: string }> {
  debugSession = session;
  session.on('event', (ev: DebugEvent) => {
    sendDebugEvent(ev);
    if (ev.type === 'terminated' && debugSession === session) debugSession = null;
  });
  try {
    await session.start();
    return { ok: true, runtime };
  } catch (err) {
    if (debugSession === session) debugSession = null;
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

ipc.handle('sunday:debug:control', async (_e, cmd: DebugControl) => {
  if (!['continue', 'next', 'stepIn', 'stepOut', 'pause'].includes(cmd)) return;
  await debugSession?.control(cmd).catch(() => undefined);
});

ipc.handle('sunday:debug:variables', async (_e, ref: number): Promise<DebugVariable[]> => {
  return (await debugSession?.variables(Number(ref)).catch(() => [])) ?? [];
});

ipc.handle('sunday:debug:frameVariables', async (_e, frameId: number) => {
  return (await debugSession?.frameVariables(Number(frameId)).catch(() => null)) ?? { scope: '', variables: [] };
});

ipc.handle('sunday:debug:setBreakpoints', async (_e, file: string, breakpoints: unknown) => {
  await debugSession?.setBreakpoints(String(file), normalizeBreakpoints(breakpoints)).catch(() => undefined);
});

// Run Dev Server: the web project (package.json with a dev tool and a dev script) a file belongs to.
ipc.handle('sunday:run:webProject', (_e, filePath: unknown, root: unknown): WebProject | null => {
  if (typeof filePath !== 'string' || !path.isAbsolute(filePath)) return null;
  return findWebProject(filePath, typeof root === 'string' && path.isAbsolute(root) ? root : null, {
    readFile: (p) => { try { return statSync(p).size < 1_000_000 ? readFileSync(p, 'utf8') : null; } catch { return null; } },
    list: (d) => { try { return readdirSync(d); } catch { return []; } },
  });
});

// Run File: plan the compile-and-run command for the open file (PATH only, no downloads).
ipc.handle('sunday:run:plan', async (_e, filePath: unknown, language: unknown): Promise<RunPlan> => {
  if (typeof filePath !== 'string' || typeof language !== 'string' || !path.isAbsolute(filePath)) {
    return { ok: false, language: String(language), reason: 'unsupported', message: 'Open a saved file to run it.' };
  }
  const outDir = path.join(os.tmpdir(), 'sunday-run');
  try { mkdirSync(outDir, { recursive: true }); } catch { /* the compiler reports it */ }
  return planRun(filePath, language, {
    platform: process.platform,
    // Windows: the saved PATH, so a compiler installed while Sunday is open counts.
    path: process.platform === 'win32' ? await freshWindowsPath() : (process.env.PATH ?? process.env.Path ?? ''),
    pathext: process.env.PATHEXT,
    isFile: (p) => { try { return statSync(p).isFile(); } catch { return false; } },
    outDir,
  });
});

// Format Document for Python: Ruff, shipped in resources/ruff (scripts/fetch-ruff.mjs),
// else a ruff on PATH. electron/ruffFormat.ts runs it on stdin and never rejects.
function bundledRuffDir(): string {
  return app.isPackaged ? path.join(process.resourcesPath, 'ruff') : path.join(app.getAppPath(), 'vendor', 'ruff');
}
ipc.handle('sunday:format:python', async (_e, filePath: unknown, text: unknown): Promise<RuffFormatResult> => {
  if (typeof text !== 'string') return { ok: false, error: 'nothing to format' };
  // The saved PATH is read only when no Ruff is bundled (it starts reg.exe twice on Windows).
  const ruff = await findRuff(
    bundledRuffDir(),
    {
      platform: process.platform,
      pathext: process.env.PATHEXT,
      isFile: (p) => { try { return statSync(p).isFile(); } catch { return false; } },
    },
    async () => (process.platform === 'win32' ? freshWindowsPath() : (process.env.PATH ?? process.env.Path ?? '')),
  );
  return ruffFormat(text, typeof filePath === 'string' ? filePath : '', { ruff });
});

// Format Document for web files (JS, TS, CSS, HTML, JSON, Markdown, YAML, ...):
// Prettier, shipped in resources/lang-servers (scripts/fetch-lang-servers.mjs)
// and run in a worker process (electron/prettierFormat.ts). Made on first use,
// after the user data folder is final.
let prettierService: PrettierService | null = null;
function prettier(): PrettierService {
  if (!prettierService) {
    const dir = app.isPackaged ? path.join(process.resourcesPath, 'lang-servers') : path.join(app.getAppPath(), 'vendor', 'lang-servers');
    const bundled = path.join(dir, 'node_modules', 'prettier', 'index.mjs');
    prettierService = new PrettierService({
      workerPath: path.join(__dirname, 'prettier-worker.cjs'),
      bundledPrettier: existsSync(bundled) ? bundled : null,
      allowedFile: path.join(app.getPath('userData'), 'prettier-allowed-folders.json'),
    });
  }
  return prettierService;
}
ipc.handle('sunday:format:prettier', async (_e, filePath: unknown, text: unknown): Promise<PrettierFormatResult> => {
  if (typeof text !== 'string' || typeof filePath !== 'string' || !path.isAbsolute(filePath)) return { kind: 'unsupported' };
  return prettier().format(filePath, text);
});
/**
 * A project tool (Prettier, ESLint) would run the project's own code: the user
 * decides, in a dialog main shows itself, so nothing else can grant it.
 */
async function askToRunProjectCode(message: string, detail: string): Promise<boolean> {
  const buttons = ['Allow', 'Cancel'];
  if (testDialogs) {
    const scripted = testDialogs.ask?.shift();
    return scripted !== undefined && buttons.indexOf(scripted) === 0;
  }
  if (!mainWindow) return false;
  const { response } = await dialog.showMessageBox(mainWindow, {
    type: 'warning',
    title: 'Sunday',
    message,
    detail,
    buttons,
    defaultId: 1,
    cancelId: 1,
    noLink: true,
  });
  return response === 0;
}
ipc.handle('sunday:format:prettierAllow', async (_e, folder: unknown, reason: unknown): Promise<boolean> => {
  if (typeof folder !== 'string' || !path.isAbsolute(folder)) return false;
  const why = typeof reason === 'string' && reason ? reason : 'runs code';
  const yes = await askToRunProjectCode(
    "Let this project's Prettier setup run code?",
    `${folder}\n\nIts Prettier ${why}. Prettier runs that code with your rights whenever it formats a file in this folder. Allow it only if you trust this project.`,
  );
  if (!yes) return false;
  prettier().allow(folder);
  return true;
});
ipc.handle('sunday:format:prettierForget', () => {
  prettier().forget();
  return true;
});
app.on('before-quit', () => prettierService?.dispose());

// ESLint: the project's own, run in a worker process (electron/eslintService.ts)
// only for folders the user allowed. Made on first use.
let eslintService: EslintService | null = null;
function eslint(): EslintService {
  eslintService ??= new EslintService({
    workerPath: path.join(__dirname, 'eslint-worker.cjs'),
    allowedFile: path.join(app.getPath('userData'), 'eslint-allowed-folders.json'),
  });
  return eslintService;
}
ipc.handle('sunday:lint:eslint', async (_e, filePath: unknown, text: unknown, fix: unknown): Promise<EslintResult> => {
  if (typeof text !== 'string' || typeof filePath !== 'string' || !path.isAbsolute(filePath)) return { kind: 'none' };
  return eslint().lint(filePath, text, fix === true);
});
ipc.handle('sunday:lint:eslintAllow', async (_e, folder: unknown): Promise<boolean> => {
  if (typeof folder !== 'string' || !path.isAbsolute(folder)) return false;
  const yes = await askToRunProjectCode(
    "Let this project's ESLint run?",
    `${folder}\n\nESLint runs the project's own ESLint, its config (eslint.config.js) and its plugins with your rights whenever it checks a file in this folder. Allow it only if you trust this project.`,
  );
  if (!yes) return false;
  eslint().allow(folder);
  return true;
});
ipc.handle('sunday:lint:eslintForget', () => {
  eslint().forget();
  return true;
});
ipc.handle('sunday:lint:eslintRestart', () => {
  eslint().restart();
  return true;
});
app.on('before-quit', () => eslintService?.dispose());

// Stylelint: the project's own, run in a worker process (electron/stylelintService.ts)
// only for folders the user allowed. Made on first use.
let stylelintService: StylelintService | null = null;
function stylelint(): StylelintService {
  stylelintService ??= new StylelintService({
    workerPath: path.join(__dirname, 'stylelint-worker.cjs'),
    allowedFile: path.join(app.getPath('userData'), 'stylelint-allowed-folders.json'),
    // A changed stylelint.config.js gets a new worker (Node keeps one it imported).
    configStamp: (filePath) =>
      stylelintConfigStamp(filePath, {
        exists: (f) => {
          try {
            return statSync(f).isFile();
          } catch {
            return false;
          }
        },
        readText: (f) => {
          try {
            return readFileSync(f, 'utf8');
          } catch {
            return null;
          }
        },
        mtime: (f) => {
          try {
            return statSync(f).mtimeMs;
          } catch {
            return null;
          }
        },
      }),
  });
  return stylelintService;
}
ipc.handle('sunday:lint:stylelint', async (_e, filePath: unknown, text: unknown, fix: unknown): Promise<LintResult> => {
  if (typeof text !== 'string' || typeof filePath !== 'string' || !path.isAbsolute(filePath)) return { kind: 'none' };
  return stylelint().lint(filePath, text, fix === true);
});
ipc.handle('sunday:lint:stylelintAllow', async (_e, folder: unknown): Promise<boolean> => {
  if (typeof folder !== 'string' || !path.isAbsolute(folder)) return false;
  const yes = await askToRunProjectCode(
    "Let this project's Stylelint run?",
    `${folder}\n\nStylelint runs the project's own Stylelint, its config (stylelint.config.js or .stylelintrc), shared configs and plugins with your rights whenever it checks a file in this folder. Allow it only if you trust this project.`,
  );
  if (!yes) return false;
  stylelint().allow(folder);
  return true;
});
ipc.handle('sunday:lint:stylelintForget', () => {
  stylelint().forget();
  return true;
});
ipc.handle('sunday:lint:stylelintRestart', () => {
  stylelint().restart();
  return true;
});
app.on('before-quit', () => stylelintService?.dispose());

// Spell check: Sunday's own cspell-lib in a worker process (electron/spellService.ts).
let spellService: SpellService | null = null;
function spell(): SpellService {
  const langServers = app.isPackaged ? path.join(process.resourcesPath, 'lang-servers') : path.join(app.getAppPath(), 'vendor', 'lang-servers');
  spellService ??= new SpellService({
    workerPath: path.join(__dirname, 'spell-worker.cjs'),
    libPath: path.join(langServers, 'node_modules', 'cspell-lib', 'dist', 'lib', 'index.js'),
  });
  return spellService;
}
ipc.handle(
  'sunday:spell:check',
  async (_e, filePath: unknown, text: unknown, languageId: unknown, words: unknown, folder: unknown): Promise<SpellResult> => {
    if (typeof filePath !== 'string' || !path.isAbsolute(filePath) || typeof text !== 'string' || typeof languageId !== 'string') {
      return { kind: 'error', error: 'not a file to check' };
    }
    if (text.length > 500_000 || !/^[a-z]+$/.test(languageId)) return { kind: 'checked', issues: [] };
    const list = Array.isArray(words) ? words.filter((w): w is string => typeof w === 'string').slice(0, 5000) : [];
    const root = typeof folder === 'string' && path.isAbsolute(folder) ? folder : undefined;
    return spell().check({ filePath, text, languageId, words: list, folder: root });
  },
);
app.on('before-quit', () => spellService?.dispose());

// markdownlint: Sunday's own copy in a worker process (electron/markdownlintService.ts).
function langServersDir(): string {
  return app.isPackaged ? path.join(process.resourcesPath, 'lang-servers') : path.join(app.getAppPath(), 'vendor', 'lang-servers');
}
let markdownlintService: MarkdownlintService | null = null;
function markdownlint(): MarkdownlintService {
  markdownlintService ??= new MarkdownlintService({
    workerPath: path.join(__dirname, 'markdownlint-worker.cjs'),
    libPath: path.join(langServersDir(), 'node_modules', 'markdownlint', 'lib', 'markdownlint.mjs'),
  });
  return markdownlintService;
}
ipc.handle(
  'sunday:markdownlint:lint',
  async (_e, filePath: unknown, text: unknown, folder: unknown, fix: unknown): Promise<MarkdownlintResult> => {
    if (typeof filePath !== 'string' || !path.isAbsolute(filePath) || typeof text !== 'string') {
      return { kind: 'error', error: 'not a file to check' };
    }
    if (text.length > 1_000_000) return { kind: 'linted', errors: [] };
    const root = typeof folder === 'string' && path.isAbsolute(folder) ? folder : undefined;
    return markdownlint().lint(text, filePath, root, fix === true);
  },
);
app.on('before-quit', () => markdownlintService?.dispose());

// EditorConfig: the project's .editorconfig files, read as data (electron/editorConfig.ts).
ipc.handle('sunday:editorconfig:get', async (_e, filePath: unknown): Promise<EditorConfigProps> => {
  if (typeof filePath !== 'string' || !path.isAbsolute(filePath)) return {};
  return editorConfigFor(filePath, path.join(langServersDir(), 'node_modules', 'editorconfig', 'lib', 'index.js'));
});

// ---------------------------------------------------------------- Go Live
//
// A static server for the open folder (electron/liveServer.ts) and one
// Sunday Preview window (electron/previewWindow.ts). Saved files reload the
// page; the server stops with the app or when the user stops it.

let liveServer: LiveServer | null = null;
let liveWatch: FolderWatcher | null = null;
const previews = new PreviewWindows({
  BrowserWindow,
  Menu,
  openExternal: (url) => openWebLink(url),
});

async function stopLive(): Promise<void> {
  const s = liveServer;
  const w = liveWatch;
  liveServer = null;
  liveWatch = null;
  await w?.close().catch(() => undefined);
  await s?.stop().catch(() => undefined);
}

ipc.handle('sunday:live:start', async (_e, root: unknown, file: unknown): Promise<LiveStartResult> => {
  const isDir = (p: string) => {
    try {
      return statSync(p).isDirectory();
    } catch {
      return false;
    }
  };
  const dir = liveRootFor(typeof root === 'string' ? root : null, typeof file === 'string' ? file : null, isDir);
  if (!dir) return { ok: false, error: 'Open a folder or a saved file first.' };
  try {
    if (!liveServer || path.resolve(liveServer.root) !== dir) {
      await stopLive();
      const server = await startLiveServer({ root: dir });
      liveServer = server;
      liveWatch = await watchFolder(
        dir,
        ({ paths }) => {
          if (liveServer !== server) return;
          for (const p of paths) server.notifyChange(p);
        },
        (e) => logMainProcessError('Go Live watcher error', e),
        { appPackageJson: path.join(app.getAppPath(), 'package.json') },
      ).catch((e: unknown) => {
        // Live reload is a nicety: serving still works without it.
        logMainProcessError('Go Live watcher could not start', e);
        return null;
      });
    }
    const page = typeof file === 'string' && path.isAbsolute(file) ? liveServer.urlFor(file) : liveServer.url;
    return { ok: true, url: liveServer.url, pageUrl: page, root: liveServer.root };
  } catch (e) {
    return { ok: false, error: `Go Live could not start: ${(e as Error)?.message ?? e}` };
  }
});

ipc.handle('sunday:live:stop', async () => {
  await stopLive();
});

ipc.handle('sunday:live:status', (): LiveStatus => (liveServer ? { running: true, url: liveServer.url, root: liveServer.root } : { running: false }));

ipc.handle('sunday:live:openPreview', (_e, url: unknown): boolean => (typeof url === 'string' ? previews.open(url) : false));

// Is a dev server a terminal printed still up? (Local addresses only; a TCP connect, nothing sent.)
ipc.handle('sunday:live:devServerUp', (_e, url: unknown): Promise<boolean> => (typeof url === 'string' ? devServerUp(url) : Promise.resolve(false)));

ipc.handle('sunday:live:openExternal', (_e, url: unknown): boolean => {
  if (typeof url !== 'string' || !isWebLink(url)) return false;
  void shell.openExternal(url);
  return true;
});

app.on('before-quit', () => {
  previews.close();
  void stopLive();
});

ipc.handle('sunday:debug:evaluate', async (_e, expression: unknown, context: unknown, frameId: unknown): Promise<EvaluateResult> => {
  if (!debugSession) return { ok: false, error: 'No debug session is running' };
  const ctx = context === 'watch' || context === 'hover' ? context : 'repl';
  const frame = Number.isInteger(frameId) ? Number(frameId) : undefined;
  return debugSession.evaluate(String(expression ?? '').slice(0, 10_000), ctx, frame);
});

ipc.handle('sunday:debug:stop', async () => {
  stopDebugSession();
});

app.on('before-quit', () => stopDebugSession());

// ---------------------------------------------------------------- tasks IPC
//
// Tasks come from the folder's .vscode/tasks.json and package.json. The
// renderer names a task by id; the command itself is always read from those
// files here, never taken from the renderer.

const taskRuns = new Map<number, TaskRun>();

ipc.handle('sunday:tasks:list', async (_e, root: string): Promise<TaskList> => {
  if (!root) return { tasks: [], errors: [] };
  return discoverTasks(root);
});

ipc.handle('sunday:tasks:run', async (_e, root: string, id: string): Promise<{ ok: boolean; runId?: number; label?: string; error?: string }> => {
  if (!root) return { ok: false, error: 'Open a folder first' };
  const { tasks } = discoverTasks(root);
  const task = tasks.find((t) => t.id === id);
  if (!task) return { ok: false, error: `No task "${id}" in this folder` };
  // The task and each dependsOn task it starts are runs of their own.
  const top = launchTask(task, tasks, {
    onRun: (run) => {
      taskRuns.set(run.runId, run);
      run.on('event', (ev: TaskEvent) => {
        mainWindow?.webContents.send('sunday:task-event', ev);
        if (ev.type === 'exit') {
          taskRuns.delete(run.runId);
          // Engagement: a passing test task counts on the activity heatmap
          // (tests alone never make a streak day; see ext-agent isStreakDay).
          if (ev.exitCode === 0 && !ev.error && run.task.group === 'test') {
            recordTestsRan();
            notifyStreakChanged();
          }
        }
      });
    },
    active: (taskId) => [...taskRuns.values()].find((r) => r.task.id === taskId && !r.isEnded),
  });
  return { ok: true, runId: top.runId, label: task.label };
});

ipc.handle('sunday:tasks:stop', async (_e, runId: number) => {
  taskRuns.get(Number(runId))?.stop();
});

app.on('before-quit', () => {
  for (const run of taskRuns.values()) run.stop();
});

// ---------------------------------------------------------------- smoke test

const smokeErrors: string[] = [];

/**
 * SUNDAY_SMOKE=1: after the window shows, inspect the rendered DOM for the
 * Sunday shell, print renderer console errors, and exit. Used by CI/VM
 * verification where no human can look at the screen.
 */
async function runSmokeCheck(win: BrowserWindow): Promise<void> {
  // The message lives on the event object; the positional (level, message)
  // arguments are deprecated in current Electron and will be removed.
  win.webContents.on('console-message', ({ message }) => {
    if (/error/i.test(message)) smokeErrors.push(message);
  });
  win.webContents.on('render-process-gone', (_e, details) => {
    smokeErrors.push(`render-process-gone: ${details.reason}`);
  });
  await new Promise((r) => setTimeout(r, 7000));
  let dom: Record<string, unknown> = {};
  let ipc: Record<string, unknown> = {};
  try {
    dom = (await win.webContents.executeJavaScript(
      `({
        title: document.title,
        shell: !!document.querySelector('.sunday-app'),
        titlebar: !!document.querySelector('.sunday-titlebar'),
        rail: !!document.querySelector('.sunday-rail'),
        sidebar: !!document.querySelector('.sunday-sidebar'),
        editorArea: !!document.querySelector('.sunday-editor-area'),
        statusbar: !!document.querySelector('.sunday-statusbar'),
        welcome: !!document.querySelector('.sunday-welcome'),
      })`,
    )) as Record<string, unknown>;
    ipc = (await win.webContents.executeJavaScript(
      `(async () => {
        const dir = await window.sunday.fs.readDir('/tmp');
        await window.sunday.fs.writeFile('/tmp/__sunday_smoke__.txt', 'smoke-ok');
        const back = await window.sunday.fs.readFile('/tmp/__sunday_smoke__.txt');
        await window.sunday.fs.deletePath('/tmp/__sunday_smoke__.txt', { permanent: true });
        return {
          readDirOk: Array.isArray(dir),
          roundTripOk: back.content === 'smoke-ok' && back.isBinary === false,
        };
      })()`,
    )) as Record<string, unknown>;
  } catch (err) {
    smokeErrors.push(`executeJavaScript failed: ${String(err)}`);
  }
  console.log(`SUNDAY_SMOKE_DOM=${JSON.stringify(dom)}`);
  console.log(`SUNDAY_SMOKE_IPC=${JSON.stringify(ipc)}`);
  // Wave 3: optional deeper check — click through the new rail views.
  let wave3: Record<string, boolean> = {};
  if (process.env.SUNDAY_WAVE3_CHECK === '1') {
    try {
      wave3 = (await win.webContents.executeJavaScript(
        `(async () => {
          const out = {};
          const click = (title) => {
            const btn = [...document.querySelectorAll('.sunday-rail-btn')]
              .find((b) => b.getAttribute('title') === title);
            if (btn) { btn.click(); return true; }
            return false;
          };
          const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
          click('Source Control'); await sleep(500);
          out.source = !!document.querySelector('.sunday-sc-root');
          click('Extensions'); await sleep(500);
          out.extensions = !!document.querySelector('.sunday-ext-root');
          click('Run & Debug'); await sleep(500);
          out.debug = !!document.querySelector('.sunday-debug-root');
          click('Settings (Ctrl+,)'); await sleep(500);
          out.settings = !!document.querySelector('.sunday-settings');
          // close settings with Escape
          window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
          await sleep(300);
          out.settingsClosed = !document.querySelector('.sunday-settings');
          return out;
        })()`,
      )) as Record<string, boolean>;
    } catch (err) {
      smokeErrors.push(`wave3 check failed: ${String(err)}`);
    }
  }
  console.log(`SUNDAY_WAVE3=${JSON.stringify(wave3)}`);
  // F13: verify the importer IPC (real main bundle) + palette command registration.
  let f13: Record<string, boolean> = {};
  if (process.env.SUNDAY_F13_CHECK === '1') {
    try {
      f13 = (await win.webContents.executeJavaScript(
        `(async () => {
          const out = {};
          const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
          try {
            const detected = await window.sunday.importer.detect('/tmp/f13smoke/ws');
            out.detectOk = detected.some((d) => d.label === 'CLAUDE.md');
            const plan = await window.sunday.importer.plan('/tmp/f13smoke/ws');
            out.planOk = plan.writes.some((w) => w.path.endsWith('AGENTS.md') && w.action === 'create');
            out.dryRunPure = true;
          } catch (e) { out.ipcError = String(e); }
          // Open the palette and check the import command is listed.
          window.dispatchEvent(new KeyboardEvent('keydown', { key: 'p', ctrlKey: true, shiftKey: true }));
          await sleep(600);
          const items = [...document.querySelectorAll('.sunday-palette-item')].map((el) => el.textContent || '');
          out.commandListed = items.some((t) => t.includes('Import from other tools'));
          // Click the import command and verify the modal opens.
          const importItem = [...document.querySelectorAll('.sunday-palette-item')]
            .find((el) => (el.textContent || '').includes('Import from other tools'));
          if (importItem) importItem.click();
          await sleep(600);
          out.modalOpen = !!document.querySelector('.sunday-import-modal');
          // Close the palette again (Escape is handled on the palette input).
          const input = document.querySelector('.sunday-palette-input');
          if (input) input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
          await sleep(300);
          out.paletteClosed = !document.querySelector('.sunday-palette');
          return out;
        })()`,
      )) as Record<string, boolean>;
    } catch (err) {
      smokeErrors.push(`f13 check failed: ${String(err)}`);
    }
  }
  console.log(`SUNDAY_F13=${JSON.stringify(f13)}`);
  // INTEGRATION WAVE: verify every F1-F9 IPC handler calls real backend code.
  let fint: Record<string, boolean> = {};
  if (process.env.SUNDAY_FINTEGRATION_CHECK === '1') {
    try {
      fint = (await win.webContents.executeJavaScript(
        `(async () => {
          const out = {};
          try {
            // F1: real estimator (must NOT contain stub marker)
            const est = await window.sunday.agent.estimate('refactor the auth module and add tests');
            out.f1estimate = est.min >= 2 && est.max > est.min && !est.rationale.includes('stub');
            // F1: real usage (shape from real ledger)
            const usage = await window.sunday.agent.usage();
            out.f1usage = typeof usage.used === 'number' && usage.limit === 200;
            // F2: real loop guard status
            const lg = await window.sunday.loopguard.status();
            out.f2 = typeof lg.tripped === 'boolean';
            // F4: real context meter + pins
            const meter = await window.sunday.context.meter();
            out.f4meter = typeof meter.percent === 'number' && typeof meter.pinnedCount === 'number';
            const pin = await window.sunday.context.pin('smoke-test-pin');
            const pins = await window.sunday.context.pins();
            out.f4pin = pins.some((p) => p.id === pin.id);
            await window.sunday.context.unpin(pin.id);
            const cp = await window.sunday.context.compactPreview(
              Array.from({length: 12}, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', content: 'x'.repeat(500) }))
            );
            out.f4compact = Array.isArray(cp.toSummarize) && cp.tokensBefore > 0;
            // F7: real policy eval (rm -rf / must be destructive/deny)
            const pol = await window.sunday.policy.evaluate('rm -rf /', '/tmp');
            out.f7 = pol.tier === 'destructive' && pol.decision === 'deny';
            // F8: real hooks list
            const hooks = await window.sunday.hooks.list('/tmp');
            out.f8 = Array.isArray(hooks);
            // F9: real evidence (auth+exec diff must score high risk)
            const ev = await window.sunday.evidence.get(
              'diff --git a/src/auth.ts b/src/auth.ts\\n--- a/src/auth.ts\\n+++ b/src/auth.ts\\n@@ -1 +1 @@\\n-const x = 1;\\n+import { exec } from \\'child_process\\';',
              'fix login'
            );
            out.f9 = ev.hunks >= 1 && ev.highRisk >= 1;
            // F5: hybrid search throws real no-index error (proves real backend, not mock)
            try {
              await window.sunday.search.hybrid('foo', '/tmp/definitely-not-a-workspace-xyz');
              out.f5 = false;
            } catch (e) {
              out.f5 = /no index/i.test(String(e));
            }
          } catch (e) { out.ipcError = String(e); }
          return out;
        })()`,
      )) as Record<string, boolean>;
    } catch (err) {
      smokeErrors.push(`fintegration check failed: ${String(err)}`);
    }
  }
  console.log(`SUNDAY_FINTEGRATION=${JSON.stringify(fint)}`);
  console.log(`SUNDAY_SMOKE_ERRORS=${JSON.stringify(smokeErrors)}`);
  let ok =
    dom.shell === true &&
    dom.titlebar === true &&
    dom.rail === true &&
    dom.welcome === true &&
    ipc.readDirOk === true &&
    ipc.roundTripOk === true &&
    smokeErrors.length === 0;
  if (process.env.SUNDAY_WAVE3_CHECK === '1') {
    ok =
      ok &&
      wave3.source === true &&
      wave3.extensions === true &&
      wave3.debug === true &&
      wave3.settings === true &&
      wave3.settingsClosed === true;
  }
  if (process.env.SUNDAY_F13_CHECK === '1') {
    ok =
      ok &&
      f13.detectOk === true &&
      f13.planOk === true &&
      f13.commandListed === true &&
      f13.modalOpen === true &&
      f13.paletteClosed === true;
  }
  if (process.env.SUNDAY_FINTEGRATION_CHECK === '1') {
    ok =
      ok &&
      fint.f1estimate === true &&
      fint.f1usage === true &&
      fint.f2 === true &&
      fint.f4meter === true &&
      fint.f4pin === true &&
      fint.f4compact === true &&
      fint.f7 === true &&
      fint.f8 === true &&
      fint.f9 === true &&
      fint.f5 === true;
  }
  try {
    const shot = await win.webContents.capturePage();
    const out = process.env.SUNDAY_SMOKE_SHOT ?? '/tmp/sunday-ide-smoke.png';
    await fs.writeFile(out, shot.toPNG());
    console.log(`SUNDAY_SMOKE_SHOT=${out}`);
  } catch (err) {
    console.log(`SUNDAY_SMOKE_SHOT_FAILED=${String(err)}`);
  }
  console.log(`SUNDAY_SMOKE_RESULT=${ok ? 'PASS' : 'FAIL'}`);
  app.exit(ok ? 0 : 1);
}

// ---------------------------------------------------------------- import IPC (F13: migration layer)
//
// "Bring everything with you": detect foreign tool configs, dry-run the
// conversion plan, then apply. Pure logic lives in @sunday/skills; the main
// process only supplies node fs for the actual writes.

import { applyImport, detectImports, nodeFsLike, planImport } from '@sunday/skills';
import type { ImportPlan } from '@sunday/skills';

ipc.handle('sunday:import:detect', async (_e, workspaceDir: string) => {
  return detectImports({ workspaceDir, fs: nodeFsLike });
});

ipc.handle('sunday:import:plan', async (_e, workspaceDir: string) => {
  return planImport({ workspaceDir, fs: nodeFsLike });
});

ipc.handle('sunday:import:apply', async (_e, plan: ImportPlan) => {
  return applyImport(plan, async (p, content) => {
    await fs.mkdir(path.dirname(p), { recursive: true });
    await fs.writeFile(p, content, 'utf-8');
  });
});

// ---------------------------------------------------------------- lifecycle

// ---- LSP servers (any language with a server binary) ----
import {
  startLspServer,
  sendLspMessage,
  stopLspServer,
  stopAllLspServers,
  setLspMessageListener,
} from './lspManager.js';
import { createRequire } from 'node:module';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { bashServerConfiguration, builtinServerByKey, findPackageDir, isInTailwindProject, projectCodeGate, resolveBuiltinLaunch } from './builtinLanguageServers.js';
import { FolderPermissions } from './toolWorker.js';
import { formatterEnv } from './ruffFormat.js';
import { lookup as dnsLookup } from 'node:dns/promises';
import { fetchSchema } from './schemaFetch.js';
import { extensionPackageDir, readContributions } from './extensionContributions.js';
import {
  MAX_ICON_BYTES,
  imageDataUrl,
  imageTypeForFile,
  isOpenVsxIconUrl,
  localIconPath,
  openVsxSearchUrl,
  parseOpenVsxSearch,
  type InstalledExtension,
  type OpenVsxExtension,
  createIconFetcher,
  type IconLoad,
} from './extensionMeta.js';
import type { ExtensionContributions, ExtensionSource } from './extensionContributions.js';
import {
  detectServer,
  detectableServerByKey,
  detectableServerForLanguage,
  installHintFor,
  type DetectResult,
} from './detectedLanguageServers.js';
import { planRun, type RunPlan } from './runFile.js';
import { freshWindowsPath } from './windowsPath.js';
import { agentErrorView } from './agentErrors.js';
import { chooseAgentModel, cloudModelIds, daemonModelFor, modelKeysFromEnv } from './agentModelChoice.js';
import { availableAgentModels, type AgentModelOption } from '../src/services/agentModels.js';
import { createKeyStore, KEY_PROVIDERS, type KeyProvider, type SaveResult as KeySaveResult } from './providerKeys.js';
import { checkGeminiKey } from './geminiKeyCheck.js';
import { connectKey, connectKeyFromClipboard } from './keyConnect.js';
import { GeminiProvider } from '@sunday/gateway';
import { liveRootFor, startLiveServer, type LiveServer } from './liveServer.js';
import { PreviewWindows } from './previewWindow.js';
import type { AgentAccess, LiveStartResult, LiveStatus } from './preload.js';

/** Servers found on PATH, by key. Only hits are kept: a server installed later is found on the next file. */
const detectedServers = new Map<string, DetectResult & { found: true }>();
function detectByKey(key: string): DetectResult {
  const hit = detectedServers.get(key);
  if (hit) return hit;
  const spec = detectableServerByKey(key);
  if (!spec) return { found: false };
  const isFile = (p: string): boolean => {
    try {
      return statSync(p).isFile();
    } catch {
      return false;
    }
  };
  const r = detectServer(spec, { path: process.env.PATH ?? '', pathext: process.env.PATHEXT, platform: process.platform, isFile }, process.env.ComSpec);
  if (r.found) detectedServers.set(key, r);
  return r;
}
import { LSP_OWNS_ARG, plannedLspLanguages } from '../src/services/lspProtocol.js';
import { bundledRipgrep, listFiles, matchingFiles, MAX_LINE_CHARS, searchText, SEARCH_EXCLUDES, type SearchEngine } from './searchEngine.js';
import { replaceInFolder, type ReplaceResult } from './replaceEngine.js';
import { globList, queryError, searchRegExp, type SearchOptions } from '../src/services/searchQuery.js';
import { watchFolder, type FolderWatcher } from './fileWatcher.js';
import { discoverTasks, launchTask, TaskRun, type TaskEvent, type TaskList } from './taskRunner.js';
import {
  DebugSession,
  findOnPath,
  normalizeBreakpoints,
  type BreakpointSet,
  type DebugControl,
  type DebugEvent,
  type DebugVariable,
  type EvaluateResult,
} from './debugManager.js';
import { findPythonForDebug } from './pythonDebug.js';
import {
  findNativeDebugger,
  nativeLanguageOf,
  nativeLaunchArgs,
  pathOverride,
  planDebugBuild,
  runBuildStep,
  withEnv,
  type NativeDebuggerKind,
} from './nativeDebug.js';
import { findRuff, ruffFormat, type RuffFormatResult } from './ruffFormat.js';
import { PrettierService, type PrettierFormatResult } from './prettierFormat.js';
import { EslintService, type EslintResult } from './eslintService.js';
import { StylelintService } from './stylelintService.js';
import { SpellService, type SpellResult } from './spellService.js';
import { MarkdownlintService, type MarkdownlintResult } from './markdownlintService.js';
import { editorConfigFor, type EditorConfigProps } from './editorConfig.js';
import { stylelintConfigStamp } from './stylelintRunner.js';
import type { LintResult } from './lintTypes.js';
import { cmdUnsafeArg, ensureNodeShim } from './builtinNodeShim.js';
import { themeById } from '../src/theme/themes.js';

setLspMessageListener((language, payload) => {
  mainWindow?.webContents.send('sunday:lsp:message', { language, payload });
});

// Servers from settings.json `lspServers`: the renderer names only the
// language; the command is read here, from the user's own settings file.
ipc.handle('sunday:lsp:startUser', async (_e, languageId: string, cwd: string) => {
  const entry = userLanguageServer((await readSettings()).lspServers, String(languageId));
  if (!entry) return { ok: false, error: `no language server for ${String(languageId)} in settings.json` };
  return startLspServer(String(languageId), entry.command, entry.args, cwd);
});
// Built-in servers: the renderer names only a key; the command and script
// come from builtinLanguageServers.ts, never from the renderer.
ipc.handle('sunday:lsp:startBuiltin', async (_e, key: string, cwd: string) => {
  const res = resolveBuiltin(key);
  if (!res.ok) return res;
  // A server that loads the project's code runs only in a folder the user allowed.
  const waitFor = projectCodeGate(builtinServerByKey(key), cwd, (folder) => projectCodeFolders(key).isAllowed(folder));
  if (waitFor !== null) {
    return { ok: false, ...(waitFor ? { needsAllow: waitFor } : {}), error: `${key} runs this project's code: not allowed yet` };
  }
  const spec = builtinServerByKey(key);
  const env = { ...res.launch.env };
  // Astro and Prisma: running in any folder, loading its code only where allowed.
  let offerAllow: string | undefined;
  if (spec?.optionalProjectCode) {
    const folder = typeof cwd === 'string' && path.isAbsolute(cwd) ? cwd : '';
    const allowed = !!folder && projectCodeFolders(key).isAllowed(folder);
    env.SUNDAY_PROJECT_CODE = allowed ? '1' : '0';
    if (folder && !allowed) offerAllow = folder;
  }
  const opts = res.launch.cleanEnv ? { baseEnv: formatterEnv(process.env) } : {};
  const started = startLspServer(`builtin:${key}`, res.launch.command, res.launch.args, cwd, env, opts);
  if (!started.ok) return started;
  // The Bash server's settings: shellcheck and shfmt by absolute path, never explainshell.
  // The saved PATH (Windows), so a shellcheck installed while Sunday is open counts.
  let configuration: ReturnType<typeof bashServerConfiguration> | undefined;
  if (key === 'bash') {
    const pathValue = process.platform === 'win32' ? await freshWindowsPath() : (process.env.PATH ?? '');
    const isFile = (p: string): boolean => {
      try {
        return statSync(p).isFile();
      } catch {
        return false;
      }
    };
    configuration = bashServerConfiguration((bin) => findOnPathIn(bin, { path: pathValue, pathext: process.env.PATHEXT, platform: process.platform, isFile }), process.platform);
  }
  return {
    ok: true,
    initializationOptions: res.launch.initializationOptions,
    ...(configuration ? { configuration } : {}),
    ...(offerAllow ? { offerAllow } : {}),
  };
});
// Built-in servers that load the project's code (Tailwind CSS): one list of
// allowed folders each, in the user data folder.
const projectCodeLists = new Map<string, FolderPermissions>();
function projectCodeFolders(key: string): FolderPermissions {
  let list = projectCodeLists.get(key);
  if (!list) {
    list = new FolderPermissions(path.join(app.getPath('userData'), `${key}-allowed-folders.json`));
    projectCodeLists.set(key, list);
  }
  return list;
}
const PROJECT_CODE_TEXT: Record<string, { name: string; what: string }> = {
  astro: {
    name: 'Astro plugins',
    what: "Astro's language server loads the project's own Prettier and its Astro plugin, and the project's Svelte and Vue editor integrations, with your rights. Without them Astro files still get errors, completion and hover.",
  },
  prisma: {
    name: 'Prisma config',
    what: "Prisma's language server runs the project's prisma.config.ts with your rights, to find its schema files. Without it .prisma files still get errors, completion, hover and formatting.",
  },
  tailwind: {
    name: 'Tailwind CSS',
    what: "Tailwind CSS IntelliSense loads the project's own tailwindcss package, its config (tailwind.config.js or the CSS that imports Tailwind) and its plugins with your rights, to suggest classes and show their CSS.",
  },
};
/** Built-in servers that load project code only in an allowed folder (Tailwind always; Astro and Prisma optionally). */
function asksForProjectCode(key: unknown): key is string {
  const spec = typeof key === 'string' ? builtinServerByKey(key) : undefined;
  return !!(spec?.runsProjectCode || spec?.optionalProjectCode);
}
ipc.handle('sunday:lsp:allowProjectCode', async (_e, key: unknown, folder: unknown): Promise<boolean> => {
  if (!asksForProjectCode(key)) return false;
  if (typeof folder !== 'string' || !path.isAbsolute(folder)) return false;
  const text = PROJECT_CODE_TEXT[key] ?? { name: key, what: `${key} runs the project's code with your rights.` };
  const yes = await askToRunProjectCode(`Let this project's ${text.name} run?`, `${folder}\n\n${text.what} Allow it only if you trust this project.`);
  if (!yes) return false;
  projectCodeFolders(key).allow(folder);
  return true;
});
ipc.handle('sunday:lsp:forgetProjectCode', (_e, key: unknown) => {
  if (!asksForProjectCode(key)) return false;
  projectCodeFolders(key).forget();
  return true;
});
// What decides which companion servers a folder's files get (read-only checks,
// from the folder up to the workspace folder).
ipc.handle('sunday:lsp:projectFacts', (_e, folder: unknown, root: unknown) => ({
  tailwind:
    typeof folder === 'string' &&
    typeof root === 'string' &&
    path.isAbsolute(folder) &&
    path.isAbsolute(root) &&
    isInTailwindProject(folder, root, {
      exists: (f) => existsSync(f),
      readText: (f) => {
        try {
          return readFileSync(f, 'utf8');
        } catch {
          return null;
        }
      },
    }),
}));
// Servers on PATH: the renderer names a language or key; the program is
// looked up here, on absolute PATH entries only (detectedLanguageServers.ts).
ipc.handle('sunday:lsp:detect', (_e, languageId: string) => {
  const spec = detectableServerForLanguage(String(languageId));
  if (!spec) return { found: false };
  const r = detectByKey(spec.key);
  if (r.found) return { found: true, key: r.key, name: r.name, program: r.program };
  // A known server exists for this language but is not installed: say how to get it.
  return { found: false, name: spec.name, install: installHintFor(spec, process.platform) };
});
ipc.handle('sunday:lsp:startDetected', (_e, key: string, cwd: string) => {
  const r = detectByKey(String(key));
  if (!r.found) return { ok: false, error: `no ${String(key)} language server on PATH` };
  return startLspServer(`detected:${r.key}`, r.launch.command, r.launch.args, cwd, {}, {
    windowsVerbatimArguments: r.launch.windowsVerbatimArguments,
  });
});
ipc.handle('sunday:lsp:send', (_e, language: string, json: string) => sendLspMessage(language, json));
// A schema file a language server asks for (YAML): downloaded here, under the
// rules in schemaFetch.ts. The renderer has already checked the setting.
ipc.handle('sunday:lsp:fetchSchema', (_e, url: unknown) =>
  typeof url === 'string'
    ? fetchSchema(url, {
        fetch: (u, init) => fetch(u, init),
        lookup: async (host) => (await dnsLookup(host, { all: true })).map((a) => a.address),
      })
    : { ok: false, error: 'no schema URL' },
);
ipc.handle('sunday:lsp:stop', (_e, language: string) => {
  stopLspServer(language);
});
app.on('before-quit', () => stopAllLspServers());

if (!HEADLESS_MODE) {
  app.whenReady().then(() => {
    // The microphone, for voice input: Sunday's own pages in its own windows
    // only, audio only. Every other permission keeps Electron's answer.
    session.defaultSession.setPermissionRequestHandler((contents, permission, callback, details) => {
      const answer = mediaPermission(
        {
          permission,
          mediaTypes: (details as { mediaTypes?: string[] }).mediaTypes,
          requestingUrl: details.requestingUrl || contents.getURL(),
          fromSundayWindow: contents === windowContents() || contents === chatContents(),
        },
        (url) => isAppPage(url) || isChatPage(url),
      );
      callback(answer !== 'deny');
    });
    loadProviderKeys();
    installAppMenu();
    createWindow();
    void readSettings().then((s) => applyAgentBrowser(s.agentBrowser === true));
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
    // Auto-update: one delayed startup check (~30s, so it never competes
    // with first paint). Only a FOUND update is pushed to the renderer;
    // failures are silent here — the dialog/palette surface them on demand.
    // Skipped entirely when the user turned it off in Settings or set
    // SUNDAY_NO_UPDATE_CHECK=1: then Sunday makes no request at all.
    setTimeout(() => {
      void readSettings()
        .then((s) => {
          if (!shouldCheckOnStartup(s, process.env)) return undefined;
          return checkAndRemember();
        })
        .then((result) => {
          if (result?.available) {
            mainWindow?.webContents.send('sunday:update:available', result);
          }
        })
        .catch(() => undefined);
    }, 30_000).unref?.();
  }).catch((e) => {
    // Audit L7: without this, a createWindow() failure left a
    // windowless zombie process with an unhandled rejection.
    logMainProcessError('app startup (whenReady) failed', e);
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
}
