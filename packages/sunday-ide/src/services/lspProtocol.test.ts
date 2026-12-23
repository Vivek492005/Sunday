import { describe, expect, it } from 'vitest';
import { BUILTIN_SERVERS } from '../../electron/builtinLanguageServers';
import {
  BUILTIN_SERVER_FOR_LANGUAGE,
  chooseServer,
  clientCapabilitiesFor,
  CLIENT_CAPABILITIES,
  companionsFor,
  configurationSection,
  hoverPartMarkdown,
  isComposeFile,
  notificationsAfterInitialized,
  schemaContentRequest,
  diffWorkspaceFolders,
  folderChangeAction,
  LSP_COMPLETION_KIND_NAMES,
  LSP_OWNS_ARG,
  lspLanguageIdFor,
  parseLspOwnsArg,
  plannedLspLanguages,
  replyToServerRequest,
  toMonacoCompletionKind,
} from './lspProtocol';

describe('chooseServer', () => {
  it('uses the built-in server when the user configured none', () => {
    expect(chooseServer('typescript', {}, true)).toEqual({
      kind: 'builtin',
      key: 'builtin:typescript',
      builtinKey: 'typescript',
    });
    // JS shares the TypeScript server (one tsserver for both).
    expect(chooseServer('javascript', {}, true)).toMatchObject({ key: 'builtin:typescript' });
    expect(chooseServer('python', {}, true)).toMatchObject({ key: 'builtin:python' });
    // Vue and Svelte files have built-in servers too (vendor/lang-servers).
    expect(chooseServer('vue', {}, true)).toMatchObject({ key: 'builtin:vue', builtinKey: 'vue' });
    expect(chooseServer('svelte', {}, true)).toMatchObject({ key: 'builtin:svelte', builtinKey: 'svelte' });
  });

  it('lets a user-configured server win over the built-in one', () => {
    expect(chooseServer('python', { python: ['pylsp', '--verbose'] }, true)).toEqual({
      kind: 'user',
      key: 'python',
      command: 'pylsp',
      args: ['--verbose'],
    });
  });

  it('ignores an empty user entry and falls back to the built-in', () => {
    expect(chooseServer('python', { python: [] }, true)).toMatchObject({ kind: 'builtin' });
    expect(chooseServer('python', { python: [''] }, true)).toMatchObject({ kind: 'builtin' });
  });

  it('returns null when built-ins are off and nothing is configured', () => {
    expect(chooseServer('typescript', {}, false)).toBeNull();
    expect(chooseServer('rust', {}, true)).toBeNull();
    expect(chooseServer('rust', { rust: ['rust-analyzer'] }, false)).toMatchObject({ kind: 'user' });
  });
});

describe('renderer and main process agree on built-in servers', () => {
  it('maps every language the main process serves, and nothing else', () => {
    const fromMain: Record<string, string> = {};
    for (const s of BUILTIN_SERVERS) if (!s.companion) for (const lang of s.languages) fromMain[lang] = s.key;
    expect(BUILTIN_SERVER_FOR_LANGUAGE).toEqual(fromMain);
  });
});

describe('lspLanguageIdFor', () => {
  it('tells tsserver which files contain JSX', () => {
    expect(lspLanguageIdFor('/p/src/App.tsx', 'typescript')).toBe('typescriptreact');
    expect(lspLanguageIdFor('/p/src/App.jsx', 'javascript')).toBe('javascriptreact');
    expect(lspLanguageIdFor('/p/src/a.ts', 'typescript')).toBe('typescript');
    expect(lspLanguageIdFor('/p/src/a.MTS', 'typescript')).toBe('typescript');
    expect(lspLanguageIdFor('/p/a.cjs', 'javascript')).toBe('javascript');
    expect(lspLanguageIdFor('/p/a.py', 'python')).toBe('python');
  });

  it('keeps Monaco’s id for anything else', () => {
    expect(lspLanguageIdFor('/p/main.rs', 'rust')).toBe('rust');
    expect(lspLanguageIdFor('/p/Makefile', 'makefile')).toBe('makefile');
  });
});

describe('replyToServerRequest', () => {
  const ctx = { folders: [{ uri: 'file:///c%3A/proj', name: 'proj' }] };

  it("gives VS Code's CSS/HTML servers an object, not null (they crash on null)", () => {
    const r = replyToServerRequest('workspace/configuration', { items: [{ section: 'css' }, { section: 'html' }, { section: 'gopls' }] }, ctx);
    expect(r).toEqual({ result: [{}, {}, null] });
    // The Prisma server exits when its section is null.
    expect(configurationSection('prisma')).toEqual({});
  });

  it('YAML: SchemaStore and Kubernetes CRDs follow the Download schemas setting', () => {
    const items = { items: [{ section: 'yaml' }, { section: 'http' }, { section: '[yaml]' }, { section: 'editor' }] };
    expect(replyToServerRequest('workspace/configuration', items, ctx)).toEqual({
      result: [
        { schemaStore: { enable: true }, kubernetesCRDStore: { enable: true } },
        { proxy: '', proxyStrictSSL: true },
        null,
        null,
      ],
    });
    const off = replyToServerRequest('workspace/configuration', items, { ...ctx, settings: { schemaDownloads: false } });
    expect((off as { result: unknown[] }).result[0]).toEqual({ schemaStore: { enable: false }, kubernetesCRDStore: { enable: false } });
  });

  it('always asks servers to check certificates (http.proxyStrictSSL), whatever the setting', () => {
    expect(configurationSection('http', { schemaDownloads: false })).toEqual({ proxy: '', proxyStrictSSL: true });
    expect(configurationSection('http')).toEqual({ proxy: '', proxyStrictSSL: true });
    expect(configurationSection(42)).toBeNull();
  });

  it("prefers the server's own configuration for the sections it has (Bash: never explainshell)", () => {
    const configuration = { bashIde: { explainshellEndpoint: '', shellcheckPath: '' } };
    const items = { items: [{ section: 'bashIde' }, { section: 'css' }, { section: 'toString' }, {}] };
    expect(replyToServerRequest('workspace/configuration', items, { ...ctx, configuration })).toEqual({
      result: [{ explainshellEndpoint: '', shellcheckPath: '' }, {}, null, null],
    });
    // Without it, Sunday's defaults as before.
    expect(replyToServerRequest('workspace/configuration', { items: [{ section: 'bashIde' }] }, ctx)).toEqual({ result: [null] });
  });

  it('answers workspace/configuration with one default per item', () => {
    expect(replyToServerRequest('workspace/configuration', { items: [{}, {}, {}] }, ctx)).toEqual({
      result: [null, null, null],
    });
    expect(replyToServerRequest('workspace/configuration', undefined, ctx)).toEqual({ result: [] });
  });

  it('reports the open folder', () => {
    expect(replyToServerRequest('workspace/workspaceFolders', undefined, ctx)).toEqual({
      result: [{ uri: 'file:///c%3A/proj', name: 'proj' }],
    });
    expect(replyToServerRequest('workspace/workspaceFolders', undefined, { folders: [] })).toEqual({
      result: null,
    });
  });

  it('reports every folder of a multi-root workspace, primary first', () => {
    const folders = [
      { uri: 'file:///c%3A/app', name: 'app' },
      { uri: 'file:///d%3A/lib', name: 'Shared lib' },
    ];
    expect(replyToServerRequest('workspace/workspaceFolders', undefined, { folders })).toEqual({ result: folders });
  });

  it('acknowledges capability and progress requests', () => {
    for (const m of ['client/registerCapability', 'client/unregisterCapability', 'window/workDoneProgress/create']) {
      expect(replyToServerRequest(m, {}, ctx)).toEqual({ result: null });
    }
  });

  it('declines edits honestly and rejects unknown methods with MethodNotFound', () => {
    expect(replyToServerRequest('workspace/applyEdit', {}, ctx)).toMatchObject({ result: { applied: false } });
    expect(replyToServerRequest('custom/thing', {}, ctx)).toEqual({
      error: { code: -32601, message: 'method not supported by Sunday: custom/thing' },
    });
  });
});

describe('plannedLspLanguages (decided once, before Monaco starts its TypeScript mode)', () => {
  const all = () => true;
  const none = () => false;

  it('by default the bundled servers own TS/JS (tsserver) and HTML, CSS, SCSS, Less, JSON (VS Code servers)', () => {
    expect(plannedLspLanguages({}, all)).toEqual(['typescript', 'javascript', 'html', 'css', 'scss', 'less', 'json']);
  });

  it('keeps Monaco for HTML/CSS/JSON when only tsserver is available', () => {
    expect(plannedLspLanguages({}, (k) => k === 'typescript')).toEqual(['typescript', 'javascript']);
  });

  it('owns nothing when the bundled servers are switched off', () => {
    expect(plannedLspLanguages({ builtinLanguageServers: false }, all)).toEqual([]);
  });

  it('owns nothing when the bundled server is missing, so Monaco keeps its own providers', () => {
    expect(plannedLspLanguages({}, none)).toEqual([]);
  });

  it('a user-configured server owns its language even without bundled servers', () => {
    expect(
      plannedLspLanguages({ builtinLanguageServers: false, lspServers: { javascript: ['my-js-ls', '--stdio'] } }, none),
    ).toEqual(['javascript']);
  });

  it('never claims languages Monaco has no providers for to switch off', () => {
    expect(plannedLspLanguages({ lspServers: { python: ['pyright-langserver'] } }, all)).not.toContain('python');
  });
});

describe('parseLspOwnsArg', () => {
  it('round-trips what main passes to the window', () => {
    expect(parseLspOwnsArg(['electron', '.', `${LSP_OWNS_ARG}typescript,javascript`])).toEqual([
      'typescript',
      'javascript',
    ]);
  });

  it('is empty when the argument is absent or empty', () => {
    expect(parseLspOwnsArg(['electron', '.'])).toEqual([]);
    expect(parseLspOwnsArg([`${LSP_OWNS_ARG}`])).toEqual([]);
  });

  it('drops anything that is not one of Monaco’s own languages', () => {
    expect(parseLspOwnsArg([`${LSP_OWNS_ARG}typescript,rm -rf,python`])).toEqual(['typescript']);
  });
});

describe('toMonacoCompletionKind', () => {
  // Shaped like Monaco's CompletionItemKind: different order, Method is 0.
  const MONACO = { Method: 0, Function: 1, Constructor: 2, Variable: 4, Class: 5, Keyword: 17, Text: 18, Snippet: 27 };

  it('keeps a kind whose Monaco value is 0 (Method), instead of falling back to Text', () => {
    expect(toMonacoCompletionKind(2, MONACO)).toBe(0);
  });

  it('maps by name, not by number', () => {
    expect(toMonacoCompletionKind(3, MONACO)).toBe(MONACO.Function);
    expect(toMonacoCompletionKind(14, MONACO)).toBe(MONACO.Keyword);
    expect(toMonacoCompletionKind(15, MONACO)).toBe(MONACO.Snippet);
  });

  it('falls back to Text for a missing or unknown kind', () => {
    expect(toMonacoCompletionKind(undefined, MONACO)).toBe(MONACO.Text);
    expect(toMonacoCompletionKind(99, MONACO)).toBe(MONACO.Text);
  });

  it('names every LSP kind 1–25', () => {
    expect(Object.keys(LSP_COMPLETION_KIND_NAMES).map(Number)).toEqual(Array.from({ length: 25 }, (_, i) => i + 1));
  });
});

describe('diffWorkspaceFolders', () => {
  const app = { uri: 'file:///c%3A/app', name: 'app' };
  const lib = { uri: 'file:///d%3A/lib', name: 'lib' };
  const docs = { uri: 'file:///d%3A/docs', name: 'docs' };

  it('finds the added and removed folders', () => {
    expect(diffWorkspaceFolders([app], [app, lib])).toEqual({ added: [lib], removed: [] });
    expect(diffWorkspaceFolders([app, lib], [app])).toEqual({ added: [], removed: [lib] });
    expect(diffWorkspaceFolders([app, lib], [app, docs])).toEqual({ added: [docs], removed: [lib] });
  });

  it('sees no change when only the order or a display name changes', () => {
    expect(diffWorkspaceFolders([app, lib], [lib, { ...app, name: 'App' }])).toEqual({ added: [], removed: [] });
  });
});

describe('folderChangeAction', () => {
  it('notifies servers that take folder changes (true or a registration id)', () => {
    // Pyright and the Vue server answer like this.
    expect(folderChangeAction({ workspace: { workspaceFolders: { supported: true, changeNotifications: true } } })).toBe('notify');
    expect(folderChangeAction({ workspace: { workspaceFolders: { changeNotifications: 'folders-reg' } } })).toBe('notify');
  });

  it('restarts servers that read folders only when they start', () => {
    expect(folderChangeAction({ workspace: { workspaceFolders: { supported: true } } })).toBe('restart');
    expect(folderChangeAction({ workspace: { workspaceFolders: { supported: true, changeNotifications: false } } })).toBe('restart');
    expect(folderChangeAction({ workspace: { workspaceFolders: { supported: true, changeNotifications: '' } } })).toBe('restart');
  });

  it('leaves servers that do not use workspace folders alone', () => {
    // VS Code's HTML/CSS/JSON servers send no workspace block;
    // typescript-language-server sends one without workspaceFolders.
    expect(folderChangeAction(undefined)).toBe('none');
    expect(folderChangeAction({})).toBe('none');
    expect(folderChangeAction({ workspace: {} })).toBe('none');
  });
});

describe('schema files for the YAML server', () => {
  it('tells only the YAML server to ask Sunday for schema files', () => {
    expect(notificationsAfterInitialized('yaml')).toEqual([{ method: 'yaml/registerContentRequest', params: {} }]);
    for (const key of ['typescript', 'json', 'dockerfile', 'python']) expect(notificationsAfterInitialized(key)).toEqual([]);
  });

  it('downloads the URL the server names, sent as [url] or as url', () => {
    expect(schemaContentRequest(['https://www.schemastore.org/github-workflow.json'])).toEqual({
      url: 'https://www.schemastore.org/github-workflow.json',
    });
    expect(schemaContentRequest('https://a.example.com/s.json', { schemaDownloads: true })).toEqual({ url: 'https://a.example.com/s.json' });
  });

  it('refuses every download when the setting is off, and a request with no URL', () => {
    expect(schemaContentRequest(['https://a.example.com/s.json'], { schemaDownloads: false })).toEqual({
      error: { code: -32603, message: 'schema downloads are off in Settings (Download schemas)' },
    });
    expect(schemaContentRequest([])).toMatchObject({ error: { code: -32602 } });
    expect(schemaContentRequest(undefined)).toMatchObject({ error: { code: -32602 } });
  });
});

describe('companion servers', () => {
  it('knows Docker Compose files by name', () => {
    for (const f of ['docker-compose.yml', 'compose.yaml', 'docker-compose.override.yml', 'compose.prod.yaml', 'C:\\app\\Docker-Compose.YML', '/srv/compose.dev.yml']) {
      expect(isComposeFile(f)).toBe(true);
    }
    for (const f of ['config.yaml', 'docker-compose.json', 'my-compose.yml', 'compose.yaml.bak', '.github/workflows/compose.txt']) {
      expect(isComposeFile(f)).toBe(false);
    }
  });

  it('gives Tailwind to its languages in a Tailwind project only, and Compose to compose files', () => {
    const tw = { tailwind: true };
    expect(companionsFor('html', '/p/index.html', tw)).toEqual(['tailwind']);
    expect(companionsFor('typescript', '/p/App.tsx', tw)).toEqual(['tailwind']);
    expect(companionsFor('python', '/p/a.py', tw)).toEqual([]);
    expect(companionsFor('html', '/p/index.html', { tailwind: false })).toEqual([]);
    expect(companionsFor('html', '/p/index.html', null)).toEqual([]);
    expect(companionsFor('yaml', '/p/docker-compose.yml', null)).toEqual(['compose']);
    expect(companionsFor('yaml', '/p/.github/workflows/ci.yml', tw)).toEqual([]);
  });

  it('tells Compose what the YAML server already does, so it adds only what is new', () => {
    const on = clientCapabilitiesFor('compose', { schemaDownloads: true }) as { experimental: { alternateYamlLanguageService: Record<string, boolean> } };
    expect(on.experimental.alternateYamlLanguageService).toMatchObject({
      syntaxValidation: true,
      schemaValidation: true,
      advancedCompletions: false,
      serviceStartupCodeLens: true,
      formatting: true,
      hover: true,
    });
    // Without schemas the YAML server cannot describe Compose keys: Compose's hover comes on.
    const off = clientCapabilitiesFor('compose', { schemaDownloads: false }) as typeof on;
    expect(off.experimental.alternateYamlLanguageService.hover).toBe(false);
    expect(clientCapabilitiesFor('tailwind')).toBe(CLIENT_CAPABILITIES);
    expect(clientCapabilitiesFor('typescript')).toBe(CLIENT_CAPABILITIES);
  });

  it('shows code in a hover as a fenced block in its language', () => {
    expect(hoverPartMarkdown({ language: 'css', value: '.p-4 {\n  padding: 1rem;\n}' })).toBe('```css\n.p-4 {\n  padding: 1rem;\n}\n```');
    expect(hoverPartMarkdown({ kind: 'markdown', value: '**bold**' })).toBe('**bold**');
    expect(hoverPartMarkdown('plain')).toBe('plain');
    expect(hoverPartMarkdown({ language: 'css', value: '' })).toBe('');
  });
});
