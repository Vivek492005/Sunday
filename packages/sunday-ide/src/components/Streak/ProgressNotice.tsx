/**
 * ProgressNotice — a short notice when a daily quest is done, a badge is
 * earned or a rank is reached. Follows the engagement plan's two modes: nothing shows until the
 * agent has been used this session (plain editing is never interrupted),
 * and "Quest and badge notices" in Settings > Personal turns it off.
 *
 * Every snapshot updates the baseline, quiet or not, so a later notice
 * never replays something finished earlier.
 */
import React, { useEffect, useRef, useState } from 'react';
import { streakService, type ProgressOut } from '../../services/streakService';
import { useSetting } from '../../services/useSetting';
import { SHOW_STREAK_PANEL_EVENT } from './StreakPanel';
import { newProgressNotices, noticesAllowed, type ProgressNoticeItem } from './progressRules';

/** How long a notice stays before it goes by itself. */
const NOTICE_MS = 10_000;

const NOTICE_TAB = { quest: 'quests', badge: 'badges', rank: 'rank' } as const;
const NOTICE_BUTTON = { quest: 'Show quests', badge: 'Show badges', rank: 'Show rank' } as const;

export function ProgressNotice() {
  const noticesOn = useSetting('progressNotices');
  const settingRef = useRef(noticesOn);
  settingRef.current = noticesOn;
  const prev = useRef<ProgressOut | null>(null);
  const [queue, setQueue] = useState<ProgressNoticeItem[]>([]);

  useEffect(() => {
    let live = true;
    const load = async (): Promise<void> => {
      try {
        const next = await streakService.progress();
        if (!live) return;
        const found = newProgressNotices(prev.current, next);
        prev.current = next;
        if (found.length > 0 && noticesAllowed(next, settingRef.current)) {
          setQueue((q) => [...q, ...found.filter((n) => !q.some((x) => x.key === n.key))].slice(-3));
        }
      } catch {
        // Engagement is decorative: a failed read shows nothing.
      }
    };
    void load();
    const onChanged = (): void => void load();
    window.addEventListener('sunday:streak:changed', onChanged);
    const api = (window as unknown as { sunday?: { streak?: { onChanged?: (cb: () => void) => () => void } } }).sunday;
    const offMain = api?.streak?.onChanged?.(onChanged);
    return () => {
      live = false;
      window.removeEventListener('sunday:streak:changed', onChanged);
      offMain?.();
    };
  }, []);

  const current = queue[0];
  useEffect(() => {
    if (!current) return;
    const t = window.setTimeout(() => setQueue((q) => q.slice(1)), NOTICE_MS);
    return () => window.clearTimeout(t);
  }, [current]);

  if (!current) return null;
  return (
    <div className="sunday-streak-toast progress" role="status" data-progress-notice={current.kind}>
      <span className="text">{current.text}</span>
      <button
        className="sunday-btn"
        onClick={() => {
          setQueue([]);
          window.dispatchEvent(
            new CustomEvent(SHOW_STREAK_PANEL_EVENT, { detail: { tab: NOTICE_TAB[current.kind] } }),
          );
        }}
      >
        {NOTICE_BUTTON[current.kind]}
      </button>
      <button className="sunday-btn ghost" aria-label="Dismiss" onClick={() => setQueue((q) => q.slice(1))}>
        ✕
      </button>
    </div>
  );
}
