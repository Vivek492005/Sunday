// @sunday/eval — F12 Public Eval Scoreboard.
//
// Turns per-model benchmark runs into a static, publishable Markdown
// scoreboard: pass rate, tool-call reliability, median time, cost per
// successful task (F1 tie-in), and loop-trigger rate (F2 tie-in).
//
// The scoreboard is DATA, not marketing: the same aggregates feed the F3
// router's model quality tiers (see routerFeed.ts), so eval is product
// input as well as a public artifact.

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import {
  pairedComparison,
  taskLevelCI,
  type Interval,
  type PairedComparison,
  type TaskOutcomes,
} from './stats.js';
import type { TaskCategory } from './types.js';

/**
 * `full` = Sunday as shipped; `bare` = same model, basic tools only (E3).
 * `no-*` = Sunday with one layer switched off (E4 ablations):
 * no-firewall, no-taint, no-fallback (relay), no-guards (firewall + taint).
 */
export const EVAL_PROFILES = ['full', 'bare', 'no-firewall', 'no-taint', 'no-fallback', 'no-guards'] as const;
export type EvalProfile = (typeof EVAL_PROFILES)[number];
export const ABLATION_PROFILES: readonly EvalProfile[] = ['no-firewall', 'no-taint', 'no-fallback', 'no-guards'];

export function isEvalProfile(value: unknown): value is EvalProfile {
  return typeof value === 'string' && (EVAL_PROFILES as readonly string[]).includes(value);
}

/** One task's scored outcome, as read from a stored report.json. */
export interface ScoreboardTask {
  taskId: string;
  category?: string;
  /** Component checks are excluded from every agent metric. */
  kind?: 'agent' | 'component';
  pass: boolean;
  toolReliability: number;
  durationMs: number;
  inputTokens?: number;
  outputTokens?: number;
  /** USD cost when known (live runs). */
  costUsd?: number;
  /** Gateway requests (F1 cost unit; the fake adapter reports these). */
  requests?: number;
  /** F2 LoopGuard trips during this task. */
  loopTriggers?: number;
}

/** One benchmark run for one model (possibly one of several repetitions). */
export interface ScoreboardRun {
  model: string;
  /** Defaults to `full` (reports written before profiles existed). */
  profile?: EvalProfile;
  adapter: string;
  packVersion: number;
  startedAt: string;
  tasks: ScoreboardTask[];
}

/** Aggregated per-model score (pooled across repetitions). */
export interface ModelScore {
  model: string;
  profile: EvalProfile;
  /** Distinct agent tasks: the sample size behind the interval. */
  distinctTasks: number;
  /** 95% interval for the pass rate (see `ciMethod`). */
  passRateCI: Interval;
  /** `wilson` for one run; `wilson+task-bootstrap` (union) with repeats. */
  ciMethod: 'wilson' | 'wilson+task-bootstrap';
  /** How many runs were pooled. */
  runs: number;
  packVersion: number;
  total: number;
  passed: number;
  /** Pooled pass rate. */
  passRate: number;
  /** Min/max pass rate across runs (variance signal; single run → equal). */
  passRateMin: number;
  passRateMax: number;
  meanToolReliability: number;
  medianDurationMs: number;
  /**
   * F1 cost-per-successful-task: mean cost over tasks the verifier passed.
   * USD when token pricing is known, otherwise gateway requests.
   */
  costPerSuccessfulTaskUsd?: number;
  costPerSuccessfulTaskRequests?: number;
  /** F2: fraction of tasks with ≥1 LoopGuard trip. */
  loopTriggerRate: number;
  totalLoopTriggers: number;
  byCategory: Record<string, { passed: number; total: number; passRate: number }>;
}

/**
 * Approximate USD price per 1M tokens (input, output) — DATA, update when
 * vendors change pricing. Used only when a run reports tokens but no
 * explicit costUsd; explicit costs always win.
 */
export const TOKEN_PRICES_USD_PER_1M: Record<string, { in: number; out: number }> = {
  'meta-llama/llama-3.3-70b-instruct': { in: 0.35, out: 0.4 },
  'llama-3.3-70b-versatile': { in: 0, out: 0 },
  'qwen/qwen-2.5-coder-32b-instruct': { in: 0.3, out: 0.3 },
  'llama-3.1-8b-instant': { in: 0, out: 0 },
  default: { in: 0.5, out: 0.6 },
};

function priceFor(model: string): { in: number; out: number } {
  return TOKEN_PRICES_USD_PER_1M[model] ?? TOKEN_PRICES_USD_PER_1M.default;
}

/** Estimate USD cost from token counts (explicit costUsd always wins). */
export function estimateTaskCostUsd(
  task: Pick<ScoreboardTask, 'costUsd' | 'inputTokens' | 'outputTokens'>,
  model: string,
): number | undefined {
  if (typeof task.costUsd === 'number' && Number.isFinite(task.costUsd)) return task.costUsd;
  const input = task.inputTokens ?? 0;
  const output = task.outputTokens ?? 0;
  if (input === 0 && output === 0) return undefined;
  const p = priceFor(model);
  return (input / 1e6) * p.in + (output / 1e6) * p.out;
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

function mean(values: number[]): number {
  return values.length === 0 ? 0 : values.reduce((a, b) => a + b, 0) / values.length;
}

/** Agent-task outcomes keyed by task id, one entry per repeat. */
export function taskOutcomes(runs: ScoreboardRun[]): TaskOutcomes {
  const out: TaskOutcomes = new Map();
  for (const r of runs) {
    for (const t of r.tasks) {
      if (t.kind === 'component') continue;
      const list = out.get(t.taskId) ?? [];
      list.push(t.pass);
      out.set(t.taskId, list);
    }
  }
  return out;
}

/**
 * Aggregate one model's runs (1..n repetitions) into a single score.
 * Tasks are pooled across runs; pass-rate min/max exposes run variance.
 */
export function aggregateModelRuns(runs: ScoreboardRun[]): ModelScore {
  if (runs.length === 0) throw new Error('aggregateModelRuns: no runs');
  const model = runs[0].model;
  const profile: EvalProfile = runs[0].profile ?? 'full';
  const packVersion = runs[0].packVersion;
  // Agent tasks only: component checks pass without agent work (scoring.ts).
  const isAgent = (t: ScoreboardTask) => t.kind !== 'component';
  const pooled: ScoreboardTask[] = runs.flatMap((r) => r.tasks.filter(isAgent));
  const total = pooled.length;
  const passed = pooled.filter((t) => t.pass).length;

  const perRunRates = runs.map((r) => {
    const agentTasks = r.tasks.filter(isAgent);
    return agentTasks.length === 0 ? 0 : agentTasks.filter((t) => t.pass).length / agentTasks.length;
  });

  // F1 cost-per-successful-task: ONLY verifier-passing tasks count.
  const successful = pooled.filter((t) => t.pass);
  const usdCosts = successful
    .map((t) => estimateTaskCostUsd(t, model))
    .filter((c): c is number => c !== undefined);
  const reqCosts = successful
    .map((t) => t.requests)
    .filter((c): c is number => typeof c === 'number' && Number.isFinite(c));

  // Repeats of one task are correlated, so the interval resamples tasks.
  const outcomes = taskOutcomes(runs);
  const repeated = [...outcomes.values()].some((p) => p.length > 1);
  const passRateCI = taskLevelCI(outcomes);

  const looped = pooled.filter((t) => (t.loopTriggers ?? 0) > 0).length;
  const totalLoopTriggers = pooled.reduce((s, t) => s + (t.loopTriggers ?? 0), 0);

  const byCategory: ModelScore['byCategory'] = {};
  for (const t of pooled) {
    const cat: string = t.category ?? 'uncategorized';
    const entry = (byCategory[cat] ??= { passed: 0, total: 0, passRate: 0 });
    entry.total += 1;
    if (t.pass) entry.passed += 1;
  }
  for (const entry of Object.values(byCategory)) {
    entry.passRate = entry.total === 0 ? 0 : entry.passed / entry.total;
  }

  return {
    model,
    profile,
    distinctTasks: outcomes.size,
    passRateCI,
    ciMethod: repeated ? 'wilson+task-bootstrap' : 'wilson',
    runs: runs.length,
    packVersion,
    total,
    passed,
    passRate: total === 0 ? 0 : passed / total,
    passRateMin: perRunRates.length === 0 ? 0 : Math.min(...perRunRates),
    passRateMax: perRunRates.length === 0 ? 0 : Math.max(...perRunRates),
    meanToolReliability: mean(pooled.map((t) => t.toolReliability)),
    medianDurationMs: median(pooled.map((t) => t.durationMs)),
    costPerSuccessfulTaskUsd: usdCosts.length === 0 ? undefined : mean(usdCosts),
    costPerSuccessfulTaskRequests: reqCosts.length === 0 ? undefined : mean(reqCosts),
    loopTriggerRate: total === 0 ? 0 : looped / total,
    totalLoopTriggers,
    byCategory,
  };
}

export interface ProfileComparison extends PairedComparison {
  model: string;
}

/**
 * Sunday (`full`) vs `bare` for every model that ran both, paired by task.
 * Only these comparisons may back a "Sunday helps" claim.
 */
export interface AblationComparison extends PairedComparison {
  model: string;
  variant: EvalProfile;
}

/**
 * Sunday (`full`) vs each ablated variant (E4), paired by task. A positive
 * difference means the switched-off layer was helping on this task pack.
 */
export function compareAblations(runs: ScoreboardRun[]): AblationComparison[] {
  const models = [...new Set(runs.map((r) => r.model))].sort();
  const out: AblationComparison[] = [];
  for (const model of models) {
    const full = runs.filter((r) => r.model === model && (r.profile ?? 'full') === 'full');
    if (!full.length) continue;
    for (const variant of ABLATION_PROFILES) {
      const ablated = runs.filter((r) => r.model === model && r.profile === variant);
      if (ablated.length) out.push({ model, variant, ...pairedComparison(taskOutcomes(full), taskOutcomes(ablated)) });
    }
  }
  return out;
}

export function compareProfiles(runs: ScoreboardRun[]): ProfileComparison[] {
  const models = [...new Set(runs.map((r) => r.model))].sort();
  const out: ProfileComparison[] = [];
  for (const model of models) {
    const full = runs.filter((r) => r.model === model && (r.profile ?? 'full') === 'full');
    const bare = runs.filter((r) => r.model === model && r.profile === 'bare');
    if (full.length && bare.length) {
      out.push({ model, ...pairedComparison(taskOutcomes(full), taskOutcomes(bare)) });
    }
  }
  return out;
}

/** Group runs by model and profile, then aggregate each group. */
export function buildScoreboard(runs: ScoreboardRun[]): ModelScore[] {
  const byModel = new Map<string, ScoreboardRun[]>();
  for (const r of runs) {
    const key = `${r.model}\u0000${r.profile ?? 'full'}`;
    const list = byModel.get(key) ?? [];
    list.push(r);
    byModel.set(key, list);
  }
  const scores = [...byModel.values()].map(aggregateModelRuns);
  // Rank: pass rate desc, then cost-per-success asc (cheaper wins ties).
  scores.sort((a, b) => {
    if (b.passRate !== a.passRate) return b.passRate - a.passRate;
    const ca = a.costPerSuccessfulTaskUsd ?? a.costPerSuccessfulTaskRequests ?? Infinity;
    const cb = b.costPerSuccessfulTaskUsd ?? b.costPerSuccessfulTaskRequests ?? Infinity;
    return ca - cb;
  });
  return scores;
}

function pct(x: number): string {
  return `${(x * 100).toFixed(1)}%`;
}

function ciCell(i: Interval): string {
  return `${pct(i.low)}–${pct(i.high)}`;
}

function signedPct(x: number): string {
  return `${x >= 0 ? '+' : '−'}${(Math.abs(x) * 100).toFixed(1)} pts`;
}

function costCell(s: ModelScore): string {
  if (s.costPerSuccessfulTaskUsd !== undefined) {
    return `$${s.costPerSuccessfulTaskUsd.toFixed(4)}`;
  }
  if (s.costPerSuccessfulTaskRequests !== undefined) {
    return `${s.costPerSuccessfulTaskRequests.toFixed(1)} req`;
  }
  return 'n/a';
}

/**
 * Render the static public scoreboard Markdown (written to docs/SCOREBOARD.md).
 * Pure function — easy to test, no I/O.
 */
export function renderScoreboard(
  scores: ModelScore[],
  opts: { generatedAt?: string; packVersion?: number; comparisons?: ProfileComparison[]; ablations?: AblationComparison[] } = {},
): string {
  const generatedAt = opts.generatedAt ?? new Date().toISOString();
  const packVersion = opts.packVersion ?? scores[0]?.packVersion ?? 0;
  const lines: string[] = [
    '# Sunday Eval Scoreboard',
    '',
    `> Generated ${generatedAt} · task pack v${packVersion} · ` +
      `${scores.reduce((s, m) => s + m.total, 0)} task-runs pooled`,
    '',
    'Public, reproducible model benchmark for Sunday agents: every model runs',
    'the same versioned task pack with fixed seeds and hidden checkers.',
    'Cost-per-successful-task counts **only verifier-passing tasks** (F1);',
    'loop-trigger rate replays each transcript through the F2 LoopGuard.',
    '',
    '## Summary',
    '',
    '| Model | Profile | Runs | Tasks | Pass rate | 95% interval | Tool reliability | Median time | Cost / success | Loop-trigger rate |',
    '|---|---|---|---|---|---|---|---|---|---|',
  ];
  for (const s of scores) {
    const variance =
      s.runs > 1 ? ` (range ${pct(s.passRateMin)}–${pct(s.passRateMax)})` : '';
    lines.push(
      `| ${s.model} | ${s.profile} | ${s.runs} | ${s.distinctTasks} | ${pct(s.passRate)}${variance} | ${ciCell(s.passRateCI)} | ${pct(s.meanToolReliability)} | ` +
        `${s.medianDurationMs.toFixed(0)}ms | ${costCell(s)} | ${pct(s.loopTriggerRate)} |`,
    );
  }
  const comparisons = opts.comparisons ?? [];
  if (comparisons.length) {
    lines.push(
      '',
      '## Sunday vs bare (paired)',
      '',
      'Same model, same tasks. `bare` has only read, write, edit and terminal tools.',
      'A difference counts only when its 95% interval excludes zero.',
      '',
      '| Model | Tasks | Sunday | Bare | Difference | 95% interval | Only Sunday / only bare | McNemar p | Verdict |',
      '|---|---|---|---|---|---|---|---|---|',
    );
    for (const c of comparisons) {
      const verdict = !c.significant
        ? 'no clear difference'
        : c.diff > 0
          ? 'Sunday better'
          : 'bare better';
      lines.push(
        `| ${c.model} | ${c.tasks} | ${pct(c.rateA)} | ${pct(c.rateB)} | ${signedPct(c.diff)} | ` +
          `${signedPct(c.ci.low)} to ${signedPct(c.ci.high)} | ${c.onlyA} / ${c.onlyB} | ${c.mcnemarP.toFixed(3)} | ${verdict} |`,
      );
    }
  }
  const ablations = opts.ablations ?? [];
  if (ablations.length) {
    lines.push(
      '',
      '## Ablations (paired, vs full)',
      '',
      'Same model, same tasks, one layer switched off. A positive difference means that layer was helping.',
      'A difference counts only when its 95% interval excludes zero.',
      '',
      '| Model | Switched off | Tasks | Full | Ablated | Difference | 95% interval | McNemar p | Verdict |',
      '|---|---|---|---|---|---|---|---|---|',
    );
    for (const a of ablations) {
      const verdict = !a.significant ? 'no clear difference' : a.diff > 0 ? 'layer helps' : 'layer hurts';
      lines.push(
        `| ${a.model} | ${a.variant.replace(/^no-/, '')} | ${a.tasks} | ${pct(a.rateA)} | ${pct(a.rateB)} | ${signedPct(a.diff)} | ` +
          `${signedPct(a.ci.low)} to ${signedPct(a.ci.high)} | ${a.mcnemarP.toFixed(3)} | ${verdict} |`,
      );
    }
  }
  lines.push('', '## Per-category pass rates', '');
  const allCats = [...new Set(scores.flatMap((s) => Object.keys(s.byCategory)))].sort();
  lines.push(`| Model | ${allCats.join(' | ')} |`);
  lines.push(`|---|${allCats.map(() => '---').join('|')}|`);
  for (const s of scores) {
    const cells = allCats.map((c) => {
      const e = s.byCategory[c];
      return e ? `${pct(e.passRate)} (${e.passed}/${e.total})` : '—';
    });
    lines.push(`| ${s.model}${s.profile === 'full' ? '' : ` (${s.profile})`} | ${cells.join(' | ')} |`);
  }
  lines.push(
    '',
    '## Methodology',
    '',
    '- **Task pack**: versioned (`TASK_PACK_VERSION`), fixed seeds, deterministic fixtures;',
    '  checkers run in-process and are never visible to the model under test.',
    '- **Pass** = the hidden checker accepted the resulting workspace state.',
    '- **95% interval**: Wilson score interval over tasks for a single run. With',
    '  repeats, the union of a bootstrap over tasks (10,000 resamples, fixed seed)',
    '  and Wilson over the distinct tasks: repeats of one task are not independent',
    '  samples, and the bootstrap alone collapses when every task passes.',
    '- **Sunday vs bare**: per-task difference of mean pass rate, bootstrap interval',
    '  over tasks, and an exact McNemar test on the first repeat of each task.',
    '- **Tool reliability** = fraction of tool calls that were schema-valid and error-free.',
    '- **Cost / success** = mean cost over verifier-passing tasks only (F1 metric).',
    '  USD via per-model token pricing when tokens are reported; otherwise gateway requests.',
    '- **Loop-trigger rate** = fraction of tasks where the F2 LoopGuard tripped ≥1 time',
    '  when replaying the transcript (same tool+args repeats, failure repeats,',
    '  apply/revert ping-pong, spend-without-progress).',
    '- **Reproduce**: `sunday-eval run [--live] --out eval-results/<ts>` then',
    '  `sunday-eval scoreboard --runs eval-results --out docs/SCOREBOARD.md`.',
    '',
    '_Pass rates pool repeats; the range in brackets is the spread between repeats._',
    '',
  );
  return lines.join('\n');
}

/** Write the rendered scoreboard to disk (creates parent dirs). */
export function writeScoreboard(
  scores: ModelScore[],
  outPath: string,
  opts: { generatedAt?: string; packVersion?: number; comparisons?: ProfileComparison[]; ablations?: AblationComparison[] } = {},
): void {
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, renderScoreboard(scores, opts));
}

export type { TaskCategory };
