import { describe, expect, it } from 'vitest';
import {
  appendOutput,
  emptyNotebook,
  joinSource,
  NotebookParseError,
  parseNotebook,
  serializeNotebook,
  splitSource,
  stableStringify,
  stripAnsi,
  type NotebookOutput,
} from './notebookFormat';

/** A notebook as Jupyter saves it (keys sorted, one-space indent). */
const SAVED = stableStringify({
  cells: [
    { cell_type: 'markdown', id: 'aaaa0001', metadata: {}, source: ['# Title\n', 'Some *text*'] },
    {
      cell_type: 'code',
      execution_count: 2,
      id: 'aaaa0002',
      metadata: { tags: ['keep-me'] },
      outputs: [
        { name: 'stdout', output_type: 'stream', text: ['hi\n'] },
        { data: { 'text/plain': ['42'] }, execution_count: 2, metadata: {}, output_type: 'execute_result' },
      ],
      source: ['x = 42\n', 'print("hi")\n', 'x'],
    },
    { cell_type: 'raw', id: 'aaaa0003', metadata: {}, source: ['raw text'] },
  ],
  metadata: {
    kernelspec: { display_name: 'Python 3', language: 'python', name: 'python3' },
    language_info: { name: 'python', version: '3.12.1' },
    custom: { team: 'kept' },
  },
  nbformat: 4,
  nbformat_minor: 5,
});

describe('notebook format', () => {
  it('reads cells, their sources, outputs and counts', () => {
    const nb = parseNotebook(SAVED);
    expect(nb.language).toBe('python');
    expect(nb.cells.map((c) => c.kind)).toEqual(['markdown', 'code', 'raw']);
    expect(nb.cells[0]!.source).toBe('# Title\nSome *text*');
    expect(nb.cells[1]!.source).toBe('x = 42\nprint("hi")\nx');
    expect(nb.cells[1]!.executionCount).toBe(2);
    expect(nb.cells[1]!.outputs).toHaveLength(2);
    expect(nb.cells[0]!.outputs).toEqual([]);
    expect(nb.cells.map((c) => c.id)).toEqual(['aaaa0001', 'aaaa0002', 'aaaa0003']);
  });

  it('writes a notebook back exactly as Jupyter saved it', () => {
    expect(serializeNotebook(parseNotebook(SAVED))).toBe(SAVED);
  });

  it('keeps what Sunday does not use: notebook and cell metadata', () => {
    const nb = parseNotebook(SAVED);
    nb.cells[1]!.source = 'x = 43';
    const back = JSON.parse(serializeNotebook(nb));
    expect(back.metadata.custom).toEqual({ team: 'kept' });
    expect(back.metadata.language_info.version).toBe('3.12.1');
    expect(back.cells[1].metadata).toEqual({ tags: ['keep-me'] });
    expect(back.cells[1].source).toEqual(['x = 43']);
  });

  it('writes outputs and counts only for code cells', () => {
    const nb = parseNotebook(SAVED);
    const back = JSON.parse(serializeNotebook(nb));
    expect('outputs' in back.cells[0]).toBe(false);
    expect('execution_count' in back.cells[0]).toBe(false);
    expect(back.cells[1].execution_count).toBe(2);
  });

  it('keeps nbformat 4.4 notebooks without cell ids, and gives 4.5 cells unique ids', () => {
    const old = JSON.stringify({ cells: [{ cell_type: 'code', source: 'a', metadata: {}, outputs: [], execution_count: null }], metadata: {}, nbformat: 4, nbformat_minor: 4 });
    expect('id' in JSON.parse(serializeNotebook(parseNotebook(old))).cells[0]).toBe(false);
    const dup = JSON.stringify({
      cells: [
        { cell_type: 'code', id: 'same', source: '', metadata: {}, outputs: [], execution_count: null },
        { cell_type: 'code', id: 'same', source: '', metadata: {}, outputs: [], execution_count: null },
      ],
      metadata: {},
      nbformat: 4,
      nbformat_minor: 5,
    });
    const ids = parseNotebook(dup).cells.map((c) => c.id);
    expect(ids[0]).toBe('same');
    expect(ids[1]).not.toBe('same');
  });

  it('an empty file is a new notebook with one code cell', () => {
    const nb = parseNotebook('');
    expect(nb.cells).toHaveLength(1);
    expect(nb.cells[0]!.kind).toBe('code');
    const back = JSON.parse(serializeNotebook(nb));
    expect(back.nbformat).toBe(4);
    expect(back.metadata.kernelspec.language).toBe('python');
    expect(emptyNotebook().language).toBe('python');
  });

  it('says what is wrong with a file it cannot open', () => {
    expect(() => parseNotebook('{ not json')).toThrow(NotebookParseError);
    expect(() => parseNotebook('[1, 2]')).toThrow('not a Jupyter notebook');
    expect(() => parseNotebook(JSON.stringify({ nbformat: 3, worksheets: [] }))).toThrow('nbformat 3');
    expect(() => parseNotebook(JSON.stringify({ nbformat: 4, metadata: {} }))).toThrow('no cells');
  });

  it('splits and joins source the way nbformat stores it', () => {
    for (const t of ['a\nb', 'a\n', '', '\n\n', 'x']) expect(joinSource(splitSource(t))).toBe(t);
    expect(splitSource('a\nb')).toEqual(['a\n', 'b']);
    expect(splitSource('')).toEqual([]);
    expect(joinSource(['a', 3, 'b'])).toBe('ab');
    expect(joinSource(undefined)).toBe('');
  });

  it('merges consecutive output of one stream, as Jupyter shows it', () => {
    let outs: NotebookOutput[] = [];
    outs = appendOutput(outs, { output_type: 'stream', name: 'stdout', text: 'he' });
    outs = appendOutput(outs, { output_type: 'stream', name: 'stdout', text: 'llo\n' });
    outs = appendOutput(outs, { output_type: 'stream', name: 'stderr', text: 'warn\n' });
    outs = appendOutput(outs, { output_type: 'stream', name: 'stdout', text: 'again\n' });
    expect(outs).toEqual([
      { output_type: 'stream', name: 'stdout', text: 'hello\n' },
      { output_type: 'stream', name: 'stderr', text: 'warn\n' },
      { output_type: 'stream', name: 'stdout', text: 'again\n' },
    ]);
  });

  it('strips the colour codes IPython puts in tracebacks', () => {
    expect(stripAnsi('\u001b[0;31mZeroDivisionError\u001b[0m: x')).toBe('ZeroDivisionError: x');
  });
});

describe('outputs as Jupyter writes them', () => {
  it('writes stream and text outputs as lines, pictures and JSON whole', () => {
    const nb = emptyNotebook();
    nb.cells[0]!.outputs = [
      { output_type: 'stream', name: 'stdout', text: 'a\nb\n' },
      { output_type: 'display_data', data: { 'text/plain': 'x\ny', 'image/png': 'iVBO\n', 'application/json': { k: 1 } } },
    ];
    const cell = (JSON.parse(serializeNotebook(nb)) as { cells: Array<{ outputs: unknown[] }> }).cells[0]!;
    expect(cell.outputs).toEqual([
      { output_type: 'stream', name: 'stdout', text: ['a\n', 'b\n'] },
      { output_type: 'display_data', data: { 'text/plain': ['x\n', 'y'], 'image/png': 'iVBO\n', 'application/json': { k: 1 } } },
    ]);
  });
});
