/**
 * LSP client — bridges real language servers to Monaco.
 *
 * Two kinds of server:
 * - Built-in (ships with Sunday, on by default): TypeScript/JavaScript via
 *   tsserver, and Python via Pyright. Started by key; the main process
 *   decides the command (electron/builtinLanguageServers.ts).
 * - User-configured: settings `lspServers` = { "<languageId>": ["cmd", ...args] },
 *   e.g. { "rust": ["rust-analyzer"] }. A user entry overrides a built-in one.
 *
 * One client per server process (TS and JS share one tsserver). Wired
 * features: diagnostics, hover, go-to-definition (across files), completion,
 * and, where the server offers them, rename (across files), find references,
 * quick fixes, signature help and formatting.
 * Full-text sync for simplicity. Requests the server sends to the editor are
 * answered (see replyToServerRequest), because servers wait for them;
 * workspace/applyEdit is applied here.
 *
 * Edits to files that are not open: Monaco applies a rename only to models
 * that exist, and refuses the whole rename otherwise. So before an edit or a
 * reference list is handed to Monaco, the workspace host (EditorArea) loads
 * every target file as a model. An edited one then shows up as an unsaved tab.
 */
import { monaco, setMonacoBuiltinDiagnostics } from './monacoSetup';
import { waitReady } from './waitReady';
import { registerCommand } from './commands';
import {
  chooseServer,
  clientCapabilitiesFor,
  companionsFor,
  CLIENT_CAPABILITIES,
  hoverPartMarkdown,
  type LspHoverPart,
  DEFAULT_SERVER_SETTINGS,
  diffWorkspaceFolders,
  folderChangeAction,
  lspLanguageIdFor,
  notificationsAfterInitialized,
  replyToServerRequest,
  schemaContentRequest,
  toMonacoCompletionKind,
  PROJECT_CODE_KEYS,
  type ProjectCodeKey,
  type LspWorkspaceFolder,
  type ProjectFacts,
  type ServerChoice,
  type ServerRequestReply,
  type ServerSettings,
  type ServerWorkspaceCapabilities,
} from './lspProtocol';
import { addDocumentFormatter, FORMATTER_PRIORITY } from './formatterRegistry';
import { folderLabel } from './workspaceRoots';
import {
  diagnosticsInRange,
  isBareCommand,
  toSignatureHelp,
  workspaceEditFiles,
  type LspCodeAction,
  type LspCommand,
  type LspDiagnostic,
  type LspRange,
  type LspTextEdit,
  type LspWorkspaceEdit,
} from './lspConvert';

/** Loads files that are not open as Monaco models (EditorArea provides it). */
export interface WorkspaceModelHost {
  /** True once a model for this file URI exists. */
  ensureModel(uri: string): Promise<boolean>;
}
let modelHost: WorkspaceModelHost | null = null;
export function setWorkspaceModelHost(host: WorkspaceModelHost | null): void {
  modelHost = host;
}

function modelFor(uri: string): monaco.editor.ITextModel | null {
  return monaco.editor.getModel(monaco.Uri.parse(uri));
}

/** Make sure a model exists for each URI. Returns the ones still missing. */
async function ensureModels(uris: Iterable<string>): Promise<string[]> {
  const missing: string[] = [];
  for (const uri of new Set(uris)) {
    if (modelFor(uri)) continue;
    const ok = modelHost ? await modelHost.ensureModel(uri).catch(() => false) : false;
    if (!ok || !modelFor(uri)) missing.push(uri);
  }
  return missing;
}

function shortName(uri: string): string {
  return decodeURIComponent(uri.split('/').pop() ?? uri);
}

/**
 * Apply a server's WorkspaceEdit to Monaco models, all files or none. Each
 * file's change is one undo step. Files are left unsaved, as in VS Code.
 */
export async function applyWorkspaceEdit(
  edit: LspWorkspaceEdit | null | undefined,
): Promise<{ applied: boolean; failureReason?: string }> {
  const { files, unsupported } = workspaceEditFiles(edit);
  if (unsupported.length) {
    return { applied: false, failureReason: `Sunday cannot ${unsupported.join(', ')} files yet` };
  }
  const missing = await ensureModels(files.map((f) => f.uri));
  if (missing.length) {
    return { applied: false, failureReason: `could not open ${missing.map(shortName).join(', ')}` };
  }
  for (const f of files) {
    const model = modelFor(f.uri);
    if (!model || !f.edits.length) continue;
    model.pushStackElement();
    model.pushEditOperations([], f.edits.map(toMonacoEdit), () => null);
    model.pushStackElement();
  }
  return { applied: true };
}

/** Fits both a Monaco text edit and an edit operation. */
function toMonacoEdit(e: LspTextEdit): { range: monaco.Range; text: string } {
  return { range: toRange(e.range), text: e.newText };
}

const CODE_ACTION_COMMAND = 'sunday.lsp.applyCodeAction';
let codeActionCommandRegistered = false;
function registerCodeActionCommand(): void {
  if (codeActionCommandRegistered) return;
  codeActionCommandRegistered = true;
  monaco.editor.registerCommand(CODE_ACTION_COMMAND, (_accessor, key: string, item: LspCodeAction | LspCommand) => {
    void clients.get(key)?.runCodeAction(item);
  });
}

interface LspBridge {
  /** The server settings.json `lspServers` names for this language; main reads the command. */
  startUser(languageId: string, cwd: string): Promise<{ ok: boolean; error?: string }>;
  startBuiltin?(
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
  allowProjectCode?(key: string, folder: string): Promise<boolean>;
  forgetProjectCode?(key: string): Promise<boolean>;
  projectFacts?(folder: string, root: string): Promise<ProjectFacts>;
  detect?(
    languageId: string,
  ): Promise<{ found: true; key: string; name: string; program: string } | { found: false; name?: string; install?: string }>;
  startDetected?(key: string, cwd: string): Promise<{ ok: boolean; error?: string }>;
  fetchSchema?(url: string): Promise<{ ok: true; text: string } | { ok: false; error: string }>;
  send(language: string, json: string): Promise<boolean>;
  stop(language: string): Promise<void>;
  onMessage(cb: (info: { language: string; payload: string }) => void): () => void;
}

function bridge(): LspBridge | null {
  const b = (window as unknown as { sunday?: { lsp?: LspBridge } }).sunday;
  return b?.lsp ?? null;
}

const clients = new Map<string, LspClient>();
let userServers: Record<string, string[]> = {};
let builtinEnabled = true;
let detectEnabled = true;
let serverSettings: ServerSettings = DEFAULT_SERVER_SETTINGS;
/** Settings > Tailwind CSS. */
let tailwindEnabled = true;
/** Completion items a companion may give at once (Tailwind gives every class it knows). */
const COMPANION_COMPLETION_LIMIT = 30_000;
/** Per folder: which companion servers its files get (lsp.projectFacts in main). */
const projectFacts = new Map<string, Promise<ProjectFacts | null>>();
/** Language → server found on PATH (null: looked, none). */
const detectedChoices = new Map<string, ServerChoice | null>();
/** Language → a known server that is not installed, and how to install it. */
const missingServers = new Map<string, { name: string; install: string }>();

/** Fired on window when what lspStatusFor returns may have changed. */
export const LSP_STATUS_EVENT = 'sunday:lsp-status';

export type LspStatus =
  | { state: 'server'; name: string }
  | { state: 'missing'; name: string; install: string }
  | { state: 'none' };

const BUILTIN_NAMES: Record<string, string> = {
  typescript: 'TypeScript (tsserver)',
  python: 'Pyright',
  html: 'HTML server',
  css: 'CSS server',
  json: 'JSON server',
  vue: 'Vue Language Server',
  svelte: 'Svelte Language Server',
  yaml: 'YAML Language Server',
  dockerfile: 'Dockerfile Language Server',
  tailwind: 'Tailwind CSS',
  compose: 'Docker Compose',
  bash: 'Bash Language Server',
  mdx: 'MDX Language Server',
  astro: 'Astro Language Server',
  prisma: 'Prisma Language Server',
};

/** Built-in servers that ask before loading the project's code, and how the status bar names that code. */
const PROJECT_CODE: Record<ProjectCodeKey, { name: string; title: (folder: string) => string }> = {
  tailwind: {
    name: 'Tailwind CSS',
    title: (folder) => `This project uses Tailwind CSS, whose IntelliSense runs the project's own code. Click to decide whether ${folder} may run it.`,
  },
  astro: {
    name: 'Astro plugins',
    title: (folder) => `Astro files work without them. Click to decide whether ${folder} may load its own Prettier and editor plugins.`,
  },
  prisma: {
    name: 'Prisma config',
    title: (folder) => `Prisma files work without it. Click to decide whether ${folder} may run its prisma.config.ts.`,
  },
};

/** Which language server answers for a language, for the status bar. */
export function lspStatusFor(languageId: string): LspStatus {
  const choice = lspServerFor(languageId);
  if (choice) {
    const name = choice.kind === 'builtin' ? BUILTIN_NAMES[choice.builtinKey] : choice.kind === 'detected' ? choice.name : choice.command;
    return { state: 'server', name: name ?? languageId };
  }
  const missing = detectEnabled ? missingServers.get(languageId) : undefined;
  return missing ? { state: 'missing', ...missing } : { state: 'none' };
}

function statusChanged(): void {
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(LSP_STATUS_EVENT));
}
let rootPath = '';
/** Every workspace folder as servers see it, the primary one first. */
let workspaceFolderList: LspWorkspaceFolder[] = [];

/** The folders after the primary one, and their display names. */
export interface LspWorkspace {
  extraFolders: readonly string[];
  names: Readonly<Record<string, string>>;
}

function lspFolders(root: string, ws: LspWorkspace): LspWorkspaceFolder[] {
  if (!root) return [];
  return [root, ...ws.extraFolders].map((p) => ({ uri: monaco.Uri.file(p).toString(), name: folderLabel(p, ws.names) }));
}

/**
 * Apply settings and the open folders. A new primary folder restarts every
 * server; added or removed workspace folders are sent to servers that take
 * them (workspace/didChangeWorkspaceFolders), others are started again.
 */
export function configureLsp(
  servers: Record<string, string[]>,
  root: string,
  useBuiltin = true,
  useDetected = true,
  workspace: LspWorkspace = { extraFolders: [], names: {} },
): void {
  const rootChanged = root !== rootPath;
  const before = workspaceFolderList;
  workspaceFolderList = lspFolders(root, workspace);
  userServers = servers ?? {};
  builtinEnabled = useBuiltin;
  if (detectEnabled !== useDetected) {
    detectedChoices.clear();
    missingServers.clear();
  }
  detectEnabled = useDetected;
  rootPath = root;
  if (rootChanged) projectFacts.clear();
  if (rootChanged || !useBuiltin || !useDetected) stopAllClients();
  else {
    const { added, removed } = diffWorkspaceFolders(before, workspaceFolderList);
    if (added.length || removed.length) {
      for (const client of [...clients.values()]) client.workspaceFoldersChanged(added, removed);
    }
  }
  statusChanged();
}

/**
 * Sunday's settings that servers read (workspace/configuration). Running
 * servers that read them are told to read them again.
 */
export function setLanguageServerSettings(next: ServerSettings): void {
  if (next.schemaDownloads === serverSettings.schemaDownloads) return;
  serverSettings = { ...next };
  for (const [key, client] of [...clients.entries()]) {
    // The Compose service hears at initialize whether the YAML server has schemas.
    if (key === 'builtin:compose') restartClient(key);
    else client.settingsChanged();
  }
}

/** Settings > Tailwind CSS: off stops its server (and clears what it showed). */
export function setTailwindEnabled(on: boolean): void {
  if (on === tailwindEnabled) return;
  tailwindEnabled = on;
  const key = 'builtin:tailwind';
  const client = clients.get(key);
  if (on) {
    void resyncOpenModels();
  } else if (client) {
    client.dispose();
    clients.delete(key);
  }
  statusChanged();
}

function factsFor(folder: string): Promise<ProjectFacts | null> {
  if (!folder || !rootPath) return Promise.resolve(null);
  let facts = projectFacts.get(folder);
  if (!facts) {
    const ask = bridge()?.projectFacts;
    facts = ask ? ask(folder, rootPath).catch(() => null) : Promise.resolve(null);
    projectFacts.set(folder, facts);
  }
  return facts;
}

/** The companion servers a model gets (Tailwind CSS, Docker Compose), started and synced. */
async function syncCompanions(languageId: string, model: monaco.editor.ITextModel): Promise<void> {
  if (!builtinEnabled || model.uri.scheme !== 'file') return;
  const facts = await factsFor(fileFolder(model.uri.fsPath));
  for (const key of companionsFor(languageId, model.uri.fsPath, facts)) {
    if (key === 'tailwind' && !tailwindEnabled) continue;
    const clientKey = `builtin:${key}`;
    let client = clients.get(clientKey);
    if (!client) {
      client = new LspClient({ kind: 'builtin', key: clientKey, builtinKey: key }, 'companion');
      clients.set(clientKey, client);
      void client.start();
    }
    client.addLanguage(languageId);
    await client.syncDocument(model);
  }
}

async function resyncOpenModels(): Promise<void> {
  for (const model of monaco.editor.getModels()) {
    if (!model.isDisposed()) await lspSyncDocument(model.getLanguageId(), model);
  }
}

/** A folder's entries for the MDX server's mdx/fs/readDirectory request (file:// URIs only). */
async function readDirectoryEntries(uri: string): Promise<{ name: string; isDirectory: boolean }[]> {
  let dir: string;
  try {
    const u = monaco.Uri.parse(uri);
    if (u.scheme !== 'file') return [];
    dir = u.fsPath;
  } catch {
    return [];
  }
  try {
    const entries = (await window.sunday?.fs.readDir(dir)) ?? [];
    return entries.map((e) => ({ name: e.name, isDirectory: e.isDirectory }));
  } catch {
    return [];
  }
}

/** A server waiting for the user to allow the project's code, for this file. */
export function projectCodeStatusFor(languageId: string, filePath: string): { key: ProjectCodeKey; name: string; folder: string; title: string } | null {
  for (const key of PROJECT_CODE_KEYS) {
    const client = clients.get(`builtin:${key}`);
    const folder = client?.waitingForAllow();
    if (folder && client?.languageIds().includes(languageId) && filePath) return { key, name: PROJECT_CODE[key].name, folder, title: PROJECT_CODE[key].title(folder) };
  }
  return null;
}

/** Asks the user (a dialog in main); once allowed, the server starts again with the project's code. */
export async function allowProjectCode(key: ProjectCodeKey): Promise<void> {
  const client = clients.get(`builtin:${key}`);
  const folder = client?.waitingForAllow();
  const allow = bridge()?.allowProjectCode;
  if (!folder || !allow || !(await allow(key, folder))) return;
  restartClient(`builtin:${key}`);
  statusChanged();
}

let commandsRegistered = false;
/** Command palette entries for the built-in servers. */
export function registerLspCommands(): void {
  if (commandsRegistered) return;
  commandsRegistered = true;
  registerCommand({
    id: 'sunday.tailwind.forgetAllowedFolders',
    title: 'Tailwind CSS: Forget Folders Allowed to Run Tailwind CSS',
    hint: 'Ask again before a project’s Tailwind CSS runs',
    run: () => forgetProjectCode('tailwind'),
  });
  registerCommand({
    id: 'sunday.astro.forgetAllowedFolders',
    title: 'Astro: Forget Folders Allowed to Load Plugins',
    hint: 'Ask again before a project’s Prettier and editor plugins load',
    run: () => forgetProjectCode('astro'),
  });
  registerCommand({
    id: 'sunday.prisma.forgetAllowedFolders',
    title: 'Prisma: Forget Folders Allowed to Run prisma.config.ts',
    hint: 'Ask again before a project’s Prisma config runs',
    run: () => forgetProjectCode('prisma'),
  });
}

/** "Tailwind CSS: Forget Folders Allowed": its server stops; it asks again. */
export async function forgetProjectCode(key: ProjectCodeKey): Promise<void> {
  await bridge()?.forgetProjectCode?.(key);
  restartClient(`builtin:${key}`);
  statusChanged();
}

/** The text of a schema file a server asks for (vscode/content). */
async function schemaContent(params: unknown): Promise<ServerRequestReply> {
  const req = schemaContentRequest(params, serverSettings);
  if ('error' in req) return req;
  const fetchSchema = bridge()?.fetchSchema;
  if (!fetchSchema) return { error: { code: -32603, message: 'this build cannot download schemas' } };
  const res = await fetchSchema(req.url).catch((e: unknown) => ({ ok: false as const, error: String(e) }));
  return res.ok ? { result: res.text } : { error: { code: -32603, message: res.error } };
}

/**
 * Start a server again with the current folders, then open the documents
 * the old one had open, so errors and completion come back on their own.
 */
function restartClient(key: string): void {
  const old = clients.get(key);
  if (!old) return;
  const languages = old.languageIds();
  const openUris = new Set(old.openDocuments());
  old.dispose();
  clients.delete(key);
  void (async () => {
    for (const lang of languages) await ensureLspForLanguage(lang);
    for (const model of monaco.editor.getModels()) {
      if (model.isDisposed()) continue;
      // A client that never started (one waiting for the user's permission)
      // has no open documents: the new one gets every open file of its languages.
      const wanted = openUris.size > 0 ? openUris.has(model.uri.toString()) : languages.includes(model.getLanguageId());
      if (!wanted) continue;
      await lspSyncDocument(model.getLanguageId(), model);
    }
  })();
}

function stopAllClients(): void {
  for (const client of clients.values()) client.dispose();
  clients.clear();
}

/** The server that would answer for a language, or null (Monaco built-ins only). */
export function lspServerFor(languageId: string): ServerChoice | null {
  return chooseServer(languageId, userServers, builtinEnabled) ?? (detectEnabled ? (detectedChoices.get(languageId) ?? null) : null);
}

/** Look for a known server for this language on PATH (once per language). */
async function detectFor(languageId: string): Promise<void> {
  const b = bridge();
  if (!detectEnabled || detectedChoices.has(languageId) || !b?.detect) return;
  detectedChoices.set(languageId, null); // one lookup at a time per language
  try {
    const r = await b.detect(languageId);
    if (r.found) detectedChoices.set(languageId, { kind: 'detected', key: `detected:${r.key}`, detectedKey: r.key, name: r.name });
    else if (r.name && r.install) missingServers.set(languageId, { name: r.name, install: r.install });
  } catch {
    /* no server */
  }
  statusChanged();
}

/** Start the server for a language (idempotent) and register Monaco providers once. */
export async function ensureLspForLanguage(languageId: string): Promise<boolean> {
  if (!lspServerFor(languageId)) await detectFor(languageId);
  const choice = lspServerFor(languageId);
  if (!choice) return false;
  let client = clients.get(choice.key);
  if (!client) {
    client = new LspClient(choice);
    clients.set(choice.key, client);
    void client.start();
  }
  client.addLanguage(languageId);
  return true;
}

/** Sync a model's content with its language server (didOpen on first call). */
export async function lspSyncDocument(languageId: string, model: monaco.editor.ITextModel): Promise<void> {
  const choice = lspServerFor(languageId);
  const client = choice ? clients.get(choice.key) : undefined;
  if (client) await client.syncDocument(model);
  await syncCompanions(languageId, model);
}

/**
 * HTML: the closing tag (or attribute quotes) the HTML server would add at a
 * position, as a snippet such as "$0</div>", or null. The edit is synced
 * first so the server sees the character just typed.
 */
export async function lspHtmlAutoInsert(
  model: monaco.editor.ITextModel,
  position: monaco.IPosition,
  kind: 'autoClose' | 'autoQuote',
): Promise<string | null> {
  const choice = lspServerFor(model.getLanguageId());
  const client = choice ? clients.get(choice.key) : undefined;
  return client ? client.htmlAutoInsert(model, position, kind) : null;
}

/** Tell servers a document closed (its tab was closed). */
export function lspCloseDocument(uri: string): void {
  for (const client of clients.values()) client.closeDocument(uri);
}

/**
 * Providers answer for files only: a notebook cell's text (its own scheme) is
 * one piece of a program, and alone would show false "not defined" errors.
 */
function onDisk(lang: string): monaco.languages.LanguageFilter {
  return { language: lang, scheme: 'file' };
}

class LspClient {
  private id = 1;
  private pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  private versions = new Map<string, number>();
  /** Monaco's model version at the last sync, per document. */
  private syncedModelVersion = new Map<string, number>();
  private languages = new Set<string>();
  /** What the server said it can do (initialize result). */
  private caps: ServerCapabilities = {};
  /** The server's own diagnostics per document, sent back with code-action requests. */
  private rawDiagnostics = new Map<string, LspDiagnostic[]>();
  private registrations: monaco.IDisposable[] = [];
  private offMessage: (() => void) | null = null;
  private initialized = false;
  /** start() has returned, whether or not the server answered. */
  private startFinished = false;
  private disposed = false;
  private ready: Promise<void>;
  private resolveReady!: () => void;
  /** The folder whose code it may not run yet (a server that runs project code). */
  private needsAllow: string | null = null;
  /** The folder it started without the code of (Astro, Prisma); the user may allow it. */
  private offerAllow: string | null = null;
  /** Settings the server reads through workspace/configuration, from main (Bash). */
  private configuration: Record<string, unknown> | undefined;

  constructor(
    private choice: ServerChoice,
    /** A companion runs next to a language's own server: it adds, never replaces. */
    private readonly role: 'primary' | 'companion' = 'primary',
  ) {
    this.ready = new Promise<void>((r) => {
      this.resolveReady = () => {
        this.startFinished = true;
        r();
      };
    });
  }

  private get key(): string {
    return this.choice.key;
  }

  /** The folder waiting for the user's permission, or null. */
  waitingForAllow(): string | null {
    return this.disposed ? null : (this.needsAllow ?? this.offerAllow);
  }

  /** A companion answers only for the documents it was given. */
  private answersFor(model: monaco.editor.ITextModel): boolean {
    return this.role === 'primary' || this.versions.has(model.uri.toString());
  }

  async start(): Promise<void> {
    const startedAt = Date.now();
    const b = bridge();
    if (!b) return this.resolveReady();
    this.offMessage = b.onMessage(({ language, payload }) => {
      if (language === this.key) this.onPayload(payload);
    });
    let initializationOptions: Record<string, unknown> | undefined;
    if (this.choice.kind === 'builtin') {
      const res = b.startBuiltin
        ? await b.startBuiltin(this.choice.builtinKey, rootPath)
        : { ok: false, error: 'this build has no built-in language servers' };
      if (!res.ok) {
        if ('needsAllow' in res && res.needsAllow) {
          // Runs project code: waits until the user allows the folder (status bar).
          this.needsAllow = res.needsAllow;
          statusChanged();
        } else {
          console.warn(`[lsp] built-in ${this.choice.builtinKey} server unavailable: ${res.error ?? 'unknown'}`);
        }
        return this.resolveReady();
      }
      initializationOptions = 'initializationOptions' in res ? res.initializationOptions : undefined;
      this.configuration = 'configuration' in res ? res.configuration : undefined;
      if ('offerAllow' in res && res.offerAllow) {
        this.offerAllow = res.offerAllow;
        statusChanged();
      }
    } else if (this.choice.kind === 'detected') {
      const res = b.startDetected
        ? await b.startDetected(this.choice.detectedKey, rootPath)
        : { ok: false, error: 'this build cannot start servers found on PATH' };
      if (!res.ok) {
        console.warn(`[lsp] ${this.choice.name} failed to start: ${res.error ?? 'unknown'}`);
        return this.resolveReady();
      }
    } else {
      const res = await b.startUser(this.key, rootPath);
      if (!res.ok) {
        console.warn(`[lsp] ${this.key} server failed to start: ${res.error ?? 'unknown'}`);
        return this.resolveReady();
      }
    }
    // Stopped while the process was starting (folders changed): the new
    // client for this key does the initialize.
    if (this.disposed) return this.resolveReady();
    const rootUri = rootPath ? monaco.Uri.file(rootPath).toString() : null;
    const folders = workspaceFolderList.map((f) => ({ uri: f.uri, name: f.name }));
    const initResult = await this.request('initialize', {
      processId: null,
      rootUri,
      initializationOptions,
      capabilities: this.choice.kind === 'builtin' ? clientCapabilitiesFor(this.choice.builtinKey, serverSettings) : CLIENT_CAPABILITIES,
      workspaceFolders: folders.length ? folders : null,
    }).catch(() => null);
    if (initResult === null) console.warn(`[lsp] ${this.key} did not answer initialize`);
    if (initResult !== null && !this.disposed) {
      this.caps = (initResult as { capabilities?: ServerCapabilities } | undefined)?.capabilities ?? {};
      console.info(`[lsp] ${this.key} ready in ${Date.now() - startedAt} ms`);
      if (folders.length > 1) console.info(`[lsp] ${this.key} started with workspace folders: ${folders.map((f) => f.name).join(', ')}`);
      this.notify('initialized', {});
      if (this.choice.kind === 'builtin') {
        for (const n of notificationsAfterInitialized(this.choice.builtinKey)) this.notify(n.method, n.params);
      }
      this.initialized = true;
      for (const lang of this.languages) this.registerProviders(lang);
      // The server now owns these errors (tsserver, VS Code's CSS/JSON
      // servers): switch off Monaco's single-file worker's, so errors are
      // not shown twice.
      if (this.choice.kind === 'builtin') setMonacoBuiltinDiagnostics(this.choice.builtinKey, false);
    }
    this.resolveReady();
  }

  /** The languages this server answers for. */
  languageIds(): string[] {
    return [...this.languages];
  }

  /** The documents this server has open (their URIs). */
  openDocuments(): string[] {
    return [...this.versions.keys()];
  }

  /** Workspace folders were added or removed: tell the server, or start it again. */
  workspaceFoldersChanged(added: LspWorkspaceFolder[], removed: LspWorkspaceFolder[]): void {
    if (this.disposed) return;
    // Started and failed (no such server): nothing to tell.
    if (this.startFinished && !this.initialized) return;
    // Still starting: initialize went out with the old folders.
    const action = this.initialized ? folderChangeAction(this.caps) : 'restart';
    if (action === 'none') return;
    const names = workspaceFolderList.map((f) => f.name).join(', ');
    if (action === 'notify') {
      this.notify('workspace/didChangeWorkspaceFolders', { event: { added, removed } });
      console.info(`[lsp] ${this.key} workspace folders: ${names} (sent to the server)`);
      return;
    }
    console.info(`[lsp] ${this.key} workspace folders: ${names} (server restarted)`);
    restartClient(this.key);
  }

  /** Sunday's server settings changed: a server that reads them reads them again. */
  settingsChanged(): void {
    if (this.disposed || !this.initialized) return;
    // Only the YAML server reads these. typescript-language-server, for one,
    // would drop its own options on a didChangeConfiguration with no settings.
    if (this.choice.kind !== 'builtin' || this.choice.builtinKey !== 'yaml') return;
    this.notify('workspace/didChangeConfiguration', { settings: null });
  }

  addLanguage(languageId: string): void {
    if (this.languages.has(languageId)) return;
    this.languages.add(languageId);
    this.registerCompletion(languageId);
    if (this.initialized) this.registerProviders(languageId);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.offMessage?.();
    for (const r of this.registrations) r.dispose();
    this.registrations = [];
    for (const p of this.pending.values()) p.reject(new Error('language server stopped'));
    this.pending.clear();
    for (const model of monaco.editor.getModels()) monaco.editor.setModelMarkers(model, `lsp-${this.key}`, []);
    if (this.initialized && this.choice.kind === 'builtin') setMonacoBuiltinDiagnostics(this.choice.builtinKey, true);
    void bridge()?.stop(this.key);
  }

  private onPayload(payload: string): void {
    let msg: {
      id?: number | string;
      result?: unknown;
      error?: { message: string };
      method?: string;
      params?: { uri?: string; diagnostics?: LspDiagnostic[]; edit?: unknown };
    };
    try {
      msg = JSON.parse(payload);
    } catch {
      return;
    }
    // A request from the server: answer it, or the server may wait forever.
    if (msg.method === 'workspace/applyEdit' && msg.id !== undefined) {
      const id = msg.id;
      const edit = (msg.params as { edit?: LspWorkspaceEdit } | undefined)?.edit;
      void applyWorkspaceEdit(edit)
        .catch((e: unknown) => ({ applied: false, failureReason: String(e) }))
        .then((result) => bridge()?.send(this.key, JSON.stringify({ jsonrpc: '2.0', id, result })));
      return;
    }
    if (msg.method === 'vscode/content' && msg.id !== undefined) {
      const id = msg.id;
      void schemaContent(msg.params).then((reply) => bridge()?.send(this.key, JSON.stringify({ jsonrpc: '2.0', id, ...reply })));
      return;
    }
    if (msg.method === 'mdx/fs/readDirectory' && msg.id !== undefined) {
      // The MDX server lists a folder to complete links (FileEntry[]).
      const id = msg.id;
      const uri = (msg.params as { uri?: unknown } | undefined)?.uri;
      void readDirectoryEntries(typeof uri === 'string' ? uri : '').then((result) =>
        bridge()?.send(this.key, JSON.stringify({ jsonrpc: '2.0', id, result })),
      );
      return;
    }
    if (msg.method && msg.id !== undefined) {
      const reply = replyToServerRequest(msg.method, msg.params, {
        folders: workspaceFolderList,
        settings: serverSettings,
        configuration: this.configuration,
      });
      void bridge()?.send(this.key, JSON.stringify({ jsonrpc: '2.0', id: msg.id, ...reply }));
      return;
    }
    if (typeof msg.id === 'number' && (msg.result !== undefined || msg.error)) {
      const p = this.pending.get(msg.id);
      if (p) {
        this.pending.delete(msg.id);
        if (msg.error) {
          console.warn(`[lsp] ${this.key}: request ${msg.id} failed: ${msg.error.message}`);
          p.reject(new Error(msg.error.message));
        }
        else p.resolve(msg.result);
      }
      return;
    }
    if (msg.method === 'textDocument/publishDiagnostics' && msg.params?.uri) {
      this.applyDiagnostics(msg.params.uri, msg.params.diagnostics ?? []);
    }
  }

  private applyDiagnostics(uri: string, diags: LspDiagnostic[]): void {
    this.rawDiagnostics.set(monaco.Uri.parse(uri).toString(), diags);
    const model = monaco.editor.getModel(monaco.Uri.parse(uri));
    if (!model) return;
    monaco.editor.setModelMarkers(
      model,
      `lsp-${this.key}`,
      diags.map((d) => ({
        severity:
          d.severity === 1
            ? monaco.MarkerSeverity.Error
            : d.severity === 2
              ? monaco.MarkerSeverity.Warning
              : monaco.MarkerSeverity.Info,
        message: d.message,
        code: d.code !== undefined ? String(d.code) : undefined,
        startLineNumber: d.range.start.line + 1,
        startColumn: d.range.start.character + 1,
        endLineNumber: d.range.end.line + 1,
        endColumn: d.range.end.character + 1,
        source: d.source,
      })),
    );
  }

  private async request(method: string, params: unknown): Promise<unknown> {
    const b = bridge();
    if (!b) throw new Error('no bridge');
    // A stopped client must not talk to the server started after it (same key).
    if (this.disposed) throw new Error('language server stopped');
    const id = this.id++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      // tsserver can take a while on a large project's first request.
      setTimeout(() => {
        if (this.pending.delete(id)) {
          console.warn(`[lsp] ${this.key}: ${method} timed out`);
          reject(new Error(`lsp timeout: ${method}`));
        }
      }, 30000);
      void b.send(this.key, JSON.stringify({ jsonrpc: '2.0', id, method, params }));
    });
  }

  private notify(method: string, params: unknown): void {
    if (this.disposed) return;
    void bridge()?.send(this.key, JSON.stringify({ jsonrpc: '2.0', method, params }));
  }

  async htmlAutoInsert(
    model: monaco.editor.ITextModel,
    position: monaco.IPosition,
    kind: 'autoClose' | 'autoQuote',
  ): Promise<string | null> {
    await this.syncDocument(model);
    if (!this.initialized || this.disposed || model.isDisposed()) return null;
    try {
      const r = await this.request('html/autoInsert', {
        kind,
        textDocument: { uri: model.uri.toString() },
        position: { line: position.lineNumber - 1, character: position.column - 1 },
      });
      return typeof r === 'string' && r ? r : null;
    } catch {
      return null; // a server without html/autoInsert: nothing to add
    }
  }

  /** Call from EditorArea when a model of this language opens/changes. */
  async syncDocument(model: monaco.editor.ITextModel): Promise<void> {
    await this.ready;
    if (!this.initialized || this.disposed || model.isDisposed()) return;
    // Already open: send only if it changed since the last sync.
    if (this.versions.has(model.uri.toString())) this.flushSync(model);
    else this.sendSync(model);
  }

  /**
   * Edits reach the server on a short debounce, but a completion or hover
   * request goes out at once. Send the pending edit first, or the server
   * answers for text that is no longer there.
   */
  private flushSync(model: monaco.editor.ITextModel): void {
    const uri = model.uri.toString();
    if (!this.versions.has(uri) || model.isDisposed()) return;
    if (this.syncedModelVersion.get(uri) !== model.getVersionId()) this.sendSync(model);
  }

  private sendSync(model: monaco.editor.ITextModel): void {
    const uri = model.uri.toString();
    this.syncedModelVersion.set(uri, model.getVersionId());
    const version = (this.versions.get(uri) ?? 0) + 1;
    this.versions.set(uri, version);
    if (version === 1) {
      this.notify('textDocument/didOpen', {
        textDocument: {
          uri,
          languageId: lspLanguageIdFor(model.uri.path, model.getLanguageId()),
          version,
          text: model.getValue(),
        },
      });
    } else {
      this.notify('textDocument/didChange', {
        textDocument: { uri, version },
        contentChanges: [{ text: model.getValue() }],
      });
    }
  }

  closeDocument(uri: string): void {
    this.syncedModelVersion.delete(uri);
    this.rawDiagnostics.delete(uri);
    if (!this.versions.delete(uri) || !this.initialized) return;
    this.notify('textDocument/didClose', { textDocument: { uri } });
  }

  private registerProviders(lang: string): void {
    this.registrations.push(
      monaco.languages.registerHoverProvider(onDisk(lang), {
        provideHover: async (model, position) => {
          if (!this.caps.hoverProvider && this.role === 'companion') return null;
          if (!this.answersFor(model)) return null;
          try {
            this.flushSync(model);
            const res = (await this.request('textDocument/hover', {
              textDocument: { uri: model.uri.toString() },
              position: { line: position.lineNumber - 1, character: position.column - 1 },
            })) as { contents?: LspHoverPart | LspHoverPart[] } | null;
            if (!res?.contents) return null;
            const parts = Array.isArray(res.contents) ? res.contents : [res.contents];
            const value = parts.map(hoverPartMarkdown).filter(Boolean).join('\n\n');
            if (!value) return null;
            return { contents: [{ value }] };
          } catch {
            return null;
          }
        },
      }),
    );
    // A companion adds to what the language's own server does; going to a
    // definition, rename, references and formatting stay with that server.
    if (this.role === 'primary') this.registrations.push(
      monaco.languages.registerDefinitionProvider(onDisk(lang), {
        provideDefinition: async (model, position) => {
          try {
            this.flushSync(model);
            const res = (await this.request('textDocument/definition', {
              textDocument: { uri: model.uri.toString() },
              position: { line: position.lineNumber - 1, character: position.column - 1 },
            })) as LspLocation | LspLocation[] | null;
            if (!res) return null;
            const items = Array.isArray(res) ? res : [res];
            return items.map((loc) => ({ uri: monaco.Uri.parse(loc.uri), range: toRange(loc.range) }));
          } catch {
            return null;
          }
        },
      }),
    );
    this.registerEditingProviders(lang);
  }

  /**
   * Completion is registered as soon as a language is added, before the
   * server has answered initialize. A "<" or "." typed while it starts then
   * waits for it (VS Code queues such requests too); registered later, that
   * first trigger found no provider and no list opened until the next one.
   */
  private registerCompletion(lang: string): void {
    this.registrations.push(
      monaco.languages.registerCompletionItemProvider(onDisk(lang), {
        triggerCharacters: ['.', ':', '"', "'", '/', '@', '<'],
        provideCompletionItems: async (model, position, _context, token) => {
          if (!this.answersFor(model)) return { suggestions: [] };
          try {
            // Registered before the server is up: wait for it (bounded).
            if (!this.initialized && (await waitReady(this.ready, 10_000, token)) !== 'ready') return { suggestions: [] };
            if (!this.initialized || this.disposed || model.isDisposed()) return { suggestions: [] };
            await this.syncDocument(model);
            this.flushSync(model);
            const res = (await this.request('textDocument/completion', {
              textDocument: { uri: model.uri.toString() },
              position: { line: position.lineNumber - 1, character: position.column - 1 },
            })) as { items?: LspCompletionItem[]; isIncomplete?: boolean } | LspCompletionItem[] | null;
            const items = Array.isArray(res) ? res : (res?.items ?? []);
            // Tailwind answers with every class (19,000 and more): all of them,
            // or class names past the first few hundred could never be picked.
            const limit = this.role === 'companion' ? COMPANION_COMPLETION_LIMIT : 300;
            const word = model.getWordUntilPosition(position);
            const wordRange = new monaco.Range(position.lineNumber, word.startColumn, position.lineNumber, word.endColumn);
            return {
              incomplete: items.length > limit || (!Array.isArray(res) && res?.isIncomplete === true),
              suggestions: items.slice(0, limit).map((it) => {
                // TextEdit has one range; InsertReplaceEdit has two, and the
                // "replace" one matches what Monaco does on accept.
                const edit = !it.textEdit
                  ? undefined
                  : 'range' in it.textEdit
                    ? it.textEdit
                    : { range: it.textEdit.replace, newText: it.textEdit.newText };
                return {
                  label: it.label,
                  kind: lspToMonacoCompletionKind(it.kind),
                  insertText: edit?.newText ?? it.insertText ?? it.label,
                  insertTextRules:
                    it.insertTextFormat === 2
                      ? monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet
                      : undefined,
                  sortText: it.sortText,
                  filterText: it.filterText,
                  detail: it.detail,
                  documentation: typeof it.documentation === 'string' ? it.documentation : it.documentation?.value,
                  range: edit ? toRange(edit.range) : wordRange,
                };
              }),
            };
          } catch {
            return { suggestions: [] };
          }
        },
      }),
    );
  }

  /** Rename, references, signature help, quick fixes, formatting: only what the server offers. */
  private registerEditingProviders(lang: string): void {
    const caps = this.caps;
    const at = (model: monaco.editor.ITextModel, position: monaco.Position) => ({
      textDocument: { uri: model.uri.toString() },
      position: { line: position.lineNumber - 1, character: position.column - 1 },
    });

    if (caps.renameProvider && this.role === 'primary') {
      const canPrepare = typeof caps.renameProvider === 'object' && caps.renameProvider.prepareProvider === true;
      this.registrations.push(
        monaco.languages.registerRenameProvider(onDisk(lang), {
          provideRenameEdits: async (model, position, newName) => {
            const none = (rejectReason: string) => ({ edits: [], rejectReason });
            try {
              this.flushSync(model);
              const res = (await this.request('textDocument/rename', { ...at(model, position), newName })) as
                | LspWorkspaceEdit
                | null;
              const { files, unsupported } = workspaceEditFiles(res);
              if (unsupported.length) return none(`Sunday cannot ${unsupported.join(', ')} files yet`);
              if (!files.length) return none('Nothing to rename here.');
              const missing = await ensureModels(files.map((f) => f.uri));
              if (missing.length) return none(`Could not open ${missing.map(shortName).join(', ')}`);
              return {
                edits: files.flatMap((f) =>
                  f.edits.map((e) => ({
                    resource: monaco.Uri.parse(f.uri),
                    textEdit: toMonacoEdit(e),
                    versionId: undefined,
                  })),
                ),
              };
            } catch (e) {
              return none(`Rename failed: ${e instanceof Error ? e.message : String(e)}`);
            }
          },
          resolveRenameLocation: canPrepare
            ? async (model, position) => {
                const word = model.getWordAtPosition(position);
                const wordRange = word
                  ? new monaco.Range(position.lineNumber, word.startColumn, position.lineNumber, word.endColumn)
                  : new monaco.Range(position.lineNumber, position.column, position.lineNumber, position.column);
                try {
                  this.flushSync(model);
                  const res = (await this.request('textDocument/prepareRename', at(model, position))) as
                    | LspRange
                    | { range: LspRange; placeholder: string }
                    | { defaultBehavior: boolean }
                    | null;
                  if (!res) return { range: wordRange, text: '', rejectReason: 'You cannot rename this element.' };
                  if ('defaultBehavior' in res) return { range: wordRange, text: word?.word ?? '' };
                  if ('placeholder' in res) return { range: toRange(res.range), text: res.placeholder };
                  const range = toRange(res);
                  return { range, text: model.getValueInRange(range) };
                } catch (e) {
                  return { range: wordRange, text: '', rejectReason: e instanceof Error ? e.message : String(e) };
                }
              }
            : undefined,
        }),
      );
    }

    if (caps.referencesProvider && this.role === 'primary') {
      this.registrations.push(
        monaco.languages.registerReferenceProvider(onDisk(lang), {
          provideReferences: async (model, position, context) => {
            try {
              this.flushSync(model);
              const res = (await this.request('textDocument/references', {
                ...at(model, position),
                context: { includeDeclaration: context.includeDeclaration },
              })) as LspLocation[] | null;
              const locs = res ?? [];
              // The peek view previews each file: it needs a model for each.
              await ensureModels(locs.map((l) => l.uri));
              return locs
                .filter((l) => modelFor(l.uri))
                .map((l) => ({ uri: monaco.Uri.parse(l.uri), range: toRange(l.range) }));
            } catch {
              return [];
            }
          },
        }),
      );
    }

    if (caps.signatureHelpProvider && this.role === 'primary') {
      const sh = caps.signatureHelpProvider;
      this.registrations.push(
        monaco.languages.registerSignatureHelpProvider(onDisk(lang), {
          signatureHelpTriggerCharacters: sh.triggerCharacters ?? ['(', ','],
          signatureHelpRetriggerCharacters: sh.retriggerCharacters ?? [],
          provideSignatureHelp: async (model, position, _token, context) => {
            try {
              this.flushSync(model);
              const res = await this.request('textDocument/signatureHelp', {
                ...at(model, position),
                context: {
                  triggerKind: context.triggerKind,
                  triggerCharacter: context.triggerCharacter,
                  isRetrigger: context.isRetrigger,
                },
              });
              const help = toSignatureHelp(res as Parameters<typeof toSignatureHelp>[0]);
              if (!help) return null;
              return {
                value: {
                  activeSignature: help.activeSignature,
                  activeParameter: help.activeParameter,
                  signatures: help.signatures.map((s) => ({
                    label: s.label,
                    documentation: s.documentation ? { value: s.documentation } : undefined,
                    activeParameter: s.activeParameter,
                    parameters: s.parameters.map((p) => ({
                      label: p.label,
                      documentation: p.documentation ? { value: p.documentation } : undefined,
                    })),
                  })),
                },
                dispose: () => undefined,
              };
            } catch {
              return null;
            }
          },
        }),
      );
    }

    if (caps.codeActionProvider) {
      registerCodeActionCommand();
      const kinds =
        typeof caps.codeActionProvider === 'object' ? caps.codeActionProvider.codeActionKinds : undefined;
      this.registrations.push(
        monaco.languages.registerCodeActionProvider(
          onDisk(lang),
          {
            provideCodeActions: async (model, range, context) => {
              if (!this.answersFor(model)) return { actions: [], dispose: () => undefined };
              try {
                this.flushSync(model);
                const lspRange: LspRange = {
                  start: { line: range.startLineNumber - 1, character: range.startColumn - 1 },
                  end: { line: range.endLineNumber - 1, character: range.endColumn - 1 },
                };
                const diagnostics = diagnosticsInRange(this.rawDiagnostics.get(model.uri.toString()) ?? [], lspRange);
                const res = (await this.request('textDocument/codeAction', {
                  textDocument: { uri: model.uri.toString() },
                  range: lspRange,
                  context: {
                    diagnostics,
                    only: context.only ? [context.only] : undefined,
                    triggerKind: context.trigger,
                  },
                })) as (LspCodeAction | LspCommand)[] | null;
                const actions = (res ?? []).map((item) => {
                  const command = { id: CODE_ACTION_COMMAND, title: item.title, arguments: [this.key, item] };
                  if (isBareCommand(item)) return { title: item.title, command };
                  return {
                    title: item.title,
                    kind: item.kind,
                    isPreferred: item.isPreferred,
                    disabled: item.disabled?.reason,
                    command,
                  };
                });
                return { actions, dispose: () => undefined };
              } catch {
                return { actions: [], dispose: () => undefined };
              }
            },
          },
          kinds ? { providedCodeActionKinds: kinds } : undefined,
        ),
      );
    }

    if (caps.documentFormattingProvider && this.role === 'primary') {
      // Behind Prettier and Ruff in Sunday's formatter order (formatterRegistry.ts).
      this.registrations.push(
        addDocumentFormatter(monaco, lang, {
          label: `${this.key} language server`,
          priority: FORMATTER_PRIORITY.languageServer,
          format: async (model, options) => {
            if (model.uri.scheme !== 'file') return null;
            try {
              this.flushSync(model);
              const res = (await this.request('textDocument/formatting', {
                textDocument: { uri: model.uri.toString() },
                options: { tabSize: options?.tabSize ?? 4, insertSpaces: options?.insertSpaces ?? true },
              })) as LspTextEdit[] | null;
              return (res ?? []).map(toMonacoEdit);
            } catch {
              return [];
            }
          },
        }),
      );
    }

    if (caps.documentRangeFormattingProvider && this.role === 'primary') {
      this.registrations.push(
        monaco.languages.registerDocumentRangeFormattingEditProvider(onDisk(lang), {
          provideDocumentRangeFormattingEdits: async (model, range, options) => {
            try {
              this.flushSync(model);
              const res = (await this.request('textDocument/rangeFormatting', {
                textDocument: { uri: model.uri.toString() },
                range: {
                  start: { line: range.startLineNumber - 1, character: range.startColumn - 1 },
                  end: { line: range.endLineNumber - 1, character: range.endColumn - 1 },
                },
                options: { tabSize: options.tabSize, insertSpaces: options.insertSpaces },
              })) as LspTextEdit[] | null;
              return (res ?? []).map(toMonacoEdit);
            } catch {
              return [];
            }
          },
        }),
      );
    }
  }

  /**
   * Run a chosen quick fix: fetch its edit if the server deferred it
   * (codeAction/resolve), apply the edit across files, then run its command.
   */
  async runCodeAction(item: LspCodeAction | LspCommand): Promise<void> {
    try {
      if (isBareCommand(item)) {
        await this.request('workspace/executeCommand', { command: item.command, arguments: item.arguments });
        return;
      }
      let action = item;
      const resolvable =
        typeof this.caps.codeActionProvider === 'object' && this.caps.codeActionProvider.resolveProvider === true;
      if (!action.edit && action.data !== undefined && resolvable) {
        action = ((await this.request('codeAction/resolve', action)) as LspCodeAction | null) ?? action;
      }
      if (action.edit) {
        const res = await applyWorkspaceEdit(action.edit);
        if (!res.applied) console.warn(`[lsp] quick fix not applied: ${res.failureReason ?? 'unknown'}`);
      }
      if (action.command) {
        await this.request('workspace/executeCommand', {
          command: action.command.command,
          arguments: action.command.arguments,
        });
      }
    } catch (e) {
      console.warn(`[lsp] quick fix failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
}

/** The parts of the server's capabilities this client reads. */
interface ServerCapabilities extends ServerWorkspaceCapabilities {
  renameProvider?: boolean | { prepareProvider?: boolean };
  referencesProvider?: boolean | object;
  signatureHelpProvider?: { triggerCharacters?: string[]; retriggerCharacters?: string[] };
  codeActionProvider?: boolean | { codeActionKinds?: string[]; resolveProvider?: boolean };
  documentFormattingProvider?: boolean | object;
  hoverProvider?: boolean | object;
  documentRangeFormattingProvider?: boolean | object;
}

function toRange(r: LspRange): monaco.Range {
  return new monaco.Range(r.start.line + 1, r.start.character + 1, r.end.line + 1, r.end.character + 1);
}

function lspToMonacoCompletionKind(kind: number | undefined): monaco.languages.CompletionItemKind {
  return toMonacoCompletionKind(
    kind,
    monaco.languages.CompletionItemKind as unknown as Record<string, number>,
  ) as monaco.languages.CompletionItemKind;
}

interface LspLocation {
  uri: string;
  range: LspRange;
}
interface LspCompletionItem {
  label: string;
  kind?: number;
  insertText?: string;
  insertTextFormat?: number;
  textEdit?: { range: LspRange; newText: string } | { insert: LspRange; replace: LspRange; newText: string };
  sortText?: string;
  filterText?: string;
  detail?: string;
  documentation?: string | { value: string };
}

/** The folder of a file path (either separator). */
function fileFolder(filePath: string): string {
  const i = Math.max(filePath.lastIndexOf('/'), filePath.lastIndexOf('\\'));
  return i > 0 ? filePath.slice(0, i) : filePath;
}
