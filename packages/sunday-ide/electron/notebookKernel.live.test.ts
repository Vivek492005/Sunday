/**
 * The notebook kernel against the real Python on PATH: variables across
 * cells, results, errors, rich output, non-ASCII text, a child process's
 * output, figures, restart and stop. Skipped when there is no Python.
 */
import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { findOnPath } from './debugManager.js';
import { NotebookKernel, pythonCommand, type KernelEvent, type KernelOutput } from './notebookKernel.js';

const python = pythonCommand((n) => findOnPath(n), process.platform);
if (!python) console.log('notebook kernel live test skipped: no Python on PATH');

const dir = mkdtempSync(path.join(tmpdir(), 'sunday-nb-kernel-'));
const events: KernelEvent[] = [];
const kernel = new NotebookKernel(path.join(dir, 'live.ipynb'), { which: (n) => findOnPath(n), env: process.env, platform: process.platform }, (e) => events.push(e));
afterAll(() => kernel.dispose());

/** Runs a cell and returns its result with the outputs it produced. */
async function cell(id: string, code: string) {
  const from = events.length;
  const result = await kernel.run(id, code);
  const outputs = events
    .slice(from)
    .filter((e): e is Extract<KernelEvent, { type: 'output' }> => e.type === 'output' && e.cellId === id)
    .map((e) => e.output);
  return { result, outputs };
}
const text = (outs: KernelOutput[]): string => outs.map((o) => (o.output_type === 'stream' ? o.text : '')).join('');
const plain = (outs: KernelOutput[]): string[] =>
  outs.filter((o) => o.output_type === 'execute_result' || o.output_type === 'display_data').map((o) => String((o as { data: Record<string, unknown> }).data['text/plain']));

describe.skipIf(!python)('notebook kernel with the real Python', () => {
  it('keeps names between cells and shows the last expression', async () => {
    const a = await cell('a', 'x = 40\nprint("hello")\nx + 2');
    expect(a.result).toEqual({ status: 'ok', executionCount: 1 });
    expect(text(a.outputs)).toBe('hello\n');
    expect(plain(a.outputs)).toEqual(['42']);
    const b = await cell('b', 'x * 2');
    expect(plain(b.outputs)).toEqual(['80']);
    expect(b.result.executionCount).toBe(2);
  }, 60_000);

  it('runs in the notebook folder', async () => {
    const r = await cell('cwd', 'import os\nos.getcwd()');
    // Compare real paths: on macOS the temp folder is /var/..., a link to /private/var/...,
    // and Python reports the resolved one.
    const got = JSON.parse(plain(r.outputs)[0]!.replace(/^'|'$/g, '"').replace(/\\\\/g, '\\\\')) as string;
    expect(realpathSync(got)).toBe(realpathSync(dir));
  }, 30_000);

  it('shows an error with the cell\'s own lines only', async () => {
    const r = await cell('err', 'def f():\n    return 1 / 0\nf()');
    expect(r.result.status).toBe('error');
    const err = r.outputs.find((o) => o.output_type === 'error') as Extract<KernelOutput, { output_type: 'error' }>;
    expect(err.ename).toBe('ZeroDivisionError');
    expect(err.traceback.join('\n')).toContain('line 2, in f');
    // The kernel runs from python -c, so its own frames would show as File "<string>".
    const frames = err.traceback.filter((l) => /^\s*File "/.test(l));
    expect(frames.length).toBeGreaterThan(0);
    expect(frames.every((l) => l.includes('File "<cell '))).toBe(true);
  }, 30_000);

  it('passes on what an object offers to show (HTML, PNG) and display()', async () => {
    const r = await cell(
      'rich',
      [
        'class Table:',
        '    def __repr__(self): return "Table()"',
        '    def _repr_html_(self): return "<table><tr><td>1</td></tr></table>"',
        '    def _repr_png_(self): return b"\\x89PNG"',
        'display("shown first")',
        'Table()',
      ].join('\n'),
    );
    const [shown, result] = r.outputs as Array<{ output_type: string; data: Record<string, string> }>;
    expect(shown!.output_type).toBe('display_data');
    expect(shown!.data['text/plain']).toBe("'shown first'");
    expect(result!.output_type).toBe('execute_result');
    expect(result!.data['text/html']).toContain('<table>');
    expect(result!.data['image/png']).toBe('iVBORw==');
  }, 30_000);

  it('keeps non-ASCII text intact both ways', async () => {
    const r = await cell('utf', 's = "नमस्ते ✓"\nprint(s)\nlen(s)');
    expect(text(r.outputs)).toBe('नमस्ते ✓\n');
    expect(plain(r.outputs)).toEqual(['8']);
  }, 30_000);

  it('shows what a program the cell starts prints, even without a final newline', async () => {
    const r = await cell('child', 'import subprocess, sys\nsubprocess.run([sys.executable, "-c", "import sys; sys.stdout.write(\'from-child\')"])\nNone');
    expect(r.result.status).toBe('ok');
    expect(text(r.outputs)).toContain('from-child');
  }, 30_000);

  it('shows matplotlib figures under the cell and closes them (stand-in pyplot)', async () => {
    // matplotlib is not installed here: a stand-in module with pyplot's
    // get_fignums / figure / close, whose figure writes PNG bytes.
    const r = await cell(
      'fig',
      [
        'import sys, types',
        'plt = types.ModuleType("matplotlib.pyplot")',
        'class Fig:',
        '    def savefig(self, buf, format=None, bbox_inches=None): buf.write(b"PNGDATA")',
        'plt._figs = {1: Fig()}',
        'plt.get_fignums = lambda: list(plt._figs)',
        'plt.figure = lambda n: plt._figs[n]',
        'plt.close = lambda which: plt._figs.clear()',
        'sys.modules["matplotlib.pyplot"] = plt',
      ].join('\n'),
    );
    const fig = r.outputs.find((o) => o.output_type === 'display_data') as { data: Record<string, string> };
    expect(fig.data['image/png']).toBe(Buffer.from('PNGDATA').toString('base64'));
    const again = await cell('fig2', 'len(plt.get_fignums())');
    expect(plain(again.outputs)).toEqual(['0']);
    await cell('fig3', 'del sys.modules["matplotlib.pyplot"]');
  }, 30_000);

  it('tells a cell that input() is not available', async () => {
    const r = await cell('in', 'input("name? ")');
    const err = r.outputs.find((o) => o.output_type === 'error') as { evalue: string };
    expect(err.evalue).toMatch(/input\(\) is not available/);
  }, 30_000);

  it('stop ends a running cell; restart clears every name', async () => {
    await cell('keep', 'kept = 1');
    const running = kernel.run('sleep', 'import time\ntime.sleep(30)');
    await new Promise((r) => setTimeout(r, 1500));
    const { restarted } = kernel.interrupt();
    const stopped = await running;
    if (process.platform === 'win32') {
      expect(restarted).toBe(true);
      expect(stopped.status).toBe('stopped');
    } else {
      expect(restarted).toBe(false);
      expect(stopped.status).toBe('error'); // KeyboardInterrupt, and the kernel lives on
      expect(plain((await cell('still', 'kept')).outputs)).toEqual(['1']);
    }
    await kernel.restart();
    const gone = await cell('gone', 'kept');
    expect((gone.outputs.find((o) => o.output_type === 'error') as { ename: string }).ename).toBe('NameError');
    expect(gone.result.executionCount).toBe(1);
  }, 90_000);
});
