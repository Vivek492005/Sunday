/**
 * StreakReminder — one quiet toast a day when today would break the
 * streak. Shown only when the engine reports atRisk and the user has
 * "Streak reminders" on; showing it marks today as reminded, so it never
 * repeats the same day (even after a restart).
 */
import React, { useEffect, useState } from 'react';
import { streakService, type StreakInfoOut } from '../../services/streakService';
import { useSetting } from '../../services/useSetting';
import { SHOW_STREAK_PANEL_EVENT } from './StreakPanel';
import { reminderText, shouldRemind } from './reminderRules';

export function StreakReminder({ info }: { info: StreakInfoOut | null }) {
  const remindersOn = useSetting('streakReminders');
  const [shown, setShown] = useState<StreakInfoOut | null>(null);

  useEffect(() => {
    if (shown || !shouldRemind(info, remindersOn)) return;
    setShown(info);
    void streakService.markRiskShown().catch(() => undefined);
  }, [info, remindersOn, shown]);

  if (!shown) return null;
  return (
    <div className="sunday-streak-toast" role="status" data-streak-reminder>
      <span className="text">{reminderText(shown)}</span>
      <button
        className="sunday-btn"
        onClick={() => {
          setShown(null);
          window.dispatchEvent(new CustomEvent(SHOW_STREAK_PANEL_EVENT));
        }}
      >
        Show streak
      </button>
      <button className="sunday-btn ghost" aria-label="Dismiss" onClick={() => setShown(null)}>
        ✕
      </button>
    </div>
  );
}
