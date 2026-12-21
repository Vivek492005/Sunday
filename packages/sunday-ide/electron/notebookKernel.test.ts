import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';
import {
  asciiJson,
  KERNEL_MARK,
  KernelReader,
  NotebookKernel,
  NO_PYTHON,
  pythonCommand,
  replyToOutput,
  type KernelChild,
  type KernelEvent,
} from './notebookKernel.js';

const reply = (msg: object): string => KERNEL_MARK + JSON.stringify(msg) + '\n';

describe('KernelReader', () => {
  it('reads replies and keeps other text as output', () => {
    const r = new KernelReader();
    const got = r.push(reply({ type: 'ready', python: '3.12.1', executable: 'py' }) + 'from a child\r\n' + reply({ id: 1, type: 'done', status: 'ok', execution_count: 1 }));
    expect(got).toEqual([
      { type: 'ready', python: '3.12.1', executable: 'py' },
      { type: 'raw', text: 'from a child\n' },
      { id: 1, type: 'done', status: 'ok', execution_count: 1 },
    ]);
  });

  it('waits for the rest of a line split across chunks', () => {
    const r = new KernelReader();
    const line = reply({ id: 2, type: 'stream', name: 'stdout', text: 'hi' });
    expect(r.push(line.slice(0, 10))).toEqual([]);
    expect(r.push(line.slice(10))).toEqual([{ id: 2, type: 'stream', name: 'stdout', text: 'hi' }]);
  });

  it('finds a reply behind a child output that had no newline', () => {
    const r = new KernelReader();
    expect(r.push('no newline' + reply({ id: 3, type: 'done', status: 'ok', execution_count: 3 }))).toEqual([
      { type: 'raw', text: 'no newline' },
      { id: 3, type: 'done', status: 'ok', execution_count: 3 },
    ]);
  });
});

describe('kernel helpers', () => {
  it('turns replies into nbformat outputs', () => {
    expect(replyToOutput({ type: 'raw', text: 'x\n' })).toEqual({ output_type: 'stream', name: 'stdout', text: 'x\n' });
    expect(replyToOutput({ type: 'execute_result', id: 1, execution_count: 4, data: { 'text/plain': '42' } })).toEqual({
      output_type: 'execute_result',
      execution_count: 4,
      data: { 'text/plain': '42' },
      metadata: {},
    });
    expect(replyToOutput({ type: 'error', id: 1, ename: 'E', evalue: 'v', traceback: ['t'] })).toEqual({ output_type: 'error', ename: 'E', evalue: 'v', traceback: ['t'] });
    expect(replyToOutput({ type: 'done', id: 1, status: 'ok', execution_count: 1 })).toBeNull();
  });

  it('escapes every non-ASCII character, so the pipe encoding never matters', () => {
    const s = asciiJson({ code: 'print("नमस्ते ✓")' });
    expect(/^[\x00-\x7e]*$/.test(s)).toBe(true);
    expect(JSON.parse(s).code).toBe('print("नमस्ते ✓")');
  });

  it('finds python, then the py launcher on Windows; python3 first elsewhere', () => {
    const only = (...names: string[]) => (n: string) => (names.includes(n) ? `/bin/${n}` : null);
    expect(pythonCommand(only('python', 'py'), 'win32')).toEqual({ command: '/bin/python', args: [] });
    expect(pythonCommand(only('py'), 'win32')).toEqual({ command: '/bin/py', args: ['-3'] });
    expect(pythonCommand(only('python', 'python3'), 'linux')).toEqual({ command: '/bin/python3', args: [] });
    expect(pythonCommand(only(), 'darwin')).toBeNull();
  });
});

/** A stand-in Python: answers each request the way the real kernel does, counting runs per process. */
function fakeChild(script: (req: { id: number; code: string; n: number }, out: PassThrough) => void): { child: KernelChild; killed: string[] } {
  const ee = new EventEmitter();
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const stdin = new PassThrough();
  const killed: string[] = [];
  let buf = '';
  let n = 0;
  stdin.on('data', (d: Buffer) => {
    buf += d.toString();
    let nl: number;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl);
      buf = buf.slice(nl + 1);
      script({ ...JSON.parse(line), n: ++n }, stdout);
    }
  });
  setTimeout(() => stdout.write(reply({ type: 'ready', python: '3.12.1', executable: 'python' })), 5);
  const child = Object.assign(ee, {
    stdout,
    stderr,
    stdin,
    kill(signal?: string) {
      killed.push(signal ?? 'SIGTERM');
      setTimeout(() => ee.emit('exit', null), 5);
      return true;
    },
  }) as unknown as KernelChild;
  return { child, killed };
}

function kernelWith(script: Parameters<typeof fakeChild>[0], platform: NodeJS.Platform = 'linux') {
  const events: KernelEvent[] = [];
  const spawned: Array<{ command: string; args: string[]; cwd: string; env: NodeJS.ProcessEnv; killed: string[] }> = [];
  const kernel = new NotebookKernel(
    '/work/nb/analysis.ipynb',
    {
      which: (n) => (n === 'python3' || n === 'python' ? `/usr/bin/${n}` : null),
      env: { HOME: '/home/u' },
      platform,
      spawn: (command, args, opts) => {
        const f = fakeChild(script);
        spawned.push({ command, args, cwd: opts.cwd, env: opts.env, killed: f.killed });
        return f.child;
      },
    },
    (e) => events.push(e),
  );
  return { kernel, events, spawned };
}

const echoScript = (req: { id: number; code: string; n: number }, out: PassThrough): void => {
  out.write(reply({ id: req.id, type: 'stream', name: 'stdout', text: `ran ${req.code}\n` }));
  out.write(reply({ id: req.id, type: 'done', status: 'ok', execution_count: req.n }));
};

describe('NotebookKernel', () => {
  it('starts Python in the notebook folder, off screen for matplotlib, and runs a cell', async () => {
    const { kernel, events, spawned } = kernelWith(echoScript);
    const r = await kernel.run('c1', 'a = 1');
    expect(r).toEqual({ status: 'ok', executionCount: 1 });
    expect(spawned).toHaveLength(1);
    expect(spawned[0]!.command).toBe('/usr/bin/python3');
    expect(spawned[0]!.args.slice(0, 2)).toEqual(['-u', '-c']);
    expect(spawned[0]!.args[2]).toContain('SUNDAY-KERNEL');
    expect(spawned[0]!.cwd.replace(/\\/g, '/')).toBe('/work/nb');
    expect(spawned[0]!.env.MPLBACKEND).toBe('Agg');
    expect(events).toContainEqual({ type: 'output', cellId: 'c1', output: { output_type: 'stream', name: 'stdout', text: 'ran a = 1\n' } });
    expect(events.at(-1)).toEqual({ type: 'state', state: 'idle', python: '3.12.1' });
  });

  it('runs cells one at a time, in order, in one Python', async () => {
    const { kernel, events, spawned } = kernelWith(echoScript);
    const [a, b] = await Promise.all([kernel.run('c1', 'first'), kernel.run('c2', 'second')]);
    expect([a.executionCount, b.executionCount]).toEqual([1, 2]);
    expect(spawned).toHaveLength(1);
    const outs = events.filter((e) => e.type === 'output').map((e) => (e.type === 'output' ? `${e.cellId}:${(e.output as { text: string }).text}` : ''));
    expect(outs).toEqual(['c1:ran first\n', 'c2:ran second\n']);
  });

  it('says how to get Python when none is on PATH', async () => {
    const events: KernelEvent[] = [];
    const kernel = new NotebookKernel('/n.ipynb', { which: () => null, env: {}, platform: 'win32' }, (e) => events.push(e));
    expect(await kernel.run('c1', 'x')).toEqual({ status: 'error', executionCount: null, error: NO_PYTHON });
  });

  it('reports a Python that never says it is ready', async () => {
    const kernel = new NotebookKernel(
      '/n.ipynb',
      {
        which: () => '/usr/bin/python3',
        env: {},
        platform: 'linux',
        readyTimeoutMs: 30,
        spawn: () => {
          const ee = new EventEmitter();
          return Object.assign(ee, { stdout: new PassThrough(), stderr: new PassThrough(), stdin: new PassThrough(), kill: () => true }) as unknown as KernelChild;
        },
      },
      () => undefined,
    );
    const r = await kernel.run('c1', 'x');
    expect(r.status).toBe('error');
    expect(r.error).toMatch(/did not start within/);
  });

  it('restart starts a new Python and ends the running cell', async () => {
    const { kernel, spawned } = kernelWith((req, out) => {
      if (req.code === 'hang') return; // never finishes
      echoScript(req, out);
    });
    await kernel.run('c1', 'a = 1');
    const hanging = kernel.run('c2', 'hang');
    await new Promise((r) => setTimeout(r, 20));
    await kernel.restart();
    expect((await hanging).status).toBe('stopped');
    expect(spawned).toHaveLength(2);
    expect(spawned[0]!.killed).toEqual(['SIGTERM']);
    // The old process's exit, arriving later, must not end the new kernel's cell.
    const next = await kernel.run('c3', 'b = 2');
    expect(next).toEqual({ status: 'ok', executionCount: 1 });
  });

  it('interrupt sends Ctrl+C outside Windows and stops Python on Windows', async () => {
    const posix = kernelWith(echoScript, 'linux');
    await posix.kernel.run('c1', 'x');
    expect(posix.kernel.interrupt()).toEqual({ restarted: false });
    expect(posix.spawned[0]!.killed).toEqual(['SIGINT']);

    const win = kernelWith((req, out) => (req.code === 'hang' ? undefined : echoScript(req, out)), 'win32');
    const hanging = win.kernel.run('c1', 'hang');
    await new Promise((r) => setTimeout(r, 30));
    expect(win.kernel.interrupt()).toEqual({ restarted: true });
    const r = await hanging;
    expect(r.status).toBe('stopped');
    expect(r.error).toMatch(/On Windows stopping a cell stops Python/);
    expect((await win.kernel.run('c2', 'y')).status).toBe('ok');
    expect(win.spawned).toHaveLength(2);
  });
});
