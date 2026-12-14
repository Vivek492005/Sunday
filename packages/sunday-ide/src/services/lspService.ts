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
 * features: diagnostics, hover, go-to-definition (across files), completion.
 * Full-text sync for simplicity. Requests the server sends to the editor are
 * answered (see replyToServerRequest), because servers wait for them.
 */
import { monaco, setMonacoTypeScriptDiagnostics } from './monacoSetup';
import {
  chooseServer,
  lspLanguageIdFor,
  replyToServerRequest,
  toMonacoCompletionKind,
  type ServerChoice,
} from './lspProtocol';

interface LspBridge {
  start(language: string, command: string, args: string[], cwd: string): Promise<{ ok: boolean; error?: string }>;
  startBuiltin?(
    key: string,
    cwd: string,
  ): Promise<{ ok: boolean; error?: string; initializationOptions?: Record<string, unknown> }>;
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
let rootPath = '';

/** Apply settings and the open folder. A new folder restarts every server. */
export function configureLsp(servers: Record<string, string[]>, root: string, useBuiltin = true): void {
  const rootChanged = root !== rootPath;
  userServers = servers ?? {};
  builtinEnabled = useBuiltin;
  rootPath = root;
  if (rootChanged || !useBuiltin) stopAllClients();
}

function stopAllClients(): void {
  for (const client of clients.values()) client.dispose();
  clients.clear();
}

/** The server that would answer for a language, or null (Monaco built-ins only). */
export function lspServerFor(languageId: string): ServerChoice | null {
  return chooseServer(languageId, userServers, builtinEnabled);
}

/** Start the server for a language (idempotent) and register Monaco providers once. */
export async function ensureLspForLanguage(languageId: string): Promise<void> {
  const choice = lspServerFor(languageId);
  if (!choice) return;
  let client = clients.get(choice.key);
  if (!client) {
    client = new LspClient(choice);
    clients.set(choice.key, client);
    void client.start();
  }
  client.addLanguage(languageId);
}

/** Sync a model's content with its language server (didOpen on first call). */
export async function lspSyncDocument(languageId: string, model: monaco.editor.ITextModel): Promise<void> {
  const choice = lspServerFor(languageId);
  const client = choice ? clients.get(choice.key) : undefined;
  if (!client) return;
  await client.syncDocument(model);
}

/** Tell servers a document closed (its tab was closed). */
export function lspCloseDocument(uri: string): void {
  for (const client of clients.values()) client.closeDocument(uri);
}

class LspClient {
  private id = 1;
  private pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  private versions = new Map<string, number>();
  /** Monaco's model version at the last sync, per document. */
  private syncedModelVersion = new Map<string, number>();
  private languages = new Set<string>();
  private registrations: monaco.IDisposable[] = [];
  private offMessage: (() => void) | null = null;
  private initialized = false;
  private disposed = false;
  private ready: Promise<void>;
  private resolveReady!: () => void;

  constructor(private choice: ServerChoice) {
    this.ready = new Promise<void>((r) => {
      this.resolveReady = r;
    });
  }

  private get key(): string {
    return this.choice.key;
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
        console.warn(`[lsp] built-in ${this.choice.builtinKey} server unavailable: ${res.error ?? 'unknown'}`);
        return this.resolveReady();
      }
      initializationOptions = 'initializationOptions' in res ? res.initializationOptions : undefined;
    } else {
      const res = await b.start(this.key, this.choice.command, this.choice.args, rootPath);
      if (!res.ok) {
        console.warn(`[lsp] ${this.key} server failed to start: ${res.error ?? 'unknown'}`);
        return this.resolveReady();
      }
    }
    const rootUri = rootPath ? monaco.Uri.file(rootPath).toString() : null;
    const initResult = await this.request('initialize', {
      processId: null,
      rootUri,
      initializationOptions,
      capabilities: {
        textDocument: {
          hover: { contentFormat: ['markdown', 'plaintext'] },
          completion: { completionItem: { snippetSupport: true } },
          definition: {},
          publishDiagnostics: {},
          synchronization: { didSave: true },
        },
        workspace: { configuration: true, workspaceFolders: true },
      },
      workspaceFolders: rootUri ? [{ uri: rootUri, name: rootName() }] : null,
    }).catch(() => null);
    if (initResult === null) console.warn(`[lsp] ${this.key} did not answer initialize`);
    if (initResult !== null && !this.disposed) {
      console.info(`[lsp] ${this.key} ready in ${Date.now() - startedAt} ms`);
      this.notify('initialized', {});
      this.initialized = true;
      for (const lang of this.languages) this.registerProviders(lang);
      // tsserver now owns TS/JS errors: switch off Monaco's single-file
      // worker's, so errors are not shown twice.
      if (this.choice.kind === 'builtin' && this.choice.builtinKey === 'typescript') {
        setMonacoTypeScriptDiagnostics(false);
      }
    }
    this.resolveReady();
  }

  addLanguage(languageId: string): void {
    if (this.languages.has(languageId)) return;
    this.languages.add(languageId);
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
    if (this.initialized && this.choice.kind === 'builtin' && this.choice.builtinKey === 'typescript') {
      setMonacoTypeScriptDiagnostics(true);
    }
    void bridge()?.stop(this.key);
  }

  private onPayload(payload: string): void {
    let msg: {
      id?: number | string;
      result?: unknown;
      error?: { message: string };
      method?: string;
      params?: { uri?: string; diagnostics?: LspDiagnostic[] };
    };
    try {
      msg = JSON.parse(payload);
    } catch {
      return;
    }
    // A request from the server: answer it, or the server may wait forever.
    if (msg.method && msg.id !== undefined) {
      const reply = replyToServerRequest(msg.method, msg.params, {
        rootUri: rootPath ? monaco.Uri.file(rootPath).toString() : null,
        rootName: rootName(),
      });
      void bridge()?.send(this.key, JSON.stringify({ jsonrpc: '2.0', id: msg.id, ...reply }));
      return;
    }
    if (typeof msg.id === 'number' && (msg.result !== undefined || msg.error)) {
      const p = this.pending.get(msg.id);
      if (p) {
        this.pending.delete(msg.id);
        if (msg.error) p.reject(new Error(msg.error.message));
        else p.resolve(msg.result);
      }
      return;
    }
    if (msg.method === 'textDocument/publishDiagnostics' && msg.params?.uri) {
      this.applyDiagnostics(msg.params.uri, msg.params.diagnostics ?? []);
    }
  }

  private applyDiagnostics(uri: string, diags: LspDiagnostic[]): void {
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
    const id = this.id++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      // tsserver can take a while on a large project's first request.
      setTimeout(() => {
        if (this.pending.delete(id)) reject(new Error(`lsp timeout: ${method}`));
      }, 30000);
      void b.send(this.key, JSON.stringify({ jsonrpc: '2.0', id, method, params }));
    });
  }

  private notify(method: string, params: unknown): void {
    void bridge()?.send(this.key, JSON.stringify({ jsonrpc: '2.0', method, params }));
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
    if (!this.versions.delete(uri) || !this.initialized) return;
    this.notify('textDocument/didClose', { textDocument: { uri } });
  }

  private registerProviders(lang: string): void {
    this.registrations.push(
      monaco.languages.registerHoverProvider(lang, {
        provideHover: async (model, position) => {
          try {
            this.flushSync(model);
            const res = (await this.request('textDocument/hover', {
              textDocument: { uri: model.uri.toString() },
              position: { line: position.lineNumber - 1, character: position.column - 1 },
            })) as { contents?: { kind?: string; value?: string } | string | ({ value?: string } | string)[] } | null;
            if (!res?.contents) return null;
            const parts = Array.isArray(res.contents) ? res.contents : [res.contents];
            const value = parts.map((c) => (typeof c === 'string' ? c : (c.value ?? ''))).join('\n\n');
            if (!value) return null;
            return { contents: [{ value }] };
          } catch {
            return null;
          }
        },
      }),
      monaco.languages.registerDefinitionProvider(lang, {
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
      monaco.languages.registerCompletionItemProvider(lang, {
        triggerCharacters: ['.', ':', '"', "'", '/', '@', '<'],
        provideCompletionItems: async (model, position) => {
          try {
            this.flushSync(model);
            const res = (await this.request('textDocument/completion', {
              textDocument: { uri: model.uri.toString() },
              position: { line: position.lineNumber - 1, character: position.column - 1 },
            })) as { items?: LspCompletionItem[] } | LspCompletionItem[] | null;
            const items = Array.isArray(res) ? res : (res?.items ?? []);
            const word = model.getWordUntilPosition(position);
            const wordRange = new monaco.Range(position.lineNumber, word.startColumn, position.lineNumber, word.endColumn);
            return {
              suggestions: items.slice(0, 300).map((it) => {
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
}

function rootName(): string {
  return rootPath.split(/[\\/]/).filter(Boolean).pop() ?? 'root';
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

interface LspRange {
  start: { line: number; character: number };
  end: { line: number; character: number };
}
interface LspLocation {
  uri: string;
  range: LspRange;
}
interface LspDiagnostic {
  range: LspRange;
  severity?: number;
  code?: number | string;
  message: string;
  source?: string;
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
