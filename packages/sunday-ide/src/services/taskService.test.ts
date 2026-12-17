import { describe, expect, it } from 'vitest';
import type { Problem } from './problemMatchers';
import { defaultBuildTask } from './taskPick';
import { MAX_OUTPUT, MAX_RUNS, addRun, groupProblemsByFile, latestProblems, reduceTaskEvent, startedRun, statusText, type TaskRunState } from './taskService';

const prob = (file: string, line: number, severity: Problem['severity'] = 'error', message = 'x'): Problem =>
  ({ file, line, column: 1, severity, message }) as Problem;

describe('reduceTaskEvent', () => {
  it('appends output, keeping only the newest MAX_OUTPUT characters', () => {
    let runs = [startedRun(1, 'npm:build', 'npm: build')];
    runs = reduceTaskEvent(runs, { type: 'output', runId: 1, text: 'a'.repeat(MAX_OUTPUT) });
    runs = reduceTaskEvent(runs, { type: 'output', runId: 1, text: 'END' });
    expect(runs[0].output.length).toBe(MAX_OUTPUT);
    expect(runs[0].output.endsWith('END')).toBe(true);
  });

  it('marks exit 0 succeeded, non-zero failed, an error failed, and a requested stop stopped', () => {
    const exit = (r: ReturnType<typeof startedRun>, exitCode: number | null, error?: string) =>
      reduceTaskEvent([r], { type: 'exit', runId: 1, exitCode, problems: [], error })[0].status;
    const r = startedRun(1, 't', 't');
    expect(exit(r, 0)).toBe('succeeded');
    expect(exit(r, 2)).toBe('failed');
    expect(exit(r, 0, 'spawn failed')).toBe('failed');
    expect(exit({ ...r, stopRequested: true }, null)).toBe('stopped');
  });

  it('collects streamed problems, then the exit list replaces them', () => {
    let runs = [startedRun(1, 't', 't')];
    runs = reduceTaskEvent(runs, { type: 'problems', runId: 1, problems: [prob('a.ts', 1)] });
    runs = reduceTaskEvent(runs, { type: 'problems', runId: 1, problems: [prob('a.ts', 2)] });
    expect(runs[0].problems).toHaveLength(2);
    runs = reduceTaskEvent(runs, { type: 'exit', runId: 1, exitCode: 1, problems: [prob('b.ts', 3)] });
    expect(runs[0].problems.map((p) => p.file)).toEqual(['b.ts']);
  });

  it('ignores events for unknown runs without copying the list', () => {
    const runs = [startedRun(1, 't', 't')];
    expect(reduceTaskEvent(runs, { type: 'output', runId: 99, text: 'x' })).toBe(runs);
  });
});

describe('latestProblems', () => {
  it('uses only the newest run of each task', () => {
    const newer = { ...startedRun(2, 'build', 'b'), problems: [prob('new.ts', 1)] };
    const older = { ...startedRun(1, 'build', 'b'), problems: [prob('old.ts', 1)] };
    const lint = { ...startedRun(3, 'lint', 'l'), problems: [prob('l.ts', 1, 'warning')] };
    expect(latestProblems([lint, newer, older]).map((p) => p.file)).toEqual(['l.ts', 'new.ts']);
  });
});

describe('groupProblemsByFile', () => {
  it('puts files with errors first and sorts each file by position', () => {
    const groups = groupProblemsByFile([prob('w.ts', 1, 'warning'), prob('e.ts', 9), prob('e.ts', 2, 'warning')]);
    expect(groups.map((g) => g.file)).toEqual(['e.ts', 'w.ts']);
    expect(groups[0].problems.map((p) => p.line)).toEqual([2, 9]);
  });
});

describe('defaultBuildTask', () => {
  it('prefers the isDefault build task over the first build group', () => {
    const t = [
      { id: 'a', isDefaultBuild: false, group: 'build' },
      { id: 'b', isDefaultBuild: true, group: 'build' },
    ];
    expect(defaultBuildTask(t)?.id).toBe('b');
    expect(defaultBuildTask([t[0]])?.id).toBe('a');
    expect(defaultBuildTask([{ id: 'c', isDefaultBuild: false, group: 'test' }])).toBeUndefined();
  });
});

describe('dependency runs and watchers', () => {
  it('a started event adds the run once, with its parent and kind', () => {
    const ev = { type: 'started', runId: 7, taskId: 'tasks.json:watch', label: 'watch', background: true, parentRunId: 6 } as const;
    const runs = reduceTaskEvent([], ev);
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ runId: 7, status: 'running', isBackground: true, parentRunId: 6 });
    expect(reduceTaskEvent(runs, ev)).toBe(runs);
  });

  it('a watcher round replaces the problems and sets busy or idle', () => {
    let runs = [{ ...startedRun(1, 'w', 'w'), problems: [prob('a', 1), prob('b', 2)] }];
    runs = reduceTaskEvent(runs, { type: 'background', runId: 1, state: 'idle', problems: [prob('a', 1)] });
    expect(runs[0].problems).toHaveLength(1);
    expect(runs[0].background).toBe('idle');
    expect(statusText(runs[0])).toBe('Watching');
    runs = reduceTaskEvent(runs, { type: 'background', runId: 1, state: 'busy', problems: [prob('a', 1)] });
    expect(statusText(runs[0])).toBe('Running…');
  });

  it('drops colour and screen-clearing codes from the output', () => {
    const runs = reduceTaskEvent([startedRun(1, 't', 't')], { type: 'output', runId: 1, text: '\u001b[2J\u001b[H10:00 - Found 0 errors.\n' });
    expect(runs[0].output).toBe('10:00 - Found 0 errors.\n');
  });

  it('when the list is full, finished runs go and running ones stay', () => {
    let runs: TaskRunState[] = [];
    for (let i = 1; i <= MAX_RUNS; i++) runs = addRun(runs, { ...startedRun(i, `t${i}`, `t${i}`), status: i === 1 ? 'running' : 'succeeded' });
    runs = addRun(runs, startedRun(99, 'new', 'new'));
    expect(runs).toHaveLength(MAX_RUNS);
    expect(runs[0].runId).toBe(99);
    expect(runs.some((r) => r.runId === 1)).toBe(true); // the oldest, but still running
    expect(runs.some((r) => r.runId === 2)).toBe(false); // oldest finished one
  });
});
