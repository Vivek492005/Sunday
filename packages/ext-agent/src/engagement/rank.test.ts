import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  applyDecay,
  MAX_TESTS,
  parseRankState,
  RANK_SIGNALS,
  RANKS,
  RankStore,
  rankIndex,
  signalsFor,
  testKey,
  type TestOutcome,
} from './rank.js';

const ROOT = 'C:\\proj';
const t = (name: string, status: string, root = ROOT): TestOutcome => ({ key: testKey(root, 'a.test.ts', name), root, status });
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'sunday-rank-'));
const clock = (start: string) => {
  let d = new Date(`${start}T12:00:00`);
  return { now: () => d, set: (day: string) => (d = new Date(`${day}T12:00:00`)) };
};

describe('the ladder', () => {
  it('has seven ranks, each needing about three times the points of the one before', () => {
    expect(RANKS.map((r) => r.title)).toEqual(['Novice', 'Apprentice', 'Coder', 'Developer', 'Craftsman', 'Expert', 'Master']);
    for (let i = 2; i < RANKS.length; i++) expect(RANKS[i]!.min / RANKS[i - 1]!.min).toBe(3);
    expect([0, 99, 100, 299, 300, 24_299, 24_300, 1e9].map(rankIndex)).toEqual([0, 0, 1, 1, 2, 5, 6, 6]);
  });
});

describe('signalsFor', () => {
  const known = { [t('old', 'x').key]: 'passed' as const, [t('broken', 'x').key]: 'failed' as const };

  it('a failing test that passes is a bug fixed; a passing test that fails is a regression', () => {
    expect(signalsFor(known, [t('broken', 'passed'), t('old', 'failed')])).toEqual([
      { signal: 'bug-fixed', key: t('broken', 'x').key },
      { signal: 'regression', key: t('old', 'x').key },
    ]);
  });

  it('a new test in a known folder that passes first time counts; one that fails does not', () => {
    expect(signalsFor(known, [t('new', 'passed'), t('new2', 'failed')])).toEqual([{ signal: 'first-pass', key: t('new', 'x').key }]);
  });

  it("a folder's first run is a baseline: its tests earn nothing", () => {
    expect(signalsFor(known, [t('a', 'passed', 'D:\\other'), t('b', 'passed', 'D:\\other')])).toEqual([]);
    expect(signalsFor({}, [t('a', 'passed')])).toEqual([]);
  });

  it('running the same results again earns nothing, and skipped tests are ignored', () => {
    expect(signalsFor(known, [t('old', 'passed'), t('broken', 'failed'), t('old', 'skipped'), t('new', 'skipped')])).toEqual([]);
  });
});

describe('RankStore', () => {
  it('adds points for a fixed bug and a new passing test, takes them for a regression, never below zero', () => {
    const dir = tmp();
    const c = clock('2026-12-01');
    const store = new RankStore(dir, c.now);
    store.recordTestRun([t('a', 'failed'), t('b', 'passed')]); // baseline
    let snap = store.recordTestRun([t('a', 'passed'), t('c', 'passed')]);
    expect(snap.points).toBe(30);
    expect(snap.recent.map((e) => [e.signal, e.points, e.test])).toEqual([
      ['first-pass', 10, 'c'],
      ['bug-fixed', 20, 'a'],
    ]);
    snap = store.recordTestRun([t('a', 'failed')]);
    expect(snap.points).toBe(28);
    // Kept on disk.
    expect(new RankStore(dir, c.now).snapshot().points).toBe(28);
    const fresh = new RankStore(tmp(), c.now);
    fresh.recordTestRun([t('z', 'passed')]);
    expect(fresh.recordTestRun([t('z', 'failed')]).points).toBe(0);
  });

  it('counts each kind only up to its daily cap, and again the next day', () => {
    const c = clock('2026-12-01');
    const store = new RankStore(tmp(), c.now);
    store.recordTestRun([t('seed', 'passed')]);
    const many = Array.from({ length: 12 }, (_, i) => t(`n${i}`, 'passed'));
    expect(store.recordTestRun(many).points).toBe(RANK_SIGNALS['first-pass'].dailyCap * 10);
    c.set('2026-12-02');
    const more = Array.from({ length: 3 }, (_, i) => t(`m${i}`, 'passed'));
    expect(store.recordTestRun(more).points).toBe(80);
  });

  it('reaches Apprentice at 100 points and says how far Coder is', () => {
    const c = clock('2026-12-01');
    const store = new RankStore(tmp(), c.now);
    store.recordTestRun([t('seed', 'passed')]);
    let day = 1;
    let snap = store.snapshot();
    while (snap.points < 100) {
      c.set(`2026-12-${String(++day).padStart(2, '0')}`);
      snap = store.recordTestRun(Array.from({ length: 5 }, (_, i) => t(`d${day}-${i}`, 'passed')));
    }
    expect(snap.rank.title).toBe('Apprentice');
    expect(snap.next?.title).toBe('Coder');
    expect(snap.toNext).toBe(300 - snap.points);
    expect(snap.progress).toBeCloseTo((snap.points - 100) / 200);
  });

  it('forgets the oldest outcomes past the limit', () => {
    const c = clock('2026-12-01');
    const dir = tmp();
    const store = new RankStore(dir, c.now);
    store.recordTestRun(Array.from({ length: MAX_TESTS + 10 }, (_, i) => t(`x${i}`, 'passed')));
    const saved = JSON.parse(fs.readFileSync(path.join(dir, 'rank.json'), 'utf8')) as { tests: Record<string, string> };
    expect(Object.keys(saved.tests)).toHaveLength(MAX_TESTS);
    expect(saved.tests[t('x0', 'x').key]).toBeUndefined();
    expect(saved.tests[t(`x${MAX_TESTS + 9}`, 'x').key]).toBe('passed');
  });
});

describe('inactivity', () => {
  const base = { ...parseRankState('{}'), points: 1000, lastActive: '2026-01-01' };

  it('takes 10% for each full 30 idle days, once each, and drops a rank at 90', () => {
    expect(applyDecay(base, '2026-01-30').points).toBe(1000);
    const d30 = applyDecay(base, '2026-01-31');
    expect(d30.points).toBe(900);
    expect(applyDecay(d30, '2026-02-15').points).toBe(900);
    const d60 = applyDecay(d30, '2026-03-02');
    expect(d60.points).toBe(810);
    // 90 days: 10% again (810 to 729, a Coder), then one rank down to Apprentice.
    const d90 = applyDecay(d60, '2026-04-01');
    expect(rankIndex(d90.points)).toBe(rankIndex(729) - 1);
    expect(applyDecay(d90, '2026-04-02').points).toBe(d90.points);
  });

  it('the first week back counts new points double', () => {
    const c = clock('2026-12-01');
    const store = new RankStore(tmp(), c.now);
    store.recordTestRun([t('seed', 'passed')]);
    store.recordTestRun([t('a', 'passed')]); // +10 on 12-01
    c.set('2027-01-15'); // 45 days idle: 10% off
    expect(store.snapshot().points).toBe(9);
    const snap = store.recordTestRun([t('b', 'passed')]);
    expect(snap.points).toBe(29);
    expect(snap.comebackUntil).toBe('2027-01-21');
    c.set('2027-01-22');
    expect(store.recordTestRun([t('c', 'passed')]).points).toBe(39);
  });
});

describe('parseRankState', () => {
  it('keeps what is valid and drops the rest', () => {
    const s = parseRankState(JSON.stringify({ points: -5, tests: { a: 'passed', b: 'weird' }, days: { bad: {}, '2026-12-01': { 'bug-fixed': 2, nope: 4 } }, recent: [{ day: '2026-12-01', signal: 'regression', points: -2, test: 'x' }, { day: 'x' }], lastActive: 'never' }));
    expect(s.points).toBe(0);
    expect(s.tests).toEqual({ a: 'passed' });
    expect(s.days).toEqual({ '2026-12-01': { 'bug-fixed': 2 } });
    expect(s.recent).toHaveLength(1);
    expect(s.lastActive).toBeNull();
    expect(parseRankState('not json').points).toBe(0);
  });
});
