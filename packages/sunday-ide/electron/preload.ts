/**
 * Sunday IDE — preload bridge. Exposes a minimal, typed `window.sunday` API
 * over context isolation. No Node access leaks into the renderer.
 */
import { contextBridge, ipcRenderer, webFrame } from 'electron';
import type { VoiceResult, VoiceStatus } from './voiceService.js';
import { parseLspOwnsArg } from '../src/services/lspProtocol.js';
import type { BreakpointSet, BreakpointSpec, DebugControl, DebugEvent, DebugVariable, EvaluateResult } from './debugManager.js';
import type { TaskEvent, TaskList } from './taskRunner.js';
import type { ReplaceResult, ReplaceScope } from './replaceEngine.js';
import type { AgentErrorKind } from './agentErrors.js';
import type { KeyProvider, KeyStatus, SaveResult as KeySaveResult } from './providerKeys.js';
import type { AgentModelOption } from '../src/services/agentModels.js';
import type { SearchOptions } from '../src/services/searchQuery.js';

/** Go Live (electron/main.ts). */
export type LiveStartResult = { ok: true; url: string; pageUrl: string; root: string } | { ok: false; error: string };
export interface LiveStatus {
  running: boolean;
  url?: string;
  root?: string;
}

/** Run File plan: one type, defined next to the code that makes it. */
export type { RunPlan } from './runFile.js';
import type { RunPlan } from './runFile.js';
import type { KernelEvent, RunResult as NotebookRunResult, StartResult as NotebookStartResult } from './notebookKernel.js';
export type { BlameLine, FileCommit, HistoryFailure as GitHistoryFailure, Revision } from './gitHistory.js';
export type { TestCase, TestFramework, TestStatus } from './testRunners.js';
import type { TestFramework } from './testRunners.js';
export type { Discovered as TestDiscovery, RunResult as TestRunResult } from './testService.js';
import type { Discovered as TestDiscovery, RunResult as TestRunResult } from './testService.js';
import type { BlameLine, FileCommit, HistoryFailure as GitHistoryFailure, Revision } from './gitHistory.js';
export type { ChangedFile, CommitDetails, GraphCommit, GraphFailure, GraphRef } from './gitGraph.js';
import type { CommitDetails, GraphCommit, GraphFailure } from './gitGraph.js';
export type { HttpSendRequest, HttpSendResult } from './httpClient.js';
import type { HttpSendRequest, HttpSendResult } from './httpClient.js';
/** Python formatting result: one type, defined next to the code that makes it. */
export type { RuffFormatResult } from './ruffFormat.js';
import type { RuffFormatResult } from './ruffFormat.js';
export type { PrettierFormatResult } from './prettierRunner.js';
import type { PrettierFormatResult } from './prettierRunner.js';
export type { EslintResult, EslintProblem, EslintFix } from './eslintRunner.js';
export type { LintResult, LintProblem, LintFix } from './lintTypes.js';
export type { SpellResult, SpellIssue } from './spellRunner.js';
export type { MarkdownlintResult, MarkdownlintError } from './markdownlintRunner.js';
export type { EditorConfigProps } from './editorConfig.js';
import type { MarkdownlintResult } from './markdownlintRunner.js';
import type { EditorConfigProps } from './editorConfig.js';
import type { SpellResult } from './spellRunner.js';
import type { LintResult } from './lintTypes.js';
import type { EslintResult } from './eslintRunner.js';
export type { WebProject } from './webProject.js';
export type {
  ContributedGrammar,
  ContributedLanguage,
  ContributedSnippet,
  ContributedTheme,
  ExtensionContributions,
  ExtensionSummary,
} from './extensionContributions.js';
import type { ExtensionContributions } from './extensionContributions.js';
import type { WebProject } from './webProject.js';

export interface FsEntry {
  name: string;
  path: string;
  isDirectory: boolean;
}

/** F13 migration-layer shapes (mirrors @sunday/skills importers). */
export interface ImportDetectedSource {
  kind: string;
  path: string;
  label: string;
  scope: 'workspace' | 'user';
}
export interface ImportPlannedWrite {
  path: string;
  action: 'create' | 'append' | 'merge' | 'overwrite' | 'skip';
  summary: string;
  content: string;
  preview: string;
  skipReason?: string;
}
export interface ImportPlan {
  workspaceDir: string;
  detected: ImportDetectedSource[];
  writes: ImportPlannedWrite[];
  unconvertible: { source: string; item: string; reason: string }[];
  nothingToDo: boolean;
}
export interface ImportReport {
  appliedAt: string;
  converted: { source: string; target: string; detail: string }[];
  skipped: { source: string; target: string; reason: string }[];
  needsAttention: { source: string; item: string; reason: string }[];
}

export interface SundayAPI {
  window: {
    minimize(): Promise<void>;
    maximize(): Promise<void>;
    close(): Promise<void>;
    isMaximized(): Promise<boolean>;
    /** Main asks the renderer to save every file and then close (unsaved-changes dialog). */
    onSaveAllAndClose(cb: () => void): () => void;
    /** Help > Toggle Developer Tools. */
    toggleDevTools(): Promise<void>;
  };
  dialog: {
    openFolder(): Promise<string | null>;
    /** File > Open File…: chosen paths, [] when cancelled. */
    openFiles(): Promise<string[]>;
    /** Save As / New File: chosen path, null when cancelled. */
    saveFile(defaultPath?: string): Promise<string | null>;
    /** A question with up to 4 buttons: the index of the button chosen (cancelId when closed). */
    ask(opts: { message: string; detail?: string; buttons: string[]; cancelId?: number }): Promise<number>;
  };
  app: {
    info(): Promise<{ version: string; electron: string; chrome: string; node: string; platform: string }>;
    /** Help > About: native dialog with the versions and a Copy button. */
    about(): Promise<void>;
    /** Help > Third-Party Notices: path of the notices shipped with this build, or null. */
    noticesPath(): Promise<string | null>;
  };
  /** Window zoom (View > Zoom). Level 0 is 100%; each step is about 20%. */
  zoom: {
    get(): number;
    set(level: number): void;
  };
  fs: {
    readDir(dirPath: string): Promise<FsEntry[]>;
    /** Every file under a folder (gitignore respected), for Go to File. */
    listFiles(dirPath: string): Promise<string[]>;
    readFile(filePath: string): Promise<{ content: string; isBinary: boolean }>;
    writeFile(filePath: string, content: string): Promise<void>;
    createFile(filePath: string): Promise<void>;
    createDir(dirPath: string): Promise<void>;
    /** Moves to the Recycle Bin / Trash; { permanent: true } deletes for good. */
    deletePath(targetPath: string, opts?: { permanent?: boolean }): Promise<{ ok: boolean; trashed: boolean; error?: string }>;
    renamePath(oldPath: string, newPath: string): Promise<void>;
  };
  watch: {
    /** Resolves with the backend in use (native @parcel/watcher, or fs.watch). */
    start(dirPath: string): Promise<{ backend: 'parcel' | 'fs.watch' } | undefined>;
    stop(): Promise<void>;
    /** filename: changed names relative to dirPath, one per line; paths: absolute. */
    onChanged(cb: (info: { dirPath: string; filename: string; paths?: string[] }) => void): () => void;
    /** Watch another folder of a multi-root workspace (start() stops them all). */
    add(dirPath: string): Promise<{ backend: 'parcel' | 'fs.watch' } | undefined>;
    remove(dirPath: string): Promise<void>;
  };
  workspace: {
    /** Choose a .code-workspace file; its text, or null when cancelled. */
    pick(): Promise<{ file: string; text: string } | null>;
    read(file: string): Promise<{ file: string; text: string } | null>;
    /** Save As: writes the folders (paths relative to the chosen file); the file, or null when cancelled. */
    saveAs(folders: string[], names: Record<string, string>, suggested?: string): Promise<string | null>;
    /** Rewrites an open workspace file with these folders. */
    write(file: string, folders: string[], names: Record<string, string>): Promise<boolean>;
  };
  lsp: {
    /** Start the server settings.json `lspServers` names for a language. */
    startUser(languageId: string, cwd: string): Promise<{ ok: boolean; error?: string }>;
    /**
     * Start a server that ships with Sunday, by key (builtinLanguageServers.ts).
     * One that runs project code answers `needsAllow` until the folder is allowed;
     * one that only can (Astro, Prisma) starts, and answers `offerAllow`.
     */
    startBuiltin(
      key: string,
      cwd: string,
    ): Promise<{
      ok: boolean;
      error?: string;
      needsAllow?: string;
      initializationOptions?: Record<string, unknown>;
      /** Sections the server reads through workspace/configuration (Bash). */
      configuration?: Record<string, unknown>;
      /** Started without the project's code; the user may allow this folder (Astro, Prisma). */
      offerAllow?: string;
    }>;
    /** Asks the user (a dialog in main) whether a server may run this folder's code; true when allowed. */
    allowProjectCode(key: string, folder: string): Promise<boolean>;
    /** Forgets every folder allowed for that server. */
    forgetProjectCode(key: string): Promise<boolean>;
    /** What decides the companion servers of a folder's files, up to the workspace folder `root`. */
    projectFacts(folder: string, root: string): Promise<{ tailwind: boolean }>;
    /** A known language server for this language on PATH (rust-analyzer, gopls, clangd, …). */
    detect(
      languageId: string,
    ): Promise<{ found: true; key: string; name: string; program: string } | { found: false; name?: string; install?: string }>;
    /** Start a server found by detect(), by key; the main process looks the program up again. */
    startDetected(key: string, cwd: string): Promise<{ ok: boolean; error?: string }>;
    /** Download a schema file a server asks for (https, public hosts only; electron/schemaFetch.ts). */
    fetchSchema(url: string): Promise<{ ok: true; text: string } | { ok: false; error: string }>;
    send(language: string, json: string): Promise<boolean>;
    stop(language: string): Promise<void>;
    onMessage(cb: (info: { language: string; payload: string }) => void): () => void;
    /** Languages a language server answers for in this window (fixed at startup). */
    ownedLanguages: string[];
  };
  git: {
    branch(dirPath: string): Promise<string | null>;
    status(dirPath: string): Promise<GitStatusResult>;
    stage(dirPath: string, paths: string[]): Promise<{ ok: boolean; error?: string }>;
    unstage(dirPath: string, paths: string[]): Promise<{ ok: boolean; error?: string }>;
    commit(dirPath: string, message: string): Promise<{ ok: boolean; error?: string }>;
    diff(dirPath: string, filePath: string, staged: boolean): Promise<string>;
    /** Who last changed each line of the text being edited (index 0 = line 1). */
    blame(filePath: string, contents: string): Promise<{ ok: true; lines: BlameLine[] } | GitHistoryFailure>;
    /** The commits that changed a file, newest first, renames followed. */
    fileLog(filePath: string): Promise<{ ok: true; commits: FileCommit[] } | GitHistoryFailure>;
    /** A file's text at two revisions; a missing side is ''. */
    fileVersions(filePath: string, before: Revision | null, after: Revision | null): Promise<{ ok: true; before: string; after: string } | GitHistoryFailure>;
    /** One page of the repository's commits on every branch, newest first. */
    graph(folder: string, skip: number): Promise<{ ok: true; top: string; commits: GraphCommit[]; more: boolean } | GraphFailure>;
    /** A commit's message, author and the files it changed. */
    commitDetails(root: string, sha: string): Promise<{ ok: true; details: CommitDetails } | GraphFailure>;
  };
  /** REST Client: sends a request from a .http file (from the app, not the page). */
  http: {
    send(id: string, request: HttpSendRequest): Promise<HttpSendResult>;
    cancel(id: string): Promise<void>;
  };
  settings: {
    get(): Promise<SundaySettings>;
    set(patch: Partial<SundaySettings>): Promise<SundaySettings>;
    /** Called with the saved settings whenever any window saves a change. */
    onChanged(cb: (settings: SundaySettings) => void): () => void;
  };
  importer: {
    detect(workspaceDir: string): Promise<ImportDetectedSource[]>;
    plan(workspaceDir: string): Promise<ImportPlan>;
    apply(plan: ImportPlan): Promise<ImportReport>;
  };
  extensions: {
    search(query: string): Promise<OpenVsxExtension[]>;
    list(): Promise<InstalledExtension[]>;
    install(ext: OpenVsxExtension): Promise<{ ok: boolean; error?: string }>;
    uninstall(id: string): Promise<{ ok: boolean; error?: string }>;
    setEnabled(id: string, enabled: boolean): Promise<void>;
    /** An Open VSX icon as a data: URL, or null. */
    icon(url: string): Promise<string | null>;
    /** Themes, snippets, languages and grammars of the enabled extensions. */
    contributions(): Promise<ExtensionContributions>;
    /** The Oniguruma WebAssembly that TextMate grammars run on, or null. */
    onigWasm(): Promise<Uint8Array | null>;
    hostScan(): Promise<unknown>;
    hostActivate(rootPath: string | null): Promise<Record<string, string> | { error: string }>;
    executeCommand(id: string, args?: unknown[]): Promise<unknown>;
    onMessage(cb: (info: { kind: string; message: string }) => void): () => void;
    onOutput(cb: (info: { method: string; name: string; value?: string }) => void): () => void;
  };
  /** Run File: the command that compiles and runs a file with the installed toolchain. */
  run: {
    plan(filePath: string, language: string): Promise<RunPlan>;
    /** The web project (package.json with a dev tool) a file belongs to, for Run Dev Server. */
    webProject(filePath: string, root: string | null): Promise<WebProject | null>;
  };
  /** Go Live: a local server for the open folder, and the Sunday Preview window. */
  live: {
    start(root: string, file?: string): Promise<LiveStartResult>;
    stop(): Promise<void>;
    status(): Promise<LiveStatus>;
    openPreview(url: string): Promise<boolean>;
    openExternal(url: string): Promise<boolean>;
    /** Whether a local dev server address still accepts connections. */
    devServerUp(url: string): Promise<boolean>;
  };
  debug: {
    launch(
      cwd: string,
      program: string,
      args: string[],
      opts?: { breakpoints?: BreakpointSet[]; noDebug?: boolean; kind?: 'node' | 'python' | 'native' },
    ): Promise<{ ok: boolean; error?: string; runtime?: string }>;
    control(cmd: DebugControl): Promise<void>;
    variables(ref: number): Promise<DebugVariable[]>;
    frameVariables(frameId: number): Promise<{ scope: string; variables: DebugVariable[] }>;
    setBreakpoints(file: string, breakpoints: Array<number | BreakpointSpec>): Promise<void>;
    /** Watch / Debug Console evaluation in the paused frame (or global while running, console only). */
    evaluate(expression: string, context: 'watch' | 'repl' | 'hover', frameId?: number): Promise<EvaluateResult>;
    onEvent(cb: (ev: DebugEvent) => void): () => void;
    stop(): Promise<void>;
    onOutput(cb: (info: { stream: 'stdout' | 'stderr'; text: string }) => void): () => void;
    onExit(cb: (info: { exitCode: number; error?: string }) => void): () => void;
  };
  tasks: {
    list(root: string): Promise<TaskList>;
    run(root: string, id: string): Promise<{ ok: boolean; runId?: number; label?: string; error?: string }>;
    stop(runId: number): Promise<void>;
    onEvent(cb: (ev: TaskEvent) => void): () => void;
  };
  pty: {
    spawn(id: string, cwd: string, cols: number, rows: number): Promise<{ ok: boolean; error?: string }>;
    write(id: string, data: string): Promise<void>;
    resize(id: string, cols: number, rows: number): Promise<void>;
    kill(id: string): Promise<void>;
    onData(cb: (info: { id: string; data: string }) => void): () => void;
    onExit(cb: (info: { id: string; exitCode: number }) => void): () => void;
  };
  format: {
    /** Format Python source with Ruff (bundled, else on PATH); the path finds the project's Ruff config. */
    python(filePath: string, text: string): Promise<RuffFormatResult>;
    /** Format with the built-in Prettier (the project's own when its folder is allowed to run code). */
    prettier(filePath: string, text: string): Promise<PrettierFormatResult>;
    /** Asks the user (a dialog in main) whether this folder's Prettier setup may run code; true when allowed. */
    prettierAllow(folder: string, reason: string): Promise<boolean>;
    /** Forgets every folder allowed to run Prettier code. */
    prettierForget(): Promise<boolean>;
  };
  lint: {
    /** Lints with the project's own ESLint (or applies every auto-fix when `fix`). */
    eslint(filePath: string, text: string, fix: boolean): Promise<EslintResult>;
    /** Asks the user (a dialog in main) whether this folder's ESLint may run; true when allowed. */
    eslintAllow(folder: string): Promise<boolean>;
    /** Forgets every folder allowed to run ESLint. */
    eslintForget(): Promise<boolean>;
    /** Starts a new ESLint worker, so changed configs are read again. */
    eslintRestart(): Promise<boolean>;
    /** Lints CSS, SCSS or Less with the project's own Stylelint (or applies every auto-fix when `fix`). */
    stylelint(filePath: string, text: string, fix: boolean): Promise<LintResult>;
    /** Asks the user (a dialog in main) whether this folder's Stylelint may run; true when allowed. */
    stylelintAllow(folder: string): Promise<boolean>;
    /** Forgets every folder allowed to run Stylelint. */
    stylelintForget(): Promise<boolean>;
    /** Starts a new Stylelint worker, so changed configs are read again. */
    stylelintRestart(): Promise<boolean>;
  };
  spell: {
    /** Spell-checks a file's text with Sunday's cspell (no project code runs). */
    check(filePath: string, text: string, languageId: string, words: string[], folder: string): Promise<SpellResult>;
  };
  markdownlint: {
    /** markdownlint's problems for a Markdown file (or, with `fix`, its text with every fix); the project's .markdownlint.json(c) is read as data. */
    lint(filePath: string, text: string, folder: string, fix: boolean): Promise<MarkdownlintResult>;
  };
  editorconfig: {
    /** What the project's .editorconfig files set for this file (read as data). */
    get(filePath: string): Promise<EditorConfigProps>;
  };
  notebook: {
    /** Runs one cell in the notebook's own Python process (started on first use). */
    run(notebookPath: string, cellId: string, code: string): Promise<NotebookRunResult>;
    /** Stops the running cell; on Windows the kernel restarts (`restarted`), losing its variables. */
    interrupt(notebookPath: string): Promise<{ restarted: boolean }>;
    restart(notebookPath: string): Promise<NotebookStartResult>;
    shutdown(notebookPath: string): Promise<void>;
    /** Outputs and kernel state, for every open notebook. */
    onEvent(cb: (ev: KernelEvent & { path: string }) => void): () => void;
  };
  tests: {
    /** The folder's test frameworks and the tests they list (jest's appear after a run). */
    discover(root: string): Promise<TestDiscovery>;
    /** Runs one framework's tests: all, one file, or one test (file and name). */
    run(root: string, framework: TestFramework, only?: { file: string; name?: string }): Promise<TestRunResult>;
  };
  search: {
    /** Text search; options add regex, case, whole word and include/exclude globs. */
    text(query: string, dirPath: string, options?: SearchOptions): Promise<SearchResult[]>;
    /** Replace on disk in every matching file except `scope.skip` (or only `scope.only`). */
    replace(dirPath: string, query: string, options: SearchOptions, replacement: string, scope: ReplaceScope): Promise<ReplaceResult>;
    hybrid(query: string, dirPath: string): Promise<HybridSearchResult[]>;
    /** Engine of the last text search: bundled ripgrep, rg on PATH, or the Node fallback. */
    engine(): Promise<{ last: 'bundled' | 'path' | 'node' | null; bundled: boolean }>;
  };
  agent: {
    send(req: AgentRequest): Promise<AgentReply>;
    estimate(message: string, model?: string): Promise<AgentEstimate>;
    usage(): Promise<AgentUsage>;
    budgetContinue(scope: string, n: number): Promise<AgentUsage>;
    /** Activity trace: real per-tool-call timings from daemon chat events. */
    trace(): Promise<AgentTraceOut>;
    /** Whether the agent can answer now (signed in or own key). */
    access(): Promise<AgentAccess>;
    /** Allow a tool the agent was refused, for this session. */
    approveTool(tool: string): Promise<{ ok: boolean; error?: string }>;
    /** Cloud models to offer now: free ones, plus paid ones with the user's own keys. */
    models(): Promise<{ cloud: AgentModelOption[] }>;
  };
  /** The user's own provider keys (Settings > AI models). Values never come back. */
  keys: {
    status(): Promise<KeyStatus>;
    save(provider: KeyProvider, key: string): Promise<KeySaveResult>;
    /** Reads the clipboard in the main process, on click; its text never comes back. */
    saveFromClipboard(provider: KeyProvider): Promise<KeySaveResult>;
    remove(provider: KeyProvider): Promise<KeyStatus>;
  };
  loopguard: {
    status(): Promise<LoopGuardStatus>;
  };
  context: {
    meter(): Promise<ContextUsage>;
    pin(text: string): Promise<PinnedFact>;
    unpin(id: string): Promise<boolean>;
    pins(): Promise<PinnedFact[]>;
    compactPreview(messages: AgentMessage[]): Promise<CompactionPreview>;
    track(userText: string, assistantText: string): Promise<ContextUsage>;
  };
  session: {
    rewind(sessionId: string, entryId: string): Promise<unknown>;
    branch(sessionId: string, entryId?: string, title?: string): Promise<unknown>;
    export(sessionId: string, format: 'jsonl' | 'markdown'): Promise<unknown>;
  };
  policy: {
    evaluate(command: string, cwd: string): Promise<PolicyEval>;
  };
  hooks: {
    list(workspaceDir?: string): Promise<HookInfo[]>;
  };
  evidence: {
    get(diffText: string, goal: string): Promise<EvidenceSummary>;
  };
  local: {
    status(): Promise<LocalChatStatus>;
    models(): Promise<LocalModel[]>;
    probe(): Promise<LocalProbeResult>;
    privacy(): Promise<boolean>;
    setPrivacy(on: boolean): Promise<boolean>;
  };
  org: {
    load(workspaceDir?: string): Promise<OrgPolicySummary>;
    locked(key: string, workspaceDir?: string): Promise<boolean>;
    audit(limit?: number): Promise<OrgAuditEvent[]>;
  };
  update: {
    check(): Promise<UpdateCheckOut>;
    download(url: string): Promise<UpdateDownloadOut>;
    install(path: string): Promise<void>;
  };
  streak: {
    get(): Promise<StreakInfoOut>;
    noteEdit(): Promise<void>;
    activity(days: number): Promise<ActivityDayOut[]>;
    startVacation(days: number): Promise<{ until: string | null; error?: string }>;
    markRiskShown(): Promise<void>;
    /** Today's quests, XP and badges. */
    progress(): Promise<ProgressOut>;
    /** Fires when a commit, agent task or test run changed the streak. */
    onChanged(cb: () => void): () => void;
  };
  /** Voice input: speech to text on this computer (electron/voiceService.ts). */
  voice: {
    status(): Promise<VoiceStatus>;
    /** Asks the system for microphone access where it must (macOS); true when allowed. */
    prepare(): Promise<boolean>;
    /** 16 kHz mono samples, at most 30 s. */
    transcribe(samples: Float32Array): Promise<VoiceResult>;
  };
  /** End-to-end encrypted sync with the Sunday account (electron/syncService.ts). */
  sync: {
    status(): Promise<SyncStatusOut>;
    run(input: { passphrase: string; includeSessions: boolean }): Promise<SyncRunOut>;
  };
  /** Opt-in weekly leagues and squads (electron/leagueService.ts). */
  league: {
    get(): Promise<LeagueStateOut>;
    join(name: string): Promise<LeagueStateOut>;
    leave(): Promise<LeagueStateOut>;
    createSquad(name: string): Promise<LeagueStateOut>;
    joinSquad(code: string): Promise<LeagueStateOut>;
    leaveSquad(): Promise<LeagueStateOut>;
  };
  memory: {
    list(limit?: number): Promise<MemoryRecordOut[]>;
    search(query: string, limit?: number): Promise<MemoryRecordOut[]>;
    save(input: SaveMemoryInput): Promise<MemoryRecordOut>;
    remove(id: string): Promise<boolean>;
  };
  missions: {
    list(): Promise<MissionOut[]>;
    create(input: CreateMissionInput): Promise<MissionOut>;
    start(id: string): Promise<MissionOut>;
    refresh(id: string): Promise<MissionOut>;
    stop(id: string): Promise<MissionOut>;
  };
  /** The Sunday Chat window: a plain conversation beside the IDE. */
  chat: {
    open(): Promise<void>;
  };
  account: {
    status(): Promise<AccountStatusOut>;
    signIn(): Promise<AccountStatusOut>;
    signOut(): Promise<void>;
    quota(): Promise<QuotaResultOut>;
  };
  ops: {
    routingPolicies(): Promise<RoutePolicyOut[]>;
    routingRecent(): Promise<RoutingRecentOut>;
    sessions(): Promise<SessionSummary[]>;
    sessionLog(sessionId: string): Promise<SessionLogEntryOut[]>;
    policyInfo(): Promise<PolicyInfoOut>;
    hooksConsent(): Promise<HookConsentOut[]>;
    securityStatus(): Promise<SecurityStatusOut>;
    browserOpen(url: string): Promise<BrowserOpenOut>;
    browserScreenshot(): Promise<string>;
    browserVisualDiff(beforePng: string, afterPng: string, threshold?: number): Promise<VisualDiffOut>;
    browserA11yScan(): Promise<A11yScanOut>;
    browserViewportMatrix(url: string): Promise<ViewportShot[]>;
    scoreboard(): Promise<ScoreboardOut>;
  };
}

export interface SearchResult {
  path: string;
  line: number;
  column: number;
  text: string;
}

export interface HybridSearchResult {
  path: string;
  line: number;
  text: string;
  why: string;
  score: number;
}

export interface SundaySettings {
  /** A theme id from src/theme/themes.ts; unknown ids fall back to Sunday Dark. */
  theme: string;
  /** 'sunday' (text badges) or 'material' (the built-in Material Icon Theme). */
  fileIconTheme: string;
  editorFontSize: number;
  editorFontFamily: string;
  editorTabSize: number;
  editorWordWrap: boolean;
  /** Code overview strip on the right of the editor. */
  editorMinimap: boolean;
  /** Write files a second after typing stops. */
  autoSave: boolean;
  terminalFontSize: number;
  /** One automatic update check ~30s after startup. */
  checkForUpdatesOnStartup: boolean;
  /** LSP servers: { "<monacoLanguageId>": ["command", ...args] } */
  lspServers: Record<string, string[]>;
  /** Use the language servers that ship with Sunday (TS/JS, Python). */
  builtinLanguageServers: boolean;
  /** Start language servers found on PATH (rust-analyzer, gopls, clangd, …). */
  detectLanguageServers: boolean;
  /** Streak flame in the status bar. */
  showStreak: boolean;
  /** One "streak at risk" reminder a day. */
  streakReminders: boolean;
  /** A notice when a daily quest is done or a badge is earned (after agent use). */
  progressNotices: boolean;
  /** Microphone button beside the agent's and Sunday Chat's message box. */
  voiceInput: boolean;
  /** Sync also uploads chat sessions (newest first, up to the 5 MiB copy). */
  syncIncludeSessions: boolean;
  /** Whisper language code, or "auto" to detect it each time. */
  voiceLanguage: string;
  /** The agent may open pages in Chrome or Edge on this computer (off until turned on). */
  agentBrowser: boolean;
  // ---- VS Code's essential settings (applied live; see Settings) ----
  editorLineNumbers: 'on' | 'off' | 'relative';
  editorRenderWhitespace: 'none' | 'boundary' | 'selection' | 'trailing' | 'all';
  editorCursorStyle: 'line' | 'block' | 'underline';
  editorCursorBlinking: 'blink' | 'smooth' | 'phase' | 'expand' | 'solid';
  editorFontLigatures: boolean;
  /** Line height in pixels; 0 picks it from the font size. */
  editorLineHeight: number;
  editorInsertSpaces: boolean;
  /** Use the indentation a file already has instead of the tab size. */
  editorDetectIndentation: boolean;
  editorBracketPairColorization: boolean;
  editorStickyScroll: boolean;
  /** Vertical rulers, as columns: "80, 120". */
  editorRulers: string;
  editorMultiCursorModifier: 'alt' | 'ctrlCmd';
  editorAutoClosingBrackets: 'always' | 'languageDefined' | 'beforeWhitespace' | 'never';
  editorFormatOnSave: boolean;
  editorFormatOnPaste: boolean;
  /** Format Document and format-on-save use Ruff for Python files. */
  pythonFormatWithRuff: boolean;
  /** Format Document and format-on-save use the built-in Prettier for the languages it knows. */
  formatWithPrettier: boolean;
  /** Check JavaScript, TypeScript, Vue and Svelte files with the project's own ESLint. */
  eslintEnabled: boolean;
  /** On save, apply every ESLint auto-fix (before formatting). */
  eslintFixOnSave: boolean;
  /** Check CSS, SCSS and Less files with the project's own Stylelint. */
  stylelintEnabled: boolean;
  /** On save, apply every Stylelint auto-fix (before formatting). */
  stylelintFixOnSave: boolean;
  /** YAML: download schemas (SchemaStore.org, a URL a file names); off: nothing is downloaded. */
  schemaDownloads: boolean;
  /** Tailwind CSS IntelliSense in Tailwind projects (once the folder is allowed). */
  tailwindEnabled: boolean;
  /** Error Lens: each line's most serious problem after the line's end. */
  errorLens: boolean;
  nextEditSuggestions: boolean;
  /** Spell check comments, strings, Markdown and text. */
  spellCheck: boolean;
  /** Words spell check accepts, separated by commas. */
  spellWords: string;
  /** CSV and TSV columns each in their own colour. */
  rainbowCsv: boolean;
  /** Emmet abbreviations (ul>li*3) in HTML, CSS and JSX/TSX files. */
  emmet: boolean;
  /** markdownlint's checks in Markdown files, with quick fixes. */
  markdownlint: boolean;
  /** Indentation, line endings and save rules from the project's .editorconfig files. */
  editorconfig: boolean;
  /** The SQL dialect Format Document uses for .sql files. */
  sqlDialect: string;
  /** Each indentation step of a line tinted. */
  indentRainbow: boolean;
  /** Comments starting with !, ?, TODO, * or a second marker coloured. */
  betterComments: boolean;
  /** File names completed in HTML src/href, CSS url() and Markdown links. */
  pathCompletion: boolean;
  /** Status bar: who last changed the cursor's line (git blame). */
  gitBlameStatusBar: boolean;
  /** Editor: the same, faded after the cursor's line. */
  gitBlameEditorDecoration: boolean;
  editorMouseWheelZoom: boolean;
  editorSmoothScrolling: boolean;
  editorQuickSuggestions: boolean;
  editorAcceptSuggestionOnEnter: 'on' | 'smart' | 'off';
  editorScrollBeyondLastLine: boolean;
  /** Milliseconds after typing stops before Auto Save writes. */
  autoSaveDelay: number;
  filesTrimTrailingWhitespace: boolean;
  filesInsertFinalNewline: boolean;
  /** Globs hidden in the Explorer, comma separated. */
  filesExclude: string;
  explorerConfirmDelete: boolean;
  terminalCursorStyle: 'block' | 'underline' | 'bar';
  terminalCursorBlink: boolean;
  terminalScrollback: number;
  terminalLineHeight: number;
  terminalCopyOnSelection: boolean;
  /** Reopen the last folder when Sunday starts. */
  windowRestoreFolder: boolean;
}

export interface GitFileChange {
  path: string;
  /** Porcelain status letter: M, A, D, R, ?, U … */
  status: string;
  staged: boolean;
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

export type { OpenVsxExtension, InstalledExtension } from './extensionMeta.js';
import type { OpenVsxExtension, InstalledExtension } from './extensionMeta.js';

export type AgentMode = 'auto' | 'architect' | 'implementer' | 'reviewer';

export interface AgentMessage {
  role: 'user' | 'assistant';
  content: string;
}

export interface AgentRequest {
  message: string;
  mode: AgentMode;
  model: string;
  history: AgentMessage[];
  /** The folder open in the IDE: the agent works there. */
  cwd?: string;
}

export interface AgentReply {
  content: string;
  /** When true, the hard budget was hit and the agent paused. */
  budgetPaused: boolean;
  /** Requests consumed by this turn. */
  requestsUsed: number;
  /** Set when the turn failed: the raw reason, and what kind of failure it was. */
  error?: string;
  errorKind?: AgentErrorKind;
  /** A tool the agent needed but the user has not allowed yet. */
  approval?: { tool: string; what: string; detail?: string };
}

/** Whether the built-in agent can answer: signed in, or the user's own provider key. */
export interface AgentAccess {
  signedIn: boolean;
  /** A provider key or Sunday token in the environment. */
  ownKey: boolean;
  /** False in a build made without Sunday's Google sign-in settings. */
  signInAvailable: boolean;
}

export interface AgentEstimate {
  min: number;
  max: number;
  confidence: 'low' | 'medium' | 'high';
  rationale: string;
}

export interface AgentUsage {
  used: number;
  limit: number;
  resetAt: string;
  taskSpend: number;
  costPerSuccessfulTask?: number;
  pausedScopes?: string[];
}

/** One timed tool call from the daemon's real chat/event stream. */
export interface AgentTraceEntryOut {
  callId: string;
  name: string;
  argsSummary: string;
  startedAt: number;
  durationMs?: number;
  status: 'running' | 'ok' | 'error';
  resultSummary?: string;
}

/** One agent turn's activity trace (newest first in AgentTraceOut). */
export interface AgentTurnTraceOut {
  turnId: string;
  sessionId?: string;
  startedAt: number;
  finishedAt?: number;
  status: 'running' | 'done' | 'error';
  entries: AgentTraceEntryOut[];
  usage?: { inputTokens?: number; outputTokens?: number };
}

export interface AgentTraceOut {
  turns: AgentTurnTraceOut[];
}

/** Auto-update check result (mirrors electron/updateManager.ts). */
export interface UpdateCheckOut {
  available: boolean;
  latest?: string;
  downloadUrl?: string;
  assetName?: string;
  releaseNotes?: string;
  publishedAt?: string;
  source?: 'gateway' | 'github';
  error?: string;
}

export interface UpdateDownloadOut {
  path: string;
  sizeBytes: number;
}

/** One heatmap day (mirrors electron/streakService.ts ActivityDay). */
export interface ActivityDayOut {
  day: string;
  commits: number;
  editMinutes: number;
  prsMerged: number;
  aiTasks: number;
  testsRun: number;
  streakDay: boolean;
  level: 0 | 1 | 2 | 3 | 4;
}

/** Streak/engagement info (mirrors ext-agent StreakInfo). */
export interface StreakInfoOut {
  current: number;
  longest: number;
  lastActiveDate: string;
  freezesAvailable: number;
  freezeMilestone: number;
  vacationDaysUsed: number;
  vacationYear: number;
  vacationStart: string;
  vacationUntil: string;
  lastRiskNotifiedDate: string;
  lastMilestoneNotifiedAt: number;
  todayKey: string;
  todayIsActive: boolean;
  onVacation: boolean;
  atRisk: boolean;
  nextMilestone: { daysAway: number; bonus: number; atDays: number } | null;
}

/** Quests, XP and badges (mirrors electron/streakService.ts ProgressInfo). */
export interface ProgressOut {
  today: string;
  quests: Array<{
    id: string;
    level: 'easy' | 'medium' | 'hard';
    title: string;
    xp: number;
    done: boolean;
    progress: Array<{ metric: 'commits' | 'aiTasks' | 'testsRun'; have: number; need: number }>;
  }>;
  xpToday: number;
  xpTotal: number;
  achievements: Array<{
    id: string;
    tier: 'starter' | 'rare';
    title: string;
    description: string;
    earnedOn: string | null;
    have: number;
    need: number;
  }>;
  agentUsedThisSession: boolean;
  rank: RankOut;
}

/** Proficiency rank (mirrors ext-agent/src/engagement/rank.ts RankSnapshot). */
export interface RankOut {
  points: number;
  rank: { index: number; id: string; title: string; min: number };
  next: { index: number; id: string; title: string; min: number } | null;
  toNext: number;
  progress: number;
  recent: Array<{ day: string; signal: 'bug-fixed' | 'first-pass' | 'regression'; points: number; test: string }>;
  comebackUntil: string | null;
}

/** One league group row (mirrors electron/leagueService.ts LeagueStanding). */
export interface LeagueStandingOut {
  name: string;
  xp: number;
  you: boolean;
}

/** The squad the user is in (mirrors LeagueSquad). */
export interface LeagueSquadOut {
  name: string;
  code: string;
  members: string[];
  weekXp: number;
  goal: number;
  celebrations: string[];
}

/** A joined league as the user sees it (mirrors LeagueView). */
export interface LeagueViewOut {
  name: string;
  tier: { index: number; name: string };
  week: string;
  weekEnds: string;
  xp: number;
  group: LeagueStandingOut[];
  moveUp: number;
  moveDown: number;
  squad: LeagueSquadOut | null;
}

/** What the League tab shows (mirrors LeagueState). */
/** Is there a synced copy on the account (mirrors electron/syncService.ts SyncStatus). */
export type SyncStatusOut =
  | { state: 'signed-out' }
  | { state: 'no-copy' }
  | { state: 'copy'; updatedAt: string }
  | { state: 'unavailable'; error: string };

/** One sync's outcome (mirrors SyncRunResult; counts only, no content). */
export type SyncRunOut =
  | { ok: true; summary: string; updatedAt: string }
  | { ok: false; error: string; signedOut?: boolean };

export type LeagueStateOut =
  | { state: 'signed-out'; error?: string }
  | { state: 'not-joined'; error?: string }
  | { state: 'joined'; view: LeagueViewOut; error?: string }
  | { state: 'unavailable'; error: string };

/** One Second Brain memory record (mirrors @sunday/skills LongTermMemory). */
export interface MemoryRecordOut {
  id: string;
  text: string;
  timestamp: string;
  project: string;
  tags: string[];
  source: 'auto' | 'manual';
}

export interface SaveMemoryInput {
  text: string;
  tags?: string[];
}

/** Mission Control shapes (mirror electron/missionService.ts). */
export interface PlannedUnitOut {
  id: string;
  title: string;
  owns_paths: string[];
  acceptance: string[];
  budget: number;
}

export interface MissionPlanOut {
  units: PlannedUnitOut[];
  totalBudget: number;
}

export type UnitRunStatusOut = 'queued' | 'running' | 'verifying' | 'done' | 'failed' | 'cancelled';

export interface UnitRunStateOut {
  id: string;
  title: string;
  status: UnitRunStatusOut;
  worktreePath?: string;
  model?: string;
  steps?: number;
  sha?: string;
  error?: string;
}

export type MissionStatusOut =
  | 'planned'
  | 'queued'
  | 'running'
  | 'done'
  | 'failed'
  | 'stopped'
  | 'error';

export interface MissionLogEntryOut {
  ts: string;
  unitId?: string;
  phase: string;
  detail?: string;
}

export interface MissionOut {
  id: string;
  goal: string;
  model?: string;
  workspaceRoot: string;
  createdAt: string;
  updatedAt: string;
  status: MissionStatusOut;
  runId?: string;
  plan?: MissionPlanOut;
  units?: UnitRunStateOut[];
  logTail: MissionLogEntryOut[];
  error?: string;
}

export interface CreateMissionInput {
  goal: string;
  model?: string;
  workspaceRoot: string;
}

/** Account shapes (mirror electron/accountManager.ts). */
export interface AccountUserOut {
  id: string;
  email?: string;
  displayName?: string;
  avatarUrl?: string;
}

export interface AccountStatusOut {
  signedIn: boolean;
  user?: AccountUserOut;
  /** Plan id from GET /me/entitlements when known. */
  plan?: string;
  /** True when showing the last known account (gateway unreachable). */
  stale?: boolean;
  /** Human-readable, token-free error message. */
  error?: string;
}

export interface QuotaOut {
  requestsUsed: number;
  tokensIn: number;
  tokensOut: number;
  baseQuota: number;
  totalQuota: number;
  quotaRemaining: number;
}

export type QuotaResultOut = QuotaOut | { error: string };

export interface LoopGuardStatus {
  tripped: boolean;
  triggerKind?: string;
  recentCalls: number;
}

export interface ContextUsage {
  used: number;
  limit: number;
  percent: number;
  breakdown: Record<string, number>;
  pinnedCount: number;
}

export interface PinnedFact {
  id: string;
  text: string;
  pinnedBy: string;
  createdAt: number;
}

export interface CompactionPreview {
  toSummarize: string[];
  toDrop: string[];
  toTrim: string[];
  protected: string[];
  tokensBefore: number;
  tokensAfter: number;
  draftSummary: string;
}

export interface PolicyEval {
  tier: string;
  decision: 'allow' | 'ask' | 'deny';
  reasons: string[];
}

export interface HookInfo {
  name: string;
  event: string;
  enabled: boolean;
  source: 'repo' | 'user';
}

export interface EvidenceSummary {
  hunks: number;
  highRisk: number;
  unrelated: number;
  topRisks: { path: string; tier: string; reason: string }[];
}

/** F14: Local-first Chat (Ollama) shapes — mirror @sunday/gateway local-chat. */
export interface LocalChatStatus {
  enabled: boolean;
  available: boolean;
  agentCapable: boolean | null;
  probedAt?: string;
  model: string;
  host: string;
}

export interface LocalModel {
  /** "ollama:<bare-id>" ref the router understands. */
  id: string;
  label: string;
  contextWindow: number;
  supportsTools: boolean;
}

export interface LocalProbeCheck {
  pass: boolean;
  detail: string;
}

export interface LocalProbeResult {
  model: string;
  agentCapable: boolean;
  checks: {
    toolCall: LocalProbeCheck;
    json: LocalProbeCheck;
    editApply: LocalProbeCheck;
  };
  probedAt: string;
}

/** F15: Team Governance shapes — mirror @sunday/org. */
export interface OrgPolicySummary {
  found: boolean;
  path?: string;
  orgId?: string;
  orgName?: string;
  verifiedKeyId: string | null;
  locked: string[];
  policyProfile: string;
  allowedModels: string[] | null;
  allowedProviders: string[] | null;
  budgets: Record<string, unknown>;
  error?: string;
}

export interface OrgAuditEvent {
  id: string;
  ts: string;
  type: string;
  actor: string;
  summary: string;
}

/** UI WAVE: Sunday Ops view shapes — mirror electron/opsBackend.ts. */
export interface RoutePolicyOut {
  taskClass: string;
  primary: string;
  fallbacks: string[];
  downgrade: string;
}

export interface RoutingLogEntryOut {
  seq: number;
  ts: string;
  kind: string;
  taskClass: string;
  requestedModel: string;
  primary?: string;
  chosen?: string;
  providerId?: string;
  ok?: boolean;
  reason?: string;
  error?: string;
  latencyMs?: number;
}

export interface RoutingRecentOut {
  available: boolean;
  entries: RoutingLogEntryOut[];
  note: string;
}

export interface SessionSummary {
  id: string;
  title?: string;
  cwd?: string;
  model?: string;
  createdAt?: number;
  updatedAt?: number;
}

export interface SessionLogEntryOut {
  seq: number;
  id: string;
  ts: string;
  type: string;
  summary: string;
}

export interface PolicyInfoOut {
  tiers: string[];
  profiles: string[];
  matrix: Record<string, Record<string, string>>;
  currentProfile: string;
  profileSource: string;
}

export interface HookConsentOut {
  hash: string;
  workspaceRoot: string;
  consentedAt: string;
}

export interface InjectionRuleInfoOut {
  rule: string;
  detail: string;
  severity: 'block' | 'ask';
}

export interface SecurityStatusOut {
  firewallRules: InjectionRuleInfoOut[];
  sinkTiers: { sink: string; tier: string }[];
  secretScan: { available: boolean; note: string };
  mcpPins: { available: boolean; note: string };
}

export interface BrowserOpenOut {
  ok: boolean;
  url?: string;
  title?: string;
  needsApproval?: boolean;
  origin?: string;
}

export interface VisualDiffOut {
  diffPixels: number;
  totalPixels: number;
  diffRatio: number;
  diffPath?: string;
  width?: number;
  height?: number;
}

export interface A11yViolationOut {
  id: string;
  impact: string | null;
  description: string;
  nodes: number;
}

export interface A11yScanOut {
  url?: string;
  violations: A11yViolationOut[];
  passes: number;
}

export interface ViewportShot {
  name: string;
  width: number;
  height: number;
  path?: string;
  png?: string;
}

export interface ScoreboardRow {
  model: string;
  runs: number;
  passRate: string;
  toolReliability: string;
  medianTime: string;
  costPerSuccess: string;
  loopTriggerRate: string;
}

export interface ScoreboardOut {
  found: boolean;
  generatedAt?: string;
  rows: ScoreboardRow[];
  note: string;
}

const api: SundayAPI = {
  window: {
    minimize: () => ipcRenderer.invoke('sunday:window:minimize'),
    maximize: () => ipcRenderer.invoke('sunday:window:maximize'),
    close: () => ipcRenderer.invoke('sunday:window:close'),
    isMaximized: () => ipcRenderer.invoke('sunday:window:isMaximized'),
    toggleDevTools: () => ipcRenderer.invoke('sunday:window:toggleDevTools'),
    onSaveAllAndClose: (cb) => {
      const h = () => cb();
      ipcRenderer.on('sunday:save-all-and-close', h);
      return () => ipcRenderer.removeListener('sunday:save-all-and-close', h);
    },
  },
  dialog: {
    openFolder: () => ipcRenderer.invoke('sunday:dialog:openFolder'),
    openFiles: () => ipcRenderer.invoke('sunday:dialog:openFiles'),
    saveFile: (defaultPath) => ipcRenderer.invoke('sunday:dialog:saveFile', defaultPath),
    ask: (opts) => ipcRenderer.invoke('sunday:dialog:ask', opts),
  },
  app: {
    info: () => ipcRenderer.invoke('sunday:app:info'),
    noticesPath: () => ipcRenderer.invoke('sunday:app:notices'),
    about: () => ipcRenderer.invoke('sunday:app:about'),
  },
  zoom: {
    get: () => webFrame.getZoomLevel(),
    set: (level) => webFrame.setZoomLevel(Math.max(-3, Math.min(5, level))),
  },
  fs: {
    readDir: (dirPath) => ipcRenderer.invoke('sunday:fs:readDir', dirPath),
    listFiles: (dirPath) => ipcRenderer.invoke('sunday:fs:listFiles', dirPath),
    readFile: (filePath) => ipcRenderer.invoke('sunday:fs:readFile', filePath),
    writeFile: (filePath, content) => ipcRenderer.invoke('sunday:fs:writeFile', filePath, content),
    createFile: (filePath) => ipcRenderer.invoke('sunday:fs:createFile', filePath),
    createDir: (dirPath) => ipcRenderer.invoke('sunday:fs:createDir', dirPath),
    deletePath: (targetPath, opts) => ipcRenderer.invoke('sunday:fs:deletePath', targetPath, opts),
    renamePath: (oldPath, newPath) => ipcRenderer.invoke('sunday:fs:renamePath', oldPath, newPath),
  },
  watch: {
    start: (dirPath) => ipcRenderer.invoke('sunday:watch:start', dirPath),
    stop: () => ipcRenderer.invoke('sunday:watch:stop'),
    add: (dirPath) => ipcRenderer.invoke('sunday:watch:add', dirPath),
    remove: (dirPath) => ipcRenderer.invoke('sunday:watch:remove', dirPath),
    onChanged: (cb) => {
      const listener = (
        _e: unknown,
        info: { dirPath: string; filename: string; paths?: string[] },
      ): void => cb(info);
      ipcRenderer.on('sunday:fs-changed', listener);
      return () => ipcRenderer.removeListener('sunday:fs-changed', listener);
    },
  },
  lsp: {
    startUser: (languageId, cwd) => ipcRenderer.invoke('sunday:lsp:startUser', languageId, cwd),
    startBuiltin: (key, cwd) => ipcRenderer.invoke('sunday:lsp:startBuiltin', key, cwd),
    allowProjectCode: (key, folder) => ipcRenderer.invoke('sunday:lsp:allowProjectCode', key, folder),
    forgetProjectCode: (key) => ipcRenderer.invoke('sunday:lsp:forgetProjectCode', key),
    projectFacts: (folder, root) => ipcRenderer.invoke('sunday:lsp:projectFacts', folder, root),
    detect: (languageId) => ipcRenderer.invoke('sunday:lsp:detect', languageId),
    startDetected: (key, cwd) => ipcRenderer.invoke('sunday:lsp:startDetected', key, cwd),
    fetchSchema: (url) => ipcRenderer.invoke('sunday:lsp:fetchSchema', url),
    send: (language, json) => ipcRenderer.invoke('sunday:lsp:send', language, json),
    stop: (language) => ipcRenderer.invoke('sunday:lsp:stop', language),
    onMessage: (cb) => {
      const listener = (_e: unknown, info: { language: string; payload: string }): void => cb(info);
      ipcRenderer.on('sunday:lsp:message', listener);
      return () => ipcRenderer.removeListener('sunday:lsp:message', listener);
    },
    ownedLanguages: parseLspOwnsArg(process.argv),
  },
  git: {
    branch: (dirPath) => ipcRenderer.invoke('sunday:git:branch', dirPath),
    status: (dirPath) => ipcRenderer.invoke('sunday:git:status', dirPath),
    stage: (dirPath, paths) => ipcRenderer.invoke('sunday:git:stage', dirPath, paths),
    unstage: (dirPath, paths) => ipcRenderer.invoke('sunday:git:unstage', dirPath, paths),
    commit: (dirPath, message) => ipcRenderer.invoke('sunday:git:commit', dirPath, message),
    diff: (dirPath, filePath, staged) => ipcRenderer.invoke('sunday:git:diff', dirPath, filePath, staged),
    blame: (filePath, contents) => ipcRenderer.invoke('sunday:git:blame', filePath, contents),
    fileLog: (filePath) => ipcRenderer.invoke('sunday:git:fileLog', filePath),
    fileVersions: (filePath, before, after) => ipcRenderer.invoke('sunday:git:fileVersions', filePath, before, after),
    graph: (folder, skip) => ipcRenderer.invoke('sunday:git:graph', folder, skip),
    commitDetails: (root, sha) => ipcRenderer.invoke('sunday:git:commitDetails', root, sha),
  },
  http: {
    send: (id, request) => ipcRenderer.invoke('sunday:http:send', id, request),
    cancel: (id) => ipcRenderer.invoke('sunday:http:cancel', id),
  },
  settings: {
    get: () => ipcRenderer.invoke('sunday:settings:get'),
    set: (patch) => ipcRenderer.invoke('sunday:settings:set', patch),
    onChanged: (cb) => {
      const listener = (_e: unknown, s: SundaySettings): void => cb(s);
      ipcRenderer.on('sunday:settings-changed', listener);
      return () => ipcRenderer.removeListener('sunday:settings-changed', listener);
    },
  },
  importer: {
    detect: (workspaceDir) => ipcRenderer.invoke('sunday:import:detect', workspaceDir),
    plan: (workspaceDir) => ipcRenderer.invoke('sunday:import:plan', workspaceDir),
    apply: (plan) => ipcRenderer.invoke('sunday:import:apply', plan),
  },
  extensions: {
    search: (query) => ipcRenderer.invoke('sunday:extensions:search', query),
    list: () => ipcRenderer.invoke('sunday:extensions:list'),
    install: (ext) => ipcRenderer.invoke('sunday:extensions:install', ext),
    uninstall: (id) => ipcRenderer.invoke('sunday:extensions:uninstall', id),
    setEnabled: (id, enabled) => ipcRenderer.invoke('sunday:extensions:setEnabled', id, enabled),
    icon: (url) => ipcRenderer.invoke('sunday:extensions:icon', url),
    contributions: () => ipcRenderer.invoke('sunday:extensions:contributions'),
    onigWasm: () => ipcRenderer.invoke('sunday:extensions:onigWasm'),
    hostScan: () => ipcRenderer.invoke('sunday:extensions:hostScan'),
    hostActivate: (rootPath) => ipcRenderer.invoke('sunday:extensions:hostActivate', rootPath),
    executeCommand: (id, args) => ipcRenderer.invoke('sunday:extensions:executeCommand', id, args),
    onMessage: (cb) => {
      const listener = (_e: unknown, info: { kind: string; message: string }): void => cb(info);
      ipcRenderer.on('sunday:ext:message', listener);
      return () => ipcRenderer.removeListener('sunday:ext:message', listener);
    },
    onOutput: (cb) => {
      const listener = (_e: unknown, info: { method: string; name: string; value?: string }): void => cb(info);
      ipcRenderer.on('sunday:ext:output', listener);
      return () => ipcRenderer.removeListener('sunday:ext:output', listener);
    },
  },
  run: {
    plan: (filePath, language) => ipcRenderer.invoke('sunday:run:plan', filePath, language),
    webProject: (filePath, root) => ipcRenderer.invoke('sunday:run:webProject', filePath, root),
  },
  live: {
    start: (root, file) => ipcRenderer.invoke('sunday:live:start', root, file),
    stop: () => ipcRenderer.invoke('sunday:live:stop'),
    status: () => ipcRenderer.invoke('sunday:live:status'),
    openPreview: (url) => ipcRenderer.invoke('sunday:live:openPreview', url),
    openExternal: (url) => ipcRenderer.invoke('sunday:live:openExternal', url),
    devServerUp: (url) => ipcRenderer.invoke('sunday:live:devServerUp', url),
  },
  debug: {
    launch: (cwd, program, args, opts) => ipcRenderer.invoke('sunday:debug:launch', cwd, program, args, opts),
    control: (cmd) => ipcRenderer.invoke('sunday:debug:control', cmd),
    variables: (ref) => ipcRenderer.invoke('sunday:debug:variables', ref),
    frameVariables: (frameId) => ipcRenderer.invoke('sunday:debug:frameVariables', frameId),
    setBreakpoints: (file, breakpoints) => ipcRenderer.invoke('sunday:debug:setBreakpoints', file, breakpoints),
    evaluate: (expression, context, frameId) => ipcRenderer.invoke('sunday:debug:evaluate', expression, context, frameId),
    onEvent: (cb) => {
      const listener = (_e: unknown, ev: DebugEvent): void => cb(ev);
      ipcRenderer.on('sunday:debug-event', listener);
      return () => ipcRenderer.removeListener('sunday:debug-event', listener);
    },
    stop: () => ipcRenderer.invoke('sunday:debug:stop'),
    onOutput: (cb) => {
      const listener = (_e: unknown, info: { stream: 'stdout' | 'stderr'; text: string }): void => cb(info);
      ipcRenderer.on('sunday:debug-output', listener);
      return () => ipcRenderer.removeListener('sunday:debug-output', listener);
    },
    onExit: (cb) => {
      const listener = (_e: unknown, info: { exitCode: number; error?: string }): void => cb(info);
      ipcRenderer.on('sunday:debug-exit', listener);
      return () => ipcRenderer.removeListener('sunday:debug-exit', listener);
    },
  },
  tasks: {
    list: (root) => ipcRenderer.invoke('sunday:tasks:list', root),
    run: (root, id) => ipcRenderer.invoke('sunday:tasks:run', root, id),
    stop: (runId) => ipcRenderer.invoke('sunday:tasks:stop', runId),
    onEvent: (cb) => {
      const listener = (_e: unknown, ev: TaskEvent): void => cb(ev);
      ipcRenderer.on('sunday:task-event', listener);
      return () => ipcRenderer.removeListener('sunday:task-event', listener);
    },
  },
  pty: {
    spawn: (id, cwd, cols, rows) => ipcRenderer.invoke('sunday:pty:spawn', id, cwd, cols, rows),
    write: (id, data) => ipcRenderer.invoke('sunday:pty:write', id, data),
    resize: (id, cols, rows) => ipcRenderer.invoke('sunday:pty:resize', id, cols, rows),
    kill: (id) => ipcRenderer.invoke('sunday:pty:kill', id),
    onData: (cb) => {
      const listener = (_e: unknown, info: { id: string; data: string }): void => cb(info);
      ipcRenderer.on('sunday:pty-data', listener);
      return () => ipcRenderer.removeListener('sunday:pty-data', listener);
    },
    onExit: (cb) => {
      const listener = (_e: unknown, info: { id: string; exitCode: number }): void => cb(info);
      ipcRenderer.on('sunday:pty-exit', listener);
      return () => ipcRenderer.removeListener('sunday:pty-exit', listener);
    },
  },
  format: {
    python: (filePath, text) => ipcRenderer.invoke('sunday:format:python', filePath, text),
    prettier: (filePath, text) => ipcRenderer.invoke('sunday:format:prettier', filePath, text),
    prettierAllow: (folder, reason) => ipcRenderer.invoke('sunday:format:prettierAllow', folder, reason),
    prettierForget: () => ipcRenderer.invoke('sunday:format:prettierForget'),
  },
  lint: {
    eslint: (filePath, text, fix) => ipcRenderer.invoke('sunday:lint:eslint', filePath, text, fix),
    eslintAllow: (folder) => ipcRenderer.invoke('sunday:lint:eslintAllow', folder),
    eslintForget: () => ipcRenderer.invoke('sunday:lint:eslintForget'),
    eslintRestart: () => ipcRenderer.invoke('sunday:lint:eslintRestart'),
    stylelint: (filePath, text, fix) => ipcRenderer.invoke('sunday:lint:stylelint', filePath, text, fix),
    stylelintAllow: (folder) => ipcRenderer.invoke('sunday:lint:stylelintAllow', folder),
    stylelintForget: () => ipcRenderer.invoke('sunday:lint:stylelintForget'),
    stylelintRestart: () => ipcRenderer.invoke('sunday:lint:stylelintRestart'),
  },
  markdownlint: {
    lint: (filePath, text, folder, fix) => ipcRenderer.invoke('sunday:markdownlint:lint', filePath, text, folder, fix),
  },
  editorconfig: {
    get: (filePath) => ipcRenderer.invoke('sunday:editorconfig:get', filePath),
  },
  spell: {
    check: (filePath, text, languageId, words, folder) => ipcRenderer.invoke('sunday:spell:check', filePath, text, languageId, words, folder),
  },
  workspace: {
    pick: () => ipcRenderer.invoke('sunday:workspace:pick'),
    read: (file) => ipcRenderer.invoke('sunday:workspace:read', file),
    saveAs: (folders, names, suggested) => ipcRenderer.invoke('sunday:workspace:saveAs', folders, names, suggested),
    write: (file, folders, names) => ipcRenderer.invoke('sunday:workspace:write', file, folders, names),
  },
  notebook: {
    run: (notebookPath, cellId, code) => ipcRenderer.invoke('sunday:notebook:run', notebookPath, cellId, code),
    interrupt: (notebookPath) => ipcRenderer.invoke('sunday:notebook:interrupt', notebookPath),
    restart: (notebookPath) => ipcRenderer.invoke('sunday:notebook:restart', notebookPath),
    shutdown: (notebookPath) => ipcRenderer.invoke('sunday:notebook:shutdown', notebookPath),
    onEvent: (cb) => {
      const listener = (_e: unknown, ev: KernelEvent & { path: string }): void => cb(ev);
      ipcRenderer.on('sunday:notebook-event', listener);
      return () => ipcRenderer.removeListener('sunday:notebook-event', listener);
    },
  },
  tests: {
    discover: (root) => ipcRenderer.invoke('sunday:tests:discover', root),
    run: (root, framework, only) => ipcRenderer.invoke('sunday:tests:run', root, framework, only),
  },
  search: {
    text: (query, dirPath, options) => ipcRenderer.invoke('sunday:search:text', query, dirPath, options ?? {}),
    replace: (dirPath, query, options, replacement, scope) =>
      ipcRenderer.invoke('sunday:search:replace', dirPath, query, options, replacement, scope),
    hybrid: (query, dirPath) => ipcRenderer.invoke('sunday:search:hybrid', query, dirPath),
    engine: () => ipcRenderer.invoke('sunday:search:engine'),
  },
  agent: {
    send: (req) => ipcRenderer.invoke('sunday:agent:send', req),
    estimate: (message, model) => ipcRenderer.invoke('sunday:agent:estimate', message, model),
    usage: () => ipcRenderer.invoke('sunday:agent:usage'),
    budgetContinue: (scope, n) => ipcRenderer.invoke('sunday:budget:continue', scope, n),
    trace: () => ipcRenderer.invoke('sunday:agent:trace'),
    access: () => ipcRenderer.invoke('sunday:agent:access'),
    approveTool: (tool) => ipcRenderer.invoke('sunday:agent:approveTool', tool),
    models: () => ipcRenderer.invoke('sunday:agent:models'),
  },
  keys: {
    status: () => ipcRenderer.invoke('sunday:keys:status'),
    save: (provider, key) => ipcRenderer.invoke('sunday:keys:save', provider, key),
    saveFromClipboard: (provider) => ipcRenderer.invoke('sunday:keys:save-clipboard', provider),
    remove: (provider) => ipcRenderer.invoke('sunday:keys:remove', provider),
  },
  loopguard: {
    status: () => ipcRenderer.invoke('sunday:loopguard:status'),
  },
  context: {
    meter: () => ipcRenderer.invoke('sunday:context:meter'),
    pin: (text) => ipcRenderer.invoke('sunday:context:pin', text),
    unpin: (id) => ipcRenderer.invoke('sunday:context:unpin', id),
    pins: () => ipcRenderer.invoke('sunday:context:pins'),
    compactPreview: (messages) => ipcRenderer.invoke('sunday:context:compact-preview', messages),
    track: (userText, assistantText) => ipcRenderer.invoke('sunday:context:track', userText, assistantText),
  },
  session: {
    rewind: (sessionId, entryId) => ipcRenderer.invoke('sunday:session:rewind', sessionId, entryId),
    branch: (sessionId, entryId, title) => ipcRenderer.invoke('sunday:session:branch', sessionId, entryId, title),
    export: (sessionId, format) => ipcRenderer.invoke('sunday:session:export', sessionId, format),
  },
  policy: {
    evaluate: (command, cwd) => ipcRenderer.invoke('sunday:policy:evaluate', command, cwd),
  },
  hooks: {
    list: (workspaceDir) => ipcRenderer.invoke('sunday:hooks:list', workspaceDir),
  },
  evidence: {
    get: (diffText, goal) => ipcRenderer.invoke('sunday:evidence:get', diffText, goal),
  },
  local: {
    status: () => ipcRenderer.invoke('sunday:local:status'),
    models: () => ipcRenderer.invoke('sunday:local:models'),
    probe: () => ipcRenderer.invoke('sunday:local:probe'),
    privacy: () => ipcRenderer.invoke('sunday:local:privacy'),
    setPrivacy: (on: boolean) => ipcRenderer.invoke('sunday:local:set-privacy', on),
  },
  org: {
    load: (workspaceDir?: string) => ipcRenderer.invoke('sunday:org:load', workspaceDir),
    locked: (key: string, workspaceDir?: string) => ipcRenderer.invoke('sunday:org:locked', key, workspaceDir),
    audit: (limit?: number) => ipcRenderer.invoke('sunday:org:audit', limit),
  },
  ops: {
    routingPolicies: () => ipcRenderer.invoke('sunday:routing:policies'),
    routingRecent: () => ipcRenderer.invoke('sunday:routing:recent'),
    sessions: () => ipcRenderer.invoke('sunday:session:list'),
    sessionLog: (sessionId: string) => ipcRenderer.invoke('sunday:session:log', sessionId),
    policyInfo: () => ipcRenderer.invoke('sunday:policy:info'),
    hooksConsent: () => ipcRenderer.invoke('sunday:hooks:consent'),
    securityStatus: () => ipcRenderer.invoke('sunday:security:status'),
    browserOpen: (url: string) => ipcRenderer.invoke('sunday:browser:open', url),
    browserScreenshot: () => ipcRenderer.invoke('sunday:browser:screenshot'),
    browserVisualDiff: (beforePng: string, afterPng: string, threshold?: number) =>
      ipcRenderer.invoke('sunday:browser:visual-diff', beforePng, afterPng, threshold),
    browserA11yScan: () => ipcRenderer.invoke('sunday:browser:a11y-scan'),
    browserViewportMatrix: (url: string) => ipcRenderer.invoke('sunday:browser:viewport-matrix', url),
    scoreboard: () => ipcRenderer.invoke('sunday:eval:scoreboard'),
  },
  update: {
    check: () => ipcRenderer.invoke('sunday:update:check'),
    download: (url: string) => ipcRenderer.invoke('sunday:update:download', url),
    install: (path: string) => ipcRenderer.invoke('sunday:update:install', path),
  },
  streak: {
    get: () => ipcRenderer.invoke('sunday:streak:get'),
    noteEdit: () => ipcRenderer.invoke('sunday:streak:note-edit'),
    activity: (days: number) => ipcRenderer.invoke('sunday:streak:activity', days),
    startVacation: (days: number) => ipcRenderer.invoke('sunday:streak:vacation', days),
    markRiskShown: () => ipcRenderer.invoke('sunday:streak:risk-shown'),
    progress: () => ipcRenderer.invoke('sunday:streak:progress'),
    onChanged: (cb: () => void) => {
      const listener = (): void => cb();
      ipcRenderer.on('sunday:streak-changed', listener);
      return () => ipcRenderer.removeListener('sunday:streak-changed', listener);
    },
  },
  voice: {
    status: () => ipcRenderer.invoke('sunday:voice:status'),
    prepare: () => ipcRenderer.invoke('sunday:voice:prepare'),
    transcribe: (samples: Float32Array) => ipcRenderer.invoke('sunday:voice:transcribe', samples),
  },
  sync: {
    status: () => ipcRenderer.invoke('sunday:sync:status'),
    run: (input: { passphrase: string; includeSessions: boolean }) => ipcRenderer.invoke('sunday:sync:run', input),
  },
  league: {
    get: () => ipcRenderer.invoke('sunday:league:get'),
    join: (name: string) => ipcRenderer.invoke('sunday:league:join', name),
    leave: () => ipcRenderer.invoke('sunday:league:leave'),
    createSquad: (name: string) => ipcRenderer.invoke('sunday:league:squad-create', name),
    joinSquad: (code: string) => ipcRenderer.invoke('sunday:league:squad-join', code),
    leaveSquad: () => ipcRenderer.invoke('sunday:league:squad-leave'),
  },
  memory: {
    list: (limit?: number) => ipcRenderer.invoke('sunday:memory:list', limit),
    search: (query: string, limit?: number) =>
      ipcRenderer.invoke('sunday:memory:search', query, limit),
    save: (input: SaveMemoryInput) => ipcRenderer.invoke('sunday:memory:save', input),
    remove: (id: string) => ipcRenderer.invoke('sunday:memory:remove', id),
  },
  missions: {
    list: () => ipcRenderer.invoke('sunday:missions:list'),
    create: (input: CreateMissionInput) => ipcRenderer.invoke('sunday:missions:create', input),
    start: (id: string) => ipcRenderer.invoke('sunday:missions:start', id),
    refresh: (id: string) => ipcRenderer.invoke('sunday:missions:refresh', id),
    stop: (id: string) => ipcRenderer.invoke('sunday:missions:stop', id),
  },
  chat: {
    open: () => ipcRenderer.invoke('sunday:chat:open'),
  },
  account: {
    status: () => ipcRenderer.invoke('sunday:account:status'),
    signIn: () => ipcRenderer.invoke('sunday:account:sign-in'),
    signOut: () => ipcRenderer.invoke('sunday:account:sign-out'),
    quota: () => ipcRenderer.invoke('sunday:account:quota'),
  },
};

contextBridge.exposeInMainWorld('sunday', api);

// A sign-in or sign-out in any window (the Chat window too) refreshes the
// IDE's account chip and agent panel through the DOM event they listen for.
ipcRenderer.on('sunday:account-changed', () => {
  try {
    const g = globalThis as unknown as {
      dispatchEvent?: (event: unknown) => boolean;
      CustomEvent?: new (type: string, init?: { detail?: unknown }) => unknown;
    };
    if (typeof g.dispatchEvent === 'function' && typeof g.CustomEvent === 'function') {
      g.dispatchEvent(new g.CustomEvent('sunday:account:changed'));
    }
  } catch {
    // No DOM: nothing to refresh.
  }
});

// A key saved or removed (Settings > AI models) changes which models the
// pickers offer: they listen for this DOM event.
ipcRenderer.on('sunday:keys-changed', () => {
  try {
    const g = globalThis as unknown as {
      dispatchEvent?: (event: unknown) => boolean;
      CustomEvent?: new (type: string, init?: { detail?: unknown }) => unknown;
    };
    if (typeof g.dispatchEvent === 'function' && typeof g.CustomEvent === 'function') {
      g.dispatchEvent(new g.CustomEvent('sunday:keys:changed'));
    }
  } catch {
    // No DOM: nothing to refresh.
  }
});

// Mission mutations in the main process push 'sunday:missions:changed';
// relay it as the DOM event MissionControl listens for.
ipcRenderer.on('sunday:missions:changed', () => {
  try {
    const g = globalThis as unknown as {
      dispatchEvent?: (event: unknown) => boolean;
      CustomEvent?: new (type: string, init?: { detail?: unknown }) => unknown;
    };
    if (typeof g.dispatchEvent === 'function' && typeof g.CustomEvent === 'function') {
      g.dispatchEvent(new g.CustomEvent('sunday:missions:changed'));
    }
  } catch {
    // No DOM (shouldn't happen in the renderer preload) — ignore.
  }
});

// Main-process startup update check pushes 'sunday:update:available';
// re-broadcast it as the DOM event the status-bar pill listens for.
// (The preload shares the page's DOM at runtime; the electron tsconfig
// has no DOM lib, so reach the globals through a structural cast.)
ipcRenderer.on('sunday:update:available', (_e, result) => {
  try {
    const g = globalThis as unknown as {
      dispatchEvent?: (event: unknown) => boolean;
      CustomEvent?: new (type: string, init?: { detail?: unknown }) => unknown;
    };
    if (typeof g.dispatchEvent === 'function' && typeof g.CustomEvent === 'function') {
      g.dispatchEvent(new g.CustomEvent('sunday:update:status', { detail: result }));
    }
  } catch {
    // No DOM (shouldn't happen in the renderer preload) — ignore.
  }
});
