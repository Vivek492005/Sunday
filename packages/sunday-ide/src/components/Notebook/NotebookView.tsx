/**
 * A Jupyter notebook (.ipynb) as cells: code cells with their own editor and
 * outputs, Markdown cells shown rendered (double-click to edit). The file's
 * text stays the tab's model, so save, the unsaved dot and "changed on disk"
 * work as for any file: every change is written back into it a moment later
 * (and at once before a save, see notebookFlush). Code runs in the notebook's
 * own Python process (electron/notebookKernel.ts).
 */
import React, { memo, useCallback, useEffect, useRef, useState } from 'react';
import { monaco } from '../../services/monacoSetup';
import { Markdown } from '../Agent/markdown';
import { ArrowDownIcon, ArrowUpIcon, PlayIcon, PlusIcon, RefreshIcon, StopIcon, TrashIcon } from '../icons';
import { parseNotebook, serializeNotebook, type CellKind, type Notebook, type NotebookCell, type NotebookOutput } from '../../services/notebookFormat';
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
} from '../../services/notebookEdit';
import { registerNotebookFlush } from '../../services/notebookFlush';
import { CELL_SCHEME, cellUriPath } from '../../services/notebookCellUri';
import { SETTINGS_APPLIED_EVENT, currentSettings, type SundaySettings } from '../../services/settingsService';
import './notebook.css';

type KernelStatus = { state: 'none' | 'starting' | 'idle' | 'busy' | 'stopped'; python?: string };
type RunMark = 'queued' | 'running';

/** Edits are written into the file's text this long after the last one. */
const WRITE_DELAY_MS = 200;
const LF = 1; // monaco.editor.EndOfLinePreference.LF

const samePath = (a: string, b: string) => a === b || a.toLowerCase() === b.toLowerCase();

interface Props {
  path: string;
  /** On screen (its tab is active and it is not open as text). */
  active: boolean;
  onOpenAsText: () => void;
}

export function NotebookView({ path, active, onOpenAsText }: Props) {
  const [model, setModel] = useState<monaco.editor.ITextModel | null>(null);
  const [nb, setNb] = useState<Notebook | null>(null);
  const [parseError, setParseError] = useState<string | null>(null);
  /** Bumped when the text changed outside the view: cell editors start over. */
  const [generation, setGeneration] = useState(0);
  const [selected, setSelected] = useState<string | null>(null);
  const [editingMd, setEditingMd] = useState<ReadonlySet<string>>(new Set());
  const [focusRequest, setFocusRequest] = useState<string | null>(null);
  const [runs, setRuns] = useState<Record<string, RunMark>>({});
  const [kernel, setKernel] = useState<KernelStatus>({ state: 'none' });
  const [notice, setNotice] = useState<string | null>(null);

  const nbRef = useRef<Notebook | null>(null);
  const modelRef = useRef<monaco.editor.ITextModel | null>(null);
  const lastWritten = useRef<string | null>(null);
  const writeTimer = useRef<number | null>(null);
  const editors = useRef(new Map<string, monaco.editor.IStandaloneCodeEditor>());
  const cellEls = useRef(new Map<string, HTMLDivElement>());
  const chain = useRef<Promise<unknown>>(Promise.resolve());
  const batches = useRef(new Set<{ cancelled: boolean }>());
  const api = window.sunday?.notebook;

  // The tab's model: the editor creates it after reading the file.
  useEffect(() => {
    const uri = monaco.Uri.file(path);
    const existing = monaco.editor.getModel(uri);
    if (existing) setModel(existing);
    const created = monaco.editor.onDidCreateModel((m) => {
      if (m.uri.toString() === uri.toString()) setModel(m);
    });
    return () => created.dispose();
  }, [path]);

  // Read the text into cells, and again whenever it changes outside the view
  // (Open as Text, the file changed on disk, an agent edit, undo there).
  useEffect(() => {
    modelRef.current = model;
    if (!model) return;
    const load = () => {
      const text = model.getValue(LF, false);
      lastWritten.current = text;
      try {
        const parsed = parseNotebook(text);
        nbRef.current = parsed;
        setNb(parsed);
        setParseError(null);
      } catch (e) {
        nbRef.current = null;
        setNb(null);
        setParseError(e instanceof Error ? e.message : String(e));
      }
      setGeneration((g) => g + 1);
    };
    load();
    const changed = model.onDidChangeContent(() => {
      if (model.getValue(LF, false) === lastWritten.current) return; // our own write
      if (writeTimer.current !== null) window.clearTimeout(writeTimer.current);
      writeTimer.current = null;
      load();
    });
    const gone = model.onWillDispose(() => {
      modelRef.current = null;
      setModel(null);
    });
    return () => {
      changed.dispose();
      gone.dispose();
    };
  }, [model]);

  const writeNow = useCallback(() => {
    if (writeTimer.current !== null) window.clearTimeout(writeTimer.current);
    writeTimer.current = null;
    const m = modelRef.current;
    const current = nbRef.current;
    if (!m || m.isDisposed() || !current) return;
    const text = serializeNotebook(current);
    if (text === m.getValue(LF, false)) return;
    lastWritten.current = text;
    m.pushEditOperations([], [{ range: m.getFullModelRange(), text }], () => null);
  }, []);

  const update = useCallback(
    (f: (n: Notebook) => Notebook) => {
      const current = nbRef.current;
      if (!current) return;
      const next = f(current);
      if (next === current) return;
      nbRef.current = next;
      setNb(next);
      if (writeTimer.current !== null) window.clearTimeout(writeTimer.current);
      writeTimer.current = window.setTimeout(writeNow, WRITE_DELAY_MS);
    },
    [writeNow],
  );

  useEffect(() => registerNotebookFlush(path, writeNow), [path, writeNow]);

  // Closing the tab: keep the last edits in the text, and end the kernel.
  useEffect(
    () => () => {
      writeNow();
      for (const b of batches.current) b.cancelled = true;
      void window.sunday?.notebook?.shutdown(path);
    },
    [path, writeNow],
  );

  // Outputs and kernel state for this notebook.
  useEffect(() => {
    if (!api) return;
    return api.onEvent((ev) => {
      if (!samePath(ev.path, path)) return;
      if (ev.type === 'output') update((n) => addOutput(n, ev.cellId, ev.output as NotebookOutput));
      else setKernel((k) => ({ state: ev.state, python: ev.python ?? k.python }));
    });
  }, [api, path, update]);

  const language = nb?.language ?? 'python';
  const canRun = !!api && language === 'python';

  const clearMark = (id: string) =>
    setRuns((r) => {
      if (!(id in r)) return r;
      const next = { ...r };
      delete next[id];
      return next;
    });

  const runOne = async (id: string): Promise<'ok' | 'error' | 'stopped'> => {
    const cell = nbRef.current?.cells.find((c) => c.id === id);
    if (!cell || cell.kind !== 'code' || !api) {
      clearMark(id);
      return 'ok';
    }
    writeNow();
    update((n) => beginRun(n, id));
    setRuns((r) => ({ ...r, [id]: 'running' }));
    try {
      const res = await api.run(path, id, cell.source);
      update((n) => endRun(n, id, res.executionCount));
      if (res.error) setNotice(res.error);
      return res.status;
    } catch (e) {
      setNotice(e instanceof Error ? e.message : String(e));
      return 'error';
    } finally {
      clearMark(id);
    }
  };

  /** Runs cells one after another; after an error the rest of the batch does not run, as in Jupyter. */
  const runCells = (ids: string[]) => {
    if (!canRun || ids.length === 0) return;
    setNotice(null);
    const batch = { cancelled: false };
    batches.current.add(batch);
    setRuns((r) => ({ ...r, ...Object.fromEntries(ids.map((id) => [id, 'queued' as const])) }));
    for (const id of ids) {
      chain.current = chain.current.then(async () => {
        if (batch.cancelled) {
          clearMark(id);
          return;
        }
        if ((await runOne(id)) !== 'ok') batch.cancelled = true;
      });
    }
    chain.current = chain.current.then(() => batches.current.delete(batch));
  };

  const runAll = () => runCells((nbRef.current?.cells ?? []).filter((c) => c.kind === 'code').map((c) => c.id));

  const stop = async () => {
    for (const b of batches.current) b.cancelled = true;
    // On Windows Python is stopped instead; the cell's run then says so (the notice).
    await api?.interrupt(path);
  };

  const restart = async () => {
    for (const b of batches.current) b.cancelled = true;
    if (!api) return;
    setNotice(null);
    setKernel((k) => ({ ...k, state: 'starting' }));
    const res = await api.restart(path);
    if (!res.ok) setNotice(res.error);
  };

  const addCell = (kind: CellKind, index: number) => {
    const cell = newCell(kind);
    update((n) => insertCell(n, index, cell));
    if (kind === 'markdown') setEditingMd((s) => new Set(s).add(cell.id));
    setSelected(cell.id);
    setFocusRequest(cell.id);
  };

  const focusCell = (id: string) => {
    setSelected(id);
    const ed = editors.current.get(id);
    if (ed) ed.focus();
    else cellEls.current.get(id)?.focus();
  };

  /** Shift+Enter: run (or show the Markdown), then go to the next cell; at the end, add one. */
  const runAndAdvance = (id: string, insert: boolean) => {
    const cells = nbRef.current?.cells ?? [];
    const i = cells.findIndex((c) => c.id === id);
    const cell = cells[i];
    if (!cell) return;
    if (cell.kind === 'code') runCells([id]);
    else stopEditing(id);
    const next = cells[i + 1];
    if (insert || !next) addCell('code', i + 1);
    else focusCell(next.id);
  };

  const stopEditing = (id: string) =>
    setEditingMd((s) => {
      if (!s.has(id)) return s;
      const next = new Set(s);
      next.delete(id);
      return next;
    });

  const onCellKey = (cell: NotebookCell, e: monaco.IKeyboardEvent) => {
    const enter = e.keyCode === monaco.KeyCode.Enter;
    const mod = e.ctrlKey || e.metaKey;
    let handled = true;
    if (enter && e.shiftKey && !mod && !e.altKey) runAndAdvance(cell.id, false);
    else if (enter && e.altKey && !mod && !e.shiftKey) runAndAdvance(cell.id, true);
    else if (enter && mod && !e.shiftKey && !e.altKey) {
      if (cell.kind === 'code') runCells([cell.id]);
      else stopEditing(cell.id);
    } else if (e.keyCode === monaco.KeyCode.Escape && cell.kind === 'markdown') {
      const ed = editors.current.get(cell.id);
      // Escape closes the suggestion list first.
      if (ed && document.activeElement?.closest('.suggest-widget')) handled = false;
      else {
        stopEditing(cell.id);
        cellEls.current.get(cell.id)?.focus();
      }
    } else handled = false;
    if (handled) {
      e.preventDefault();
      e.stopPropagation();
    }
  };

  const onRenderedKey = (cell: NotebookCell, e: React.KeyboardEvent) => {
    if (e.target !== e.currentTarget) return;
    if (e.key === 'Enter' && !e.shiftKey && !e.ctrlKey && !e.altKey && cell.kind === 'markdown') {
      e.preventDefault();
      setEditingMd((s) => new Set(s).add(cell.id));
      setFocusRequest(cell.id);
    } else if (e.key === 'Enter' && e.shiftKey) {
      e.preventDefault();
      runAndAdvance(cell.id, false);
    }
  };

  const onEditor = useCallback((id: string, ed: monaco.editor.IStandaloneCodeEditor | null) => {
    if (ed) editors.current.set(id, ed);
    else editors.current.delete(id);
  }, []);

  // Focus a new cell (or one put into editing) once its editor exists.
  useEffect(() => {
    if (!focusRequest) return;
    const ed = editors.current.get(focusRequest);
    if (ed) {
      ed.focus();
      setFocusRequest(null);
    }
  });

  if (parseError) {
    return (
      <div className="nb-view" style={{ display: active ? 'flex' : 'none' }} data-notebook={path}>
        <div className="nb-problem" role="alert">
          <p>{parseError}</p>
          <button type="button" className="nb-btn" onClick={onOpenAsText}>
            Open as Text
          </button>
        </div>
      </div>
    );
  }

  const busy = Object.keys(runs).length > 0;
  const kernelLabel =
    language !== 'python'
      ? `${language} (not run by Sunday)`
      : !api
        ? 'Python (not available)'
        : `${kernel.python ? `Python ${kernel.python}` : 'Python'} · ${
            busy || kernel.state === 'busy' ? 'Busy' : kernel.state === 'starting' ? 'Starting' : kernel.state === 'idle' ? 'Idle' : 'Not started'
          }`;

  return (
    <div className="nb-view" style={{ display: active ? 'flex' : 'none' }} data-notebook={path}>
      <div className="nb-toolbar" role="toolbar" aria-label="Notebook">
        <button type="button" className="nb-btn" onClick={() => addCell('code', nb?.cells.length ?? 0)} title="Add a code cell at the end">
          <PlusIcon size={14} /> Code
        </button>
        <button type="button" className="nb-btn" onClick={() => addCell('markdown', nb?.cells.length ?? 0)} title="Add a Markdown cell at the end">
          <PlusIcon size={14} /> Markdown
        </button>
        <span className="nb-sep" />
        {busy ? (
          <button type="button" className="nb-btn" onClick={() => void stop()} title="Stop the running cell">
            <StopIcon size={14} /> Stop
          </button>
        ) : (
          <button type="button" className="nb-btn" onClick={runAll} disabled={!canRun} title="Run every code cell, top to bottom">
            <PlayIcon size={14} /> Run All
          </button>
        )}
        <button type="button" className="nb-btn" onClick={() => void restart()} disabled={!canRun} title="Restart Python: every variable is cleared">
          <RefreshIcon size={14} /> Restart
        </button>
        <button type="button" className="nb-btn" onClick={() => update((n) => clearOutputs(n))} title="Clear every cell's outputs">
          Clear Outputs
        </button>
        <span className="nb-spacer" />
        <span className={`nb-kernel nb-kernel-${busy ? 'busy' : kernel.state}`} title={kernel.python ? `Runs cells with Python ${kernel.python} from PATH` : 'Runs cells with the Python on PATH'}>
          <span className="nb-kernel-dot" aria-hidden="true" />
          {kernelLabel}
        </span>
        <button type="button" className="nb-btn nb-btn-quiet" onClick={onOpenAsText} title="Show this notebook's JSON">
          Open as Text
        </button>
      </div>
      {notice && (
        <div className="nb-notice" role="status">
          <span>{notice}</span>
          <button type="button" className="nb-btn nb-btn-quiet" onClick={() => setNotice(null)} aria-label="Dismiss">
            ×
          </button>
        </div>
      )}
      <div className="nb-cells">
        {nb?.cells.map((cell, i) => (
          <React.Fragment key={cell.id}>
            <Cell
              cell={cell}
              index={i}
              count={nb.cells.length}
              generation={generation}
              notebookPath={path}
              language={language}
              selected={selected === cell.id}
              editing={cell.kind !== 'markdown' || editingMd.has(cell.id)}
              run={runs[cell.id]}
              canRun={canRun}
              onSelect={setSelected}
              onEditor={onEditor}
              onCellEl={(el) => (el ? cellEls.current.set(cell.id, el) : cellEls.current.delete(cell.id))}
              onChange={(text) => update((n) => setSource(n, cell.id, text))}
              onKey={onCellKey}
              onRenderedKey={onRenderedKey}
              onRun={() => runCells([cell.id])}
              onEdit={() => {
                setEditingMd((s) => new Set(s).add(cell.id));
                setFocusRequest(cell.id);
              }}
              onMove={(d) => update((n) => moveCell(n, cell.id, d))}
              onDelete={() => update((n) => deleteCell(n, cell.id))}
              onKind={(k) => update((n) => setKind(n, cell.id, k))}
              onClear={() => update((n) => clearOutputs(n, cell.id))}
            />
            <div className="nb-insert">
              <button type="button" className="nb-btn nb-btn-quiet" onClick={() => addCell('code', i + 1)}>
                <PlusIcon size={12} /> Code
              </button>
              <button type="button" className="nb-btn nb-btn-quiet" onClick={() => addCell('markdown', i + 1)}>
                <PlusIcon size={12} /> Markdown
              </button>
            </div>
          </React.Fragment>
        ))}
        {nb && nb.cells.length === 0 && (
          <div className="nb-empty">
            This notebook has no cells.{' '}
            <button type="button" className="nb-btn" onClick={() => addCell('code', 0)}>
              <PlusIcon size={14} /> Code
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

interface CellProps {
  cell: NotebookCell;
  index: number;
  count: number;
  generation: number;
  notebookPath: string;
  language: string;
  selected: boolean;
  editing: boolean;
  run: RunMark | undefined;
  canRun: boolean;
  onSelect: (id: string) => void;
  onEditor: (id: string, ed: monaco.editor.IStandaloneCodeEditor | null) => void;
  onCellEl: (el: HTMLDivElement | null) => void;
  onChange: (text: string) => void;
  onKey: (cell: NotebookCell, e: monaco.IKeyboardEvent) => void;
  onRenderedKey: (cell: NotebookCell, e: React.KeyboardEvent) => void;
  onRun: () => void;
  onEdit: () => void;
  onMove: (delta: -1 | 1) => void;
  onDelete: () => void;
  onKind: (kind: CellKind) => void;
  onClear: () => void;
}

function Cell(props: CellProps) {
  const { cell, index, count, selected, editing, run, canRun } = props;
  const code = cell.kind === 'code';
  const prompt = run === 'running' ? '[*]' : run === 'queued' ? '[ ]' : cell.executionCount !== null ? `[${cell.executionCount}]` : '';
  return (
    <div
      className={`nb-cell nb-${cell.kind}${selected ? ' selected' : ''}${run ? ` nb-${run}` : ''}`}
      data-cell-id={cell.id}
      data-cell-kind={cell.kind}
      ref={props.onCellEl}
      tabIndex={-1}
      onMouseDown={() => props.onSelect(cell.id)}
      onKeyDown={(e) => props.onRenderedKey(cell, e)}
    >
      <div className="nb-gutter">
        {code ? (
          <>
            <button
              type="button"
              className="nb-run"
              onClick={props.onRun}
              disabled={!canRun || !!run}
              title="Run this cell (Ctrl+Enter)"
              aria-label="Run cell"
            >
              <PlayIcon size={13} />
            </button>
            <span className="nb-count" title={run === 'queued' ? 'Waiting to run' : run === 'running' ? 'Running' : undefined}>
              {prompt}
            </span>
          </>
        ) : null}
      </div>
      <div className="nb-body">
        <div className="nb-cell-tools">
          <button type="button" className="nb-kind" onClick={() => props.onKind(code ? 'markdown' : 'code')} title={code ? 'Change to a Markdown cell' : 'Change to a code cell'}>
            {code ? 'M↓' : '{ }'}
          </button>
          {code && cell.outputs.length > 0 && (
            <button type="button" onClick={props.onClear} title="Clear this cell's outputs">
              Clear
            </button>
          )}
          <button type="button" onClick={() => props.onMove(-1)} disabled={index === 0} title="Move up" aria-label="Move cell up">
            <ArrowUpIcon size={13} />
          </button>
          <button type="button" onClick={() => props.onMove(1)} disabled={index === count - 1} title="Move down" aria-label="Move cell down">
            <ArrowDownIcon size={13} />
          </button>
          <button type="button" onClick={props.onDelete} title="Delete cell" aria-label="Delete cell">
            <TrashIcon size={13} />
          </button>
        </div>
        {editing ? (
          <CellEditor
            key={`${cell.id}:${props.generation}`}
            cellId={cell.id}
            notebookPath={props.notebookPath}
            generation={props.generation}
            initial={cell.source}
            language={cell.kind === 'code' ? props.language : cell.kind === 'markdown' ? 'markdown' : 'plaintext'}
            wrap={cell.kind !== 'code'}
            onEditor={props.onEditor}
            onFocus={() => props.onSelect(cell.id)}
            onChange={props.onChange}
            onKey={(e) => props.onKey(cell, e)}
          />
        ) : (
          <div className="nb-markdown" onDoubleClick={props.onEdit} title="Double-click to edit">
            {cell.source.trim() ? <Markdown source={cell.source} /> : <p className="nb-placeholder">Empty Markdown cell. Double-click to edit.</p>}
          </div>
        )}
        {code && cell.outputs.length > 0 && <Outputs outputs={cell.outputs} />}
      </div>
    </div>
  );
}

interface EditorProps {
  cellId: string;
  notebookPath: string;
  generation: number;
  initial: string;
  language: string;
  wrap: boolean;
  onEditor: (id: string, ed: monaco.editor.IStandaloneCodeEditor | null) => void;
  onFocus: () => void;
  onChange: (text: string) => void;
  onKey: (e: monaco.IKeyboardEvent) => void;
}

/** One cell's editor: as tall as its text, in a model of its own (no language server sees it). */
function CellEditor(props: EditorProps) {
  const host = useRef<HTMLDivElement>(null);
  const latest = useRef(props);
  latest.current = props;

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const p = latest.current;
    const known = monaco.languages.getLanguages().some((l) => l.id === p.language);
    const uri = monaco.Uri.from({ scheme: CELL_SCHEME, path: cellUriPath(p.notebookPath, p.cellId, p.generation) });
    const model = monaco.editor.createModel(p.initial, known ? p.language : 'plaintext', uri);
    const s = currentSettings();
    const ed = monaco.editor.create(el, {
      model,
      fontSize: s.editorFontSize,
      fontFamily: s.editorFontFamily,
      minimap: { enabled: false },
      lineNumbers: 'off',
      glyphMargin: false,
      folding: false,
      lineDecorationsWidth: 10,
      lineNumbersMinChars: 0,
      scrollBeyondLastLine: false,
      renderLineHighlight: 'none',
      overviewRulerLanes: 0,
      hideCursorInOverviewRuler: true,
      scrollbar: { vertical: 'hidden', horizontalScrollbarSize: 8, alwaysConsumeMouseWheel: false },
      wordWrap: p.wrap ? 'on' : 'off',
      padding: { top: 8, bottom: 8 },
      fixedOverflowWidgets: true,
      automaticLayout: false,
      // Python cells indent by 4, as Jupyter does.
      tabSize: p.language === 'python' ? 4 : s.editorTabSize,
    });
    const fit = () => {
      const height = Math.max(ed.getContentHeight(), 34);
      el.style.height = `${height}px`;
      ed.layout({ width: el.clientWidth, height });
    };
    const sized = ed.onDidContentSizeChange(fit);
    const ro = new ResizeObserver(fit);
    ro.observe(el.parentElement ?? el);
    fit();
    const changed = model.onDidChangeContent(() => latest.current.onChange(model.getValue()));
    const keys = ed.onKeyDown((e) => latest.current.onKey(e));
    const focused = ed.onDidFocusEditorText(() => latest.current.onFocus());
    const onSettings = (e: Event) => {
      const next = (e as CustomEvent<SundaySettings>).detail;
      if (next) ed.updateOptions({ fontSize: next.editorFontSize, fontFamily: next.editorFontFamily });
    };
    window.addEventListener(SETTINGS_APPLIED_EVENT, onSettings);
    p.onEditor(p.cellId, ed);
    return () => {
      latest.current.onEditor(p.cellId, null);
      window.removeEventListener(SETTINGS_APPLIED_EVENT, onSettings);
      ro.disconnect();
      sized.dispose();
      changed.dispose();
      keys.dispose();
      focused.dispose();
      ed.dispose();
      model.dispose();
    };
  }, []);

  return <div className="nb-editor" ref={host} />;
}

const Outputs = memo(function Outputs({ outputs }: { outputs: NotebookOutput[] }) {
  return (
    <div className="nb-outputs" data-outputs={outputs.length}>
      {outputs.map((o, i) => {
        const v = outputView(o);
        switch (v.kind) {
          case 'text':
            return v.text ? (
              <pre key={i} className={`nb-out-text${v.stream === 'stderr' ? ' nb-stderr' : ''}`}>
                {v.text}
              </pre>
            ) : null;
          case 'error':
            return (
              <pre key={i} className="nb-out-error">
                {v.text}
              </pre>
            );
          case 'image':
            return <img key={i} className="nb-out-image" src={v.src} alt="Cell output" />;
          case 'markdown':
            return (
              <div key={i} className="nb-out-markdown">
                <Markdown source={v.source} />
              </div>
            );
          case 'html':
            return <HtmlOutput key={i} html={v.html} />;
        }
      })}
    </div>
  );
});

/** HTML output (a pandas table, say) in a frame that runs no scripts, as tall as its content. */
function HtmlOutput({ html }: { html: string }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const css = getComputedStyle(document.documentElement);
  const color = (name: string, fallback: string) => css.getPropertyValue(name).trim() || fallback;
  const doc = htmlOutputDocument(html, {
    fg: color('--sunday-fg', '#ddd'),
    bg: color('--sunday-bg', '#1e1e1e'),
    border: color('--sunday-border', '#444'),
    font: color('--sunday-font', 'sans-serif'),
  });
  const fit = () => {
    const f = frame.current;
    const body = f?.contentDocument?.documentElement;
    if (f && body) f.style.height = `${Math.min(body.scrollHeight + 2, 600)}px`;
  };
  return <iframe ref={frame} className="nb-out-html" title="Cell output" sandbox="allow-same-origin" srcDoc={doc} onLoad={fit} />;
}
