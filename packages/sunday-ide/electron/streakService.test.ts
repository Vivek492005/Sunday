/**
 * streakService tests — REAL engine, REAL disk persistence, no mocks.
 *
 * Injection seam: StreakStore/ActivityStore accept a `baseDir` constructor
 * arg (verified in packages/ext-agent/src/engagement/), forwarded by
 * createStreakService — so every test runs against a fresh temp dir instead
 * of the developer's real ~/.sunday/engagement.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createStreakService, activityLevel, rankKeyFor, type StreakService } from './streakService.js';
import {
  StreakStore,
  refreshStreak,
} from '../../ext-agent/src/engagement/streak.js';
import { ActivityStore } from '../../ext-agent/src/engagement/activity.js';

let dir: string;
let svc: StreakService;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sunday-streak-'));
  svc = createStreakService(dir);
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('streakService (real ext-agent engagement engine)', () => {
  it('fresh state: current 0, today not active', () => {
    const info = svc.getStreakInfo();
    expect(info.current).toBe(0);
    expect(info.longest).toBe(0);
    expect(info.todayIsActive).toBe(false);
    expect(info.freezesAvailable).toBe(0);
  });

  it('a completed AI task today starts the streak at 1 and persists to disk', () => {
    svc.recordAgentTaskCompleted();
    const info = svc.getStreakInfo();
    expect(info.current).toBe(1);
    expect(info.longest).toBe(1);
    expect(info.todayIsActive).toBe(true);

    // Persisted: raw files exist in the injected baseDir…
    expect(fs.existsSync(path.join(dir, 'activity.json'))).toBe(true);
    expect(fs.existsSync(path.join(dir, 'streak.json'))).toBe(true);

    // …and a brand-new store pair over the same dir recomputes the same streak.
    const reread = refreshStreak(new StreakStore(dir), new ActivityStore(dir));
    expect(reread.current).toBe(1);
    expect(reread.todayIsActive).toBe(true);

    // A second service instance over the same dir agrees (no in-memory-only state).
    expect(createStreakService(dir).getStreakInfo().current).toBe(1);
  });

  it('a git commit also qualifies the day', () => {
    svc.recordCommitMade();
    const info = svc.getStreakInfo();
    expect(info.current).toBe(1);
    expect(info.todayIsActive).toBe(true);
  });

  it('a test run alone does NOT qualify the day (engine bar: shipped work)', () => {
    svc.recordTestsRan();
    const info = svc.getStreakInfo();
    expect(info.current).toBe(0);
    expect(info.todayIsActive).toBe(false);
  });

  it('30+ minutes of active editing (≤5 min gaps) qualifies the day', () => {
    const t0 = Date.now();
    const fourMin = 4 * 60_000;
    // 9 edits, 4 minutes apart → 32 active minutes accumulated by the tracker.
    for (let k = 0; k <= 8; k++) svc.noteEditActivity(t0 + k * fourMin);
    const info = svc.getStreakInfo();
    expect(info.todayIsActive).toBe(true);
    expect(info.current).toBe(1);
  });

  it('a few minutes of editing does not qualify the day', () => {
    const t0 = Date.now();
    svc.noteEditActivity(t0);
    svc.noteEditActivity(t0 + 2 * 60_000);
    expect(svc.getStreakInfo().todayIsActive).toBe(false);
  });

  it('resetEditActivity drops the in-progress edit session without throwing', () => {
    const t0 = Date.now();
    svc.noteEditActivity(t0);
    svc.resetEditActivity();
    // After a reset, the next edit starts a new session — no minutes credited
    // for the (idle) gap across the reset.
    svc.noteEditActivity(t0 + 60 * 60_000);
    expect(svc.getStreakInfo().todayIsActive).toBe(false);
  });
});

describe('streak panel data', () => {
  const at = (iso: string) => () => new Date(iso);

  it('activity(): one entry per day, oldest first, ending today, with real counts', () => {
    const s = createStreakService(dir, at('2026-12-15T10:00:00'));
    s.recordCommitMade();
    s.recordTestsRan();
    const days = s.activity(84);
    expect(days).toHaveLength(84);
    expect(days[83].day).toBe('2026-12-15');
    expect(days[0].day).toBe('2026-09-23');
    expect(days[83].commits).toBe(1);
    expect(days[83].testsRun).toBe(1);
    expect(days[83].streakDay).toBe(true);
    expect(days[83].level).toBeGreaterThan(0);
    expect(days[82].level).toBe(0);
  });

  it('tests alone light the heatmap but never count as a streak day', () => {
    const s = createStreakService(dir, at('2026-12-15T10:00:00'));
    s.recordTestsRan();
    const today = s.activity(1)[0];
    expect(today.testsRun).toBe(1);
    expect(today.level).toBe(1);
    expect(today.streakDay).toBe(false);
  });

  it('activityLevel grows with shipped work', () => {
    const z = { commits: 0, editMinutes: 0, prsMerged: 0, aiTasks: 0, testsRun: 0 };
    expect(activityLevel(z)).toBe(0);
    expect(activityLevel({ ...z, editMinutes: 30 })).toBe(1);
    expect(activityLevel({ ...z, commits: 2 })).toBe(2);
    expect(activityLevel({ ...z, commits: 4 })).toBe(3);
    expect(activityLevel({ ...z, commits: 5, prsMerged: 1 })).toBe(4);
  });

  it('startVacation(): pauses the streak and charges the yearly allowance', () => {
    const s = createStreakService(dir, at('2026-12-15T10:00:00'));
    expect(s.startVacation(3)).toEqual({ until: '2026-12-17' });
    const info = s.getStreakInfo();
    expect(info.onVacation).toBe(true);
    expect(info.vacationDaysUsed).toBe(3);
    // Over the 14-day allowance: refused with a reason, nothing charged.
    const over = s.startVacation(12);
    expect(over.until).toBeNull();
    expect(over.error).toMatch(/14 vacation days a year/);
    expect(s.getStreakInfo().vacationDaysUsed).toBe(3);
    expect(s.startVacation(0).until).toBeNull();
  });

  it('a vacation day keeps the streak alive across a gap', () => {
    // Active Monday and Tuesday, vacation Wednesday, active Thursday.
    createStreakService(dir, at('2026-12-14T10:00:00')).recordCommitMade();
    const tue = createStreakService(dir, at('2026-12-15T10:00:00'));
    tue.recordCommitMade();
    expect(tue.getStreakInfo().current).toBe(2);
    createStreakService(dir, at('2026-12-16T09:00:00')).startVacation(1);
    const thu = createStreakService(dir, at('2026-12-17T10:00:00'));
    thu.recordCommitMade();
    expect(thu.getStreakInfo().current).toBe(3);
  });

  it('markRiskShown() records today so the reminder shows once a day', () => {
    const s = createStreakService(dir, at('2026-12-15T19:00:00'));
    s.markRiskShown();
    expect(s.getStreakInfo().lastRiskNotifiedDate).toBe('2026-12-15');
  });

  it('currentBonus() follows the gateway tiers (0 below 7 days)', () => {
    const s = createStreakService(dir, at('2026-12-15T10:00:00'));
    expect(s.currentBonus()).toBe(0);
    for (let d = 1; d <= 7; d++) createStreakService(dir, at(`2026-12-${String(8 + d).padStart(2, '0')}T10:00:00`)).recordCommitMade();
    expect(createStreakService(dir, at('2026-12-15T11:00:00')).currentBonus()).toBe(100);
  });
});

describe('streak days are credited when the activity happens', () => {
  it('a commit just before midnight counts even if Sunday is not opened again that day', () => {
    // 23:59 commit on the 14th; the next read is on the 15th.
    createStreakService(dir, () => new Date('2026-12-14T23:59:00')).recordCommitMade();
    const next = createStreakService(dir, () => new Date('2026-12-15T09:00:00'));
    next.recordCommitMade();
    expect(next.getStreakInfo().current).toBe(2);
  });
});

describe('progress(): quests, XP and badges from the same activity', () => {
  it('starts empty and quiet: no XP, no badges, agent not used', () => {
    const p = svc.progress();
    expect(p.quests).toHaveLength(3);
    expect(p.xpToday).toBe(0);
    expect(p.xpTotal).toBe(0);
    expect(p.achievements.every((a) => a.earnedOn === null)).toBe(true);
    expect(p.agentUsedThisSession).toBe(false);
  });

  it('a commit earns XP and the first-commit badge, but does not count as agent use', () => {
    svc.recordCommitMade();
    const p = svc.progress();
    expect(p.xpToday).toBeGreaterThan(0);
    expect(p.xpTotal).toBe(p.xpToday);
    expect(p.achievements.find((a) => a.id === 'first-commit')?.earnedOn).toBe(p.today);
    expect(p.agentUsedThisSession).toBe(false);
  });

  it('a finished agent task marks the session as using the agent', () => {
    svc.recordAgentTaskCompleted();
    const p = svc.progress();
    expect(p.agentUsedThisSession).toBe(true);
    expect(p.achievements.find((a) => a.id === 'hello-agent')?.earnedOn).toBe(p.today);
  });

  it('keeps the ledger next to the streak files', () => {
    svc.recordCommitMade();
    svc.progress();
    expect(fs.existsSync(path.join(dir, 'progress.json'))).toBe(true);
  });
});

describe('league week XP', () => {
  const at = (iso: string) => () => new Date(iso);

  it("weekXp() adds up this week's XP, including today's work not yet in the ledger", () => {
    // Sunday's work belongs to the week before; Monday and Tuesday count.
    createStreakService(dir, at('2026-12-20T10:00:00')).recordCommitMade();
    createStreakService(dir, at('2026-12-21T10:00:00')).recordCommitMade();
    const tue = createStreakService(dir, at('2026-12-22T10:00:00'));
    tue.recordCommitMade();
    const all = tue.weekXp('2026-12-20');
    const week = tue.weekXp('2026-12-21');
    expect(week).toBeGreaterThan(0);
    expect(all).toBeGreaterThan(week);
    expect(tue.weekXp('2026-12-22')).toBeLessThan(week);
    expect(tue.weekXp('2026-12-23')).toBe(0);
  });
});

describe('rank from Test Explorer results', () => {
  const root = path.resolve('/proj');
  const file = path.join(root, 'test_shop.py');

  it('starts at Novice with no points', () => {
    const r = svc.progress().rank;
    expect(r.rank.title).toBe('Novice');
    expect(r.points).toBe(0);
    expect(r.toNext).toBe(100);
  });

  it("a folder's first run is a baseline; then a fixed test and a new passing test earn points", () => {
    svc.recordTestOutcomes(root, [
      { file, name: 'test_total', status: 'passed' },
      { file, name: 'test_discount', status: 'failed' },
    ]);
    expect(svc.progress().rank.points).toBe(0);
    svc.recordTestOutcomes(root, [
      { file, name: 'test_total', status: 'passed' },
      { file, name: 'test_discount', status: 'passed' },
      { file, name: 'test_new', status: 'passed' },
    ]);
    const r = svc.progress().rank;
    expect(r.points).toBe(30);
    expect(r.recent.map((e) => [e.signal, e.test])).toEqual([
      ['first-pass', 'test_new'],
      ['bug-fixed', 'test_discount'],
    ]);
    expect(fs.existsSync(path.join(dir, 'rank.json'))).toBe(true);
  });

  it('a single-test run counts against the same remembered result', () => {
    svc.recordTestOutcomes(root, [{ file, name: 'test_discount', status: 'failed' }]);
    svc.recordTestOutcomes(root, [{ file, name: 'test_discount', status: 'passed' }]);
    expect(svc.progress().rank.points).toBe(20);
  });

  it('matches a test however its path is spelt on Windows', () => {
    const a = rankKeyFor('C:\\Proj', { file: 'C:\\Proj\\Tests\\a.test.ts', name: 'adds' }, 'win32');
    const b = rankKeyFor('c:/proj/', { file: 'tests/A.test.ts', name: 'adds' }, 'win32');
    expect(a).toEqual(b);
    expect(rankKeyFor('c:/proj', { file: 'tests/a.test.ts', name: 'Adds' }, 'win32').key).not.toBe(a.key);
  });
});
