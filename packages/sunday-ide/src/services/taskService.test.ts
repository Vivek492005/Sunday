import { describe, expect, it } from 'vitest';
import type { Problem } from './problemMatchers';
import { defaultBuildTask } from './taskPick';
import { MAX_OUTPUT, groupProblemsByFile, latestProblems, reduceTaskEvent, startedRun } from './taskService';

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
