import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { addDaysKey, isStreakDay, zeroDayActivity, type DayActivity } from './activity.js';
import {
  ACHIEVEMENTS,
  ProgressStore,
  QUEST_XP,
  STREAK_DAY_XP,
  XP_RULES,
  dayProgress,
  parseLedger,
  questStatus,
  questsForDay,
} from './progress.js';

const day = (a: Partial<DayActivity>): DayActivity => ({ ...zeroDayActivity(), ...a });

let dir: string;
const NOW = new Date(2026, 11, 17, 15, 0, 0);
const TODAY = '2026-12-17';

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sunday-progress-'));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('daily quests', () => {
  it('gives one easy, one medium and one hard quest, the same all day', () => {
    const q = questsForDay(TODAY);
    expect(q.map((x) => x.level)).toEqual(['easy', 'medium', 'hard']);
    expect(q.map((x) => x.xp)).toEqual([QUEST_XP.easy, QUEST_XP.medium, QUEST_XP.hard]);
    expect(questsForDay(TODAY)).toEqual(q);
  });

  it('changes the quests from day to day', () => {
    const seen = new Set<string>();
    for (let i = 0; i < 30; i++) seen.add(questsForDay(addDaysKey(TODAY, i)).map((q) => q.id).join('|'));
    // 27 possible combinations; a month of days should not all repeat one.
    expect(seen.size).toBeGreaterThan(5);
  });

  it('is done only when every requirement is met, with progress capped at the target', () => {
    const q = { id: 'x', level: 'hard' as const, title: 't', needs: { commits: 2, testsRun: 2 }, xp: 50 };
    const half = questStatus(q, day({ commits: 5, testsRun: 1 }));
    expect(half.done).toBe(false);
    expect(half.progress).toEqual([
      { metric: 'commits', have: 2, need: 2 },
      { metric: 'testsRun', have: 1, need: 2 },
    ]);
    expect(questStatus(q, day({ commits: 2, testsRun: 2 })).done).toBe(true);
  });
});

describe('XP', () => {
  it('pays for shipped work and the streak day, not for opening the app', () => {
    expect(dayProgress(TODAY, day({})).xp).toBe(0);
    // Editing alone earns only the streak-day bonus, once 30 minutes count.
    expect(dayProgress(TODAY, day({ editMinutes: 10 })).xp).toBe(0);
    expect(dayProgress(TODAY, day({ editMinutes: 45 })).xp).toBe(STREAK_DAY_XP);
  });

  it('caps each kind of work per day so repeating it stops paying', () => {
    const quests = questsForDay(TODAY);
    const big = day({ commits: 50, aiTasks: 50, testsRun: 50, prsMerged: 50 });
    const questXp = quests.reduce((n, q) => n + (questStatus(q, big).done ? q.xp : 0), 0);
    const capped =
      XP_RULES.commits.dailyCap * XP_RULES.commits.xp +
      XP_RULES.aiTasks.dailyCap * XP_RULES.aiTasks.xp +
      XP_RULES.testsRun.dailyCap * XP_RULES.testsRun.xp +
      XP_RULES.prsMerged.dailyCap * XP_RULES.prsMerged.xp;
    expect(dayProgress(TODAY, big).xp).toBe(capped + STREAK_DAY_XP + questXp);
    expect(dayProgress(TODAY, big).questsDone).toBe(3);
  });

  it("adds each finished quest's reward to the work XP", () => {
    const easy = questsForDay(TODAY)[0]!;
    const a = day(easy.needs);
    const done = questsForDay(TODAY).filter((q) => questStatus(q, a).done);
    expect(done.map((q) => q.id)).toContain(easy.id);
    const work =
      Math.min(a.commits, XP_RULES.commits.dailyCap) * XP_RULES.commits.xp +
      Math.min(a.aiTasks, XP_RULES.aiTasks.dailyCap) * XP_RULES.aiTasks.xp +
      Math.min(a.testsRun, XP_RULES.testsRun.dailyCap) * XP_RULES.testsRun.xp;
    const expected = work + (isStreakDay(a) ? STREAK_DAY_XP : 0) + done.reduce((n, q) => n + q.xp, 0);
    expect(dayProgress(TODAY, a)).toMatchObject({ xp: expected, questsDone: done.length });
  });
});

describe('ProgressStore', () => {
  it('reports today, totals XP over days, and marks badges earned on the day they are reached', () => {
    const store = new ProgressStore(dir, () => NOW);
    const yesterday = addDaysKey(TODAY, -1);
    const snap = store.snapshot({ [yesterday]: day({ commits: 1 }), [TODAY]: day({ aiTasks: 1 }) }, 2);
    expect(snap.today).toBe(TODAY);
    expect(snap.xpToday).toBe(dayProgress(TODAY, day({ aiTasks: 1 })).xp);
    expect(snap.xpTotal).toBe(snap.xpToday + dayProgress(yesterday, day({ commits: 1 })).xp);
    const byId = Object.fromEntries(snap.achievements.map((a) => [a.id, a]));
    expect(byId['first-commit']?.earnedOn).toBe(TODAY);
    expect(byId['hello-agent']?.earnedOn).toBe(TODAY);
    expect(byId['test-pilot']?.earnedOn).toBeNull();
    expect(byId['one-week']).toMatchObject({ earnedOn: null, have: 2, need: 7 });
    expect(snap.achievements).toHaveLength(ACHIEVEMENTS.length);
  });

  it('keeps XP and badges after the activity store prunes old days', () => {
    const old = addDaysKey(TODAY, -500);
    const first = new ProgressStore(dir, () => NOW).snapshot({ [old]: day({ commits: 3 }) }, 0);
    expect(first.xpTotal).toBeGreaterThan(0);
    // Later the 400-day activity store no longer has that day.
    const later = new ProgressStore(dir, () => NOW).snapshot({}, 0);
    expect(later.xpTotal).toBe(first.xpTotal);
    expect(later.achievements.find((a) => a.id === 'first-commit')?.earnedOn).toBe(TODAY);
  });

  it('keeps the day a badge was first earned', () => {
    new ProgressStore(dir, () => NOW).snapshot({ [TODAY]: day({ commits: 1 }) }, 0);
    const tomorrow = new Date(2026, 11, 18, 10, 0, 0);
    const next = new ProgressStore(dir, () => tomorrow).snapshot({ [TODAY]: day({ commits: 1 }) }, 0);
    expect(next.achievements.find((a) => a.id === 'first-commit')?.earnedOn).toBe(TODAY);
  });

  it('ignores activity dated in the future', () => {
    const snap = new ProgressStore(dir, () => NOW).snapshot({ [addDaysKey(TODAY, 3)]: day({ commits: 9 }) }, 0);
    expect(snap.xpTotal).toBe(0);
  });

  it('adds up the XP from a given day to today, for a league week', () => {
    const store = new ProgressStore(dir, () => NOW);
    const before = addDaysKey(TODAY, -3);
    const monday = addDaysKey(TODAY, -2);
    const tuesday = addDaysKey(TODAY, -1);
    store.snapshot({ [before]: day({ commits: 5 }), [monday]: day({ commits: 1 }), [tuesday]: day({ aiTasks: 2 }), [TODAY]: day({ testsRun: 1 }) }, 0);
    const xp = (d: string, a: Partial<DayActivity>): number => dayProgress(d, day(a)).xp;
    expect(store.xpSince(monday)).toBe(xp(monday, { commits: 1 }) + xp(tuesday, { aiTasks: 2 }) + xp(TODAY, { testsRun: 1 }));
    expect(store.xpSince(TODAY)).toBe(xp(TODAY, { testsRun: 1 }));
    // A day after today, or a malformed key, counts nothing.
    expect(store.xpSince(addDaysKey(TODAY, 1))).toBe(0);
    expect(store.xpSince('last monday')).toBe(0);
  });

  it('survives a damaged ledger file', () => {
    fs.writeFileSync(path.join(dir, 'progress.json'), '{not json');
    const snap = new ProgressStore(dir, () => NOW).snapshot({ [TODAY]: day({ commits: 1 }) }, 0);
    expect(snap.xpTotal).toBe(dayProgress(TODAY, day({ commits: 1 })).xp);
  });
});

describe('parseLedger', () => {
  it('drops malformed days, values and badge dates', () => {
    const l = parseLedger(
      JSON.stringify({
        days: { '2026-12-01': { xp: 40, commits: 2, questsDone: 9 }, nonsense: { xp: 5 }, '2026-12-02': { xp: -3 } },
        earned: { 'first-commit': '2026-12-01', bad: 'yesterday' },
      }),
    );
    expect(l.days['2026-12-01']).toEqual({ xp: 40, commits: 2, aiTasks: 0, testsRun: 0, prsMerged: 0, questsDone: 3 });
    expect(l.days['2026-12-02']?.xp).toBe(0);
    expect(l.days.nonsense).toBeUndefined();
    expect(l.earned).toEqual({ 'first-commit': '2026-12-01' });
  });
});
