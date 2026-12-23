/**
 * Pure LSP helpers for the renderer's language client (no Monaco import, so
 * they are unit-tested directly). See lspService.ts for the client itself.
 */

/**
 * Monaco language id → built-in server key. Must match BUILTIN_SERVERS in
 * electron/builtinLanguageServers.ts (a test checks they agree).
 */
export type BuiltinKey =
  | 'typescript'
  | 'python'
  | 'html'
  | 'css'
  | 'json'
  | 'vue'
  | 'svelte'
  | 'yaml'
  | 'dockerfile'
  | 'bash'
  | 'mdx'
  | 'astro'
  | 'prisma';

export const BUILTIN_SERVER_FOR_LANGUAGE: Readonly<Record<string, BuiltinKey>> = {
  typescript: 'typescript',
  javascript: 'typescript',
  python: 'python',
  html: 'html',
  css: 'css',
  scss: 'css',
  less: 'css',
  json: 'json',
  vue: 'vue',
  svelte: 'svelte',
  yaml: 'yaml',
  dockerfile: 'dockerfile',
  shell: 'bash',
  mdx: 'mdx',
  astro: 'astro',
  prisma: 'prisma',
};

export type ServerChoice =
  | { kind: 'user'; key: string; command: string; args: string[] }
  | { kind: 'builtin'; key: string; builtinKey: BuiltinKey | CompanionKey }
  /** A known server found on PATH (electron/detectedLanguageServers.ts). */
  | { kind: 'detected'; key: string; detectedKey: string; name: string };

/**
 * Which server answers for a language. A server the user configured in
 * settings (lspServers) always wins; otherwise the built-in one, if enabled.
 * Keys are what lspManager and the message stream use; built-in keys are
 * prefixed so they never collide with a user entry of the same language.
 */
export function chooseServer(
  languageId: string,
  userServers: Record<string, string[]>,
  builtinEnabled: boolean,
): ServerChoice | null {
  const user = userServers[languageId];
  if (user && user.length > 0 && user[0]) {
    return { kind: 'user', key: languageId, command: user[0], args: user.slice(1) };
  }
  if (!builtinEnabled) return null;
  const builtinKey = BUILTIN_SERVER_FOR_LANGUAGE[languageId];
  return builtinKey ? { kind: 'builtin', key: `builtin:${builtinKey}`, builtinKey } : null;
}

/** LSP CompletionItemKind numbers (1-based) by name. */
export const LSP_COMPLETION_KIND_NAMES: Readonly<Record<number, string>> = {
  1: 'Text', 2: 'Method', 3: 'Function', 4: 'Constructor', 5: 'Field', 6: 'Variable', 7: 'Class',
  8: 'Interface', 9: 'Module', 10: 'Property', 11: 'Unit', 12: 'Value', 13: 'Enum', 14: 'Keyword',
  15: 'Snippet', 16: 'Color', 17: 'File', 18: 'Reference', 19: 'Folder', 20: 'EnumMember',
  21: 'Constant', 22: 'Struct', 23: 'Event', 24: 'Operator', 25: 'TypeParameter',
};

/**
 * An LSP completion kind as a value of Monaco's CompletionItemKind enum,
 * which orders the kinds differently and starts at 0 (Method is 0, so a
 * falsy check here would turn every method into plain text).
 */
export function toMonacoCompletionKind(kind: number | undefined, kinds: Readonly<Record<string, number>>): number {
  const name = kind === undefined ? undefined : LSP_COMPLETION_KIND_NAMES[kind];
  const value = name === undefined ? undefined : kinds[name];
  return value ?? kinds.Text;
}

/** Languages where Monaco has its own (single-file) providers to switch off. */
export const MONACO_OWN_LANGUAGES = ['typescript', 'javascript', 'html', 'css', 'scss', 'less', 'json'] as const;

/**
 * Which of Monaco's own languages a language server will answer for, worked
 * out once when the window opens. Monaco 0.58 reads its TypeScript mode
 * configuration only at setup, so its completion, hover and definition
 * providers can be left out then but never removed later.
 */
export function plannedLspLanguages(
  settings: { lspServers?: Record<string, string[]>; builtinLanguageServers?: boolean },
  builtinAvailable: (builtinKey: string) => boolean,
): string[] {
  const out: string[] = [];
  for (const lang of MONACO_OWN_LANGUAGES) {
    const choice = chooseServer(lang, settings.lspServers ?? {}, settings.builtinLanguageServers !== false);
    if (!choice) continue;
    if (choice.kind === 'user' || (choice.kind === 'builtin' && builtinAvailable(choice.builtinKey))) out.push(lang);
  }
  return out;
}

/** The value main passes to the window, and how preload reads it back. */
export const LSP_OWNS_ARG = '--sunday-lsp-owns=';
export function parseLspOwnsArg(argv: readonly string[]): string[] {
  const arg = argv.find((a) => a.startsWith(LSP_OWNS_ARG));
  if (!arg) return [];
  const allowed = new Set<string>(MONACO_OWN_LANGUAGES);
  return arg.slice(LSP_OWNS_ARG.length).split(',').filter((l) => allowed.has(l));
}

/**
 * The LSP languageId for a document. Monaco uses one id for .ts and .tsx
 * (and for .js and .jsx); the LSP spec names them separately, as
 * typescriptreact / javascriptreact. typescript-language-server 6.1 also goes
 * by the file extension, so this matters most for other servers.
 */
export function lspLanguageIdFor(filePath: string, monacoLanguage: string): string {
  const ext = /\.([a-z0-9]+)$/i.exec(filePath)?.[1]?.toLowerCase();
  switch (ext) {
    case 'tsx':
      return 'typescriptreact';
    case 'jsx':
      return 'javascriptreact';
    case 'ts':
    case 'mts':
    case 'cts':
      return 'typescript';
    case 'js':
    case 'mjs':
    case 'cjs':
      return 'javascript';
    case 'py':
    case 'pyi':
      return 'python';
    default:
      return monacoLanguage;
  }
}

/** A workspace folder as LSP names it. */
export interface LspWorkspaceFolder {
  uri: string;
  name: string;
}

/** Sunday's settings that language servers read. */
export interface ServerSettings {
  /**
   * Download JSON schemas (SchemaStore.org's catalog, Kubernetes CRDs, a URL
   * a file names) so YAML files get errors, hover and completion from them.
   */
  schemaDownloads: boolean;
}

export const DEFAULT_SERVER_SETTINGS: ServerSettings = { schemaDownloads: true };

export interface ServerRequestContext {
  /** Every folder of the workspace, the primary one first; empty with no folder open. */
  folders: readonly LspWorkspaceFolder[];
  /** Defaults to DEFAULT_SERVER_SETTINGS. */
  settings?: ServerSettings;
  /** Sections the main process decided for this server (Bash: its tool paths); they win. */
  configuration?: Record<string, unknown>;
}

/** The folders added and removed between two workspace folder lists (by URI). */
export function diffWorkspaceFolders(
  before: readonly LspWorkspaceFolder[],
  after: readonly LspWorkspaceFolder[],
): { added: LspWorkspaceFolder[]; removed: LspWorkspaceFolder[] } {
  const was = new Set(before.map((f) => f.uri));
  const is = new Set(after.map((f) => f.uri));
  return {
    added: after.filter((f) => !was.has(f.uri)).map((f) => ({ uri: f.uri, name: f.name })),
    removed: before.filter((f) => !is.has(f.uri)).map((f) => ({ uri: f.uri, name: f.name })),
  };
}

/** The workspace part of a server's initialize result. */
export interface ServerWorkspaceCapabilities {
  workspace?: { workspaceFolders?: { supported?: boolean; changeNotifications?: boolean | string } };
}

/**
 * What a running server needs when workspace folders are added or removed:
 * - 'notify': it takes workspace/didChangeWorkspaceFolders (LSP lets
 *   changeNotifications be true or a registration id, a string);
 * - 'restart': it reads the folders, but only when it starts;
 * - 'none': it does not use workspace folders (VS Code's HTML, CSS and JSON
 *   servers, typescript-language-server), so starting it again would only
 *   cost time and flash its errors.
 */
export function folderChangeAction(caps: ServerWorkspaceCapabilities | undefined): 'notify' | 'restart' | 'none' {
  const wf = caps?.workspace?.workspaceFolders;
  const n = wf?.changeNotifications;
  if (n === true || (typeof n === 'string' && n.length > 0)) return 'notify';
  return wf?.supported === true ? 'restart' : 'none';
}

export type ServerRequestReply = { result: unknown } | { error: { code: number; message: string } };

/**
 * Answer a request the server sends to the editor. Servers wait for these
 * answers: Pyright, for example, asks for workspace/configuration before it
 * analyses anything, so an unanswered request means no diagnostics at all.
 */
/**
 * Settings sections whose servers need an object, never null (see below).
 * The Prisma server reads `settings.enableDiagnostics` and exits on null.
 */
const OBJECT_SETTING_SECTIONS = new Set(['css', 'scss', 'less', 'html', 'javascript', 'prisma']);

/**
 * Sunday's answer for one workspace/configuration section; null means "use
 * your defaults".
 */
export function configurationSection(section: unknown, settings: ServerSettings = DEFAULT_SERVER_SETTINGS): unknown {
  if (typeof section !== 'string') return null;
  switch (section) {
    case 'yaml':
      // The YAML server: SchemaStore's catalog and Kubernetes CRDs only when
      // schema downloads are on. Every schema file it needs comes through
      // Sunday (vscode/content, see notificationsAfterInitialized).
      return {
        schemaStore: { enable: settings.schemaDownloads },
        kubernetesCRDStore: { enable: settings.schemaDownloads },
      };
    case 'http':
      // Certificates are always checked, as VS Code's http.proxyStrictSSL
      // default says. The YAML server reads a missing value as false and
      // would then fetch SchemaStore's catalog without checking them.
      return { proxy: '', proxyStrictSSL: true };
  }
  return OBJECT_SETTING_SECTIONS.has(section) ? {} : null;
}

/**
 * Notifications a built-in server needs right after `initialized`. The YAML
 * server then asks Sunday for every schema file (vscode/content) instead of
 * downloading it itself, so Sunday's setting and rules (electron/
 * schemaFetch.ts) apply to each one.
 */
export function notificationsAfterInitialized(key: string): { method: string; params: unknown }[] {
  return key === 'yaml' ? [{ method: 'yaml/registerContentRequest', params: {} }] : [];
}

/**
 * What to do with a server's vscode/content request (the text of a schema):
 * the URL to download, or the error to answer with.
 */
export function schemaContentRequest(
  params: unknown,
  settings: ServerSettings = DEFAULT_SERVER_SETTINGS,
): { url: string } | { error: { code: number; message: string } } {
  const url = Array.isArray(params) ? params[0] : params;
  if (typeof url !== 'string' || !url) return { error: { code: -32602, message: 'no schema URL' } };
  if (!settings.schemaDownloads) {
    return { error: { code: -32603, message: 'schema downloads are off in Settings (Download schemas)' } };
  }
  return { url };
}

export function replyToServerRequest(
  method: string,
  params: unknown,
  ctx: ServerRequestContext,
): ServerRequestReply {
  switch (method) {
    case 'workspace/configuration': {
      // One entry per requested item; null means "use your defaults". VS Code's
      // own HTML/CSS servers read fields of the answer without a null check
      // (inside VS Code it is always an object), so they get an empty one.
      const items = (params as { items?: { section?: unknown }[] } | undefined)?.items;
      return {
        result: Array.isArray(items)
          ? items.map((i) =>
              typeof i?.section === 'string' && ctx.configuration && Object.hasOwn(ctx.configuration, i.section)
                ? ctx.configuration[i.section]
                : configurationSection(i?.section, ctx.settings),
            )
          : [],
      };
    }
    case 'workspace/workspaceFolders':
      return { result: ctx.folders.length ? ctx.folders.map((f) => ({ uri: f.uri, name: f.name })) : null };
    case 'client/registerCapability':
    case 'client/unregisterCapability':
    case 'window/workDoneProgress/create':
      return { result: null };
    case 'window/showMessageRequest':
      // No UI for choices yet: answer "no selection" rather than hang.
      return { result: null };
    case 'workspace/applyEdit':
      // Edits are not applied from the server side yet; say so honestly.
      return { result: { applied: false, failureReason: 'Sunday does not apply server edits yet' } };
    default:
      return { error: { code: -32601, message: `method not supported by Sunday: ${method}` } };
  }
}

/**
 * What Sunday's LSP client tells a server it supports (initialize). Shared
 * with the live tests, so they talk to the servers the way the IDE does.
 */
export const CLIENT_CAPABILITIES = {
  textDocument: {
    hover: { contentFormat: ['markdown', 'plaintext'] },
    completion: { completionItem: { snippetSupport: true } },
    definition: {},
    references: {},
    rename: { prepareSupport: true },
    signatureHelp: {
      signatureInformation: {
        documentationFormat: ['markdown', 'plaintext'],
        parameterInformation: { labelOffsetSupport: true },
        activeParameterSupport: true,
      },
      contextSupport: true,
    },
    codeAction: {
      codeActionLiteralSupport: {
        codeActionKind: {
          valueSet: [
            '',
            'quickfix',
            'refactor',
            'refactor.extract',
            'refactor.inline',
            'refactor.rewrite',
            'source',
            'source.organizeImports',
            'source.fixAll',
          ],
        },
      },
      isPreferredSupport: true,
      disabledSupport: true,
      dataSupport: true,
      resolveSupport: { properties: ['edit'] },
    },
    formatting: {},
    rangeFormatting: {},
    publishDiagnostics: {},
    synchronization: { didSave: true },
  },
  workspace: {
    configuration: true,
    workspaceFolders: true,
    applyEdit: true,
    workspaceEdit: { documentChanges: true },
  },
} as const;

/** Built-in servers that run next to a language's own server, for some files only. */
export type CompanionKey = 'tailwind' | 'compose';

/** Built-in servers that ask before loading the project's code (Tailwind to start at all; Astro and Prisma for plugins and config). */
export type ProjectCodeKey = 'tailwind' | 'astro' | 'prisma';
export const PROJECT_CODE_KEYS: readonly ProjectCodeKey[] = ['tailwind', 'astro', 'prisma'];

/** What decides a folder's companions (read in the main process: lsp.projectFacts). */
export interface ProjectFacts {
  /** package.json lists tailwindcss, or the folder has a tailwind.config file. */
  tailwind: boolean;
}

/** Languages Tailwind CSS IntelliSense answers for (class attributes, @apply). */
export const TAILWIND_LANGUAGES: readonly string[] = ['html', 'css', 'scss', 'less', 'javascript', 'typescript', 'vue', 'svelte', 'markdown'];

/** Docker Compose file names: compose.yaml, docker-compose.yml, docker-compose.override.yml, compose.prod.yaml. */
export function isComposeFile(filePath: string): boolean {
  const base = filePath.split(/[\\/]/).pop() ?? '';
  return /^(docker-)?compose(\.[\w-]+)*\.ya?ml$/i.test(base);
}

/** The companion servers a file gets, besides its language's own server. */
export function companionsFor(languageId: string, filePath: string, facts: ProjectFacts | null): CompanionKey[] {
  const out: CompanionKey[] = [];
  if (facts?.tailwind && TAILWIND_LANGUAGES.includes(languageId)) out.push('tailwind');
  if (languageId === 'yaml' && isComposeFile(filePath)) out.push('compose');
  return out;
}

/**
 * What Sunday tells a server it can do. The Compose service is told what the
 * YAML server already does (its `alternateYamlLanguageService` switch, as VS
 * Code's Docker extension does next to the YAML extension), so it adds only
 * what is new: completion of values (ports, volumes), and hover when the
 * YAML server has no schema to describe the keys (schema downloads off).
 */
export function clientCapabilitiesFor(key: string, settings: ServerSettings = DEFAULT_SERVER_SETTINGS): Record<string, unknown> {
  if (key !== 'compose') return CLIENT_CAPABILITIES;
  return {
    ...CLIENT_CAPABILITIES,
    experimental: {
      alternateYamlLanguageService: {
        syntaxValidation: true,
        schemaValidation: true,
        basicCompletions: true,
        advancedCompletions: false,
        // "Run service" code lenses: Sunday has no command behind them.
        serviceStartupCodeLens: true,
        hover: settings.schemaDownloads,
        // Sunday shows no document links yet.
        imageLinks: true,
        formatting: true,
      },
    },
  };
}

/** One part of an LSP hover: MarkupContent, a MarkedString, or plain text. */
export type LspHoverPart = string | { kind?: string; value?: string; language?: string };

/** A hover part as Markdown: code a server marks with its language becomes a fenced block. */
export function hoverPartMarkdown(part: LspHoverPart): string {
  if (typeof part === 'string') return part;
  const value = part.value ?? '';
  if (!value) return '';
  return part.language ? '```' + part.language + '\n' + value + '\n```' : value;
}
