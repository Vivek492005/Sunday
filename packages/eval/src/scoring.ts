// @sunday/eval — shared task judging.
//
// One place decides whether a task run counts as a pass, so the scripted
// runner (runner.ts) and the live baseline (live-baseline.ts) cannot drift.
//
// Two kinds of task:
//   - 'agent' (default): the agent has to change the workspace. A run only
//     passes if the checker passes AND the agent made at least
//     `minToolCalls` valid tool calls; otherwise it is marked invalid. This
//     stops a checker that is satisfied by the untouched fixture from
//     reporting agent success.
//   - 'component': exercises Sunday machinery directly (planner, scheduler,
//     browser policy). Reported separately and never counted in the agent
//     pass rate.

import type { EvalTask, ExecutedCall, TaskKind } from './types.js';

export function taskKind(task: Pick<EvalTask, 'kind'>): TaskKind {
  return task.kind ?? 'agent';
}

export interface Judgement {
  pass: boolean;
  notes: string;
  kind: TaskKind;
}

export function judgeTask(task: EvalTask, root: string, transcript: ExecutedCall[]): Judgement {
  const kind = taskKind(task);
  const { pass, notes } = task.check(root, transcript);
  if (kind === 'agent' && pass) {
    const min = task.minToolCalls ?? 1;
    const valid = transcript.filter((c) => c.valid).length;
    if (valid < min) {
      return {
        pass: false,
        kind,
        notes: `invalid: checker passed with ${valid} valid tool call(s); agent tasks need at least ${min}`,
      };
    }
  }
  return { pass, notes, kind };
}

export interface PassCounts {
  passed: number;
  total: number;
}

/** Split results into agent pass counts and component-check counts. */
export function splitCounts(results: { pass: boolean; kind?: TaskKind }[]): {
  agent: PassCounts;
  component: PassCounts;
} {
  const agent = results.filter((r) => (r.kind ?? 'agent') === 'agent');
  const component = results.filter((r) => r.kind === 'component');
  return {
    agent: { passed: agent.filter((r) => r.pass).length, total: agent.length },
    component: { passed: component.filter((r) => r.pass).length, total: component.length },
  };
}
