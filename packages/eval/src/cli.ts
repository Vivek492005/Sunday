#!/usr/bin/env node
// sunday-eval CLI: run the benchmark harness.
//
//   sunday-eval run [--live] [--tasks a,b] [--out dir] [--sandbox off|docker|bubblewrap] [--sandbox-image <image>]
//   sunday-eval scoreboard --runs <dir> --out <markdown> [--feed <json>]
//
// Default uses the scripted fake adapter (no API keys). --live drives a real
// model through sundayd over stdio (needs provider credentials configured).
//
// `scoreboard` reads every */report.json under --runs (written by `run` or
// by live-baseline) and renders the public F12 scoreboard Markdown plus the
// F3 router quality-tier feed JSON.

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  FakeModelAdapter,
  LiveBaselineAdapter,
  SundaydAdapter,
  detectProviderKeys,
  isLiveRequested,
} from './adapters.js';
import { parseSandboxOption } from './sandboxOption.js';
import { runBenchmark } from './runner.js';
import { TASKS } from './tasks.js';
import { TASK_PACK_VERSION } from './types.js';
import {
  buildScoreboard,
  compareAblations,
  compareProfiles,
  estimateTaskCostUsd,
  writeScoreboard,
  type EvalProfile,
  type ScoreboardRun,
  type ScoreboardTask,
} from './scoreboard.js';
import { writeQualityFeed } from './routerFeed.js';
import {
  HELDOUT_ENV,
  checkPublished,
  executeConfig,
  loadHeldOutTasks,
  parseRunConfig,
  renderPublished,
  writePublished,
} from './publish.js';

const [, , cmd, ...rest] = process.argv;

function flag(name: string): string | undefined {
  const i = rest.findIndex((a) => a === name || a.startsWith(name + '='));
  if (i === -1) return undefined;
  const a = rest[i];
  return a.includes('=') ? a.split('=').slice(1).join('=') : rest[i + 1];
}

function usage(): void {
  console.log('usage:');
  console.log('  sunday-eval run [--live] [--tasks id1,id2] [--out dir] [--sandbox off|docker|bubblewrap] [--sandbox-image <image>]');
  console.log('  sunday-eval scoreboard --runs <dir> --out <markdown> [--feed <json>]');
  console.log('  sunday-eval publish --config configs/<name>.json [--out published/<name>]');
  console.log('  sunday-eval publish --render published/<name> [--check]');
  console.log(`available tasks: ${TASKS.map((t) => t.id).join(', ')}`);
  console.log('');
  console.log('sandbox (F12): eval task scripts are dev-authored; by default their');
  console.log('run_terminal calls execute UNSANDBOXED on the host. Contributed or');
  console.log('untrusted tasks MUST run sandboxed (--sandbox bubblewrap on Linux,');
  console.log('or --sandbox docker with a toolchain image) or be reviewed first.');
  console.log('Only run_terminal is sandboxed; --live runs use the daemon config.');
}

interface StoredTask {
  taskId: string;
  pass: boolean;
  toolReliability: number;
  durationMs: number;
  inputTokens?: number;
  outputTokens?: number;
  score?: {
    requests?: number;
    inputTokens?: number;
    outputTokens?: number;
    costUsd?: number;
    loopTriggers?: number;
  };
}

interface StoredReport {
  adapter?: string;
  profile?: EvalProfile;
  model?: string;
  startedAt?: string;
  tasks?: StoredTask[];
}

/** Find the task category for a report task id (reports may predate categories). */
function kindFor(taskId: string): 'agent' | 'component' {
  // Classify by the current task definitions, so reports written before
  // pack v3 (no `kind` field) are split the same way.
  return TASKS.find((t) => t.id === taskId)?.kind ?? 'agent';
}

function categoryFor(taskId: string): string | undefined {
  const t = TASKS.find((t) => t.id === taskId);
  return t?.category as string | undefined;
}

function reportToRun(file: string, report: StoredReport): ScoreboardRun | null {
  if (!report || !Array.isArray(report.tasks) || report.tasks.length === 0) {
    console.warn(`scoreboard: skipping ${file} (no tasks)`);
    return null;
  }
  const model = report.model ?? report.adapter ?? 'unknown';
  const tasks: ScoreboardTask[] = report.tasks.map((t) => {
    const score = t.score ?? {};
    const inputTokens = t.inputTokens ?? score.inputTokens;
    const outputTokens = t.outputTokens ?? score.outputTokens;
    const costUsd =
      score.costUsd ?? estimateTaskCostUsd({ inputTokens, outputTokens }, model);
    return {
      taskId: t.taskId,
      category: categoryFor(t.taskId),
      kind: kindFor(t.taskId),
      pass: t.pass === true,
      toolReliability: typeof t.toolReliability === 'number' ? t.toolReliability : 0,
      durationMs: typeof t.durationMs === 'number' ? t.durationMs : 0,
      ...(inputTokens !== undefined ? { inputTokens } : {}),
      ...(outputTokens !== undefined ? { outputTokens } : {}),
      ...(costUsd !== undefined ? { costUsd } : {}),
      ...(typeof score.requests === 'number' ? { requests: score.requests } : {}),
      ...(typeof score.loopTriggers === 'number' ? { loopTriggers: score.loopTriggers } : {}),
    };
  });
  return {
    model,
    profile: report.profile === 'bare' ? 'bare' : 'full',
    adapter: report.adapter ?? 'unknown',
    packVersion: TASK_PACK_VERSION,
    startedAt: report.startedAt ?? new Date().toISOString(),
    tasks,
  };
}

async function runScoreboard(): Promise<void> {
  const runsDir = flag('--runs');
  const out = flag('--out');
  const feed = flag('--feed');
  if (!runsDir || !out) {
    console.error('scoreboard: --runs <dir> and --out <markdown> are required');
    process.exit(1);
  }
  const runs: ScoreboardRun[] = [];
  for (const entry of readdirSync(runsDir)) {
    const reportPath = join(runsDir, entry, 'report.json');
    let st;
    try {
      st = statSync(reportPath);
    } catch {
      continue;
    }
    if (!st.isFile()) continue;
    try {
      const report = JSON.parse(readFileSync(reportPath, 'utf8')) as StoredReport;
      const run = reportToRun(reportPath, report);
      if (run) runs.push(run);
    } catch (e) {
      console.warn(`scoreboard: skipping ${reportPath}: ${(e as Error).message}`);
    }
  }
  if (runs.length === 0) {
    console.error(`scoreboard: no report.json files found under ${runsDir}`);
    process.exit(1);
  }
  const scores = buildScoreboard(runs);
  writeScoreboard(scores, out, { comparisons: compareProfiles(runs), ablations: compareAblations(runs) });
  console.log(`scoreboard: ${scores.length} model(s), ${runs.length} run(s) → ${out}`);
  if (feed) {
    writeQualityFeed(scores, feed);
    console.log(`scoreboard: F3 router feed → ${feed}`);
  }
  for (const s of scores) {
    console.log(
      `  ${s.model}: ${(s.passRate * 100).toFixed(1)}% pass · ` +
        `${(s.meanToolReliability * 100).toFixed(1)}% reliable · ` +
        `loop-trigger ${ (s.loopTriggerRate * 100).toFixed(1)}%`,
    );
  }
}

/** E8: run a config into published/<name>, or re-render / check a published table. */
async function runPublish(): Promise<void> {
  const render = flag('--render');
  if (render) {
    if (rest.includes('--check')) {
      const problem = checkPublished(render);
      if (problem) {
        console.error(problem);
        process.exit(1);
      }
      console.log(`publish: ${render}/SCOREBOARD.md matches its data`);
      return;
    }
    const { readFileSync: read, writeFileSync: write } = await import('node:fs');
    const summary = JSON.parse(read(join(render, 'summary.json'), 'utf8'));
    write(join(render, 'SCOREBOARD.md'), renderPublished(summary));
    console.log(`publish: re-rendered ${render}/SCOREBOARD.md`);
    return;
  }
  const configPath = flag('--config');
  if (!configPath) {
    console.error('publish: --config <file> or --render <published dir> is required');
    process.exit(1);
  }
  const config = parseRunConfig(JSON.parse(readFileSync(configPath, 'utf8')));
  const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));
  if (config.adapter === 'live' && detectProviderKeys().length === 0) {
    console.error('publish: live runs need OPENROUTER_API_KEY or GROQ_API_KEY in the environment');
    process.exit(1);
  }
  const heldOutTasks = config.heldOut ? await loadHeldOutTasks(process.env[HELDOUT_ENV] ?? '', repoRoot) : undefined;
  const cliPath = fileURLToPath(new URL('../../sundayd/dist/cli.js', import.meta.url));
  const summary = await executeConfig(config, {
    repoRoot,
    heldOutTasks,
    rawDir: join(process.cwd(), 'eval-results', `publish-${config.name}-${Date.now()}`),
    makeAdapter: (model, profile) =>
      config.adapter === 'live'
        ? new LiveBaselineAdapter(cliPath, { model, profile, taskTimeoutMs: config.taskTimeoutMs })
        : new FakeModelAdapter(),
  });
  const out = flag('--out') ?? join('published', config.name);
  writePublished(out, summary);
  if (summary.manifest.gitDirty) console.log('publish: note — the checkout had uncommitted changes (recorded in the manifest)');
  console.log(`publish: ${summary.runs.length} run(s) → ${out}/summary.json and SCOREBOARD.md`);
}

async function main(): Promise<void> {
  if (cmd === 'publish') {
    await runPublish();
    return;
  }
  if (cmd === 'scoreboard') {
    await runScoreboard();
    return;
  }
  if (cmd !== 'run') {
    usage();
    process.exit(cmd ? 1 : 0);
  }
  const live = flag('--live') !== undefined || isLiveRequested();
  // F12: --sandbox docker|bubblewrap|off (default off). Invalid mode or a
  // missing backend fails fast here, before any task runs — never silently
  // unsandboxed. Live runs use the daemon's sunday.sandbox.* config, so
  // --sandbox does not apply to them.
  const sandbox = parseSandboxOption(rest);
  if (live && sandbox.mode !== 'off') {
    console.error('--sandbox applies to the scripted fake adapter only; live runs use the daemon\'s sunday.sandbox.* config');
    process.exit(1);
  }
  const adapter = live
    ? new SundaydAdapter(fileURLToPath(new URL('../../sundayd/dist/cli.js', import.meta.url)))
    : new FakeModelAdapter({ sandbox });
  const tasks = flag('--tasks')?.split(',').map((s) => s.trim()).filter(Boolean);
  const outDir = flag('--out');
  const report = await runBenchmark(adapter, { tasks, outDir });
  console.log(`\n${report.passed}/${report.total} passed · mean tool reliability ${(report.meanToolReliability * 100).toFixed(1)}% · sandbox: ${sandbox.mode}`);
  if (report.passed < report.total) process.exitCode = 1;
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
