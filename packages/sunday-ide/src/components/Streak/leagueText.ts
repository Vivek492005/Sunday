/**
 * Small pure helpers for the League tab (StreakPanel.tsx): what the week's
 * end does to the group, and how each row is marked. Kept apart so the
 * wording and the zones are unit-tested without a window.
 */
import type { LeagueSquadOut, LeagueViewOut } from '../../../electron/preload';

/** One line on what happens when the week ends. */
export function moveText(v: Pick<LeagueViewOut, 'moveUp' | 'moveDown'>): string {
  const up = v.moveUp > 0 ? `the top ${v.moveUp} move up` : '';
  const down = v.moveDown > 0 ? `the bottom ${v.moveDown} move down` : '';
  if (up && down) return `When the week ends, ${up} and ${down}.`;
  if (up) return `When the week ends, ${up}.`;
  if (down) return `When the week ends, ${down}.`;
  return 'Fewer than 6 people in this group, so no one moves this week.';
}

/** 'up' or 'down' for rows in a moving zone (row is 0-based in standing order). */
export function rowZone(row: number, size: number, moveUp: number, moveDown: number): 'up' | 'down' | '' {
  if (row < moveUp) return 'up';
  if (moveDown > 0 && row >= size - moveDown && row >= moveUp) return 'down';
  return '';
}

/** How far the squad is toward its weekly goal, 0–1. */
export function squadFraction(s: Pick<LeagueSquadOut, 'weekXp' | 'goal'>): number {
  return s.goal > 0 ? Math.min(1, Math.max(0, s.weekXp / s.goal)) : 0;
}
