import type { ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { readProjectWords, SpellService } from './spellService.js';

const folder = path.resolve(path.sep === '\\' ? 'C:\\proj' : '/proj');
const reader = (files: Record<string, string>) => (file: string) => files[path.basename(file)] ?? null;

describe('readProjectWords', () => {
  it("reads a project's cspell.json (comments allowed), the first config file found", () => {
    const r = readProjectWords(folder, reader({ 'cspell.json': '{\n  // our names\n  "words": ["Sunday", 3, "tsconfig"],\n  "ignoreWords": ["qwz"]\n}' }));
    expect(r).toEqual({ words: ['Sunday', 'tsconfig'], ignoreWords: ['qwz'] });
    expect(readProjectWords(folder, reader({ '.cspell.json': '{ "words": ["dot"] }', 'cspell.config.json': '{ "words": ["later"] }' }))).toEqual({ words: ['dot'], ignoreWords: [] });
  });

  it('gives no words for a broken file or none', () => {
    expect(readProjectWords(folder, reader({ 'cspell.json': '{ broken' }))).toEqual({ words: [], ignoreWords: [] });
    expect(readProjectWords(folder, reader({}))).toEqual({ words: [], ignoreWords: [] });
  });
});

/** A worker that records what it is asked and answers "no issues". */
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
        this.stdout.write(`${JSON.stringify({ id: r.id, result: { kind: 'checked', issues: [] } })}\n`);
      }
    });
  }
  kill(): boolean {
    this.emit('exit', null);
    return true;
  }
}

describe('SpellService', () => {
  it("sends the user's words with the project's, cspell's path from main, and the file as a URI", async () => {
    const child = new FakeChild();
    const svc = new SpellService({
      workerPath: '/app/spell-worker.cjs',
      libPath: '/app/lang-servers/node_modules/cspell-lib/dist/lib/index.js',
      execPath: '/app/sunday',
      spawn: () => child as unknown as ChildProcess,
      readText: reader({ 'cspell.json': '{ "words": ["projword"], "ignoreWords": ["skipme"] }' }),
    });
    const file = path.join(folder, 'notes.md');
    expect(await svc.check({ filePath: file, text: 'hi', languageId: 'markdown', words: ['mine'], folder })).toEqual({ kind: 'checked', issues: [] });
    expect(child.requests[0]).toMatchObject({
      lib: '/app/lang-servers/node_modules/cspell-lib/dist/lib/index.js',
      languageId: 'markdown',
      text: 'hi',
      words: ['mine', 'projword'],
      ignoreWords: ['skipme'],
    });
    expect(String(child.requests[0].uri)).toMatch(/^file:\/\/.*notes\.md$/);
    svc.dispose();
  });
});
