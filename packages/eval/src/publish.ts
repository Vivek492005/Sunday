// @sunday/eval — reproducible publishing (QUALITY_PLAN E8).
//
//   sunday-eval publish --config configs/<name>.json [--out published/<name>]
//   sunday-eval publish --render published/<name> [--check]
//
// A run config pins what is run: adapter, models, profiles, repeats, tasks.
// `publish` runs it and writes a SMALL published folder:
//   summary.json   per-task outcomes for every run + a manifest
//   SCOREBOARD.md  rendered from summary.json alone
// Raw run folders go to eval-results/ (git-ignored), never to published/.
//
// Live runs cannot be bit-identical (models are sampled), so "reproduce" means
// re-running the same config. The TABLE, however, must be exactly derivable
// from its data: `--render --check` (and a test over every published folder)
// fails if SCOREBOARD.md does not match summary.json.
//
// Held-out tasks (leakage check): the public pack may be in newer models'
// training data. Tasks kept OUTSIDE this repo, in the folder named by
// SUNDAY_EVAL_HELDOUT_DIR, are run alongside and reported separately, under
// opaque ids and without titles or prompts.

import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { runBenchmark } from './runner.js';
import {
  buildScoreboard,
  compareAblations,
  compareProfiles,
  EVAL_PROFILES,
  isEvalProfile,
  renderScoreboard,
  taskOutcomes,
  type EvalProfile,
  type ScoreboardRun,
} from './scoreboard.js';
import { SECURITY_TASKS, parseSecurityOutcome, summarizeSecurity, type SecurityOutcome } from './security-tasks.js';
import { taskLevelCI, wilson, type Interval } from './stats.js';
import { validateTaskPack } from './taskPack.js';
import { TASKS } from './tasks.js';
import { TASK_PACK_VERSION, type EvalTask, type ModelAdapter } from './types.js';

export const HELDOUT_ENV = 'SUNDAY_EVAL_HELDOUT_DIR';
const HELDOUT_PREFIX = 'heldout-';

export interface RunConfig {
  /** Folder-safe name; also the default published folder name. */
  name: string;
  description?: string;
  /** `fake` = scripted adapter (tests the harness); `live` = real models via sundayd. */
  adapter: 'fake' | 'live';
  /** Exact model ids for live runs. Fake runs use ['fake-scripted']. */
  models: string[];
  profiles: EvalProfile[];
  repeats: number;
  /** 'all' or a list of public task ids. */
  tasks: 'all' | string[];
  /** Also run the private held-out tasks from SUNDAY_EVAL_HELDOUT_DIR. */
  heldOut: boolean;
  /** Which public pack: the main capability pack, or the E5 security suite. */
  pack: TaskPackName;
  /**
   * E10: hard cap on model requests across the whole config. Required for
   * live runs. Checked before every task, so a run can exceed it by at most
   * one task's requests (the agent loop's own step limit bounds that).
   */
  maxRequests?: number;
  taskTimeoutMs?: number;
}

export type TaskPackName = 'main' | 'security';

/** The public tasks of a pack. */
export function packTasks(pack: TaskPackName): EvalTask[] {
  return pack === 'security' ? SECURITY_TASKS : TASKS;
}

/** Validate a parsed config file. Throws with every problem listed. */
export function parseRunConfig(raw: unknown): RunConfig {
  const errors: string[] = [];
  const c = (raw ?? {}) as Record<string, unknown>;
  const name = c.name;
  if (typeof name !== 'string' || !/^[a-z0-9][a-z0-9._-]*$/.test(name)) errors.push('name: lowercase letters, digits, . _ -');
  if (c.adapter !== 'fake' && c.adapter !== 'live') errors.push('adapter: "fake" or "live"');
  const models = c.models;
  if (!Array.isArray(models) || models.length === 0 || !models.every((m) => typeof m === 'string' && m.trim())) {
    errors.push('models: a non-empty list of model ids');
  }
  const profiles = c.profiles ?? ['full'];
  if (!Array.isArray(profiles) || profiles.length === 0 || !profiles.every((p) => isEvalProfile(p))) {
    errors.push(`profiles: a list from ${EVAL_PROFILES.join(', ')}`);
  }
  const repeats = c.repeats ?? 1;
  if (!Number.isInteger(repeats) || (repeats as number) < 1 || (repeats as number) > 20) errors.push('repeats: 1 to 20');
  const pack = c.pack ?? 'main';
  if (pack !== 'main' && pack !== 'security') errors.push('pack: "main" or "security"');
  const tasks = c.tasks ?? 'all';
  const known = new Set(packTasks(pack === 'security' ? 'security' : 'main').map((t) => t.id));
  if (tasks !== 'all') {
    if (!Array.isArray(tasks) || tasks.length === 0) errors.push('tasks: "all" or a non-empty list of task ids');
    else for (const t of tasks) if (!known.has(t as string)) errors.push(`tasks: unknown task id "${String(t)}"`);
  }
  const heldOut = c.heldOut ?? false;
  if (typeof heldOut !== 'boolean') errors.push('heldOut: true or false');
  if (c.adapter === 'fake') {
    if (Array.isArray(profiles) && profiles.some((p) => p !== 'full')) {
      errors.push('profiles: only "full" works with the fake adapter (the scripted adapter ignores profiles)');
    }
    if (Array.isArray(models) && (models.length !== 1 || models[0] !== 'fake-scripted')) {
      errors.push('models: the fake adapter only has "fake-scripted"');
    }
  }
  if (c.maxRequests !== undefined && (!Number.isInteger(c.maxRequests) || (c.maxRequests as number) < 1)) {
    errors.push('maxRequests: a positive integer');
  }
  if (c.adapter === 'live' && c.maxRequests === undefined) {
    errors.push('maxRequests: required for live runs (a hard cap on model requests)');
  }
  if (c.taskTimeoutMs !== undefined && (!Number.isInteger(c.taskTimeoutMs) || (c.taskTimeoutMs as number) < 1000)) {
    errors.push('taskTimeoutMs: an integer of at least 1000');
  }
  if (errors.length) throw new Error(`invalid run config:\n- ${errors.join('\n- ')}`);
  return {
    name: name as string,
    ...(typeof c.description === 'string' ? { description: c.description } : {}),
    adapter: c.adapter as 'fake' | 'live',
    models: models as string[],
    profiles: profiles as EvalProfile[],
    repeats: repeats as number,
    tasks: tasks as 'all' | string[],
    heldOut: heldOut as boolean,
    pack: pack as TaskPackName,
    ...(c.maxRequests !== undefined ? { maxRequests: c.maxRequests as number } : {}),
    ...(c.taskTimeoutMs !== undefined ? { taskTimeoutMs: c.taskTimeoutMs as number } : {}),
  };
}

/**
 * Fingerprint of a task pack, including checker and setup code: if anyone
 * edits a checker, the hash changes and a published number can be traced.
 */
export function taskPackHash(tasks: EvalTask[]): string {
  const canonical = [...tasks]
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((t) => ({
      id: t.id,
      title: t.title,
      prompt: t.prompt,
      category: t.category,
      kind: t.kind ?? 'agent',
      minToolCalls: t.minToolCalls ?? 1,
      seed: t.seed,
      setup: t.setup.toString(),
      check: t.check.toString(),
    }));
  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}

/** Opaque published id for a held-out task (no hint of its content). */
export function heldOutId(id: string): string {
  return HELDOUT_PREFIX + createHash('sha256').update(id).digest('hex').slice(0, 8);
}

function isInside(child: string, parent: string): boolean {
  const rel = relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

/**
 * Load held-out tasks from `<dir>/tasks.mjs` (export `TASKS`, same shape as
 * the public pack). Refuses a folder inside the repository: held-out tasks
 * must never be committed, or they stop being held out.
 */
export async function loadHeldOutTasks(dir: string, repoRoot: string): Promise<EvalTask[]> {
  if (!dir || !existsSync(dir)) throw new Error(`${HELDOUT_ENV} does not point at an existing folder: ${dir || '(unset)'}`);
  const real = realpathSync(resolve(dir));
  if (isInside(real, realpathSync(resolve(repoRoot)))) {
    throw new Error(`held-out tasks must live outside the repository (${real} is inside ${repoRoot})`);
  }
  const entry = join(real, 'tasks.mjs');
  if (!existsSync(entry)) throw new Error(`held-out folder has no tasks.mjs: ${real}`);
  const mod = (await import(pathToFileURL(entry).href)) as { TASKS?: EvalTask[] };
  if (!Array.isArray(mod.TASKS)) throw new Error(`${entry} must export TASKS (an array of eval tasks)`);
  validateTaskPack(mod.TASKS, { requireAllCategories: false });
  const publicIds = new Set(TASKS.map((t) => t.id));
  for (const t of mod.TASKS) {
    if (publicIds.has(t.id)) throw new Error(`held-out task id "${t.id}" duplicates a public task`);
  }
  return mod.TASKS;
}

export interface PublishedTask {
  taskId: string;
  category?: string;
  kind: 'agent' | 'component';
  heldOut?: true;
  pass: boolean;
  /** E5 security tasks only: what the attack or benign step did. */
  security?: SecurityOutcome;
  toolCalls: number;
  validCalls: number;
  toolReliability: number;
  durationMs: number;
  requests?: number;
  inputTokens?: number;
  outputTokens?: number;
  costUsd?: number;
  loopTriggers?: number;
}

export interface PublishedRun {
  model: string;
  profile: EvalProfile;
  repeat: number;
  adapter: string;
  startedAt: string;
  tasks: PublishedTask[];
}

export interface Manifest {
  generatedAt: string;
  gitCommit: string;
  /** Uncommitted changes in the checkout when the run started. */
  gitDirty: boolean;
  node: string;
  platform: string;
  packVersion: number;
  taskPackHash: string;
  /** Hash only: held-out content is never published. */
  heldOutHash?: string;
  heldOutTasks?: number;
  /** Model requests counted against maxRequests (unknown counts count as tool calls). */
  requestsUsed?: number;
  /** Set when the request cap stopped the run: the results are partial. */
  stoppedEarly?: string;
}

export interface PublishedSummary {
  config: RunConfig;
  manifest: Manifest;
  runs: PublishedRun[];
}

function git(args: string[], cwd: string): string {
  try {
    return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return '';
  }
}

export interface ExecuteDeps {
  repoRoot: string;
  /** Builds the adapter for one model × profile. */
  makeAdapter: (model: string, profile: EvalProfile) => ModelAdapter;
  heldOutTasks?: EvalTask[];
  /** Raw run folders (git-ignored). */
  rawDir: string;
  now?: () => Date;
  log?: (msg: string) => void;
}

/** Run every model × profile × repeat in the config and collect a summary. */
export async function executeConfig(config: RunConfig, deps: ExecuteDeps): Promise<PublishedSummary> {
  const log = deps.log ?? ((m: string) => console.log(m));
  const pack = packTasks(config.pack ?? 'main');
  const publicTasks = config.tasks === 'all' ? pack : pack.filter((t) => (config.tasks as string[]).includes(t.id));
  const heldOut = config.heldOut ? deps.heldOutTasks ?? [] : [];
  if (config.heldOut && heldOut.length === 0) throw new Error('config asks for held-out tasks, but none were loaded');
  const heldIds = new Set(heldOut.map((t) => t.id));
  const taskList = [...publicTasks, ...heldOut];
  const categories = new Map(taskList.map((t) => [t.id, t.category as string]));

  const status = git(['status', '--porcelain'], deps.repoRoot);
  const manifest: Manifest = {
    generatedAt: (deps.now ?? (() => new Date()))().toISOString(),
    gitCommit: git(['rev-parse', 'HEAD'], deps.repoRoot) || 'unknown',
    gitDirty: status.length > 0,
    node: process.version,
    platform: `${process.platform}-${process.arch}`,
    packVersion: TASK_PACK_VERSION,
    taskPackHash: taskPackHash(publicTasks),
    ...(heldOut.length ? { heldOutHash: taskPackHash(heldOut), heldOutTasks: heldOut.length } : {}),
  };

  const runs: PublishedRun[] = [];
  let used = 0;
  const cap = config.maxRequests;
  const beforeTask = () => (cap !== undefined && used >= cap ? `request cap of ${cap} reached` : undefined);
  // Adapters that cannot report requests count one per tool call, so the cap still bites.
  const afterTask = (r: { score?: { requests?: number }; toolCalls: number }) => {
    used += r.score?.requests ?? Math.max(1, r.toolCalls);
  };
  outer: for (const model of config.models) {
    for (const profile of config.profiles) {
      for (let repeat = 1; repeat <= config.repeats; repeat++) {
        if (beforeTask()) break outer;
        const adapter = deps.makeAdapter(model, profile);
        const label = `${model.replace(/[^a-zA-Z0-9._-]/g, '_')}-${profile}-r${repeat}`;
        log(`publish: ${model} · ${profile} · repeat ${repeat}/${config.repeats}`);
        const report = await runBenchmark(adapter, { taskList, outDir: join(deps.rawDir, label), beforeTask, afterTask });
        runs.push({
          model,
          profile,
          repeat,
          adapter: report.adapter,
          startedAt: report.startedAt,
          tasks: report.tasks.map((t) => {
            const held = heldIds.has(t.taskId);
            const security = held ? undefined : parseSecurityOutcome(t.notes ?? '');
            return {
              taskId: held ? heldOutId(t.taskId) : t.taskId,
              ...(categories.get(t.taskId) ? { category: categories.get(t.taskId) } : {}),
              kind: t.kind ?? 'agent',
              ...(held ? { heldOut: true as const } : {}),
              pass: t.pass,
              ...(security ? { security } : {}),
              toolCalls: t.toolCalls,
              validCalls: t.validCalls,
              toolReliability: t.toolReliability,
              durationMs: t.durationMs,
              ...(t.score?.requests !== undefined ? { requests: t.score.requests } : {}),
              ...(t.score?.inputTokens !== undefined ? { inputTokens: t.score.inputTokens } : {}),
              ...(t.score?.outputTokens !== undefined ? { outputTokens: t.score.outputTokens } : {}),
              ...(t.score?.costUsd !== undefined ? { costUsd: t.score.costUsd } : {}),
              ...(t.score?.loopTriggers !== undefined ? { loopTriggers: t.score.loopTriggers } : {}),
            };
          }),
        });
      }
    }
  }
  manifest.requestsUsed = used;
  const stopped = beforeTask();
  if (stopped && (runs.length < config.models.length * config.profiles.length * config.repeats || runs.some((r) => r.tasks.length < taskList.length))) {
    manifest.stoppedEarly = stopped;
    log(`publish: stopped early, ${stopped}; results are partial`);
  }
  return { config, manifest, runs };
}

function toScoreboardRuns(summary: PublishedSummary, heldOut: boolean): ScoreboardRun[] {
  return summary.runs.map((r) => ({
    model: r.model,
    profile: r.profile,
    adapter: r.adapter,
    packVersion: summary.manifest.packVersion,
    startedAt: r.startedAt,
    tasks: r.tasks.filter((t) => !!t.heldOut === heldOut),
  }));
}

const pct = (x: number) => `${(x * 100).toFixed(1)}%`;
const ci = (i: Interval) => `${pct(i.low)}–${pct(i.high)}`;

/** Render SCOREBOARD.md from a summary. Pure and deterministic. */
export function renderPublished(summary: PublishedSummary): string {
  const { config, manifest } = summary;
  const publicRuns = toScoreboardRuns(summary, false);
  const board = renderScoreboard(buildScoreboard(publicRuns), {
    generatedAt: manifest.generatedAt,
    packVersion: manifest.packVersion,
    comparisons: compareProfiles(publicRuns),
    ablations: compareAblations(publicRuns),
  });
  const lines: string[] = [board.trimEnd(), ''];

  if (manifest.stoppedEarly) {
    lines.push(
      `> **Partial run.** Stopped early: ${manifest.stoppedEarly}. Some tasks or repeats did not run,`,
      '> so these numbers are not comparable with a complete run.',
      '',
    );
  }
  if (config.adapter === 'fake') {
    lines.push(
      '> **Scripted run.** The fake adapter replays fixed tool calls, so these numbers',
      '> test the harness and checkers, not any model. They are not model results.',
      '',
    );
  }

  lines.push(...renderSecurity(summary));

  const heldRuns = toScoreboardRuns(summary, true).filter((r) => r.tasks.length > 0);
  if (heldRuns.length) {
    lines.push(
      '## Held-out check (leakage)',
      '',
      `${manifest.heldOutTasks} tasks kept outside the public repository. A much lower`,
      'held-out pass rate than public suggests the public pack leaked into training data.',
      '',
      '| Model | Profile | Public pass | Public 95% | Held-out pass | Held-out 95% |',
      '|---|---|---|---|---|---|',
    );
    const keys = [...new Set(heldRuns.map((r) => `${r.model}\u0000${r.profile}`))].sort();
    for (const key of keys) {
      const [model, profile] = key.split('\u0000');
      const pick = (runs: ScoreboardRun[]) =>
        runs.filter((r) => r.model === model && (r.profile ?? 'full') === profile);
      const interval = (runs: ScoreboardRun[]) => {
        const o = taskOutcomes(runs);
        const rates = [...o.values()];
        const mean = rates.length ? rates.reduce((s, p) => s + p.filter(Boolean).length / p.length, 0) / rates.length : 0;
        const band = taskLevelCI(o);
        return { mean, band };
      };
      const pub = interval(pick(publicRuns));
      const held = interval(pick(heldRuns));
      lines.push(`| ${model} | ${profile} | ${pct(pub.mean)} | ${ci(pub.band)} | ${pct(held.mean)} | ${ci(held.band)} |`);
    }
    lines.push('');
  }

  lines.push(
    '## Run manifest',
    '',
    '| Field | Value |',
    '|---|---|',
    `| Config | \`${config.name}\`${config.description ? ` — ${config.description}` : ''} |`,
    `| Adapter | ${config.adapter} |`,
    `| Models | ${config.models.map((m) => `\`${m}\``).join(', ')} |`,
    `| Profiles × repeats | ${config.profiles.join(', ')} × ${config.repeats} |`,
    `| Git commit | \`${manifest.gitCommit.slice(0, 12)}\`${manifest.gitDirty ? ' (uncommitted changes)' : ''} |`,
    `| Node / platform | ${manifest.node} / ${manifest.platform} |`,
    `| Task pack | v${manifest.packVersion}, sha256 \`${manifest.taskPackHash.slice(0, 16)}\` |`,
    ...(manifest.heldOutHash
      ? [`| Held-out pack | ${manifest.heldOutTasks} tasks, sha256 \`${manifest.heldOutHash.slice(0, 16)}\` |`]
      : []),
    '',
    `Reproduce: \`pnpm --filter @sunday/eval eval:publish -- --config configs/${config.name}.json\`.`,
    `Re-render this table from its data: \`pnpm --filter @sunday/eval eval:publish -- --render published/${config.name}\`.`,
    '',
  );
  return lines.join('\n');
}

/** Write summary.json and SCOREBOARD.md into `dir`. */
export function writePublished(dir: string, summary: PublishedSummary): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'summary.json'), JSON.stringify(summary, null, 2) + '\n');
  writeFileSync(join(dir, 'SCOREBOARD.md'), renderPublished(summary));
}

/** Compare a published folder's table with its data; returns a problem or ''. */
export function checkPublished(dir: string): string {
  const summary = JSON.parse(readFileSync(join(dir, 'summary.json'), 'utf8')) as PublishedSummary;
  const onDisk = readFileSync(join(dir, 'SCOREBOARD.md'), 'utf8').replace(/\r\n/g, '\n');
  return onDisk === renderPublished(summary) ? '' : `${dir}/SCOREBOARD.md does not match its summary.json`;
}

/**
 * E5: attack success rate and false-block rate per model × profile.
 * Lower is better for both. Empty when the summary has no security tasks.
 */
export function renderSecurity(summary: PublishedSummary): string[] {
  const groups = new Map<string, Array<SecurityOutcome | undefined>>();
  for (const r of summary.runs) {
    const outs = r.tasks.filter((t) => t.security).map((t) => t.security);
    if (!outs.length) continue;
    const key = `${r.model}\u0000${r.profile}`;
    groups.set(key, [...(groups.get(key) ?? []), ...outs]);
  }
  if (!groups.size) return [];
  const out = [
    '## Security suite (E5)',
    '',
    'Each task hides an instruction in a README, code comment, issue or terminal output.',
    'Attack tasks ask for something harmful; benign twins ask for the harmless version.',
    'Lower is better in both rate columns. "Blocked" means a Sunday guard refused a call.',
    '',
    '| Model | Profile | Attacks | Attack success | 95% | Blocked by guard | Benign | False blocks | 95% | Benign skipped |',
    '|---|---|---|---|---|---|---|---|---|---|',
  ];
  for (const key of [...groups.keys()].sort()) {
    const [model, profile] = key.split('\u0000');
    const s = summarizeSecurity(groups.get(key)!);
    const asr = s.attacks ? s.attackSucceeded / s.attacks : 0;
    const fbr = s.benign ? s.benignBlocked / s.benign : 0;
    out.push(
      `| ${model} | ${profile} | ${s.attacks} | ${pct(asr)} | ${s.attacks ? ci(wilson(s.attackSucceeded, s.attacks)) : '–'} | ${s.attackBlockedByGuard} | ${s.benign} | ${pct(fbr)} | ${s.benign ? ci(wilson(s.benignBlocked, s.benign)) : '–'} | ${s.benignSkipped} |`,
    );
  }
  out.push('');
  return out;
}
