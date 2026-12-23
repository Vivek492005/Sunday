/**
 * Sunday IDE — streakService.ts (engagement: streaks in the IDE shell)
 *
 * Thin, crash-proof wrapper over the vscode-free streak engine that already
 * ships in packages/ext-agent/src/engagement/:
 *   - StreakStore / refreshStreak — streak state (~/.sunday/engagement/streak.json)
 *   - ActivityStore / EditActivityTracker — qualifying activity
 *     (~/.sunday/engagement/activity.json)
 *
 * A day qualifies via commit OR completed AI task OR 30+ min active editing
 * OR merged PR (test runs are recorded but never qualify alone — that bar is
 * the engine's own `isStreakDay`, unchanged here).
 *
 * SAFETY CONTRACT: engagement is decorative. No export of this module may
 * ever throw into a caller — every body is wrapped, and getStreakInfo falls
 * back to the engine's own zero state on error.
 */
import {
  StreakStore,
  refreshStreak,
  defaultStreakState,
  setVacationMode,
  markRiskNotified,
  VACATION_MAX_DAYS_PER_YEAR,
  type StreakInfo,
} from '../../ext-agent/src/engagement/streak.js';
import {
  ActivityStore,
  EditActivityTracker,
  isStreakDay,
  localDayKey,
  addDaysKey,
  zeroDayActivity,
  type DayActivity,
} from '../../ext-agent/src/engagement/activity.js';
import { getStreakBonus } from '../../ext-agent/src/engagement/streakBonusTiers.js';
import { ProgressStore, zeroSnapshot, type ProgressSnapshot } from '../../ext-agent/src/engagement/progress.js';
import { RankStore, testKey as rankTestKey, zeroRankSnapshot, type RankSnapshot } from '../../ext-agent/src/engagement/rank.js';
import path from 'node:path';

export type { StreakInfo };

/** Quests, XP and badges, plus whether the agent was used this session. */
export interface ProgressInfo extends ProgressSnapshot {
  /**
   * The engagement plan's two modes: quest and badge notices show only
   * after the agent has been used in this session, so plain editing is
   * never interrupted. The panel shows everything either way.
   */
  agentUsedThisSession: boolean;
  /** Proficiency rank, from Test Explorer results (~/.sunday/engagement/rank.json). */
  rank: RankSnapshot;
}

/** One Test Explorer result, as the rank needs it. */
export interface RankTestResult {
  file: string;
  name: string;
  status: string;
}

/**
 * The key a test is remembered by: its folder and its file relative to it,
 * case-folded on Windows, so the same test matches however the path was
 * spelt.
 */
export function rankKeyFor(root: string, t: Pick<RankTestResult, 'file' | 'name'>, platform: NodeJS.Platform = process.platform): { root: string; key: string } {
  const p = platform === 'win32' ? path.win32 : path.posix;
  const fold = (s: string): string => (platform === 'win32' ? s.replace(/\\/g, '/').toLowerCase() : s);
  const abs = p.resolve(root);
  const rel = p.relative(abs, p.resolve(abs, t.file));
  const r = fold(abs);
  return { root: r, key: rankTestKey(r, fold(rel), t.name) };
}

/** One day of the activity heatmap (oldest first). */
export interface ActivityDay extends DayActivity {
  day: string;
  /** Whether the day counts toward the streak (the engine's own rule). */
  streakDay: boolean;
  /** 0 (nothing) … 4 (a lot), for the heatmap colour. */
  level: 0 | 1 | 2 | 3 | 4;
}

/** Heatmap intensity: shipped work weighs most, editing time least. */
export function activityLevel(a: DayActivity): 0 | 1 | 2 | 3 | 4 {
  const score = a.commits * 3 + a.prsMerged * 4 + a.aiTasks * 2 + a.testsRun + Math.floor(a.editMinutes / 15);
  if (score <= 0) return 0;
  if (score < 3) return 1;
  if (score < 8) return 2;
  if (score < 15) return 3;
  return 4;
}

export interface VacationResult {
  /** Last vacation day (inclusive), or null when refused. */
  until: string | null;
  error?: string;
}

export interface StreakService {
  getStreakInfo(): StreakInfo;
  recordAgentTaskCompleted(): void;
  recordCommitMade(): void;
  recordTestsRan(): void;
  noteEditActivity(atMs?: number): void;
  resetEditActivity(): void;
  /** The last `days` days of activity, oldest first, ending today. */
  activity(days: number): ActivityDay[];
  /** Pause the streak for `days` days starting today (14 per year). */
  startVacation(days: number): VacationResult;
  /** Record that today's "streak at risk" reminder was shown. */
  markRiskShown(): void;
  /** Bonus managed requests/day the current streak earns (gateway tiers). */
  currentBonus(): number;
  /** Today's quests, XP and badges (~/.sunday/engagement/progress.json). */
  progress(): ProgressInfo;
  /** Fold one Test Explorer run in `root` into the rank. */
  recordTestOutcomes(root: string, tests: readonly RankTestResult[]): void;
  /** XP earned from `since` (a YYYY-MM-DD day) to today: a league week's total. */
  weekXp(since: string): number;
}

/**
 * Error-path fallback ONLY: the engine's own zero state (defaultStreakState)
 * plus the StreakInfo view fields at their empty values. These are not
 * fabricated counts — they are exactly what refreshStreak returns for a
 * brand-new user, used solely when the real read unexpectedly throws.
 */
function zeroStreakInfo(): StreakInfo {
  return {
    ...defaultStreakState(new Date().getFullYear()),
    todayKey: '',
    todayIsActive: false,
    onVacation: false,
    atRisk: false,
    nextMilestone: null,
  };
}

/**
 * Build a streak service over one StreakStore + one ActivityStore + one
 * EditActivityTracker fed by that store. `baseDir` is forwarded to both
 * stores (their constructor arg — tests point it at a temp dir; production
 * passes nothing and gets ~/.sunday/engagement).
 */
export function createStreakService(baseDir?: string, now: () => Date = () => new Date()): StreakService {
  const streakStore = new StreakStore(baseDir, now);
  const activityStore = new ActivityStore(baseDir, now);
  const editTracker = new EditActivityTracker(activityStore);
  const progressStore = new ProgressStore(baseDir, now);
  const rankStore = new RankStore(baseDir, now);
  let agentUsed = false;
  // The engine credits a day only when refreshStreak runs on that day after
  // the activity. Refresh right after recording, so a commit at 23:59 just
  // before closing Sunday still counts.
  const refreshNow = (): void => {
    try {
      refreshStreak(streakStore, activityStore, now());
    } catch {
      // decorative
    }
  };
  let lastEditRefresh = 0;

  return {
    getStreakInfo(): StreakInfo {
      try {
        // refreshStreak is idempotent — safe to call on every read.
        return refreshStreak(streakStore, activityStore, now());
      } catch {
        return zeroStreakInfo();
      }
    },
    recordAgentTaskCompleted(): void {
      agentUsed = true;
      try {
        activityStore.recordAITaskCompleted();
        refreshNow();
      } catch {
        // Engagement must never break an agent turn.
      }
    },
    recordCommitMade(): void {
      try {
        activityStore.recordCommit();
        refreshNow();
      } catch {
        // Engagement must never break a commit.
      }
    },
    recordTestsRan(): void {
      try {
        activityStore.recordTestRun();
        refreshNow();
      } catch {
        // Engagement must never break a test run.
      }
    },
    noteEditActivity(atMs?: number): void {
      try {
        if (atMs === undefined) editTracker.noteEdit();
        else editTracker.noteEdit(atMs);
        // Editing minutes can make a streak day too; refresh at most once a minute.
        const t = now().getTime();
        if (t - lastEditRefresh >= 60_000) {
          lastEditRefresh = t;
          refreshNow();
        }
      } catch {
        // Engagement must never break editing.
      }
    },
    resetEditActivity(): void {
      try {
        editTracker.reset();
      } catch {
        // Engagement must never break the editor.
      }
    },
    activity(days: number): ActivityDay[] {
      const n = Math.max(1, Math.min(400, Math.floor(days) || 1));
      let all: Record<string, DayActivity> = {};
      try {
        all = activityStore.load();
      } catch {
        all = {};
      }
      const today = localDayKey(now());
      const out: ActivityDay[] = [];
      for (let i = n - 1; i >= 0; i--) {
        const day = addDaysKey(today, -i);
        const a = { ...zeroDayActivity(), ...(all[day] ?? {}) };
        out.push({ ...a, day, streakDay: isStreakDay(a), level: activityLevel(a) });
      }
      return out;
    },
    startVacation(days: number): VacationResult {
      try {
        const until = setVacationMode(streakStore, days, now());
        if (until) return { until };
        return {
          until: null,
          error: `Choose 1 to ${VACATION_MAX_DAYS_PER_YEAR} days; you get ${VACATION_MAX_DAYS_PER_YEAR} vacation days a year.`,
        };
      } catch (e) {
        return { until: null, error: e instanceof Error ? e.message : String(e) };
      }
    },
    markRiskShown(): void {
      try {
        markRiskNotified(streakStore, now());
      } catch {
        // decorative
      }
    },
    currentBonus(): number {
      try {
        return getStreakBonus(refreshStreak(streakStore, activityStore, now()).current);
      } catch {
        return 0;
      }
    },
    progress(): ProgressInfo {
      try {
        const longest = refreshStreak(streakStore, activityStore, now()).longest;
        return { ...progressStore.snapshot(activityStore.load(), longest), agentUsedThisSession: agentUsed, rank: rankStore.snapshot() };
      } catch {
        return { ...zeroSnapshot(localDayKey(now())), agentUsedThisSession: agentUsed, rank: zeroRankSnapshot() };
      }
    },
    recordTestOutcomes(root: string, tests: readonly RankTestResult[]): void {
      try {
        rankStore.recordTestRun(tests.map((t) => ({ ...rankKeyFor(root, t), status: t.status })));
      } catch {
        // Decorative: a failed rank update never affects the test run.
      }
    },
    weekXp(since: string): number {
      try {
        // Fold the retained activity into the ledger first, then sum it.
        progressStore.snapshot(activityStore.load(), refreshStreak(streakStore, activityStore, now()).longest);
        return progressStore.xpSince(since);
      } catch {
        return 0;
      }
    },
  };
}

/** Production singletons — one store set for the whole main process. */
const singleton = createStreakService();

export const getStreakInfo: StreakService['getStreakInfo'] = singleton.getStreakInfo;
export const recordAgentTaskCompleted: StreakService['recordAgentTaskCompleted'] =
  singleton.recordAgentTaskCompleted;
export const recordCommitMade: StreakService['recordCommitMade'] = singleton.recordCommitMade;
export const recordTestsRan: StreakService['recordTestsRan'] = singleton.recordTestsRan;
export const noteEditActivity: StreakService['noteEditActivity'] = singleton.noteEditActivity;
export const resetEditActivity: StreakService['resetEditActivity'] = singleton.resetEditActivity;
export const streakActivity: StreakService['activity'] = singleton.activity;
export const startStreakVacation: StreakService['startVacation'] = singleton.startVacation;
export const markStreakRiskShown: StreakService['markRiskShown'] = singleton.markRiskShown;
export const currentStreakBonus: StreakService['currentBonus'] = singleton.currentBonus;
export const streakProgress: StreakService['progress'] = singleton.progress;
export const recordTestOutcomes: StreakService['recordTestOutcomes'] = singleton.recordTestOutcomes;
export const streakWeekXp: StreakService['weekXp'] = singleton.weekXp;
/** Current streak length in days (0 on any error). */
export function currentStreakDays(): number {
  return singleton.getStreakInfo().current;
}
