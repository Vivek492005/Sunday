/**
 * StreakPanel — opened from the 🔥 status-bar pill (or the command palette).
 *
 * Shows the real streak state from the main process (ext-agent engine):
 * current and longest streak, freezes, the next request-bonus milestone, a
 * 12-week activity heatmap, and vacation mode (14 days a year). Nothing here
 * is invented: every number comes from ~/.sunday/engagement.
 *
 * Design rule from the engagement plan: reward shipped work, not app opens.
 * The heatmap weighs commits, merged PRs and agent tasks over editing time,
 * and test runs light a cell without counting as a streak day.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { streakService, type ActivityDayOut, type StreakInfoOut } from '../../services/streakService';
import './streak.css';

export const SHOW_STREAK_PANEL_EVENT = 'sunday:show-streak-panel';

const WEEKS = 12;
const VACATION_CHOICES = [1, 3, 7];
const VACATION_DAYS_PER_YEAR = 14;
const FREEZE_EVERY = 7;
const MAX_FREEZES = 3;

function prettyDay(key: string): string {
  const [y, m, d] = key.split('-').map(Number);
  if (!y || !m || !d) return key;
  return new Date(y, m - 1, d).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
}

function describeDay(a: ActivityDayOut): string {
  const parts: string[] = [];
  if (a.commits) parts.push(`${a.commits} commit${a.commits === 1 ? '' : 's'}`);
  if (a.prsMerged) parts.push(`${a.prsMerged} PR${a.prsMerged === 1 ? '' : 's'} merged`);
  if (a.aiTasks) parts.push(`${a.aiTasks} agent task${a.aiTasks === 1 ? '' : 's'}`);
  if (a.testsRun) parts.push(`${a.testsRun} test run${a.testsRun === 1 ? '' : 's'}`);
  if (a.editMinutes) parts.push(`${a.editMinutes} min editing`);
  const what = parts.length ? parts.join(', ') : 'no activity';
  return `${prettyDay(a.day)}: ${what}${a.streakDay ? ' · streak day' : ''}`;
}

export function StreakPanel() {
  const [open, setOpen] = useState(false);
  const [info, setInfo] = useState<StreakInfoOut | null>(null);
  const [days, setDays] = useState<ActivityDayOut[]>([]);
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const [i, d] = await Promise.all([streakService.get(), streakService.activity(WEEKS * 7)]);
      setInfo(i);
      setDays(d);
    } catch {
      setInfo(null);
    }
  }, []);

  useEffect(() => {
    const onShow = () => {
      setMessage(null);
      setOpen(true);
      void load();
    };
    window.addEventListener(SHOW_STREAK_PANEL_EVENT, onShow);
    return () => window.removeEventListener(SHOW_STREAK_PANEL_EVENT, onShow);
  }, [load]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [open]);

  if (!open) return null;

  const takeVacation = async (n: number) => {
    setBusy(true);
    try {
      const r = await streakService.startVacation(n);
      if (r.until) {
        setMessage({ kind: 'ok', text: `Vacation on until ${prettyDay(r.until)}. Your streak is paused, not lost.` });
        window.dispatchEvent(new CustomEvent('sunday:streak:changed'));
      } else {
        setMessage({ kind: 'error', text: r.error ?? 'Could not start vacation.' });
      }
      await load();
    } finally {
      setBusy(false);
    }
  };

  const vacationLeft = info ? Math.max(0, VACATION_DAYS_PER_YEAR - (info.vacationYear === new Date().getFullYear() ? info.vacationDaysUsed : 0)) : 0;

  let status = '';
  if (info) {
    if (info.onVacation) status = `On vacation until ${prettyDay(info.vacationUntil)}: the streak is paused.`;
    else if (info.todayIsActive) status = 'Today counts. Nice work.';
    else if (info.current > 0) status = 'Today does not count yet: commit, finish an agent task, or edit for 30 minutes.';
    else status = 'Start a streak: commit, finish an agent task, or edit for 30 minutes today.';
  }

  // Columns are weeks (oldest left), rows are days of the week.
  const columns: ActivityDayOut[][] = [];
  for (let i = 0; i < days.length; i += 7) columns.push(days.slice(i, i + 7));
  const activeDays = days.filter((d) => d.streakDay).length;

  return (
    <div className="sunday-modal-backdrop" onClick={() => setOpen(false)} role="presentation">
      <div
        className="sunday-modal sunday-streak-panel"
        role="dialog"
        aria-label="Coding streak"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="sunday-modal-header">
          <div className="title">CODING STREAK</div>
          <button className="sunday-icon-btn" aria-label="Close" onClick={() => setOpen(false)}>
            ✕
          </button>
        </div>
        {!info ? (
          <div className="sunday-streak-body">Streak data is not available.</div>
        ) : (
          <div className="sunday-streak-body">
            <div className="sunday-streak-hero">
              <div className="sunday-streak-count" data-streak-current={info.current}>
                <span aria-hidden="true">🔥</span> {info.current}
                <span className="unit">{info.current === 1 ? 'day' : 'days'}</span>
              </div>
              <div className="sunday-streak-sub">
                Longest {info.longest} · {activeDays} streak day{activeDays === 1 ? '' : 's'} in the last {WEEKS} weeks
              </div>
              <div className={`sunday-streak-status${info.atRisk ? ' risk' : ''}`} data-streak-status>
                {info.atRisk ? `Your ${info.current}-day streak ends at midnight. ` : ''}
                {status}
              </div>
            </div>

            <div className="sunday-streak-stats">
              <div className="stat" title={`You earn one freeze every ${FREEZE_EVERY} days (up to ${MAX_FREEZES}). A freeze covers one missed day automatically.`}>
                <div className="label">Freezes</div>
                <div className="value" data-streak-freezes={info.freezesAvailable}>
                  {'❄'.repeat(info.freezesAvailable) || '—'} <span className="dim">{info.freezesAvailable}/{MAX_FREEZES}</span>
                </div>
              </div>
              <div className="stat" title="Signed-in users get extra free managed requests per day for a 7, 14 and 30-day streak.">
                <div className="label">Next bonus</div>
                <div className="value">
                  {info.nextMilestone
                    ? `+${info.nextMilestone.bonus}/day in ${info.nextMilestone.daysAway} day${info.nextMilestone.daysAway === 1 ? '' : 's'}`
                    : 'Top tier reached'}
                </div>
              </div>
              <div className="stat">
                <div className="label">Vacation left</div>
                <div className="value" data-streak-vacation-left={vacationLeft}>
                  {vacationLeft} of {VACATION_DAYS_PER_YEAR} days
                </div>
              </div>
            </div>

            <div className="sunday-streak-heatmap" role="grid" aria-label={`Activity, last ${WEEKS} weeks`}>
              {columns.map((week, wi) => (
                <div className="col" role="row" key={wi}>
                  {week.map((d) => (
                    <div
                      key={d.day}
                      role="gridcell"
                      className={`cell l${d.level}${d.streakDay ? ' streak' : ''}${d.day === info.todayKey ? ' today' : ''}`}
                      data-day={d.day}
                      data-level={d.level}
                      title={describeDay(d)}
                      aria-label={describeDay(d)}
                    />
                  ))}
                </div>
              ))}
            </div>
            <div className="sunday-streak-legend">
              Less <span className="cell l0" /> <span className="cell l1" /> <span className="cell l2" />
              <span className="cell l3" /> <span className="cell l4" /> More
            </div>

            <div className="sunday-streak-vacation">
              <div className="label">Taking time off? Pause the streak:</div>
              <div className="buttons">
                {VACATION_CHOICES.map((n) => (
                  <button
                    key={n}
                    className="sunday-btn"
                    disabled={busy || n > vacationLeft}
                    data-vacation-days={n}
                    onClick={() => void takeVacation(n)}
                  >
                    {n} day{n === 1 ? '' : 's'}
                  </button>
                ))}
              </div>
              {message && (
                <div className={`sunday-streak-msg ${message.kind}`} role="status">
                  {message.text}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
