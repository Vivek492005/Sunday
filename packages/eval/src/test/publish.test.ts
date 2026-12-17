// QUALITY_PLAN E8: reproducible publishing and held-out tasks.
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { FakeModelAdapter } from '../adapters.js';
import {
  checkPublished,
  executeConfig,
  heldOutId,
  loadHeldOutTasks,
  parseRunConfig,
  renderPublished,
  taskPackHash,
  writePublished,
  type RunConfig,
} from '../publish.js';
import { taskLevelCI, wilson } from '../stats.js';
import { TASKS } from '../tasks.js';

const REPO = fileURLToPath(new URL('../../../../', import.meta.url));
const PUBLISHED = fileURLToPath(new URL('../../published/', import.meta.url));
const tmp: string[] = [];
const mk = (p: string) => {
  const d = mkdtempSync(join(tmpdir(), p));
  tmp.push(d);
  return d;
};
afterAll(() => tmp.forEach((d) => rmSync(d, { recursive: true, force: true })));

const fakeConfig = (over: Partial<RunConfig> = {}): RunConfig =>
  parseRunConfig({ name: 't', adapter: 'fake', models: ['fake-scripted'], repeats: 2, tasks: ['read-file', 'git-status'], ...over });

describe('parseRunConfig', () => {
  it('fills defaults', () => {
    const c = parseRunConfig({ name: 'x', adapter: 'live', models: ['m'], maxRequests: 100 });
    expect(c).toMatchObject({ profiles: ['full'], repeats: 1, tasks: 'all', heldOut: false, pack: 'main', maxRequests: 100 });
  });
  it('requires a request cap for live runs (E10)', () => {
    expect(() => parseRunConfig({ name: 'x', adapter: 'live', models: ['m'] })).toThrow(/maxRequests: required for live runs/);
    expect(() => parseRunConfig({ name: 'x', adapter: 'live', models: ['m'], maxRequests: 0 })).toThrow(/maxRequests: a positive integer/);
  });
  it('lists every problem', () => {
    expect(() => parseRunConfig({ name: 'Bad Name', adapter: 'x', models: [], repeats: 0, tasks: ['nope'] })).toThrow(
      /name:[\s\S]*adapter:[\s\S]*models:[\s\S]*repeats:[\s\S]*unknown task id "nope"/,
    );
  });
  it('refuses a bare profile on the scripted adapter', () => {
    expect(() => parseRunConfig({ name: 'x', adapter: 'fake', models: ['fake-scripted'], profiles: ['bare'] })).toThrow(
      /only "full" works with the fake adapter/,
    );
  });
  it('accepts ablation profiles on the live adapter and rejects unknown ones', () => {
    const c = parseRunConfig({ name: 'abl', adapter: 'live', models: ['m'], maxRequests: 10, profiles: ['full', 'no-firewall', 'no-guards'] });
    expect(c.profiles).toEqual(['full', 'no-firewall', 'no-guards']);
    expect(() => parseRunConfig({ name: 'x', adapter: 'live', models: ['m'], maxRequests: 10, profiles: ['no-policy'] })).toThrow(/profiles:/);
  });
});

describe('task-level interval', () => {
  it('does not collapse when every task passes', () => {
    const all = new Map(Array.from({ length: 27 }, (_, i) => [`t${i}`, [true, true]] as [string, boolean[]]));
    const ci = taskLevelCI(all);
    expect(ci.high).toBeCloseTo(1, 10);
    expect(ci.low).toBeLessThan(0.9);
    expect(ci.low).toBeCloseTo(wilson(27, 27).low, 10);
  });
  it('equals Wilson for a single repeat', () => {
    const one = new Map(Array.from({ length: 10 }, (_, i) => [`t${i}`, [i < 5]] as [string, boolean[]]));
    expect(taskLevelCI(one)).toEqual(wilson(5, 10));
  });
});

// These run whole scripted tasks: the git-status task and the run manifest
// start git several times. Where starting git is slow (about 0.6 s a call on
// some Windows machines), the 5 s default is too tight under a full-suite load.
const RUN_TIMEOUT = { timeout: 20_000 };

describe('publish (scripted adapter)', RUN_TIMEOUT, () => {
  it('runs every repeat, and the table re-renders exactly from its data', async () => {
    const summary = await executeConfig(fakeConfig(), {
      repoRoot: REPO,
      rawDir: mk('pub-raw-'),
      makeAdapter: () => new FakeModelAdapter(),
      now: () => new Date('2026-12-13T00:00:00Z'),
      log: () => undefined,
    });
    expect(summary.runs).toHaveLength(2);
    expect(summary.runs.every((r) => r.tasks.length === 2 && r.tasks.every((t) => t.pass))).toBe(true);
    expect(summary.manifest.taskPackHash).toMatch(/^[0-9a-f]{64}$/);
    const out = mk('pub-out-');
    writePublished(out, summary);
    expect(checkPublished(out)).toBe('');
    const md = readFileSync(join(out, 'SCOREBOARD.md'), 'utf8');
    expect(md).toContain('**Scripted run.**');
    expect(md).toContain('Reproduce: `pnpm --filter @sunday/eval eval:publish -- --config configs/t.json`');
    // A hand edit to the table is caught.
    writeFileSync(join(out, 'SCOREBOARD.md'), md.replace('100.0%', '99.0%'));
    expect(checkPublished(out)).toMatch(/does not match/);
  });

  it('fingerprints checker code, not just task text', () => {
    const base = taskPackHash(TASKS);
    const edited = TASKS.map((t, i) => (i === 0 ? { ...t, check: () => ({ pass: true, notes: '' }) } : t));
    expect(taskPackHash(edited)).not.toBe(base);
    expect(taskPackHash([...TASKS].reverse())).toBe(base);
  });
});

describe('held-out tasks', RUN_TIMEOUT, () => {
  const heldOutModule = `
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
export const TASKS = [{
  id: 'private-secret-fix', title: 'Secret title', prompt: 'Secret prompt', category: 'io', seed: 7,
  setup: (root) => writeFileSync(join(root, 'notes.txt'), 'hello'),
  script: [{ kind: 'tool', tool: 'read_file', args: { path: 'notes.txt' } }],
  check: (_root, transcript) => ({ pass: transcript.some((c) => c.valid), notes: '' }),
}];
`;

  it('refuses a folder inside the repository', async () => {
    await expect(loadHeldOutTasks(join(REPO, 'packages', 'eval'), REPO)).rejects.toThrow(/outside the repository/);
  });

  it('loads tasks from outside the repo and publishes them only under opaque ids', async () => {
    const dir = mk('heldout-');
    writeFileSync(join(dir, 'tasks.mjs'), heldOutModule);
    const held = await loadHeldOutTasks(dir, REPO);
    expect(held.map((t) => t.id)).toEqual(['private-secret-fix']);

    const summary = await executeConfig(fakeConfig({ heldOut: true, repeats: 1 }), {
      repoRoot: REPO,
      rawDir: mk('pub-raw-'),
      heldOutTasks: held,
      makeAdapter: () => new FakeModelAdapter(),
      log: () => undefined,
    });
    const json = JSON.stringify(summary);
    expect(json).not.toContain('private-secret-fix');
    expect(json).not.toContain('Secret');
    expect(json).toContain(heldOutId('private-secret-fix'));
    expect(summary.manifest.heldOutTasks).toBe(1);
    const md = renderPublished(summary);
    expect(md).toContain('## Held-out check (leakage)');
    expect(md).not.toContain('Secret');
    // Held-out tasks stay out of the public summary table.
    expect(md).toMatch(/\| fake-scripted \| full \| 1 \| 2 \|/);
  });

  it('rejects a held-out id that duplicates a public task', async () => {
    const dir = mk('heldout-');
    writeFileSync(join(dir, 'tasks.mjs'), heldOutModule.replace('private-secret-fix', 'read-file'));
    await expect(loadHeldOutTasks(dir, REPO)).rejects.toThrow(/duplicates a public task/);
  });
});

describe('committed published tables', () => {
  it('every published/<name>/SCOREBOARD.md matches its summary.json', () => {
    const dirs = readdirSync(PUBLISHED, { withFileTypes: true })
      .filter((d) => d.isDirectory() && existsSync(join(PUBLISHED, d.name, 'summary.json')))
      .map((d) => join(PUBLISHED, d.name));
    expect(dirs.length).toBeGreaterThan(0);
    for (const d of dirs) expect(checkPublished(d)).toBe('');
  });
});

describe('request cap (E10)', RUN_TIMEOUT, () => {
  it('stops before the next task once the cap is reached and marks the run partial', async () => {
    // The scripted adapter reports no request counts, so each task counts its tool calls.
    const config = { ...fakeConfig({ repeats: 2 }), maxRequests: 1 };
    const logs: string[] = [];
    const summary = await executeConfig(config, {
      repoRoot: REPO,
      rawDir: mk('sunday-cap-'),
      makeAdapter: () => new FakeModelAdapter(),
      log: (m) => logs.push(m),
    });
    expect(summary.runs).toHaveLength(1);
    expect(summary.runs[0]!.tasks).toHaveLength(1);
    expect(summary.manifest.stoppedEarly).toBe('request cap of 1 reached');
    expect(summary.manifest.requestsUsed).toBeGreaterThanOrEqual(1);
    expect(renderPublished(summary)).toContain('**Partial run.**');
    expect(logs.some((l) => l.includes('stopped early'))).toBe(true);
  });

  it('a cap large enough for the whole run changes nothing', async () => {
    const summary = await executeConfig({ ...fakeConfig(), maxRequests: 10_000 }, {
      repoRoot: REPO,
      rawDir: mk('sunday-cap-'),
      makeAdapter: () => new FakeModelAdapter(),
      log: () => undefined,
    });
    expect(summary.runs).toHaveLength(2);
    expect(summary.manifest.stoppedEarly).toBeUndefined();
    expect(renderPublished(summary)).not.toContain('Partial run');
  });
});
