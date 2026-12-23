// sunday-agent — engagement: XP, daily quests and achievements (plan E.2).
//
// Golden rule: reward shipped work, not app opens. Everything here comes
// from the activity the streak engine already records: commits, finished
// agent tasks, test tasks that pass and merged PRs. Opening Sunday earns
// nothing, and editing time counts only through the streak-day bonus.
//
// Quests are a pure function of the date, so they need no state and stay
// the same all day. XP and achievements are recomputed from activity. The
// activity store keeps 400 days, so a small ledger keeps each day's totals
// and the day each badge was earned: XP and badges never go backwards.
//
// Like the rest of engagement, nothing here may throw into a caller.

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { isStreakDay, localDayKey, zeroDayActivity, type DayActivity } from './activity.js';

export type QuestMetric = 'commits' | 'aiTasks' | 'testsRun';
export type QuestLevel = 'easy' | 'medium' | 'hard';

export interface Quest {
  id: string;
  level: QuestLevel;
  title: string;
  /** Every metric listed must reach its number. */
  needs: Partial<Record<QuestMetric, number>>;
  xp: number;
}

export interface QuestStatus extends Quest {
  done: boolean;
  progress: Array<{ metric: QuestMetric; have: number; need: number }>;
}

export const QUEST_XP: Record<QuestLevel, number> = { easy: 20, medium: 30, hard: 50 };

const QUEST_POOLS: Record<QuestLevel, Array<Pick<Quest, 'id' | 'title' | 'needs'>>> = {
  easy: [
    { id: 'commit-1', title: 'Make a commit', needs: { commits: 1 } },
    { id: 'agent-1', title: 'Finish an agent task', needs: { aiTasks: 1 } },
    { id: 'tests-1', title: 'Run a test task that passes', needs: { testsRun: 1 } },
  ],
  medium: [
    { id: 'commit-3', title: 'Make 3 commits', needs: { commits: 3 } },
    { id: 'tests-2', title: 'Pass your tests twice', needs: { testsRun: 2 } },
    { id: 'agent-3', title: 'Finish 3 agent tasks', needs: { aiTasks: 3 } },
  ],
  hard: [
    { id: 'commit-5', title: 'Make 5 commits', needs: { commits: 5 } },
    { id: 'commit-tests', title: 'Commit twice and pass your tests twice', needs: { commits: 2, testsRun: 2 } },
    { id: 'agent-tests', title: 'Finish 5 agent tasks and pass your tests', needs: { aiTasks: 5, testsRun: 1 } },
  ],
};

const LEVELS: QuestLevel[] = ['easy', 'medium', 'hard'];

/** FNV-1a: a stable, well-spread pick for a day. */
function hash(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h;
}

/** The day's three quests (easy, medium, hard): the same all day, new each day. */
export function questsForDay(day: string): Quest[] {
  return LEVELS.map((level) => {
    const pool = QUEST_POOLS[level];
    const q = pool[hash(`${day}:${level}`) % pool.length]!;
    return { ...q, needs: { ...q.needs }, level, xp: QUEST_XP[level] };
  });
}

export function questStatus(q: Quest, a: DayActivity): QuestStatus {
  const progress = (Object.entries(q.needs) as Array<[QuestMetric, number]>).map(([metric, need]) => ({
    metric,
    have: Math.min(a[metric], need),
    need,
  }));
  return { ...q, progress, done: progress.every((p) => p.have >= p.need) };
}

/**
 * XP for one unit of shipped work, and the most units a day can earn, so
 * repeating a small action (an empty commit, a one-word agent message)
 * stops paying.
 */
export const XP_RULES: Record<'commits' | 'prsMerged' | 'aiTasks' | 'testsRun', { xp: number; dailyCap: number }> = {
  commits: { xp: 10, dailyCap: 10 },
  prsMerged: { xp: 50, dailyCap: 3 },
  aiTasks: { xp: 5, dailyCap: 10 },
  testsRun: { xp: 15, dailyCap: 4 },
};

/** A day that counts toward the streak. */
export const STREAK_DAY_XP = 25;

/** One day's totals, as kept in the ledger. */
export interface DayProgress {
  xp: number;
  commits: number;
  aiTasks: number;
  testsRun: number;
  prsMerged: number;
  questsDone: number;
}

export function dayProgress(day: string, a: DayActivity): DayProgress {
  let xp = 0;
  for (const [key, rule] of Object.entries(XP_RULES) as Array<[keyof typeof XP_RULES, { xp: number; dailyCap: number }]>) {
    xp += Math.min(Math.max(0, a[key]), rule.dailyCap) * rule.xp;
  }
  if (isStreakDay(a)) xp += STREAK_DAY_XP;
  const quests = questsForDay(day).map((q) => questStatus(q, a));
  let questsDone = 0;
  for (const q of quests) {
    if (q.done) {
      questsDone += 1;
      xp += q.xp;
    }
  }
  return { xp, commits: a.commits, aiTasks: a.aiTasks, testsRun: a.testsRun, prsMerged: a.prsMerged, questsDone };
}

export interface Totals {
  xp: number;
  commits: number;
  aiTasks: number;
  testsRun: number;
  prsMerged: number;
  questsDone: number;
  /** Days on which all three quests were done. */
  fullQuestDays: number;
  longestStreak: number;
}

export type AchievementTier = 'starter' | 'rare';

interface AchievementDef {
  id: string;
  tier: AchievementTier;
  title: string;
  description: string;
  metric: keyof Totals;
  need: number;
}

/**
 * Starter badges are reachable on day one; rare ones take weeks. Badges are
 * recognition only: they unlock nothing, because every Sunday feature is
 * already available to everyone.
 */
export const ACHIEVEMENTS: readonly AchievementDef[] = [
  { id: 'first-commit', tier: 'starter', title: 'First commit', description: 'Commit from Sunday', metric: 'commits', need: 1 },
  { id: 'hello-agent', tier: 'starter', title: 'Hello, agent', description: 'Finish your first agent task', metric: 'aiTasks', need: 1 },
  { id: 'test-pilot', tier: 'starter', title: 'Test pilot', description: 'Run a test task that passes', metric: 'testsRun', need: 1 },
  { id: 'first-quest', tier: 'starter', title: 'Quest done', description: 'Finish a daily quest', metric: 'questsDone', need: 1 },
  { id: 'one-week', tier: 'rare', title: 'One week', description: 'Reach a 7-day streak', metric: 'longestStreak', need: 7 },
  { id: 'marathoner', tier: 'rare', title: 'Marathoner', description: 'Reach a 30-day streak', metric: 'longestStreak', need: 30 },
  { id: 'hundred-commits', tier: 'rare', title: 'Hundred commits', description: 'Make 100 commits', metric: 'commits', need: 100 },
  { id: 'agent-regular', tier: 'rare', title: 'Agent regular', description: 'Finish 50 agent tasks', metric: 'aiTasks', need: 50 },
  { id: 'green-suite', tier: 'rare', title: 'Green suite', description: 'Pass your tests 100 times', metric: 'testsRun', need: 100 },
  { id: 'full-house', tier: 'rare', title: 'Full house', description: 'Finish all three quests on 7 days', metric: 'fullQuestDays', need: 7 },
];

export interface AchievementStatus {
  id: string;
  tier: AchievementTier;
  title: string;
  description: string;
  /** Day key it was first earned, or null. */
  earnedOn: string | null;
  have: number;
  need: number;
}

export interface ProgressSnapshot {
  today: string;
  quests: QuestStatus[];
  xpToday: number;
  xpTotal: number;
  achievements: AchievementStatus[];
}

interface Ledger {
  version: 1;
  days: Record<string, DayProgress>;
  earned: Record<string, string>;
}

const DAY_KEY = /^\d{4}-\d{2}-\d{2}$/;

function emptyLedger(): Ledger {
  return { version: 1, days: {}, earned: {} };
}

function num(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0;
}

/** Parse a ledger file, dropping anything malformed instead of failing. */
export function parseLedger(raw: string): Ledger {
  const out = emptyLedger();
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return out;
  }
  if (!data || typeof data !== 'object') return out;
  const d = data as { days?: unknown; earned?: unknown };
  if (d.days && typeof d.days === 'object') {
    for (const [day, v] of Object.entries(d.days as Record<string, unknown>)) {
      if (!DAY_KEY.test(day) || !v || typeof v !== 'object') continue;
      const p = v as Record<string, unknown>;
      out.days[day] = {
        xp: num(p.xp),
        commits: num(p.commits),
        aiTasks: num(p.aiTasks),
        testsRun: num(p.testsRun),
        prsMerged: num(p.prsMerged),
        questsDone: Math.min(3, num(p.questsDone)),
      };
    }
  }
  if (d.earned && typeof d.earned === 'object') {
    for (const [id, day] of Object.entries(d.earned as Record<string, unknown>)) {
      if (typeof day === 'string' && DAY_KEY.test(day)) out.earned[id] = day;
    }
  }
  return out;
}

export function zeroSnapshot(today: string): ProgressSnapshot {
  return {
    today,
    quests: questsForDay(today).map((q) => questStatus(q, zeroDayActivity())),
    xpToday: 0,
    xpTotal: 0,
    achievements: ACHIEVEMENTS.map((a) => ({ ...a, earnedOn: null, have: 0, need: a.need })),
  };
}

/** Ledger of daily totals and earned badges: ~/.sunday/engagement/progress.json. */
export class ProgressStore {
  constructor(
    private readonly baseDir?: string,
    private readonly now: () => Date = () => new Date(),
  ) {}

  private file(): string {
    const dir = this.baseDir ?? path.join(os.homedir(), '.sunday', 'engagement');
    return path.join(dir, 'progress.json');
  }

  private load(): Ledger {
    try {
      return parseLedger(fs.readFileSync(this.file(), 'utf8'));
    } catch {
      return emptyLedger();
    }
  }

  private save(ledger: Ledger): void {
    try {
      const f = this.file();
      fs.mkdirSync(path.dirname(f), { recursive: true });
      const tmp = `${f}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(ledger), 'utf8');
      fs.renameSync(tmp, f);
    } catch {
      // Decorative: a failed write only means the next read recomputes.
    }
  }

  /**
   * Fold the retained activity into the ledger and report today's quests,
   * XP and badges. Retained activity is the truth for the days it covers;
   * the ledger supplies days the activity store has already pruned.
   */
  snapshot(activity: Record<string, DayActivity>, longestStreak: number): ProgressSnapshot {
    const today = localDayKey(this.now());
    try {
      const ledger = this.load();
      const before = JSON.stringify(ledger);
      for (const [day, a] of Object.entries(activity)) {
        if (!DAY_KEY.test(day) || day > today) continue;
        ledger.days[day] = dayProgress(day, { ...zeroDayActivity(), ...a });
      }

      const totals: Totals = {
        xp: 0, commits: 0, aiTasks: 0, testsRun: 0, prsMerged: 0, questsDone: 0, fullQuestDays: 0,
        longestStreak: Math.max(0, longestStreak),
      };
      for (const p of Object.values(ledger.days)) {
        totals.xp += p.xp;
        totals.commits += p.commits;
        totals.aiTasks += p.aiTasks;
        totals.testsRun += p.testsRun;
        totals.prsMerged += p.prsMerged;
        totals.questsDone += p.questsDone;
        if (p.questsDone >= 3) totals.fullQuestDays += 1;
      }

      const achievements = ACHIEVEMENTS.map((def): AchievementStatus => {
        const have = totals[def.metric];
        if (have >= def.need && !ledger.earned[def.id]) ledger.earned[def.id] = today;
        return {
          id: def.id,
          tier: def.tier,
          title: def.title,
          description: def.description,
          earnedOn: ledger.earned[def.id] ?? null,
          have: Math.min(have, def.need),
          need: def.need,
        };
      });

      if (JSON.stringify(ledger) !== before) this.save(ledger);
      const todayActivity = { ...zeroDayActivity(), ...(activity[today] ?? {}) };
      return {
        today,
        quests: questsForDay(today).map((q) => questStatus(q, todayActivity)),
        xpToday: ledger.days[today]?.xp ?? 0,
        xpTotal: totals.xp,
        achievements,
      };
    } catch {
      return zeroSnapshot(today);
    }
  }

  /**
   * XP earned on `since` and every later day up to today, from the ledger.
   * Call snapshot() first so the retained activity is folded in. Used for a
   * league week (E.4): the weekly total is the only number that leaves the PC.
   */
  xpSince(since: string): number {
    if (!DAY_KEY.test(since)) return 0;
    const today = localDayKey(this.now());
    let xp = 0;
    for (const [day, p] of Object.entries(this.load().days)) {
      if (day >= since && day <= today) xp += p.xp;
    }
    return xp;
  }
}
