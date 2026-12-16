/**
 * When to show the "streak at risk" reminder. The engagement engine already
 * decides atRisk (streak long enough, no activity yet today, evening, not
 * reminded today, not on vacation); the user's setting can only turn it off.
 */
import type { StreakInfoOut } from '../../services/streakService';

export function shouldRemind(info: StreakInfoOut | null, remindersOn: boolean): boolean {
  return remindersOn !== false && !!info && info.atRisk === true && info.current > 0;
}

export function reminderText(info: StreakInfoOut): string {
  const days = `${info.current}-day streak`;
  return `Your ${days} ends at midnight. A commit, a finished agent task or 30 minutes of editing keeps it going.`;
}
