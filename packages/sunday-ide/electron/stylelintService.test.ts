import type { ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { StylelintService } from './stylelintService.js';

/** A worker that answers every lint at once. */
class FakeChild extends EventEmitter {
  stdin = new PassThrough();
  stdout = new PassThrough();
  stderr = new PassThrough();
  killed = false;
  constructor() {
    super();
    let buf = '';
    this.stdin.setEncoding('utf8');
    this.stdin.on('data', (c: string) => {
      buf += c;
      for (let nl = buf.indexOf('\n'); nl >= 0; nl = buf.indexOf('\n')) {
        const { id } = JSON.parse(buf.slice(0, nl)) as { id: number };
        buf = buf.slice(nl + 1);
        this.stdout.write(`${JSON.stringify({ id, result: { kind: 'linted', version: '18.2.0', problems: [] } })}\n`);
      }
    });
  }
  kill(): boolean {
    this.killed = true;
    this.emit('exit', null);
    return true;
  }
}

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sunday-stylelint-svc-'));
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('StylelintService', () => {
  it('starts a new worker when the folder\'s script config changes, and keeps it otherwise', async () => {
    const children: FakeChild[] = [];
    let stamp = 'a';
    const svc = new StylelintService({
      workerPath: '/app/dist-electron/stylelint-worker.cjs',
      allowedFile: path.join(dir, 'stylelint-allowed-folders.json'),
      execPath: '/app/sunday',
      env: { PATH: '/bin' },
      spawn: () => {
        const c = new FakeChild();
        children.push(c);
        return c as unknown as ChildProcess;
      },
      platform: 'linux',
      configStamp: () => ({ folder: '/p', stamp }),
    });
    await svc.lint('/p/a.css', 'a {}', false);
    await svc.lint('/p/b.css', 'b {}', false);
    expect(children).toHaveLength(1);
    stamp = 'b'; // stylelint.config.js saved
    expect(await svc.lint('/p/a.css', 'a {}', false)).toMatchObject({ kind: 'linted' });
    expect(children).toHaveLength(2);
    expect(children[0].killed).toBe(true);
    await svc.lint('/p/a.css', 'a {}', false);
    expect(children).toHaveLength(2);
    svc.dispose();
  });
});
