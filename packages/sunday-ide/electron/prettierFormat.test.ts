import type { ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { isInside, parseAllowedFolders, PrettierService } from './prettierFormat.js';

class FakeChild extends EventEmitter {
  stdin = new PassThrough();
  stdout = new PassThrough();
  stderr = new PassThrough();
  killed = false;
  requests: Array<{ id: number; filePath: string; text: string; bundled: string; allowCode: boolean }> = [];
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
let spawned: Array<{ command: string; args: string[]; env: Record<string, string> }>;
const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 5));

function service(over: Partial<ConstructorParameters<typeof PrettierService>[0]> = {}): PrettierService {
  return new PrettierService({
    workerPath: '/app/dist-electron/prettier-worker.cjs',
    bundledPrettier: '/res/lang-servers/node_modules/prettier/index.mjs',
    allowedFile: path.join(dir, 'prettier-allowed-folders.json'),
    execPath: '/app/sunday',
    env: { PATH: `${BIN}${path.delimiter}.`, GITHUB_TOKEN: 'secret', SUNDAY_BOOT_TOKEN: 'boot', HOME: '/home/u' },
    spawn: (command, args, options) => {
      const child = new FakeChild();
      children.push(child);
      spawned.push({ command, args, env: options.env });
      return child as unknown as ChildProcess;
    },
    platform: 'linux',
    ...over,
  });
}

/** An absolute folder on this platform. */
const BIN = process.platform === 'win32' ? 'C:\\bin' : '/bin';

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sunday-prettier-svc-'));
  children = [];
  spawned = [];
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('PrettierService', () => {
  it('starts one worker on Electron as Node, without credentials, and reuses it', async () => {
    const s = service();
    const a = s.format('/p/a.js', 'x');
    const b = s.format('/p/b.js', 'y');
    await tick();
    expect(children).toHaveLength(1);
    expect(spawned[0]).toMatchObject({ command: '/app/sunday', args: ['/app/dist-electron/prettier-worker.cjs'] });
    expect(spawned[0].env.ELECTRON_RUN_AS_NODE).toBe('1');
    expect(spawned[0].env.GITHUB_TOKEN).toBeUndefined();
    expect(spawned[0].env.SUNDAY_BOOT_TOKEN).toBeUndefined();
    // PATH's absolute folders only: a relative entry would resolve in the project folder.
    expect(spawned[0].env.PATH).toBe(BIN);
    const [r1, r2] = children[0].requests;
    expect(r1).toMatchObject({ filePath: '/p/a.js', text: 'x', bundled: '/res/lang-servers/node_modules/prettier/index.mjs', allowCode: false });
    // Replies are matched by id, in any order.
    children[0].reply(r2.id, { kind: 'formatted', text: 'Y', via: 'bundled' });
    children[0].reply(r1.id, { kind: 'formatted', text: 'X', via: 'bundled' });
    expect(await a).toEqual({ kind: 'formatted', text: 'X', via: 'bundled' });
    expect(await b).toEqual({ kind: 'formatted', text: 'Y', via: 'bundled' });
    s.dispose();
  });

  it('stops a worker that takes too long, and the next format starts a new one', async () => {
    const s = service({ timeoutMs: 30 });
    const slow = s.format('/p/a.js', 'x');
    const other = s.format('/p/b.js', 'y');
    expect(await slow).toEqual({ kind: 'error', error: 'Prettier took too long to format this file' });
    expect(await other).toMatchObject({ kind: 'error' });
    expect(children[0].killed).toBe(true);
    const next = s.format('/p/c.js', 'z');
    await tick();
    expect(children).toHaveLength(2);
    children[1].reply(children[1].requests[0].id, { kind: 'ignored' });
    expect(await next).toEqual({ kind: 'ignored' });
    s.dispose();
  });

  it('answers pending formats when the worker exits', async () => {
    const s = service();
    const p = s.format('/p/a.js', 'x');
    await tick();
    children[0].emit('exit', 1);
    expect(await p).toEqual({ kind: 'error', error: 'Prettier stopped' });
  });

  it('stops an idle worker', async () => {
    const s = service({ idleMs: 20 });
    const p = s.format('/p/a.js', 'x');
    await tick();
    children[0].reply(children[0].requests[0].id, { kind: 'unsupported' });
    await p;
    await new Promise((r) => setTimeout(r, 60));
    expect(children[0].killed).toBe(true);
  });

  it('does not start a worker when this build has no Prettier', async () => {
    const s = service({ bundledPrettier: null });
    expect(await s.format('/p/a.js', 'x')).toEqual({ kind: 'unsupported' });
    expect(children).toHaveLength(0);
  });

  it('remembers allowed folders, and forgetting them restarts the worker', async () => {
    const s = service();
    s.allow('/work/app');
    s.allow('/work/app/'); // the same folder once
    expect(s.allowedFolders()).toEqual(['/work/app']);
    const p = s.format('/work/app/src/a.js', 'x');
    const q = s.format('/work/other/a.js', 'x');
    await tick();
    expect(children[0].requests.map((r) => r.allowCode)).toEqual([true, false]);

    // A new session reads the saved list.
    expect(service().allowedFolders()).toEqual(['/work/app']);

    s.forget();
    expect(await p).toMatchObject({ kind: 'error' });
    expect(await q).toMatchObject({ kind: 'error' });
    expect(children[0].killed).toBe(true);
    expect(service().allowedFolders()).toEqual([]);
    expect(s.isAllowed('/work/app/src/a.js')).toBe(false);
  });
});

describe('isInside', () => {
  it('matches the folder and what is inside it, not a sibling with the same prefix', () => {
    expect(isInside('/a/b', '/a/b', 'linux')).toBe(true);
    expect(isInside('/a/b/c.js', '/a/b', 'linux')).toBe(true);
    expect(isInside('/a/b/c.js', '/a/b/', 'linux')).toBe(true);
    expect(isInside('/a/bc/d.js', '/a/b', 'linux')).toBe(false);
    expect(isInside('/A/B/c.js', '/a/b', 'linux')).toBe(false);
  });

  it('ignores case on Windows', () => {
    expect(isInside('C:\\Work\\App\\src\\a.js', 'c:\\work\\app', 'win32')).toBe(true);
    expect(isInside('C:\\Work\\Apple\\a.js', 'c:\\work\\app', 'win32')).toBe(false);
  });
});

describe('parseAllowedFolders', () => {
  it('reads the saved list and ignores anything else', () => {
    expect(parseAllowedFolders('{"folders":["/a",3,"","/b"]}')).toEqual(['/a', '/b']);
    expect(parseAllowedFolders('not json')).toEqual([]);
    expect(parseAllowedFolders('{"folders":"x"}')).toEqual([]);
    expect(parseAllowedFolders(null)).toEqual([]);
  });
});
