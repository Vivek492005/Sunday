import { describe, expect, it } from 'vitest';
import { emptyNotebook, type Notebook } from './notebookFormat';
import {
  addOutput,
  beginRun,
  clearOutputs,
  deleteCell,
  endRun,
  htmlOutputDocument,
  insertCell,
  moveCell,
  newCell,
  outputView,
  setKind,
  setSource,
} from './notebookEdit';

function nb3(): Notebook {
  const nb = emptyNotebook();
  nb.cells = [
    { id: 'a', kind: 'code', source: 'x = 1', outputs: [{ output_type: 'stream', name: 'stdout', text: 'old\n' }], executionCount: 4, raw: {} },
    { id: 'b', kind: 'markdown', source: '# Title', outputs: [], executionCount: null, raw: {} },
    { id: 'c', kind: 'code', source: 'x', outputs: [], executionCount: null, raw: {} },
  ];
  return nb;
}
const ids = (nb: Notebook) => nb.cells.map((c) => c.id).join('');

describe('notebook edits', () => {
  it('inserts at an index (clamped), deletes and moves cells', () => {
    const nb = nb3();
    const cell = newCell('markdown', 'hi');
    expect(ids(insertCell(nb, 1, cell))).toBe(`a${cell.id}bc`);
    expect(ids(insertCell(nb, 99, cell))).toBe(`abc${cell.id}`);
    expect(ids(insertCell(nb, -3, cell))).toBe(`${cell.id}abc`);
    expect(ids(deleteCell(nb, 'b'))).toBe('ac');
    expect(deleteCell(nb, 'zz')).toBe(nb);
    expect(ids(moveCell(nb, 'c', -1))).toBe('acb');
    expect(ids(moveCell(nb, 'a', 1))).toBe('bac');
    expect(moveCell(nb, 'a', -1)).toBe(nb);
    expect(moveCell(nb, 'c', 1)).toBe(nb);
    expect(ids(nb)).toBe('abc'); // never changed in place
  });

  it('changes a source, and returns the same notebook when nothing changed', () => {
    const nb = nb3();
    expect(setSource(nb, 'c', 'x + 1').cells[2]!.source).toBe('x + 1');
    expect(setSource(nb, 'c', 'x')).toBe(nb);
    expect(setSource(nb, 'nope', 'y')).toBe(nb);
  });

  it('a cell turned into Markdown loses its outputs', () => {
    const md = setKind(nb3(), 'a', 'markdown').cells[0]!;
    expect(md).toMatchObject({ kind: 'markdown', outputs: [], executionCount: null, source: 'x = 1' });
  });

  it('clears one cell or all, and a run starts clean', () => {
    const nb = nb3();
    expect(clearOutputs(nb, 'a').cells[0]).toMatchObject({ outputs: [], executionCount: null });
    expect(clearOutputs(nb).cells[0]!.outputs).toEqual([]);
    expect(clearOutputs(clearOutputs(nb))).toEqual(clearOutputs(nb));
    const cleared = clearOutputs(nb);
    expect(clearOutputs(cleared)).toBe(cleared);
    expect(beginRun(nb, 'a').cells[0]).toMatchObject({ outputs: [], executionCount: null });
  });

  it('collects outputs, joining text of one stream, and sets the count', () => {
    let nb = beginRun(nb3(), 'c');
    nb = addOutput(nb, 'c', { output_type: 'stream', name: 'stdout', text: 'a' });
    nb = addOutput(nb, 'c', { output_type: 'stream', name: 'stdout', text: 'b\n' });
    nb = addOutput(nb, 'c', { output_type: 'stream', name: 'stderr', text: 'warn\n' });
    nb = addOutput(nb, 'b', { output_type: 'stream', name: 'stdout', text: 'not for markdown' });
    nb = endRun(nb, 'c', 7);
    expect(nb.cells[2]!.outputs).toEqual([
      { output_type: 'stream', name: 'stdout', text: 'ab\n' },
      { output_type: 'stream', name: 'stderr', text: 'warn\n' },
    ]);
    expect(nb.cells[2]!.executionCount).toBe(7);
    expect(nb.cells[1]!.outputs).toEqual([]);
  });
});

describe('outputView', () => {
  it('shows streams, with colour codes removed', () => {
    expect(outputView({ output_type: 'stream', name: 'stderr', text: ['\u001b[31mred\u001b[0m', ' x\n'] })).toEqual({
      kind: 'text',
      text: 'red x\n',
      stream: 'stderr',
    });
  });

  it('picks the richest form: HTML over text, a picture over its caption', () => {
    expect(outputView({ output_type: 'execute_result', execution_count: 1, data: { 'text/plain': 'df', 'text/html': ['<table>', '</table>'] } })).toEqual({
      kind: 'html',
      html: '<table></table>',
    });
    expect(outputView({ output_type: 'display_data', data: { 'text/plain': '<Figure>', 'image/png': 'iVBO\nRw==\n' } })).toEqual({
      kind: 'image',
      src: 'data:image/png;base64,iVBORw==',
    });
    const svg = outputView({ output_type: 'display_data', data: { 'image/svg+xml': '<svg a="1"/>' } });
    expect(svg).toEqual({ kind: 'image', src: `data:image/svg+xml;charset=utf-8,${encodeURIComponent('<svg a="1"/>')}` });
    expect(outputView({ output_type: 'display_data', data: { 'text/markdown': '**b**', 'text/plain': 'b' } })).toEqual({ kind: 'markdown', source: '**b**' });
    expect(outputView({ output_type: 'display_data', data: { 'application/json': { a: 1 } } })).toEqual({ kind: 'text', text: '{\n  "a": 1\n}' });
    expect(outputView({ output_type: 'execute_result', execution_count: 2, data: { 'text/plain': "'s'" } })).toEqual({ kind: 'text', text: "'s'" });
    expect(outputView({ output_type: 'display_data', data: { 'application/vnd.widget+json': {} } })).toEqual({
      kind: 'text',
      text: '(application/vnd.widget+json output, which Sunday does not show)',
    });
  });

  it('shows an error as its traceback, or its name when there is none', () => {
    expect(
      outputView({ output_type: 'error', ename: 'NameError', evalue: "name 'q' is not defined", traceback: ['\u001b[0;31mTraceback\u001b[0m', "NameError: name 'q' is not defined"] }),
    ).toEqual({ kind: 'error', text: "Traceback\nNameError: name 'q' is not defined" });
    expect(outputView({ output_type: 'error', ename: 'ValueError', evalue: 'bad', traceback: [] })).toEqual({ kind: 'error', text: 'ValueError: bad' });
  });

  it('wraps HTML output in a page that keeps links from navigating the frame', () => {
    const doc = htmlOutputDocument('<b>x</b>', { fg: '#eee', bg: '#111', border: '#333', font: 'sans-serif' });
    expect(doc).toContain('<base target="_blank">');
    expect(doc).toContain('<body><b>x</b></body>');
    expect(doc).toContain('color:#eee');
  });
});
