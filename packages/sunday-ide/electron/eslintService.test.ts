import type { ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { EslintService } from './eslintService.js';

class FakeChild extends EventEmitter {
  stdin = new PassThrough();
  stdout = new PassThrough();
  stderr = new PassThrough();
  killed = false;
  requests: Array<{ id: number; filePath: string; text: string; fix: boolean; allowCode: boolean }> = [];
  constructor() {
    super();
    let buf = '';
    this.stdin.setEncoding('utf8');
    this.stdin.on('data', (c: string) => {
      buf += c;
      let nl = buf.indexOf('\n');
      while (nl >= 0) {
        this.requests.push(JSON.parse(buf.slice(0, nl)));
        buf = buf.slice(nl + 1);
        nl = buf.indexOf('\n');
      }
    });
  }
  reply(id: number, result: unknown): void {
    this.stdout.write(`${JSON.stringify({ id, result })}\n`);
  }
  kill(): boolean {
    this.killed = true;
    this.emit('exit', null);
    return true;
  }
}

let dir: string;
let children: FakeChild[];
let spawned: Array<{ args: string[]; env: Record<string, string> }>;
const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 5));

function service(over: Partial<ConstructorParameters<typeof EslintService>[0]> = {}): EslintService {
  return new EslintService({
    workerPath: '/app/dist-electron/eslint-worker.cjs',
    allowedFile: path.join(dir, 'eslint-allowed-folders.json'),
    execPath: '/app/sunday',
    env: { PATH: '/bin', NPM_TOKEN: 'secret', HOME: '/home/u' },
    spawn: (_command, args, options) => {
      const child = new FakeChild();
      children.push(child);
      spawned.push({ args, env: options.env });
      return child as unknown as ChildProcess;
    },
    platform: 'linux',
    ...over,
  });
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sunday-eslint-svc-'));
  children = [];
  spawned = [];
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('EslintService', () => {
  it('sends lint and fix requests to one worker, saying whether the folder may run code', async () => {
    const s = service();
    s.allow('/work/app');
    const a = s.lint('/work/app/a.js', 'let a = 1', false);
    const b = s.lint('/work/other/b.js', 'x', true);
    await tick();
    expect(children).toHaveLength(1);
    expect(spawned[0].args).toEqual(['/app/dist-electron/eslint-worker.cjs']);
    expect(spawned[0].env.NPM_TOKEN).toBeUndefined();
    const [r1, r2] = children[0].requests;
    expect(r1).toMatchObject({ filePath: '/work/app/a.js', text: 'let a = 1', fix: false, allowCode: true });
    expect(r2).toMatchObject({ filePath: '/work/other/b.js', fix: true, allowCode: false });
    children[0].reply(r1.id, { kind: 'linted', problems: [], version: '9.0.0' });
    children[0].reply(r2.id, { kind: 'needs-code', folder: '/work/other' });
    expect(await a).toEqual({ kind: 'linted', problems: [], version: '9.0.0' });
    expect(await b).toEqual({ kind: 'needs-code', folder: '/work/other' });
    s.dispose();
  });

  it('stops a lint that takes too long', async () => {
    const s = service({ timeoutMs: 20 });
    const r = await s.lint('/p/a.js', 'x', false);
    expect(r).toEqual({ kind: 'error', error: 'ESLint took too long to check this file' });
    expect(children[0].killed).toBe(true);
  });

  it('restarts the worker on Restart and on Forget, and Forget clears the saved folders', async () => {
    const s = service();
    s.allow('/work/app');
    void s.lint('/work/app/a.js', 'x', false);
    await tick();
    s.restart();
    expect(children[0].killed).toBe(true);
    expect(service().allowedFolders()).toEqual(['/work/app']);
    void s.lint('/work/app/a.js', 'x', false);
    await tick();
    expect(children).toHaveLength(2);
    s.forget();
    expect(children[1].killed).toBe(true);
    expect(service().allowedFolders()).toEqual([]);
    expect(s.isAllowed('/work/app/a.js')).toBe(false);
  });
});
