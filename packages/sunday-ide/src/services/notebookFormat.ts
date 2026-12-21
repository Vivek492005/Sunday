/**
 * Jupyter notebooks (.ipynb, nbformat 4): read them into cells Sunday can
 * show and edit, and write them back the way Jupyter does (one-space indent,
 * sorted keys, a final newline) so a saved notebook diffs cleanly. Anything
 * Sunday does not use (metadata, attachments, unknown fields) is kept as it
 * was.
 */

export type CellKind = 'code' | 'markdown' | 'raw';

/** One output of a code cell, as nbformat stores it. */
export type NotebookOutput =
  | { output_type: 'stream'; name: 'stdout' | 'stderr'; text: string | string[] }
  | { output_type: 'execute_result'; execution_count: number | null; data: Record<string, unknown>; metadata?: Record<string, unknown> }
  | { output_type: 'display_data'; data: Record<string, unknown>; metadata?: Record<string, unknown> }
  | { output_type: 'error'; ename: string; evalue: string; traceback: string[] };

export interface NotebookCell {
  /** The cell's id (nbformat 4.5); kept, or made for a new cell. */
  id: string;
  kind: CellKind;
  source: string;
  outputs: NotebookOutput[];
  executionCount: number | null;
  /** The cell as it was read, so fields Sunday does not use survive a save. */
  raw: Record<string, unknown>;
}

export interface Notebook {
  cells: NotebookCell[];
  /** The kernel's language, from metadata (python when the file does not say). */
  language: string;
  /** Everything but the cells, kept as it was. */
  rest: Record<string, unknown>;
}

export class NotebookParseError extends Error {}

/** nbformat stores text as a string or as lines that keep their "\n". */
export function joinSource(src: unknown): string {
  if (Array.isArray(src)) return src.map((s) => (typeof s === 'string' ? s : '')).join('');
  return typeof src === 'string' ? src : '';
}

/** Text as Jupyter writes it: lines that keep their "\n", the last without. */
export function splitSource(text: string): string[] {
  return text ? text.split(/(?<=\n)/) : [];
}

let idCounter = 0;
/** A new cell id: 8 hex digits, unique within the session. */
export function newCellId(random: () => number = Math.random): string {
  idCounter = (idCounter + 1) % 0x10000;
  const r = Math.floor(random() * 0x10000);
  return ((r << 16) | idCounter).toString(16).padStart(8, '0').slice(-8);
}

/** An empty notebook, as File > New Notebook would make. */
export function emptyNotebook(language = 'python'): Notebook {
  return {
    cells: [{ id: newCellId(), kind: 'code', source: '', outputs: [], executionCount: null, raw: {} }],
    language,
    rest: {
      metadata: { kernelspec: { display_name: 'Python 3', language: 'python', name: 'python3' }, language_info: { name: language } },
      nbformat: 4,
      nbformat_minor: 5,
    },
  };
}

export function parseNotebook(text: string): Notebook {
  if (!text.trim()) return emptyNotebook();
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (e) {
    throw new NotebookParseError(`This notebook is not valid JSON: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (!json || typeof json !== 'object' || Array.isArray(json)) throw new NotebookParseError('This file is not a Jupyter notebook.');
  const { cells, ...rest } = json as Record<string, unknown>;
  const major = rest.nbformat;
  if (major !== 4) throw new NotebookParseError(`Sunday opens nbformat 4 notebooks; this one is nbformat ${String(major ?? 'unknown')}.`);
  if (!Array.isArray(cells)) throw new NotebookParseError('This notebook has no cells list.');
  const meta = (rest.metadata ?? {}) as Record<string, unknown>;
  const info = (meta.language_info ?? {}) as Record<string, unknown>;
  const spec = (meta.kernelspec ?? {}) as Record<string, unknown>;
  const language = String(info.name ?? spec.language ?? 'python').toLowerCase();
  const seen = new Set<string>();
  const out: NotebookCell[] = cells.map((c) => {
    const raw = (c && typeof c === 'object' ? c : {}) as Record<string, unknown>;
    const kind: CellKind = raw.cell_type === 'markdown' || raw.cell_type === 'raw' ? raw.cell_type : 'code';
    let id = typeof raw.id === 'string' && raw.id ? raw.id : newCellId();
    while (seen.has(id)) id = newCellId();
    seen.add(id);
    return {
      id,
      kind,
      source: joinSource(raw.source),
      outputs: kind === 'code' && Array.isArray(raw.outputs) ? (raw.outputs as NotebookOutput[]) : [],
      executionCount: kind === 'code' && typeof raw.execution_count === 'number' ? raw.execution_count : null,
      raw,
    };
  });
  return { cells: out, language, rest };
}

/** JSON as Jupyter writes it: keys sorted, one-space indent, final newline. */
export function stableStringify(value: unknown): string {
  const sort = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(sort);
    if (v && typeof v === 'object') {
      const o = v as Record<string, unknown>;
      return Object.fromEntries(Object.keys(o).sort().map((k) => [k, sort(o[k])]));
    }
    return v;
  };
  return JSON.stringify(sort(value), null, 1) + '\n';
}

export function serializeNotebook(nb: Notebook): string {
  const minor = typeof nb.rest.nbformat_minor === 'number' ? nb.rest.nbformat_minor : 4;
  const cells = nb.cells.map((c) => {
    const cell: Record<string, unknown> = { ...c.raw, cell_type: c.kind, source: splitSource(c.source) };
    if (!cell.metadata || typeof cell.metadata !== 'object') cell.metadata = {};
    // Cell ids came with nbformat 4.5; older notebooks stay without them.
    if (minor >= 5) cell.id = c.id;
    else delete cell.id;
    if (c.kind === 'code') {
      cell.outputs = c.outputs.map(jupyterLines);
      cell.execution_count = c.executionCount;
    } else {
      delete cell.outputs;
      delete cell.execution_count;
    }
    return cell;
  });
  return stableStringify({ ...nb.rest, cells });
}

/** Binary and JSON outputs stay whole; Jupyter writes the rest as lines. */
const WHOLE_MIMES = new Set(['image/png', 'image/jpeg', 'image/gif', 'application/pdf']);
function jupyterLines(o: NotebookOutput): NotebookOutput {
  if (o.output_type === 'stream') return { ...o, text: splitSource(joinSource(o.text)) };
  if (o.output_type !== 'execute_result' && o.output_type !== 'display_data') return o;
  const data: Record<string, unknown> = {};
  for (const [mime, v] of Object.entries(o.data ?? {})) {
    const text = typeof v === 'string' || Array.isArray(v);
    data[mime] = text && !WHOLE_MIMES.has(mime) && !/json$/.test(mime) ? splitSource(joinSource(v)) : v;
  }
  return { ...o, data };
}

/** Strip the colour codes IPython puts in tracebacks. */
export function stripAnsi(text: string): string {
  return text.replace(/\u001b\[[0-9;]*[A-Za-z]/g, '');
}

/** Consecutive stream outputs of the same name become one, as Jupyter shows them. */
export function appendOutput(outputs: NotebookOutput[], next: NotebookOutput): NotebookOutput[] {
  const last = outputs[outputs.length - 1];
  if (next.output_type === 'stream' && last?.output_type === 'stream' && last.name === next.name) {
    return [...outputs.slice(0, -1), { ...last, text: joinSource(last.text) + joinSource(next.text) }];
  }
  return [...outputs, next];
}
