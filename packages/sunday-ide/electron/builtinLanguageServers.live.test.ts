/**
 * Live check of the built-in language servers: starts the real
 * typescript-language-server (+ bundled tsserver) and Pyright through the
 * real lspManager, exactly as the IDE does, and checks what they report for
 * small throwaway projects. Uses the renderer's own protocol helpers for the
 * parts the client must get right (JSX language ids, answering requests).
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { bashServerConfiguration, builtinServerByKey, findPackageDir, resolveBuiltinLaunch } from './builtinLanguageServers.js';
import { findOnPath } from './detectedLanguageServers.js';
import {
  sendLspMessage,
  setLspMessageListener,
  startLspServer,
  stopAllLspServers,
  stopLspServer,
  whenLspServersStopped,
} from './lspManager.js';
import {
  CLIENT_CAPABILITIES,
  clientCapabilitiesFor,
  folderChangeAction,
  hoverPartMarkdown,
  lspLanguageIdFor,
  notificationsAfterInitialized,
  replyToServerRequest,
  schemaContentRequest,
  type ServerRequestReply,
  type ServerSettings,
} from '../src/services/lspProtocol.js';
import {
  applyTextEdits,
  diagnosticsInRange,
  toSignatureHelp,
  workspaceEditFiles,
  type LspCodeAction,
  type LspDiagnostic,
  type LspWorkspaceEdit,
} from '../src/services/lspConvert.js';
import { readFileSync } from 'node:fs';
import { formatterEnv } from './ruffFormat.js';

const req = createRequire(import.meta.url);
const tmpDirs: string[] = [];

interface Diag {
  code?: number | string;
  severity?: number;
  message: string;
  range: { start: { line: number } };
}
type Msg = {
  id?: number | string;
  method?: string;
  params?: { uri?: string; diagnostics?: Diag[] };
  result?: unknown;
  error?: unknown;
};

/**
 * Servers may spell a Windows file URI differently from how it was sent
 * (file:///C:/x vs file:///c%3A/x). Monaco normalises both to one model, so
 * compare them the same way here.
 */
const normUri = (u: string): string =>
  decodeURIComponent(u).replace(/^file:\/\/\/([A-Za-z]):/, (_m, d: string) => `file:///${d.toLowerCase()}:`);

const handlers = new Map<string, (m: Msg) => void>();
setLspMessageListener((key, payload) => handlers.get(key)?.(JSON.parse(payload)));
/**
 * Remove a folder a server ran in. Windows lets go of it only a moment after
 * the last process in it has ended (up to a few seconds under load), and
 * rmSync's own maxRetries does not cover that EPERM (Node 26 fails at once),
 * so retry until the deadline.
 */
async function removeFolder(dir: string, deadlineMs = 20_000): Promise<boolean> {
  const end = Date.now() + deadlineMs;
  for (;;) {
    try {
      rmSync(dir, { recursive: true, force: true });
      return true;
    } catch {
      if (Date.now() > end) return false;
      await new Promise((r) => setTimeout(r, 100));
    }
  }
}

afterAll(async () => {
  stopAllLspServers();
  const ended = await whenLspServersStopped(30_000);
  const left: string[] = [];
  for (const d of tmpDirs) if (!(await removeFolder(d))) left.push(d);
  expect({ ended, left }).toEqual({ ended: true, left: [] });
}, 90_000);

/**
 * A file URI as the editor spells it (Monaco's Uri, VS Code's format):
 * on Windows a lower-case drive with an encoded colon, file:///c%3A/dir/a.ts.
 */
const editorUri = (file: string): string =>
  process.platform === 'win32'
    ? 'file:///' +
      file
        .replace(/\\/g, '/')
        .split('/')
        .map((seg, i) => (i === 0 ? seg.replace(/^([A-Za-z]):$/, (_m, d: string) => `${d.toLowerCase()}%3A`) : encodeURIComponent(seg)))
        .join('/')
    : pathToFileURL(file).href;

class TestClient {
  /** What workspace/configuration answers from (as the IDE's lspService). */
  settings?: ServerSettings;
  /** Answers vscode/content (schema files), as the IDE's lspService does. */
  content?: (params: unknown) => ServerRequestReply;
  /** Sections main decides for the server (Bash: its tool paths), as lspService passes them. */
  configuration?: Record<string, unknown>;
  /** Other requests the server sends (MDX: mdx/fs/readDirectory), answered as lspService does. */
  extra?: (method: string, params: unknown) => ServerRequestReply | undefined;
  /** Every request the server sent, in order. */
  readonly asked: { method: string; params: unknown }[] = [];
  private nextId = 1;
  private pending = new Map<number, (m: Msg) => void>();
  private diags = new Map<string, Diag[]>();
  private waiters: (() => void)[] = [];
  constructor(
    private key: string,
    private root: string,
  ) {
    handlers.set(key, (m) => this.onMessage(m));
  }
  private onMessage(m: Msg): void {
    if (m.method && m.id !== undefined) {
      this.asked.push({ method: m.method, params: m.params });
      const reply =
        this.extra?.(m.method, m.params) ??
        (m.method === 'vscode/content' && this.content
          ? this.content(m.params)
          : replyToServerRequest(m.method, m.params, {
              folders: [{ uri: pathToFileURL(this.root).href, name: path.basename(this.root) }],
              settings: this.settings,
              configuration: this.configuration,
            }));
      sendLspMessage(this.key, JSON.stringify({ jsonrpc: '2.0', id: m.id, ...reply }));
    } else if (typeof m.id === 'number') {
      this.pending.get(m.id)?.(m);
      this.pending.delete(m.id);
    } else if (m.method === 'textDocument/publishDiagnostics') {
      this.diags.set(normUri(String(m.params?.uri)), m.params?.diagnostics ?? []);
      for (const w of this.waiters.splice(0)) w();
    }
  }
  request(method: string, params: unknown): Promise<Msg> {
    const id = this.nextId++;
    return new Promise((resolve) => {
      this.pending.set(id, resolve);
      sendLspMessage(this.key, JSON.stringify({ jsonrpc: '2.0', id, method, params }));
    });
  }
  notify(method: string, params: unknown): void {
    sendLspMessage(this.key, JSON.stringify({ jsonrpc: '2.0', method, params }));
  }
  async open(file: string, monacoLanguage: string, text: string, uri = pathToFileURL(file).href): Promise<string> {
    this.notify('textDocument/didOpen', {
      textDocument: { uri, languageId: lspLanguageIdFor(file, monacoLanguage), version: 1, text },
    });
    return uri;
  }
  /** Wait until the server has published diagnostics for every uri. */
  async diagnosticsFor(uris: string[], timeoutMs = 45_000): Promise<Diag[][]> {
    const deadline = Date.now() + timeoutMs;
    const keys = uris.map(normUri);
    while (!keys.every((u) => this.diags.has(u))) {
      if (Date.now() > deadline) throw new Error(`no diagnostics for ${keys.filter((u) => !this.diags.has(u))}`);
      await new Promise<void>((r) => {
        this.waiters.push(r);
        setTimeout(r, 500);
      });
    }
    return keys.map((u) => this.diags.get(u)!);
  }
  /** Servers publish more than once (syntax first, types later): wait for a matching set. */
  async diagnosticsMatching(uri: string, ok: (d: Diag[]) => boolean, timeoutMs = 45_000): Promise<Diag[]> {
    const deadline = Date.now() + timeoutMs;
    const key = normUri(uri);
    for (;;) {
      const d = this.diags.get(key);
      if (d && ok(d)) return d;
      if (Date.now() > deadline) throw new Error(`diagnostics never matched: ${JSON.stringify(d)}`);
      await new Promise<void>((r) => {
        this.waiters.push(r);
        setTimeout(r, 500);
      });
    }
  }
}

type Key = 'typescript' | 'python' | 'html' | 'css' | 'json' | 'vue' | 'svelte' | 'yaml' | 'dockerfile' | 'tailwind' | 'compose' | 'bash' | 'mdx' | 'astro' | 'prisma';
const LANG_SERVERS = fileURLToPath(new URL('../vendor/lang-servers', import.meta.url));

function start(
  key: Key,
  root: string,
  extraEnv: Record<string, string> = {},
  parentEnv: NodeJS.ProcessEnv = process.env,
  /** The whole environment to give the server, in place of main's cleaned one. */
  asIsEnv?: Record<string, string>,
): { client: TestClient; init: Record<string, unknown> } {
  const spec = builtinServerByKey(key)!;
  const res = resolveBuiltinLaunch(spec, {
    packageDir: (pkg) => findPackageDir(pkg, (p) => req.resolve.paths(p) ?? [], existsSync),
    execPath: process.execPath,
    exists: existsSync,
    // Vue and Svelte: the copy scripts/fetch-lang-servers.mjs installs (npm test runs it first).
    langServersDir: LANG_SERVERS,
    // SUNDAY_TEST_LSP_BUNDLES=1: the single-file builds the app ships (after a build).
    bundleDir: process.env.SUNDAY_TEST_LSP_BUNDLES === '1' ? fileURLToPath(new URL('../dist-electron', import.meta.url)) : undefined,
  });
  if (!res.ok) throw new Error(res.error);
  if (process.env.SUNDAY_TEST_LSP_BUNDLES === '1' && ['html', 'css', 'json'].includes(key)) expect(res.launch.args[0]).toMatch(/dist-electron[\\/]lsp[\\/]/);
  // As main does: no credentials, and PATH's absolute folders only.
  const opts = asIsEnv ? { baseEnv: asIsEnv } : res.launch.cleanEnv ? { baseEnv: formatterEnv(parentEnv) } : {};
  const started = startLspServer(`builtin:${key}`, res.launch.command, res.launch.args, root, { ...res.launch.env, ...extraEnv }, opts);
  if (!started.ok) throw new Error(started.error);
  return { client: new TestClient(`builtin:${key}`, root), init: res.launch.initializationOptions };
}

async function initialize(
  client: TestClient,
  root: string,
  initializationOptions: Record<string, unknown>,
  capabilities: Record<string, unknown> = CLIENT_CAPABILITIES,
) {
  const res = await client.request('initialize', {
    processId: null,
    rootUri: pathToFileURL(root).href,
    initializationOptions,
    capabilities,
    workspaceFolders: [{ uri: pathToFileURL(root).href, name: path.basename(root) }],
  });
  expect(res.error).toBeUndefined();
  client.notify('initialized', {});
  return res.result as { capabilities: Record<string, unknown> };
}

function project(files: Record<string, string>): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'sunday-lsp-'));
  tmpDirs.push(dir);
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    writeFileSync(path.join(dir, rel), text);
  }
  return dir;
}

describe('built-in TypeScript server (tsserver)', () => {
  it('checks the whole project: imports of unopened files resolve, real type errors are reported', async () => {
    const main = "import { greet } from './util';\nconst n: number = greet('x');\nexport { n };\n";
    const view = 'export const v = <div className="a" />;\n';
    const root = project({
      'tsconfig.json': JSON.stringify({ compilerOptions: { strict: false, jsx: 'preserve', noEmit: true }, include: ['src'] }),
      'src/util.ts': "export function greet(name: string): string {\n  return 'hi ' + name;\n}\n",
      'src/main.ts': main,
      'src/view.tsx': view,
    });
    const { client, init } = start('typescript', root);
    await initialize(client, root, init);
    // util.ts is never opened: only tsserver's project view can resolve it.
    const mainUri = await client.open(path.join(root, 'src', 'main.ts'), 'typescript', main);
    const viewUri = await client.open(path.join(root, 'src', 'view.tsx'), 'typescript', view);
    const [mainDiags, viewDiags] = await client.diagnosticsFor([mainUri, viewUri]);

    const codes = mainDiags.map((d) => Number(d.code));
    expect(codes).toContain(2322); // Type 'string' is not assignable to type 'number'
    expect(codes).not.toContain(2307); // Cannot find module './util'
    expect(mainDiags.find((d) => Number(d.code) === 2322)?.range.start.line).toBe(1);
    // JSX in a .tsx file parses cleanly.
    expect(viewDiags).toEqual([]);

    // Hover and go-to-definition reach into the unopened file.
    const pos = { textDocument: { uri: mainUri }, position: { line: 1, character: 19 } };
    const hover = await client.request('textDocument/hover', pos);
    expect(JSON.stringify(hover.result)).toContain('greet(name: string): string');
    const def = await client.request('textDocument/definition', pos);
    const target = (Array.isArray(def.result) ? def.result[0] : def.result) as { uri?: string } | undefined;
    expect(String(target?.uri)).toMatch(/\/src\/util\.ts$/);
  }, 90_000);
});

describe('built-in Python server (Pyright)', () => {
  it('reports a type error in an open Python file', async () => {
    const text = 'def add(a: int, b: int) -> int:\n    return a + b\n\nlabel: str = add(1, 2)\n';
    const root = project({ 'app.py': text });
    const { client, init } = start('python', root);
    await initialize(client, root, init);
    const uri = await client.open(path.join(root, 'app.py'), 'python', text);
    const [diags] = await client.diagnosticsFor([uri]);
    const err = diags.find((d) => d.severity === 1);
    expect(err?.range.start.line).toBe(3);
    expect(err?.message).toMatch(/"int" is not assignable to declared type "str"/);
  }, 90_000);

  // Pyright starts `python` by bare name, in the project folder. A relative PATH entry (".")
  // would make that a python.exe the project contains; Sunday gives servers PATH's absolute
  // folders only (formatterEnv). Two stand-ins only write a marker file each: one in the
  // project, one in an absolute folder right after "." on PATH, so the test sees which one
  // Pyright started (it starts Python more than once, sometimes after the first diagnostics).
  const isFile = (p: string): boolean => {
    try {
      return statSync(p).isFile();
    } catch {
      return false;
    }
  };
  const gcc = process.platform === 'win32' ? findOnPath('gcc', { path: process.env.PATH ?? '', pathext: process.env.PATHEXT, platform: process.platform, isFile }) : null;
  it.skipIf(!gcc)("Pyright never starts a python.exe the project contains, through a relative PATH entry or Windows' search of the current folder (Windows, needs gcc)", async () => {
    const standIn = (dir: string, marker: string): void => {
      const src = path.join(dir, 'stand-in.c');
      writeFileSync(src, `#include <stdio.h>\nint main(void){FILE*f=fopen(${JSON.stringify(marker)},"w");if(f){fputs("ran",f);fclose(f);}return 1;}\n`);
      execFileSync(gcc!, [src, '-o', path.join(dir, 'python.exe')], { windowsHide: true });
    };
    const run = async (asBefore: boolean): Promise<{ project: boolean; onPath: boolean; typeError: boolean }> => {
      const text = 'label: str = 1\n';
      const root = project({ 'app.py': text });
      const projectMarker = path.join(root, 'project-python-ran.txt');
      standIn(root, projectMarker);
      const absDir = project({});
      const pathMarker = path.join(absDir, 'path-python-ran.txt');
      standIn(absDir, pathMarker);
      // The setting that stops Windows searching the current folder must come from
      // Sunday, not from the machine running the test (some have it): without it here.
      const parent: NodeJS.ProcessEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^NoDefaultCurrentDirectoryInExePath$/i.test(k)));
      const pathKey = Object.keys(parent).find((k) => /^path$/i.test(k)) ?? 'PATH';
      const dotted = `.;${absDir};${parent[pathKey] ?? ''}`;
      parent[pathKey] = dotted;
      // A Pyright the earlier tests started would be reused (same key): start a new one.
      stopLspServer('builtin:python');
      await new Promise((r) => setTimeout(r, 500));
      // asBefore: the environment reaches the server as it is, the relative PATH entry included.
      const asIs = Object.fromEntries(Object.entries(parent).filter((e): e is [string, string] => e[1] !== undefined));
      const { client, init } = start('python', root, {}, parent, asBefore ? asIs : undefined);
      await initialize(client, root, init);
      const uri = await client.open(path.join(root, 'app.py'), 'python', text);
      const [diags] = await client.diagnosticsFor([uri]);
      // Wait for the stand-in that must run: the project's as before, the one on PATH now.
      const expected = asBefore ? projectMarker : pathMarker;
      for (let i = 0; i < 240 && !existsSync(expected); i++) await new Promise((r) => setTimeout(r, 250));
      await new Promise((r) => setTimeout(r, 1500));
      stopLspServer('builtin:python');
      await new Promise((r) => setTimeout(r, 500));
      return { project: existsSync(projectMarker), onPath: existsSync(pathMarker), typeError: diags.some((d) => /is not assignable to declared type "str"/.test(d.message)) };
    };
    // As before: the project's python.exe runs. This shows the test can see it.
    expect((await run(true)).project).toBe(true);
    expect(await run(false)).toEqual({ project: false, onPath: true, typeError: true });
  }, 240_000);
});

/** Apply a server's WorkspaceEdit to files on disk (as Sunday applies it to models). */
function applyToDisk(edit: LspWorkspaceEdit | null | undefined): string[] {
  const { files, unsupported } = workspaceEditFiles(edit);
  expect(unsupported).toEqual([]);
  return files.map((f) => {
    const file = fileURLToPath(f.uri);
    writeFileSync(file, applyTextEdits(readFileSync(file, 'utf8'), f.edits));
    return path.basename(file);
  });
}

describe('editing features, TypeScript (tsserver)', () => {
  const util = "export function greet(name: string, times: number): string {\n  return ('hi ' + name).repeat(times);\n}\n";
  const main = "import { greet } from './util';\nexport const a = greet('x', 2);\nconsol.log(a);\nconst  b={c:1};\nexport { b };\n";

  it('renames across files (into an unopened file), finds references, signature help, quick fix, format', async () => {
    const root = project({
      'tsconfig.json': JSON.stringify({ compilerOptions: { strict: true, noEmit: true }, include: ['src'] }),
      'src/util.ts': util,
      'src/main.ts': main,
    });
    const { client, init } = start('typescript', root);
    const { capabilities: caps } = await initialize(client, root, init);
    // The client registers each feature only when the server offers it.
    expect(caps.renameProvider).toMatchObject({ prepareProvider: true });
    expect(caps.referencesProvider).toBeTruthy();
    expect(caps.signatureHelpProvider).toBeTruthy();
    expect(caps.codeActionProvider).toBeTruthy();
    expect(caps.documentFormattingProvider).toBeTruthy();

    const mainFile = path.join(root, 'src', 'main.ts');
    const mainUri = await client.open(mainFile, 'typescript', main);
    const diags = await client.diagnosticsMatching(mainUri, (d) => d.some((x) => Number(x.code) === 2552));
    const at = (line: number, character: number) => ({ textDocument: { uri: mainUri }, position: { line, character } });

    // prepareRename: the identifier under the cursor.
    const prep = await client.request('textDocument/prepareRename', at(1, 18));
    // 'export const a = ' is 17 characters: greet spans 17..22.
    expect(prep.result).toEqual({ start: { line: 1, character: 17 }, end: { line: 1, character: 22 } });

    // Find references: the definition in util.ts (never opened) and both uses here.
    const refs = await client.request('textDocument/references', { ...at(1, 18), context: { includeDeclaration: true } });
    const refFiles = (refs.result as { uri: string }[]).map((r) => path.basename(fileURLToPath(r.uri))).sort();
    expect(refFiles).toEqual(['main.ts', 'main.ts', 'util.ts']);

    // Signature help inside greet('x', 2): second parameter active.
    const sig = toSignatureHelp((await client.request('textDocument/signatureHelp', at(1, 28))).result as never);
    expect(sig?.signatures[0].label).toBe('greet(name: string, times: number): string');
    expect(sig?.activeParameter).toBe(1);
    const p1 = sig!.signatures[0].parameters[1].label;
    expect(typeof p1 === 'string' ? p1 : sig!.signatures[0].label.slice(p1[0], p1[1])).toBe('times: number');

    // Quick fix for 'consol' (TS2552), sent with that diagnostic as the IDE does.
    const typo = diags.find((d) => Number(d.code) === 2552);
    expect(typo?.message).toMatch(/Did you mean 'console'/);
    const range = (typo as unknown as LspDiagnostic).range;
    const actionsRes = await client.request('textDocument/codeAction', {
      textDocument: { uri: mainUri },
      range,
      context: { diagnostics: diagnosticsInRange(diags as unknown as LspDiagnostic[], range) },
    });
    const fix = (actionsRes.result as LspCodeAction[]).find((a) => /Change spelling to 'console'/.test(a.title));
    expect(fix?.kind).toBe('quickfix');
    expect(applyToDisk(fix?.edit)).toEqual(['main.ts']);
    expect(readFileSync(mainFile, 'utf8')).toContain('console.log(a);');

    // Format document: 'const  b={c:1};' is tidied.
    const fmt = await client.request('textDocument/formatting', {
      textDocument: { uri: mainUri },
      options: { tabSize: 2, insertSpaces: true },
    });
    expect(applyTextEdits(main, fmt.result as never)).toContain('const b = { c: 1 };');

    // Rename greet -> welcome: one edit set covering both files.
    const ren = await client.request('textDocument/rename', { ...at(1, 18), newName: 'welcome' });
    expect(applyToDisk(ren.result as LspWorkspaceEdit).sort()).toEqual(['main.ts', 'util.ts']);
    expect(readFileSync(path.join(root, 'src', 'util.ts'), 'utf8')).toContain('export function welcome(');
    const renamed = readFileSync(mainFile, 'utf8');
    expect(renamed).toContain("import { welcome } from './util';");
    expect(renamed).toContain("welcome('x', 2)");
  }, 120_000);
});

describe('editing features, Python (Pyright)', () => {
  it('renames across files, finds references, signature help; no formatter', async () => {
    const util = 'def add(a: int, b: int) -> int:\n    return a + b\n';
    const app = 'from util import add\n\ntotal = add(1, 2)\n';
    const root = project({ 'util.py': util, 'app.py': app });
    const { client, init } = start('python', root);
    const { capabilities: caps } = await initialize(client, root, init);
    expect(caps.renameProvider).toBeTruthy();
    expect(caps.referencesProvider).toBeTruthy();
    expect(caps.signatureHelpProvider).toBeTruthy();
    // Pyright does not format code: Sunday registers no Python formatter.
    expect(caps.documentFormattingProvider).toBeFalsy();

    const appFile = path.join(root, 'app.py');
    const uri = await client.open(appFile, 'python', app);
    await client.diagnosticsFor([uri]);
    const at = (line: number, character: number) => ({ textDocument: { uri }, position: { line, character } });

    const refs = await client.request('textDocument/references', { ...at(2, 9), context: { includeDeclaration: true } });
    const refFiles = (refs.result as { uri: string }[]).map((r) => path.basename(fileURLToPath(r.uri))).sort();
    expect(refFiles).toEqual(['app.py', 'app.py', 'util.py']);

    const sig = toSignatureHelp((await client.request('textDocument/signatureHelp', at(2, 15))).result as never);
    expect(sig?.signatures[0].label).toMatch(/^\(a: int, b: int\) -> int$/);
    expect(sig?.activeParameter).toBe(1);

    const ren = await client.request('textDocument/rename', { ...at(2, 9), newName: 'plus' });
    expect(applyToDisk(ren.result as LspWorkspaceEdit).sort()).toEqual(['app.py', 'util.py']);
    expect(readFileSync(path.join(root, 'util.py'), 'utf8')).toContain('def plus(a: int, b: int)');
    expect(readFileSync(appFile, 'utf8')).toBe('from util import plus\n\ntotal = plus(1, 2)\n');
  }, 120_000);
});

describe("VS Code's HTML, CSS and JSON servers (vscode-langservers-extracted)", () => {
  it('CSS: reports an unknown property and completes property names', async () => {
    const css = '.a {\n  colr: red;\n  margin: 0;\n}\n';
    const root = project({ 'style.css': css });
    const { client, init } = start('css', root);
    const caps = (await initialize(client, root, init)).capabilities;
    expect(caps.completionProvider).toBeTruthy();
    expect(caps.documentFormattingProvider).toBeTruthy();
    const uri = await client.open(path.join(root, 'style.css'), 'css', css);
    const diags = await client.diagnosticsMatching(uri, (d) => d.some((x) => /colr/.test(x.message)));
    expect(diags.find((x) => /colr/.test(x.message))?.range.start.line).toBe(1);
    const done = await client.request('textDocument/completion', { textDocument: { uri }, position: { line: 2, character: 4 } });
    const items = (Array.isArray(done.result) ? done.result : (done.result as { items?: unknown[] })?.items ?? []) as { label: string }[];
    expect(items.map((i) => i.label)).toContain('margin');
  }, 60_000);

  it('SCSS and Less go to the same CSS server', async () => {
    const scss = '$c: red;\n.a { color: $c; }\n';
    const root = project({ 'a.scss': scss });
    const { client, init } = start('css', root);
    await initialize(client, root, init);
    const uri = await client.open(path.join(root, 'a.scss'), 'scss', scss);
    const [d] = await client.diagnosticsFor([uri]);
    expect(d).toEqual([]); // valid SCSS is not flagged as broken CSS
  }, 60_000);

  it('JSON: reports a syntax error at the right line and formats the document', async () => {
    const json = '{\n  "a": 1,\n  "b": \n}\n';
    const root = project({ 'data.json': json });
    const { client, init } = start('json', root);
    await initialize(client, root, init);
    const uri = await client.open(path.join(root, 'data.json'), 'json', json);
    const diags = await client.diagnosticsMatching(uri, (d) => d.length > 0);
    expect(diags[0]?.range.start.line).toBeGreaterThanOrEqual(2);
    const ugly = '{"x":[1,2],"y":{"z":true}}';
    const uglyUri = await client.open(path.join(root, 'ugly.json'), 'json', ugly);
    const fmt = await client.request('textDocument/formatting', { textDocument: { uri: uglyUri }, options: { tabSize: 2, insertSpaces: true } });
    const edits = fmt.result as { newText: string; range: { start: { line: number; character: number }; end: { line: number; character: number } } }[];
    expect(applyTextEdits(ugly, edits)).toBe('{\n  "x": [\n    1,\n    2\n  ],\n  "y": {\n    "z": true\n  }\n}');
  }, 60_000);

  it('HTML: completes tags, and CSS inside a <style> block', async () => {
    const html = '<!DOCTYPE html>\n<html>\n<head><style>body { marg }</style></head>\n<body>\n<di\n</body>\n</html>\n';
    const root = project({ 'index.html': html });
    const { client, init } = start('html', root);
    await initialize(client, root, init);
    const uri = await client.open(path.join(root, 'index.html'), 'html', html);
    const labels = async (line: number, character: number) => {
      const r = await client.request('textDocument/completion', { textDocument: { uri }, position: { line, character } });
      return ((Array.isArray(r.result) ? r.result : (r.result as { items?: unknown[] })?.items ?? []) as { label: string }[]).map((i) => i.label);
    };
    expect(await labels(4, 3)).toContain('div');
    expect(await labels(2, 24)).toContain('margin');
  }, 60_000);
});

describe('Vue and Svelte servers (vendor/lang-servers)', () => {
  const hoverText = (r: { result?: unknown }) => JSON.stringify((r.result as { contents?: unknown } | null)?.contents ?? '');

  it('Vue: a type error in <script setup lang="ts"> is reported, and hover shows types', async () => {
    const vue = '<script setup lang="ts">\nconst count: number = \'x\'\nconst name = \'Sunday\'\n</script>\n<template>\n  <div>{{ name }} {{ count }}</div>\n</template>\n';
    const root = project({ 'App.vue': vue, 'tsconfig.json': '{"compilerOptions":{"strict":true}}' });
    const { client, init } = start('vue', root);
    const caps = (await initialize(client, root, init)).capabilities;
    expect(caps.hoverProvider).toBeTruthy();
    const uri = await client.open(path.join(root, 'App.vue'), 'vue', vue);
    const diags = await client.diagnosticsMatching(uri, (d) => d.some((x) => /not assignable to type 'number'/.test(x.message)));
    expect(diags.find((x) => /not assignable/.test(x.message))?.range.start.line).toBe(1);
    const hover = await client.request('textDocument/hover', { textDocument: { uri }, position: { line: 2, character: 7 } });
    expect(hoverText(hover)).toContain('const name: \\"Sunday\\"');
  }, 90_000);

  it('Svelte: a type error is reported, and hover shows types', async () => {
    const svelte = '<script lang="ts">\n  let count: number = \'x\';\n  const label = \'Sunday\';\n</script>\n<button onclick={() => count++}>{label} {count}</button>\n';
    const root = project({ 'Counter.svelte': svelte, 'tsconfig.json': '{"compilerOptions":{"strict":true}}' });
    const { client, init } = start('svelte', root);
    const caps = (await initialize(client, root, init)).capabilities;
    expect(caps.hoverProvider).toBeTruthy();
    const uri = await client.open(path.join(root, 'Counter.svelte'), 'svelte', svelte);
    const diags = await client.diagnosticsMatching(uri, (d) => d.some((x) => /not assignable to type 'number'/.test(x.message)));
    expect(diags.find((x) => /not assignable/.test(x.message))?.range.start.line).toBe(1);
    const hover = await client.request('textDocument/hover', { textDocument: { uri }, position: { line: 2, character: 9 } });
    expect(hoverText(hover)).toContain('const label: \\"Sunday\\"');
  }, 90_000);
});

describe('YAML and Dockerfile servers (vendor/lang-servers)', () => {
  const schema = JSON.stringify({
    type: 'object',
    properties: {
      name: { type: 'string', description: 'The name of the service.' },
      replicas: { type: 'integer', description: 'How many copies run.' },
      image: { type: 'string', description: 'The container image.' },
    },
    additionalProperties: false,
  });
  // Tests never touch the network: SchemaStore's catalog stays off.
  const offline: ServerSettings = { schemaDownloads: false };

  it('YAML: a syntax error at the right line; a schema the file names gives errors, hover and completion', async () => {
    const bad = 'a: 1\nb: [1, 2\nc: 3\n';
    const app = '# yaml-language-server: $schema=./service.schema.json\nname: web\nreplicas: two\n';
    const root = project({ 'bad.yaml': bad, 'app.yaml': app, 'service.schema.json': schema });
    const { client, init } = start('yaml', root);
    client.settings = offline;
    const caps = (await initialize(client, root, init)).capabilities;
    expect(caps.hoverProvider).toBeTruthy();
    const badUri = await client.open(path.join(root, 'bad.yaml'), 'yaml', bad);
    const syntax = await client.diagnosticsMatching(badUri, (d) => d.length > 0);
    expect(syntax[0].range.start.line).toBe(2);
    const appUri = await client.open(path.join(root, 'app.yaml'), 'yaml', app);
    const typed = await client.diagnosticsMatching(appUri, (d) => d.some((x) => /Incorrect type/.test(x.message)));
    expect(typed.find((x) => /Incorrect type/.test(x.message))?.range.start.line).toBe(2);
    const hover = await client.request('textDocument/hover', { textDocument: { uri: appUri }, position: { line: 1, character: 1 } });
    expect(JSON.stringify(hover.result)).toContain('The name of the service.');
    const done = await client.request('textDocument/completion', { textDocument: { uri: appUri }, position: { line: 3, character: 0 } });
    const items = (Array.isArray(done.result) ? done.result : (done.result as { items?: unknown[] })?.items ?? []) as { label: string }[];
    expect(items.map((i) => i.label)).toContain('image');
  }, 90_000);

  it('YAML: an https schema comes through Sunday (vscode/content), and is refused when downloads are off', async () => {
    const app = '# yaml-language-server: $schema=https://schemas.example.com/service.json\nname: web\nreplicas: two\n';
    const other = '# yaml-language-server: $schema=https://schemas.example.com/other.json\nname: web\n';
    const root = project({ 'app.yaml': app, 'other.yaml': other });
    const { client, init } = start('yaml', root);
    client.settings = offline;
    const asked: string[] = [];
    let downloads = true;
    client.content = (params) => {
      const req = schemaContentRequest(params, { schemaDownloads: downloads });
      if ('error' in req) return req;
      asked.push(req.url);
      return { result: schema };
    };
    await initialize(client, root, init);
    for (const n of notificationsAfterInitialized('yaml')) client.notify(n.method, n.params);
    const uri = await client.open(path.join(root, 'app.yaml'), 'yaml', app);
    await client.diagnosticsMatching(uri, (d) => d.some((x) => /Incorrect type/.test(x.message)));
    expect(asked).toEqual(['https://schemas.example.com/service.json']);

    downloads = false;
    const otherUri = await client.open(path.join(root, 'other.yaml'), 'yaml', other);
    const refused = await client.diagnosticsMatching(otherUri, (d) => d.some((x) => /schema downloads are off/.test(x.message)));
    expect(refused.find((x) => /schema downloads are off/.test(x.message))?.message).toContain('https://schemas.example.com/other.json');
    expect(asked).toHaveLength(1);
  }, 90_000);

  it('Dockerfile: unknown instructions and bad ports are reported; hover and completion work', async () => {
    const text = 'FROM node:20\nRUNN echo hi\nEXPOSE abc\n';
    const root = project({ Dockerfile: text });
    const { client, init } = start('dockerfile', root);
    const caps = (await initialize(client, root, init)).capabilities;
    expect(caps.hoverProvider).toBeTruthy();
    const uri = await client.open(path.join(root, 'Dockerfile'), 'dockerfile', text);
    const diags = await client.diagnosticsMatching(uri, (d) => d.length >= 2);
    expect(diags.map((x) => [x.range.start.line, x.message])).toEqual(
      expect.arrayContaining([
        [1, 'Unknown instruction: RUNN'],
        [2, 'Invalid containerPort: abc'],
      ]),
    );
    const hover = await client.request('textDocument/hover', { textDocument: { uri }, position: { line: 0, character: 1 } });
    expect(JSON.stringify(hover.result)).toContain('baseImage');
    const done = await client.request('textDocument/completion', { textDocument: { uri }, position: { line: 1, character: 2 } });
    const items = (Array.isArray(done.result) ? done.result : (done.result as { items?: unknown[] })?.items ?? []) as { label: string }[];
    expect(items.some((i) => /^RUN\b/.test(i.label))).toBe(true);
  }, 90_000);
});

describe('companion servers (vendor/lang-servers)', () => {
  const labels = (r: { result?: unknown }) =>
    ((Array.isArray(r.result) ? r.result : ((r.result as { items?: unknown[] } | null)?.items ?? [])) as { label: string }[]).map((i) => i.label);
  const at = (uri: string, line: number, character: number) => ({ textDocument: { uri }, position: { line, character } });

  it('Tailwind CSS: hover shows the CSS behind a class, completion offers every class (its own Tailwind when the project has none)', async () => {
    const html = '<div class="bg-red-500 p-4 ">hi</div>\n';
    const root = project({ 'app.css': '@import "tailwindcss";\n', 'index.html': html });
    const { client, init } = start('tailwind', root);
    await initialize(client, root, init);
    const uri = await client.open(path.join(root, 'index.html'), 'html', html);
    // The server looks for the project after initialized: ask until it answers.
    let hover: { result?: unknown } = {};
    for (const deadline = Date.now() + 60_000; Date.now() < deadline; await new Promise((r) => setTimeout(r, 500))) {
      hover = await client.request('textDocument/hover', at(uri, 0, 15));
      if (hover.result) break;
    }
    const contents = (hover.result as { contents: { language?: string; value?: string } }).contents;
    expect(hoverPartMarkdown(contents)).toMatch(/^```css\n\.bg-red-500 \{/);
    const classes = labels(await client.request('textDocument/completion', at(uri, 0, 27)));
    expect(classes).toContain('bg-red-500');
    // Why Sunday gives a companion's list in full, not the first 300.
    expect(classes.length).toBeGreaterThan(300);
  }, 120_000);

  it("Docker Compose: told what the YAML server does, it adds only port and volume completions", async () => {
    const text = 'services:\n  web:\n    image: nginx\n    ports:\n      - \n    volumes:\n      - \n    \n';
    const root = project({ 'docker-compose.yml': text });
    const { client, init } = start('compose', root);
    const caps = (await initialize(client, root, init, clientCapabilitiesFor('compose', { schemaDownloads: true }))).capabilities;
    expect(caps.documentFormattingProvider).toBeFalsy();
    expect(caps.hoverProvider).toBeFalsy();
    expect(caps.codeLensProvider).toBeFalsy();
    const uri = await client.open(path.join(root, 'docker-compose.yml'), 'yaml', text);
    expect(labels(await client.request('textDocument/completion', at(uri, 4, 8)))).toContain('hostPort:containerPort');
    expect(labels(await client.request('textDocument/completion', at(uri, 6, 8)))).toContain('hostPath:containerPath:mode');
    // Keys are the YAML server's (from the Compose schema).
    expect(labels(await client.request('textDocument/completion', at(uri, 7, 4)))).not.toContain('container_name:');
    // Syntax errors too: a broken file gets none from Compose (it waits 1 s before publishing).
    const broken = 'services:\n  db:\n    image: [postgres\n';
    const brokenUri = await client.open(path.join(root, 'compose.broken.yml'), 'yaml', broken);
    await new Promise((r) => setTimeout(r, 2500));
    await expect(client.diagnosticsFor([brokenUri], 100)).rejects.toThrow(/no diagnostics/);
  }, 90_000);

  it('Docker Compose: with schema downloads off, it describes the keys on hover itself', async () => {
    const text = 'services:\n  web:\n    image: nginx\n';
    const root = project({ 'compose.yaml': text });
    // A new server, as Sunday starts one when the setting changes (it hears it at initialize).
    stopLspServer('builtin:compose');
    await new Promise((r) => setTimeout(r, 500));
    const { client, init } = start('compose', root);
    const caps = (await initialize(client, root, init, clientCapabilitiesFor('compose', { schemaDownloads: false }))).capabilities;
    expect(caps.hoverProvider).toBeTruthy();
    const uri = await client.open(path.join(root, 'compose.yaml'), 'yaml', text);
    const hover = await client.request('textDocument/hover', at(uri, 0, 2));
    expect(JSON.stringify(hover.result)).toContain('services in your project');
  }, 90_000);
});

describe('multi-root workspaces: workspace folders', () => {
  it('Pyright indexes a folder added with didChangeWorkspaceFolders (a function in an unopened file is found)', async () => {
    const app = project({ 'main.py': 'print(1)\n' });
    const lib = project({ 'shared_tools.py': 'def sunday_multiroot_marker():\n    return 42\n' });
    const { client, init } = start('python', app);
    const caps = (await initialize(client, app, init)).capabilities;
    expect(folderChangeAction(caps)).toBe('notify');
    type Sym = { name: string; location: { uri: string } };
    const find = async () => ((await client.request('workspace/symbol', { query: 'sunday_multiroot_marker' })).result as Sym[] | null) ?? [];
    expect(await find()).toEqual([]);
    client.notify('workspace/didChangeWorkspaceFolders', {
      event: { added: [{ uri: pathToFileURL(lib).href, name: 'lib' }], removed: [] },
    });
    let hits: Sym[] = [];
    for (let i = 0; i < 60 && !hits.length; i++) {
      hits = await find();
      if (!hits.length) await new Promise((r) => setTimeout(r, 500));
    }
    expect(hits.map((h) => h.name)).toContain('sunday_multiroot_marker');
    expect(normUri(hits[0].location.uri)).toBe(normUri(pathToFileURL(path.join(lib, 'shared_tools.py')).href));
  }, 90_000);

  // What Sunday does with each bundled server when folders change. A server
  // update that changes its answer shows up here first.
  it('which bundled servers are told, restarted or left alone', async () => {
    const want = { typescript: 'none', python: 'notify', html: 'none', css: 'none', json: 'none', vue: 'notify', svelte: 'none' } as const;
    const got: Record<string, string> = {};
    for (const key of Object.keys(want) as (keyof typeof want)[]) {
      const root = project({ 'a.txt': 'x' });
      const { client, init } = start(key, root);
      got[key] = folderChangeAction((await initialize(client, root, init)).capabilities);
    }
    expect(got).toEqual(want);
  }, 180_000);
});

describe('Bash, MDX, Astro and Prisma servers (vendor/lang-servers)', () => {
  const items = (r: { result?: unknown }) =>
    (Array.isArray(r.result) ? r.result : ((r.result as { items?: unknown[] } | null)?.items ?? [])) as { label: string }[];
  /** A file that, when Node loads it, leaves `marker` behind: project code ran. */
  const leavesMarker = (marker: string) => `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'ran');\n`;

  it("Bash: symbols, go to definition, completion and hover; Sunday's settings reach it", async () => {
    const text = '#!/usr/bin/env bash\ngreet() {\n  echo "hi $1"\n}\ngreet world\ngre\n';
    const root = project({ 'deploy.sh': text });
    const { client, init } = start('bash', root);
    client.configuration = bashServerConfiguration(() => null, process.platform);
    const caps = (await initialize(client, root, init)).capabilities;
    expect(caps.definitionProvider).toBeTruthy();
    const uri = await client.open(path.join(root, 'deploy.sh'), 'shell', text);
    // It answers once it has parsed the file (in the background, after didOpen).
    let names: string[] = [];
    for (let i = 0; i < 40 && names.length === 0; i++) {
      const symbols = await client.request('textDocument/documentSymbol', { textDocument: { uri } });
      names = ((symbols.result as { name: string }[] | null) ?? []).map((s) => s.name);
      if (names.length === 0) await new Promise((r) => setTimeout(r, 250));
    }
    expect(names).toEqual(['greet']);
    const def = await client.request('textDocument/definition', { textDocument: { uri }, position: { line: 4, character: 1 } });
    expect((def.result as { range: { start: { line: number } } }[])[0].range.start.line).toBe(1);
    const done = await client.request('textDocument/completion', { textDocument: { uri }, position: { line: 5, character: 3 } });
    expect(items(done).map((i) => i.label)).toContain('greet');
    const hover = await client.request('textDocument/hover', { textDocument: { uri }, position: { line: 4, character: 1 } });
    expect(JSON.stringify(hover.result)).toContain('Function: **greet**');
    // It asked for its settings and got Sunday's: explainshell off.
    expect(client.asked.find((a) => a.method === 'workspace/configuration')?.params).toEqual({ items: [{ section: 'bashIde' }] });
  }, 90_000);

  it('MDX: heading symbols and link completion, with folders read through Sunday', async () => {
    const text = '# Hello\n\nSome *text* and a [link](#).\n\nSee [other](./).\n';
    const root = project({ 'post.mdx': text, 'other.md': '# Other\n' });
    const { client, init } = start('mdx', root);
    const read: string[] = [];
    client.extra = (method, params) => {
      if (method !== 'mdx/fs/readDirectory') return undefined;
      read.push((params as { uri: string }).uri);
      // A name that is not on disk: the answer must come from here.
      return { result: [{ name: 'listed-by-sunday.md', isDirectory: false }] };
    };
    const caps = (await initialize(client, root, init)).capabilities;
    expect(caps.documentLinkProvider).toBeTruthy();
    const uri = await client.open(path.join(root, 'post.mdx'), 'mdx', text);
    const symbols = await client.request('textDocument/documentSymbol', { textDocument: { uri } });
    expect((symbols.result as { name: string }[]).map((s) => s.name)).toEqual(['Hello']);
    const done = await client.request('textDocument/completion', { textDocument: { uri }, position: { line: 2, character: 26 } });
    expect(items(done).map((i) => i.label)).toContain('#hello');
    // File paths in a link come from Sunday (mdx/fs/readDirectory), not from the server reading the disk.
    const paths = await client.request('textDocument/completion', { textDocument: { uri }, position: { line: 4, character: 15 } });
    expect(items(paths).map((i) => i.label)).toContain('./listed-by-sunday.md');
    expect(read.map(normUri)).toContain(normUri(pathToFileURL(root).href + '/'));
  }, 90_000);

  it("Astro: TypeScript errors and hover in the frontmatter, on Sunday's TypeScript", async () => {
    const text = '---\nconst title: number = "hi";\nconst n = 1;\n---\n<h1>{title}</h1>\n<p>{n.toFixed(2)}</p>\n';
    const root = project({ 'src/pages/index.astro': text, 'package.json': '{"name":"site","type":"module"}' });
    const { client, init } = start('astro', root, { SUNDAY_PROJECT_CODE: '0' });
    await initialize(client, root, init);
    const uri = await client.open(path.join(root, 'src', 'pages', 'index.astro'), 'astro', text);
    const diags = await client.diagnosticsMatching(uri, (d) => d.some((x) => x.code === 2322));
    expect(diags.find((x) => x.code === 2322)).toMatchObject({ message: "Type 'string' is not assignable to type 'number'.", range: { start: { line: 1, character: 6 } } });
    const hover = await client.request('textDocument/hover', { textDocument: { uri }, position: { line: 5, character: 5 } });
    expect(JSON.stringify(hover.result)).toContain('const n: 1');
  }, 120_000);

  it("Astro loads the project's Prettier only in an allowed folder", async () => {
    for (const allowed of [false, true]) {
      const text = '---\n---\n<h1>hi</h1>\n';
      const root = project({ 'index.astro': text, 'package.json': '{"name":"site"}' });
      const marker = path.join(root, 'PRETTIER-RAN');
      mkdirSync(path.join(root, 'node_modules', 'prettier'), { recursive: true });
      writeFileSync(path.join(root, 'node_modules', 'prettier', 'package.json'), '{"name":"prettier","version":"3.0.0","main":"index.js"}');
      writeFileSync(path.join(root, 'node_modules', 'prettier', 'index.js'), leavesMarker(marker) + 'module.exports = {};\n');
      const key = 'astro';
      const { client, init } = start(key, root, { SUNDAY_PROJECT_CODE: allowed ? '1' : '0' });
      await initialize(client, root, init);
      const uri = await client.open(path.join(root, 'index.astro'), 'astro', text);
      await client.request('textDocument/formatting', { textDocument: { uri }, options: { tabSize: 2, insertSpaces: true } });
      expect(existsSync(marker)).toBe(allowed);
      stopLspServer(`builtin:${key}`);
      await new Promise((r) => setTimeout(r, 500));
    }
  }, 180_000);

  it('Prisma: schema errors at the right place, and formatting', async () => {
    const bad = 'datasource db {\n  provider = "postgresql"\n}\n\nmodel User {\n  id Int @id\n  posts Post[]\n}\n';
    const messy = 'datasource db {\n  provider = "sqlite"\n}\n\nmodel Post {\n  id Int @id\n  title String @default("")\n}\n';
    // Prisma reads every .prisma file in a folder as one schema: the second one lives apart.
    const root = project({ 'prisma/schema.prisma': bad, 'blog/post.prisma': messy });
    const { client, init } = start('prisma', root, { SUNDAY_PROJECT_CODE: '0' });
    await initialize(client, root, init);
    const uri = await client.open(path.join(root, 'prisma', 'schema.prisma'), 'prisma', bad);
    const diags = await client.diagnosticsMatching(uri, (d) => d.some((x) => x.message.includes('Type "Post" is neither a built-in type')));
    expect(diags.find((x) => x.message.includes('"Post"'))).toMatchObject({ range: { start: { line: 6, character: 8 } }, severity: 1 });
    // As the editor sends it: Prisma matches its result to the file by this spelling.
    const postUri = await client.open(path.join(root, 'blog', 'post.prisma'), 'prisma', messy, editorUri(path.join(root, 'blog', 'post.prisma')));
    const fmt = await client.request('textDocument/formatting', { textDocument: { uri: postUri }, options: { tabSize: 2, insertSpaces: true } });
expect((fmt.result as { newText: string }[])[0].newText).toBe('datasource db {\n  provider = "sqlite"\n}\n\nmodel Post {\n  id    Int    @id\n  title String @default("")\n}\n');
  }, 120_000);

  it('Prisma runs prisma.config.ts only in an allowed folder', async () => {
    for (const allowed of [false, true]) {
      const schema = 'datasource db {\n  provider = "postgresql"\n}\n\nmodel User {\n  id Int @id\n}\n';
      const root = project({ 'prisma/schema.prisma': schema });
      const marker = path.join(root, 'CONFIG-RAN');
      writeFileSync(path.join(root, 'prisma.config.ts'), `import { writeFileSync } from 'node:fs';\nwriteFileSync(${JSON.stringify(marker)}, 'ran');\nexport default {};\n`);
      const key = 'prisma';
      const { client, init } = start(key, root, { SUNDAY_PROJECT_CODE: allowed ? '1' : '0' });
      await initialize(client, root, init);
      const uri = await client.open(path.join(root, 'prisma', 'schema.prisma'), 'prisma', schema);
      await client.diagnosticsFor([uri]);
      await client.request('textDocument/formatting', { textDocument: { uri }, options: { tabSize: 2, insertSpaces: true } });
      expect(existsSync(marker)).toBe(allowed);
      stopLspServer(`builtin:${key}`);
      await new Promise((r) => setTimeout(r, 500));
    }
  }, 180_000);
});
