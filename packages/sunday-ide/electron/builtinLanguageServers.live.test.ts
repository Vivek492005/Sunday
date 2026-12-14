/**
 * Live check of the built-in language servers: starts the real
 * typescript-language-server (+ bundled tsserver) and Pyright through the
 * real lspManager, exactly as the IDE does, and checks what they report for
 * small throwaway projects. Uses the renderer's own protocol helpers for the
 * parts the client must get right (JSX language ids, answering requests).
 */
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { builtinServerByKey, findPackageDir, resolveBuiltinLaunch } from './builtinLanguageServers.js';
import { sendLspMessage, setLspMessageListener, startLspServer, stopAllLspServers } from './lspManager.js';
import { lspLanguageIdFor, replyToServerRequest } from '../src/services/lspProtocol.js';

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
afterAll(async () => {
  stopAllLspServers();
  // Windows keeps the folders locked until the server processes have exited.
  await new Promise((r) => setTimeout(r, 1000));
  for (const d of tmpDirs) rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
});

class TestClient {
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
      const reply = replyToServerRequest(m.method, m.params, {
        rootUri: pathToFileURL(this.root).href,
        rootName: path.basename(this.root),
      });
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
  async open(file: string, monacoLanguage: string, text: string): Promise<string> {
    const uri = pathToFileURL(file).href;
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
}

function start(key: 'typescript' | 'python', root: string): { client: TestClient; init: Record<string, unknown> } {
  const res = resolveBuiltinLaunch(builtinServerByKey(key)!, {
    packageDir: (pkg) => findPackageDir(pkg, (p) => req.resolve.paths(p) ?? [], existsSync),
    execPath: process.execPath,
    exists: existsSync,
  });
  if (!res.ok) throw new Error(res.error);
  const started = startLspServer(`builtin:${key}`, res.launch.command, res.launch.args, root, res.launch.env);
  if (!started.ok) throw new Error(started.error);
  return { client: new TestClient(`builtin:${key}`, root), init: res.launch.initializationOptions };
}

async function initialize(client: TestClient, root: string, initializationOptions: Record<string, unknown>) {
  const res = await client.request('initialize', {
    processId: null,
    rootUri: pathToFileURL(root).href,
    initializationOptions,
    capabilities: {
      textDocument: { hover: { contentFormat: ['markdown', 'plaintext'] }, definition: {}, publishDiagnostics: {} },
      workspace: { configuration: true, workspaceFolders: true },
    },
    workspaceFolders: [{ uri: pathToFileURL(root).href, name: path.basename(root) }],
  });
  expect(res.error).toBeUndefined();
  client.notify('initialized', {});
  return res.result;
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
});
