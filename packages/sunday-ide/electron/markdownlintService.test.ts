import type { ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { configFolders, DEFAULT_MARKDOWNLINT_CONFIG, MarkdownlintService, readMarkdownlintConfig } from './markdownlintService.js';

describe('configFolders', () => {
  it('lists the folders from the file up to the workspace folder, nearest first', () => {
    expect(configFolders('/w/docs/guide/a.md', '/w', 'linux')).toEqual(['/w/docs/guide', '/w/docs', '/w']);
    expect(configFolders('/w/a.md', '/w', 'linux')).toEqual(['/w']);
    expect(configFolders('C:\\w\\docs\\a.md', 'C:\\w', 'win32')).toEqual(['C:\\w\\docs', 'C:\\w']);
  });

  it('gives a file outside the workspace its folder only, and none without a workspace', () => {
    expect(configFolders('/elsewhere/a.md', '/w', 'linux')).toEqual(['/w']);
    expect(configFolders('/w2/a.md', '/w', 'linux')).toEqual(['/w']);
    expect(configFolders('/w/a.md', undefined, 'linux')).toEqual([]);
  });
});

describe('readMarkdownlintConfig', () => {
  const files = (map: Record<string, string>) => (file: string) => map[file.split(path.sep).join('/')] ?? null;
  const at = (...parts: string[]) => path.join(...parts).split(path.sep).join('/');

  it("uses the nearest project file (JSONC), dropping extends and $schema", () => {
    const r = readMarkdownlintConfig([path.join('w', 'docs'), 'w'], files({
      [at('w', 'docs', '.markdownlint.jsonc')]: '{\n  // ours\n  "$schema": "x", "extends": "../base.json", "MD033": false,\n}',
      [at('w', '.markdownlint.json')]: '{ "MD001": false }',
    }));
    expect(r.config).toEqual({ MD033: false });
    expect(r.source?.split(path.sep).join('/')).toBe(at('w', 'docs', '.markdownlint.jsonc'));
  });

  it('skips a broken file or one that is not an object, then falls back to the defaults', () => {
    const r = readMarkdownlintConfig(['w'], files({ [at('w', '.markdownlint.jsonc')]: '{ broken', [at('w', '.markdownlint.json')]: '[1]' }));
    expect(r).toEqual({ config: { ...DEFAULT_MARKDOWNLINT_CONFIG }, source: null });
    expect(DEFAULT_MARKDOWNLINT_CONFIG).toEqual({ default: true, MD013: false });
  });
});

class FakeChild extends EventEmitter {
  stdin = new PassThrough();
  stdout = new PassThrough();
  stderr = new PassThrough();
  requests: Record<string, unknown>[] = [];
  constructor() {
    super();
    let buf = '';
    this.stdin.setEncoding('utf8');
    this.stdin.on('data', (c: string) => {
      buf += c;
      for (let nl = buf.indexOf('\n'); nl >= 0; nl = buf.indexOf('\n')) {
        const r = JSON.parse(buf.slice(0, nl)) as Record<string, unknown> & { id: number };
        buf = buf.slice(nl + 1);
        this.requests.push(r);
        this.stdout.write(`${JSON.stringify({ id: r.id, result: { kind: 'linted', errors: [] } })}\n`);
      }
    });
  }
  kill(): boolean {
    this.emit('exit', null);
    return true;
  }
}

describe('MarkdownlintService', () => {
  it("sends the text, the project's config and the library path to the worker", async () => {
    const child = new FakeChild();
    const root = path.resolve('proj');
    const svc = new MarkdownlintService({
      workerPath: '/app/markdownlint-worker.cjs',
      libPath: '/app/lang-servers/node_modules/markdownlint/lib/markdownlint.mjs',
      execPath: '/app/sunday',
      spawn: () => child as unknown as ChildProcess,
      readText: (file) => (file === path.join(root, '.markdownlint.json') ? '{ "MD041": false }' : null),
    });
    expect(await svc.lint('# a\n', path.join(root, 'README.md'), root, true)).toEqual({ kind: 'linted', errors: [] });
    expect(child.requests[0]).toMatchObject({
      lib: '/app/lang-servers/node_modules/markdownlint/lib/markdownlint.mjs',
      text: '# a\n',
      config: { MD041: false },
      fix: true,
    });
    svc.dispose();
  });
});
