/**
 * What the notebook view does to a notebook (add, delete, move and retype
 * cells, run a cell, collect its outputs), as plain functions over the
 * Notebook value, and how each output is shown.
 */
import {
  appendOutput,
  joinSource,
  newCellId,
  stripAnsi,
  type CellKind,
  type Notebook,
  type NotebookCell,
  type NotebookOutput,
} from './notebookFormat';

export function newCell(kind: CellKind, source = ''): NotebookCell {
  return { id: newCellId(), kind, source, outputs: [], executionCount: null, raw: {} };
}

/** The notebook with one cell changed; the same object when nothing changed. */
function mapCell(nb: Notebook, id: string, f: (c: NotebookCell) => NotebookCell): Notebook {
  let changed = false;
  const cells = nb.cells.map((c) => {
    if (c.id !== id) return c;
    const next = f(c);
    if (next !== c) changed = true;
    return next;
  });
  return changed ? { ...nb, cells } : nb;
}

export function insertCell(nb: Notebook, index: number, cell: NotebookCell): Notebook {
  const i = Math.max(0, Math.min(index, nb.cells.length));
  return { ...nb, cells: [...nb.cells.slice(0, i), cell, ...nb.cells.slice(i)] };
}

export function deleteCell(nb: Notebook, id: string): Notebook {
  const cells = nb.cells.filter((c) => c.id !== id);
  return cells.length === nb.cells.length ? nb : { ...nb, cells };
}

export function moveCell(nb: Notebook, id: string, delta: -1 | 1): Notebook {
  const i = nb.cells.findIndex((c) => c.id === id);
  const j = i + delta;
  if (i < 0 || j < 0 || j >= nb.cells.length) return nb;
  const cells = nb.cells.slice();
  [cells[i], cells[j]] = [cells[j]!, cells[i]!];
  return { ...nb, cells };
}

export function setSource(nb: Notebook, id: string, source: string): Notebook {
  return mapCell(nb, id, (c) => (c.source === source ? c : { ...c, source }));
}

/** Code to Markdown and back; a cell that is no longer code loses its outputs. */
export function setKind(nb: Notebook, id: string, kind: CellKind): Notebook {
  return mapCell(nb, id, (c) => (c.kind === kind ? c : { ...c, kind, outputs: [], executionCount: null }));
}

/** One cell's outputs, or every cell's when no id is given. */
export function clearOutputs(nb: Notebook, id?: string): Notebook {
  const clear = (c: NotebookCell): NotebookCell =>
    c.outputs.length === 0 && c.executionCount === null ? c : { ...c, outputs: [], executionCount: null };
  if (id !== undefined) return mapCell(nb, id, clear);
  const cells = nb.cells.map(clear);
  return cells.every((c, i) => c === nb.cells[i]) ? nb : { ...nb, cells };
}

/** A cell about to run: its old outputs go, as in Jupyter. */
export function beginRun(nb: Notebook, id: string): Notebook {
  return mapCell(nb, id, (c) => ({ ...c, outputs: [], executionCount: null }));
}

/** An output the kernel sent; text that follows text of the same stream joins it. */
export function addOutput(nb: Notebook, id: string, output: NotebookOutput): Notebook {
  return mapCell(nb, id, (c) => (c.kind === 'code' ? { ...c, outputs: appendOutput(c.outputs, output) } : c));
}

export function endRun(nb: Notebook, id: string, executionCount: number | null): Notebook {
  return mapCell(nb, id, (c) => (c.executionCount === executionCount ? c : { ...c, executionCount }));
}

/** How one output is shown under its cell. */
export type OutputView =
  | { kind: 'text'; text: string; stream?: 'stdout' | 'stderr' }
  | { kind: 'image'; src: string }
  | { kind: 'html'; html: string }
  | { kind: 'markdown'; source: string }
  | { kind: 'error'; text: string };

/** The richest form first, as Jupyter picks it. */
const MIME_ORDER = ['text/html', 'text/markdown', 'image/svg+xml', 'image/png', 'image/jpeg', 'application/json', 'text/plain'];

export function outputView(o: NotebookOutput): OutputView {
  if (o.output_type === 'stream') {
    return { kind: 'text', text: stripAnsi(joinSource(o.text)), stream: o.name === 'stderr' ? 'stderr' : 'stdout' };
  }
  if (o.output_type === 'error') {
    // The traceback ends with the error line itself; without one, name the error.
    const tb = stripAnsi((o.traceback ?? []).join('\n')).trim();
    return { kind: 'error', text: tb || (o.ename ? `${o.ename}: ${o.evalue}` : o.evalue) };
  }
  const data = (o.data ?? {}) as Record<string, unknown>;
  const mime = MIME_ORDER.find((m) => data[m] !== undefined && data[m] !== null);
  const value = mime ? data[mime] : undefined;
  const text = typeof value === 'string' || Array.isArray(value) ? joinSource(value) : '';
  switch (mime) {
    case 'text/html':
      return { kind: 'html', html: text };
    case 'text/markdown':
      return { kind: 'markdown', source: text };
    case 'image/svg+xml':
      return { kind: 'image', src: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(text)}` };
    case 'image/png':
    case 'image/jpeg':
      return { kind: 'image', src: `data:${mime};base64,${text.replace(/\s+/g, '')}` };
    case 'application/json':
      return { kind: 'text', text: JSON.stringify(value, null, 2) };
    case 'text/plain':
      return { kind: 'text', text: stripAnsi(text) };
    default: {
      const first = Object.keys(data)[0];
      return { kind: 'text', text: first ? `(${first} output, which Sunday does not show)` : '' };
    }
  }
}

/**
 * HTML output goes into a frame that runs no scripts; this page wraps it with
 * the editor's colours, and links open nothing (the frame may not open windows).
 */
export function htmlOutputDocument(html: string, colors: { fg: string; bg: string; border: string; font: string }): string {
  return `<!doctype html><html><head><meta charset="utf-8"><base target="_blank"><style>
html,body{margin:0;padding:0;background:${colors.bg};color:${colors.fg};font:13px ${colors.font};}
body{padding:2px 0;overflow-x:auto;}
table{border-collapse:collapse;font-size:12px;}
th,td{border:1px solid ${colors.border};padding:3px 8px;text-align:right;}
th{font-weight:600;}
</style></head><body>${html}</body></html>`;
}
