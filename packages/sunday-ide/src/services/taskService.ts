/**
 * Tasks in the renderer: the list for the open folder, runs and their
 * output, and the problems they found (also shown as editor squiggles).
 *
 * The run state is reduced from the main process's `sunday:task-event`
 * by pure functions (`reduceTaskEvent`, `latestProblems`) that are
 * unit-tested; the module only adds the subscriptions and Monaco markers.
 */
import type { SundayAPI } from '../../electron/preload';
import type { TaskDefinition, TaskEvent, TaskList } from '../../electron/taskRunner';
import { stripAnsi, type BackgroundState, type Problem } from './problemMatchers';

export type { Problem, TaskDefinition, TaskList };

declare global {
  interface Window {
    sunday?: SundayAPI;
  }
}

export interface TaskRunState {
  runId: number;
  taskId: string;
  label: string;
  status: 'running' | 'succeeded' | 'failed' | 'stopped';
  output: string;
  exitCode: number | null;
  problems: Problem[];
  error?: string;
  stopRequested?: boolean;
  /** A watcher or server (tasks.json isBackground). */
  isBackground?: boolean;
  /** Watchers: working on a round, or waiting for changes. */
  background?: BackgroundState;
  /** Set when another task started this one as a dependency. */
  parentRunId?: number;
}

const STATUS_TEXT: Record<TaskRunState['status'], string> = {
  running: 'Running…',
  succeeded: 'Succeeded',
  failed: 'Failed',
  stopped: 'Stopped',
};

/** A watcher between rounds is waiting for changes, not working. */
export function statusText(r: Pick<TaskRunState, 'status' | 'background'>): string {
  if (r.status === 'running' && r.background === 'idle') return 'Watching';
  return STATUS_TEXT[r.status];
}

/** Keep this much output per run; older text is dropped from the front. */
export const MAX_OUTPUT = 200_000;
export const MAX_RUNS = 8;

export function startedRun(
  runId: number,
  taskId: string,
  label: string,
  extra: Pick<TaskRunState, 'isBackground' | 'parentRunId'> = {},
): TaskRunState {
  return { runId, taskId, label, status: 'running', output: '', exitCode: null, problems: [], ...extra };
}

/** Newest first, at most MAX_RUNS: finished runs go first, running ones stay. */
export function addRun(runs: TaskRunState[], run: TaskRunState): TaskRunState[] {
  if (runs.some((r) => r.runId === run.runId)) return runs;
  const next = [run, ...runs];
  let extra = next.length - MAX_RUNS;
  if (extra <= 0) return next;
  const out: TaskRunState[] = [];
  for (let i = next.length - 1; i >= 0; i--) {
    if (extra > 0 && next[i].status !== 'running') {
      extra--;
      continue;
    }
    out.unshift(next[i]);
  }
  return out;
}

/** Runs after one event (most recent run first). Unknown runs are ignored. */
export function reduceTaskEvent(runs: TaskRunState[], ev: TaskEvent): TaskRunState[] {
  if (ev.type === 'started') {
    return addRun(runs, startedRun(ev.runId, ev.taskId, ev.label, { isBackground: ev.background, parentRunId: ev.parentRunId }));
  }
  const i = runs.findIndex((r) => r.runId === ev.runId);
  if (i < 0) return runs;
  const r = runs[i];
  let next: TaskRunState;
  switch (ev.type) {
    case 'output': {
      // Colours and screen clearing (tsc --watch) mean nothing in this plain log.
      const output = r.output + stripAnsi(ev.text);
      next = { ...r, output: output.length > MAX_OUTPUT ? output.slice(output.length - MAX_OUTPUT) : output };
      break;
    }
    case 'problems':
      next = { ...r, problems: [...r.problems, ...ev.problems] };
      break;
    case 'background':
      next = { ...r, problems: ev.problems, background: ev.state };
      break;
    case 'exit':
      next = {
        ...r,
        problems: ev.problems,
        exitCode: ev.exitCode,
        error: ev.error,
        status: r.stopRequested ? 'stopped' : ev.exitCode === 0 && !ev.error ? 'succeeded' : 'failed',
      };
      break;
    default:
      return runs;
  }
  const copy = runs.slice();
  copy[i] = next;
  return copy;
}

/** Problems of each task's latest run: re-running a task replaces its old ones. */
export function latestProblems(runs: TaskRunState[]): Problem[] {
  const seen = new Set<string>();
  const out: Problem[] = [];
  for (const r of runs) {
    if (seen.has(r.taskId)) continue;
    seen.add(r.taskId);
    out.push(...r.problems);
  }
  return out;
}

export interface FileProblems {
  file: string;
  problems: Problem[];
}

const SEVERITY_ORDER = { error: 0, warning: 1, info: 2 } as const;

/** Grouped by file (files with errors first), each sorted by position. */
export function groupProblemsByFile(problems: Problem[]): FileProblems[] {
  const map = new Map<string, Problem[]>();
  for (const p of problems) {
    const list = map.get(p.file) ?? [];
    list.push(p);
    map.set(p.file, list);
  }
  const groups = [...map.entries()].map(([file, list]) => ({
    file,
    problems: list.sort((a, b) => a.line - b.line || a.column - b.column),
  }));
  const worst = (g: FileProblems): number => Math.min(...g.problems.map((p) => SEVERITY_ORDER[p.severity]));
  return groups.sort((a, b) => worst(a) - worst(b) || a.file.localeCompare(b.file));
}

// ---------------------------------------------------------------- store

function bridge(): SundayAPI {
  const api = window.sunday;
  if (!api) throw new Error('Sunday bridge unavailable');
  return api;
}

let runs: TaskRunState[] = [];
const listeners = new Set<(runs: TaskRunState[]) => void>();
let hooked = false;
/** Events that arrived before run() learned their runId (fast tasks). */
const early = new Map<number, TaskEvent[]>();

function setRuns(next: TaskRunState[]): void {
  if (next === runs) return;
  runs = next;
  listeners.forEach((l) => {
    try {
      l(runs);
    } catch {
      // listener fault
    }
  });
}

function hook(): void {
  if (hooked) return;
  try {
    bridge().tasks.onEvent((ev) => {
      if (ev.type === 'started') {
        // Dependencies are runs too; replay anything that came before this.
        let next = reduceTaskEvent(runs, ev);
        for (const e of early.get(ev.runId) ?? []) next = reduceTaskEvent(next, e);
        early.delete(ev.runId);
        setRuns(next);
      } else if (runs.some((r) => r.runId === ev.runId)) setRuns(reduceTaskEvent(runs, ev));
      else {
        const list = early.get(ev.runId) ?? [];
        if (list.length < 5000) list.push(ev);
        early.set(ev.runId, list);
      }
    });
    hooked = true;
  } catch {
    // no bridge (tests / browser preview)
  }
}

export function getTaskRuns(): TaskRunState[] {
  return runs;
}

export function onTaskRunsChanged(cb: (runs: TaskRunState[]) => void): () => void {
  hook();
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

export const taskService = {
  list(root: string): Promise<TaskList> {
    return bridge().tasks.list(root);
  },
  async run(root: string, task: Pick<TaskDefinition, 'id' | 'label'>): Promise<{ ok: boolean; runId?: number; error?: string }> {
    hook();
    const r = await bridge().tasks.run(root, task.id);
    if (!r.ok || r.runId === undefined) return { ok: false, error: r.error ?? 'Could not start the task' };
    // Usually its 'started' event has already added it.
    let next = addRun(runs, startedRun(r.runId, task.id, r.label ?? task.label));
    // Replay what arrived before the reply (a quick task may have finished).
    for (const ev of early.get(r.runId) ?? []) next = reduceTaskEvent(next, ev);
    early.delete(r.runId);
    setRuns(next);
    return { ok: true, runId: r.runId };
  },
  stop(runId: number): Promise<void> {
    setRuns(runs.map((r) => (r.runId === runId ? { ...r, stopRequested: true } : r)));
    return bridge().tasks.stop(runId);
  },
  clear(): void {
    setRuns(runs.filter((r) => r.status === 'running'));
  },
};
