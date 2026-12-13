// E7: intervals, profiles and the paired Sunday-vs-bare table on the scoreboard.
import { describe, expect, it } from 'vitest';
import { buildModelQualityFeed } from '../routerFeed.js';
import {
  buildScoreboard,
  compareAblations,
  compareProfiles,
  renderScoreboard,
  type EvalProfile,
  type ScoreboardRun,
} from '../scoreboard.js';

const N = 20;
function run(model: string, profile: EvalProfile, passes: (i: number) => boolean): ScoreboardRun {
  return {
    model,
    profile,
    adapter: 'live',
    packVersion: 3,
    startedAt: '2026-12-13T00:00:00.000Z',
    tasks: Array.from({ length: N }, (_, i) => ({
      taskId: `t${i}`,
      pass: passes(i),
      toolReliability: 1,
      durationMs: 100,
    })),
  };
}

describe('scoreboard intervals', () => {
  it('uses Wilson for a single run and a task bootstrap with repeats', () => {
    const [one] = buildScoreboard([run('m', 'full', (i) => i < 10)]);
    expect(one.ciMethod).toBe('wilson');
    expect(one.distinctTasks).toBe(N);
    expect(one.passRateCI.low).toBeLessThan(0.5);
    expect(one.passRateCI.high).toBeGreaterThan(0.5);

    const rep = [1, 2, 3].map(() => run('m', 'full', (i) => i < 10));
    const [many] = buildScoreboard(rep);
    expect(many.ciMethod).toBe('wilson+task-bootstrap');
    expect(many.distinctTasks).toBe(N);
    expect(many.total).toBe(3 * N);
  });

  it('excludes component checks from the interval sample', () => {
    const r = run('m', 'full', () => true);
    r.tasks.push({ taskId: 'c', kind: 'component', pass: true, toolReliability: 1, durationMs: 1 });
    expect(buildScoreboard([r])[0].distinctTasks).toBe(N);
  });
});

describe('Sunday vs bare', () => {
  const runs = [
    run('m', 'full', (i) => i < 18),
    run('m', 'bare', (i) => i < 6),
    run('only-full', 'full', () => true),
  ];

  it('scores profiles separately and pairs them by task', () => {
    const scores = buildScoreboard(runs);
    expect(scores.map((s) => `${s.model}/${s.profile}`).sort()).toEqual([
      'm/bare',
      'm/full',
      'only-full/full',
    ]);
    const [c] = compareProfiles(runs);
    expect(compareProfiles(runs)).toHaveLength(1);
    expect(c.model).toBe('m');
    expect(c.diff).toBeCloseTo(0.6, 10);
    expect(c.significant).toBe(true);
  });

  it('prints a verdict only when the interval excludes zero', () => {
    const md = renderScoreboard(buildScoreboard(runs), {
      generatedAt: 'x',
      comparisons: compareProfiles(runs),
    });
    expect(md).toContain('## Sunday vs bare (paired)');
    expect(md).toMatch(/\| m \| 20 \| 90\.0% \| 30\.0% \| \+60\.0 pts \|.*Sunday better \|/);

    const tie = [run('m', 'full', (i) => i % 2 === 0), run('m', 'bare', (i) => i % 2 === 1)];
    const md2 = renderScoreboard(buildScoreboard(tie), { generatedAt: 'x', comparisons: compareProfiles(tie) });
    expect(md2).toContain('no clear difference');
    expect(md2).not.toContain('Sunday better');
  });

  it('keeps bare scores out of the router feed', () => {
    const feed = buildModelQualityFeed(buildScoreboard(runs), 'x');
    expect(feed.entries.map((e) => e.model).sort()).toEqual(['m', 'only-full']);
  });
});

describe('E3 profile plumbing', () => {
  it('starts the daemon as an eval run with the chosen profile', async () => {
    const { daemonEnvFor, LiveBaselineAdapter } = await import('../adapters.js');
    expect(daemonEnvFor('bare', { PATH: 'p' })).toEqual({ PATH: 'p', SUNDAY_EVAL: '1', SUNDAY_EVAL_PROFILE: 'bare' });
    expect(daemonEnvFor('full', {}).SUNDAY_EVAL_PROFILE).toBe('full');
    expect(daemonEnvFor('full', { SUNDAY_EVAL_ABLATE: 'firewall' }).SUNDAY_EVAL_ABLATE).toBeUndefined();
    expect(daemonEnvFor('no-guards', {})).toEqual({ SUNDAY_EVAL: '1', SUNDAY_EVAL_PROFILE: 'full', SUNDAY_EVAL_ABLATE: 'firewall,taint' });
    expect(daemonEnvFor('no-fallback', {}).SUNDAY_EVAL_ABLATE).toBe('fallback');
    expect(new LiveBaselineAdapter('x').profile).toBe('full');
    expect(new LiveBaselineAdapter('x', { profile: 'bare' }).profile).toBe('bare');
  });

  it('accepts only full or bare on the command line', async () => {
    // From adapters, not live-baseline: importing that script runs it.
    const { parseProfile } = await import('../adapters.js');
    expect(parseProfile(undefined)).toBe('full');
    expect(parseProfile('bare')).toBe('bare');
    expect(parseProfile('no-taint')).toBe('no-taint');
    expect(() => parseProfile('none')).toThrow(/must be one of full, bare, no-firewall/);
  });
});

describe('Ablations (E4)', () => {
  const runs = [
    run('m', 'full', (i) => i < 18),
    run('m', 'no-firewall', (i) => i < 17),
    run('m', 'no-guards', (i) => i < 4),
    run('m', 'bare', (i) => i < 6),
  ];

  it('pairs each ablated variant with full, and leaves bare to compareProfiles', () => {
    const a = compareAblations(runs);
    expect(a.map((x) => x.variant)).toEqual(['no-firewall', 'no-guards']);
    expect(a[0].significant).toBe(false);
    expect(a[1].diff).toBeCloseTo(0.7, 10);
    expect(a[1].significant).toBe(true);
  });

  it('renders an ablation table and keeps ablated scores out of the router feed', () => {
    const md = renderScoreboard(buildScoreboard(runs), { generatedAt: 'x', ablations: compareAblations(runs) });
    expect(md).toContain('## Ablations (paired, vs full)');
    expect(md).toMatch(/\| m \| guards \| 20 \| 90\.0% \| 20\.0% \| \+70\.0 pts \|.*layer helps \|/);
    expect(md).toMatch(/\| m \| firewall \|.*no clear difference \|/);
    const feed = buildModelQualityFeed(buildScoreboard(runs), 'x');
    expect(feed.entries.map((x) => x.model)).toEqual(['m']);
    expect(feed.entries).toHaveLength(1);
  });
});
