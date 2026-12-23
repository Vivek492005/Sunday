/**
 * Streak service (renderer) — typed access to the `window.sunday.streak`
 * bridge (electron/streakService.ts in the main process, over the real
 * ext-agent engagement engine).
 *
 * StreakInfoOut mirrors StreakInfo from
 * packages/ext-agent/src/engagement/streak.ts — the coordinator mirrors this
 * exact shape into electron/preload.ts as the bridge's return type.
 */

import type { LeagueStateOut, ProgressOut } from '../../electron/preload';

export type { LeagueStateOut, ProgressOut };

export interface StreakInfoOut {
  current: number;
  longest: number;
  /** Day key of the most recent counted streak day, '' when never. */
  lastActiveDate: string;
  freezesAvailable: number;
  freezeMilestone: number;
  vacationDaysUsed: number;
  vacationYear: number;
  vacationStart: string;
  vacationUntil: string;
  lastRiskNotifiedDate: string;
  lastMilestoneNotifiedAt: number;
  todayKey: string;
  todayIsActive: boolean;
  onVacation: boolean;
  atRisk: boolean;
  /** Next bonus milestone, or null when at max tier. */
  nextMilestone: { daysAway: number; bonus: number; atDays: number } | null;
}

/** One heatmap day (mirrors electron/streakService.ts ActivityDay). */
export interface ActivityDayOut {
  day: string;
  commits: number;
  editMinutes: number;
  prsMerged: number;
  aiTasks: number;
  testsRun: number;
  streakDay: boolean;
  level: 0 | 1 | 2 | 3 | 4;
}

interface StreakBridge {
  get(): Promise<StreakInfoOut>;
  noteEdit(): Promise<void>;
  activity(days: number): Promise<ActivityDayOut[]>;
  startVacation(days: number): Promise<{ until: string | null; error?: string }>;
  markRiskShown(): Promise<void>;
  progress(): Promise<ProgressOut>;
}

function streakBridge(): StreakBridge {
  const api = (window as unknown as { sunday?: { streak?: StreakBridge } }).sunday;
  if (!api?.streak) {
    throw new Error(
      'Sunday bridge unavailable — the Sunday IDE renderer must run inside the Electron shell (`pnpm dev`).',
    );
  }
  return api.streak;
}

export const streakService = {
  /** Current streak info (recomputed from real activity in the main process). */
  get: (): Promise<StreakInfoOut> => streakBridge().get(),

  /** The last `days` days of activity, oldest first. */
  activity: (days: number): Promise<ActivityDayOut[]> => streakBridge().activity(days),

  /** Pause the streak for `days` days (14 a year). */
  startVacation: (days: number) => streakBridge().startVacation(days),

  /** Record that today's at-risk reminder was shown. */
  markRiskShown: (): Promise<void> => streakBridge().markRiskShown(),

  /** Today's quests, XP and badges, from the same activity as the streak. */
  progress: (): Promise<ProgressOut> => streakBridge().progress(),

  /**
   * Report an editor edit so the main-process EditActivityTracker can accrue
   * active-editing minutes. Fire-and-forget: editing must never fail because
   * engagement bookkeeping did, so errors are swallowed here. On success it
   * dispatches 'sunday:streak:changed' so useStreakInfo() refreshes promptly
   * instead of waiting for its 60s poll.
   */
  noteEdit: async (): Promise<void> => {
    try {
      await streakBridge().noteEdit();
      window.dispatchEvent(new CustomEvent('sunday:streak:changed'));
    } catch {
      // Fire-and-forget by design (see above).
    }
  },
};

interface LeagueBridge {
  get(): Promise<LeagueStateOut>;
  join(name: string): Promise<LeagueStateOut>;
  leave(): Promise<LeagueStateOut>;
  createSquad(name: string): Promise<LeagueStateOut>;
  joinSquad(code: string): Promise<LeagueStateOut>;
  leaveSquad(): Promise<LeagueStateOut>;
}

function leagueBridge(): LeagueBridge {
  const api = (window as unknown as { sunday?: { league?: LeagueBridge } }).sunday;
  if (!api?.league) throw new Error('Sunday bridge unavailable: the league needs the Electron shell.');
  return api.league;
}

/**
 * Opt-in weekly leagues and squads (electron/leagueService.ts). Every call
 * goes to the Sunday gateway only after the user acts in the League tab.
 */
export const leagueService = {
  get: (): Promise<LeagueStateOut> => leagueBridge().get(),
  join: (name: string): Promise<LeagueStateOut> => leagueBridge().join(name),
  leave: (): Promise<LeagueStateOut> => leagueBridge().leave(),
  createSquad: (name: string): Promise<LeagueStateOut> => leagueBridge().createSquad(name),
  joinSquad: (code: string): Promise<LeagueStateOut> => leagueBridge().joinSquad(code),
  leaveSquad: (): Promise<LeagueStateOut> => leagueBridge().leaveSquad(),
};
