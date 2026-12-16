import { describe, expect, it } from 'vitest';
import { reminderText, shouldRemind } from './reminderRules';
import type { StreakInfoOut } from '../../services/streakService';

const base: StreakInfoOut = {
  current: 5, longest: 9, lastActiveDate: '2026-12-14', freezesAvailable: 1, freezeMilestone: 7,
  vacationDaysUsed: 0, vacationYear: 2026, vacationStart: '', vacationUntil: '', lastRiskNotifiedDate: '',
  lastMilestoneNotifiedAt: 0, todayKey: '2026-12-15', todayIsActive: false, onVacation: false, atRisk: true,
  nextMilestone: { daysAway: 2, bonus: 100, atDays: 7 },
};

describe('shouldRemind', () => {
  it('reminds when the engine says the streak is at risk', () => {
    expect(shouldRemind(base, true)).toBe(true);
  });
  it('never reminds when the user turned reminders off', () => {
    expect(shouldRemind(base, false)).toBe(false);
  });
  it('follows the engine: no reminder when not at risk', () => {
    expect(shouldRemind({ ...base, atRisk: false }, true)).toBe(false);
  });
  it('no reminder with no streak or no info', () => {
    expect(shouldRemind({ ...base, current: 0 }, true)).toBe(false);
    expect(shouldRemind(null, true)).toBe(false);
  });
  it('says how long the streak is and how to keep it', () => {
    expect(reminderText(base)).toMatch(/5-day streak/);
    expect(reminderText(base)).toMatch(/commit/);
  });
});
