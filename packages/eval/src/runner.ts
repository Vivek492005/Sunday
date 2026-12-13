// @sunday/eval — benchmark runner.
//
// Runs every task in an isolated temp workspace, scores pass/fail plus
// tool-call reliability, and writes a JSON report and a Markdown results
// doc (the "write results doc" step from the plan).

import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TASKS } from './tasks.js';
import { countLoopTriggers } from './loopCounting.js';
import { judgeTask, splitCounts, taskKind } from './scoring.js';
import type { BenchmarkReport, EvalTask, ModelAdapter, ScoreMetadata, TaskResult } from './types.js';

export interface RunOptions {
  /** Subset of task ids; default = all. */
  tasks?: string[];
  /** Run exactly these tasks instead of the public pack (e.g. public + held-out). */
  taskList?: EvalTask[];
  /** Where to write report.json + RESULTS.md. Default: ./eval-results/<timestamp> */
  outDir?: string;
  /** Checked before each task; a returned reason stops the run (E10 request cap). */
  beforeTask?: () => string | undefined;
  /** Called after each task with its result. */
  afterTask?: (result: TaskResult) => void;
}

export async function runBenchmark(adapter: ModelAdapter, opts: RunOptions = {}): Promise<BenchmarkReport> {
  const pool = opts.taskList ?? TASKS;
  const tasks = opts.tasks ? pool.filter((t) => opts.tasks!.includes(t.id)) : pool;
  if (tasks.length === 0) throw new Error('no eval tasks selected');

  const startedAt = new Date().toISOString();
  const started = Date.now();
  const results: TaskResult[] = [];

  let stoppedEarly: string | undefined;
  for (const task of tasks) {
    stoppedEarly = opts.beforeTask?.();
    if (stoppedEarly) break;
    const taskStart = Date.now();
    const root = mkdtempSync(join(tmpdir(), `sunday-eval-${task.id}-`));
    try {
      await task.setup(root);
      const transcript = await adapter.runTask(task, root);
      const { pass, notes, kind } = judgeTask(task, root, transcript);
      const validCalls = transcript.filter((c) => c.valid).length;
      // F12: harvest scoring metadata (cost/requests from the adapter) and
      // replay the transcript through the real F2 LoopGuard for the
      // loop-trigger rate. Missing data stays unknown — never fabricated.
      let score: ScoreMetadata | undefined;
      try {
        const fromAdapter = await adapter.scoreMetadata?.(task, transcript);
        const loop = await countLoopTriggers(transcript);
        score = {
          ...fromAdapter,
          ...(loop.available ? { loopTriggers: loop.triggers } : {}),
        };
      } catch {
        score = undefined;
      }
      results.push({
        taskId: task.id,
        title: task.title,
        kind,
        pass,
        notes,
        toolCalls: transcript.length,
        validCalls,
        toolReliability: transcript.length === 0 ? 1 : validCalls / transcript.length,
        durationMs: Date.now() - taskStart,
        ...(score ? { score } : {}),
      });
    } catch (e) {
      results.push({
        taskId: task.id,
        title: task.title,
        kind: taskKind(task),
        pass: false,
        notes: `harness error: ${(e as Error).message}`,
        toolCalls: 0,
        validCalls: 0,
        toolReliability: 0,
        durationMs: Date.now() - taskStart,
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
    opts.afterTask?.(results[results.length - 1]!);
  }

  const counts = splitCounts(results);
  const report: BenchmarkReport = {
    adapter: adapter.name,
    startedAt,
    durationMs: Date.now() - started,
    tasks: results,
    passed: counts.agent.passed,
    total: counts.agent.total,
    componentChecks: counts.component,
    meanToolReliability:
      results.length === 0 ? 0 : results.reduce((s, r) => s + r.toolReliability, 0) / results.length,
    ...(stoppedEarly ? { stoppedEarly } : {}),
  };

  const outDir = opts.outDir ?? join(process.cwd(), 'eval-results', startedAt.replace(/[:.]/g, '-'));
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, 'report.json'), JSON.stringify(report, null, 2));
  writeFileSync(join(outDir, 'RESULTS.md'), renderMarkdown(report));
  return report;
}

function renderMarkdown(r: BenchmarkReport): string {
  const lines = [
    `# Sunday eval results — ${r.adapter}`,
    '',
    `Started: ${r.startedAt} · duration ${(r.durationMs / 1000).toFixed(1)}s`,
    `**${r.passed}/${r.total} agent tasks passed** · ${r.componentChecks.passed}/${r.componentChecks.total} component checks · mean tool reliability ${(r.meanToolReliability * 100).toFixed(1)}%`,
    '',
    '| Task | Kind | Pass | Tool calls | Reliability | Time | Notes |',
    '|---|---|---|---|---|---|---|',
  ];
  for (const t of r.tasks) {
    lines.push(
      `| ${t.taskId} | ${t.kind ?? 'agent'} | ${t.pass ? '✅' : '❌'} | ${t.validCalls}/${t.toolCalls} | ${(t.toolReliability * 100).toFixed(0)}% | ${t.durationMs}ms | ${t.notes} |`,
    );
  }
  lines.push('');
  return lines.join('\n');
}
