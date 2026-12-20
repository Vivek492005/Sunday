import { describe, expect, it } from 'vitest';
import { BUILTIN_SERVERS } from '../../electron/builtinLanguageServers';
import {
  BUILTIN_SERVER_FOR_LANGUAGE,
  chooseServer,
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
    for (const s of BUILTIN_SERVERS) for (const lang of s.languages) fromMain[lang] = s.key;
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
  const ctx = { rootUri: 'file:///c%3A/proj', rootName: 'proj' };

  it("gives VS Code's CSS/HTML servers an object, not null (they crash on null)", () => {
    const r = replyToServerRequest('workspace/configuration', { items: [{ section: 'css' }, { section: 'html' }, { section: 'gopls' }] }, ctx);
    expect(r).toEqual({ result: [{}, {}, null] });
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
    expect(replyToServerRequest('workspace/workspaceFolders', undefined, { rootUri: null, rootName: '' })).toEqual({
      result: null,
    });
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
