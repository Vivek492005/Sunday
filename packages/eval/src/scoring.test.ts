// Honest-task guards (pack v3): an agent task must not pass unless the agent
// did real work, and component checks never count toward the agent pass rate.

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { judgeTask, splitCounts, taskKind } from './scoring.js';
import { aggregateModelRuns } from './scoreboard.js';
import { TASKS } from './tasks.js';
import type { EvalTask, ExecutedCall } from './types.js';

const okCall: ExecutedCall = {
  tool: 'read_file',
  args: {},
  valid: true,
  result: { ok: true } as unknown as ExecutedCall['result'],
  durationMs: 1,
};

function fakeTask(over: Partial<EvalTask>): EvalTask {
  return {
    id: 't',
    title: 't',
    prompt: '',
    category: 'edit',
    seed: 1,
    setup() {},
    script: [],
    check: () => ({ pass: true, notes: 'checker ok' }),
    ...over,
  };
}

describe('judgeTask', () => {
  it('marks an agent task invalid when it passes with no tool calls', () => {
    const j = judgeTask(fakeTask({}), '.', []);
    expect(j.pass).toBe(false);
    expect(j.notes).toMatch(/^invalid:/);
  });

  it('honours minToolCalls', () => {
    const t = fakeTask({ minToolCalls: 2 });
    expect(judgeTask(t, '.', [okCall]).pass).toBe(false);
    expect(judgeTask(t, '.', [okCall, okCall]).pass).toBe(true);
  });

  it('does not count invalid tool calls toward the minimum', () => {
    const j = judgeTask(fakeTask({}), '.', [{ ...okCall, valid: false }]);
    expect(j.pass).toBe(false);
  });

  it('leaves component checks to their checker', () => {
    expect(judgeTask(fakeTask({ kind: 'component' }), '.', []).pass).toBe(true);
  });

  it('never turns a failing checker into a pass', () => {
    const t = fakeTask({ check: () => ({ pass: false, notes: 'nope' }) });
    expect(judgeTask(t, '.', [okCall]).pass).toBe(false);
  });
});

describe('task pack: no agent task passes on the untouched fixture', () => {
  // The "null agent": set up each fixture, do nothing, run the checker.
  // A checker that passes here measures the fixture, not the agent.
  for (const task of TASKS.filter((t) => taskKind(t) === 'agent')) {
    it(task.id, async () => {
      const root = mkdtempSync(join(tmpdir(), `sunday-null-${task.id}-`));
      try {
        await task.setup(root);
        let pass = false;
        try {
          pass = task.check(root, []).pass;
        } catch {
          pass = false; // a checker that throws on the untouched fixture is a fail
        }
        expect(pass, `${task.id} passes with no agent work; make it a component check or fix its checker`).toBe(false);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    });
  }

  it('component checks are the ones that need no agent work', () => {
    const ids = TASKS.filter((t) => taskKind(t) === 'component').map((t) => t.id).sort();
    expect(ids).toEqual(['browser-policy', 'orchestrate-plan', 'parallel-overlap-rejected', 'parallel-quota-fairness']);
  });
});

describe('splitCounts and the scoreboard', () => {
  it('splits agent and component results', () => {
    const c = splitCounts([
      { pass: true },
      { pass: false, kind: 'agent' },
      { pass: true, kind: 'component' },
    ]);
    expect(c).toEqual({ agent: { passed: 1, total: 2 }, component: { passed: 1, total: 1 } });
  });

  it('keeps component checks out of the model pass rate', () => {
    const s = aggregateModelRuns([
      {
        model: 'm',
        adapter: 'a',
        packVersion: 3,
        startedAt: '2026-12-13T00:00:00Z',
        tasks: [
          { taskId: 'a1', pass: false, toolReliability: 1, durationMs: 1 },
          { taskId: 'a2', pass: true, toolReliability: 1, durationMs: 1 },
          { taskId: 'c1', kind: 'component', pass: true, toolReliability: 1, durationMs: 1 },
        ],
      },
    ]);
    expect(s.total).toBe(2);
    expect(s.passRate).toBe(0.5);
  });
});
