/**
 * StreakPanel — opened from the 🔥 status-bar pill (or the command palette).
 *
 * Tabs over the real engagement state from the main process (ext-agent
 * engine): Streak (current and longest streak, freezes, the next
 * request-bonus milestone, a 12-week heatmap, vacation mode), Quests (the
 * day's three quests and XP), Badges, Rank (proficiency, from the Test
 * Explorer's results) and League (opt-in weekly league and squads, the only
 * tab that talks to Sunday's server; see LeagueView.tsx). Every local number
 * comes from ~/.sunday/engagement.
 *
 * Design rule from the engagement plan: reward shipped work, not app opens.
 * The heatmap weighs commits, merged PRs and agent tasks over editing time,
 * and test runs light a cell without counting as a streak day.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { streakService, type ActivityDayOut, type ProgressOut, type StreakInfoOut } from '../../services/streakService';
import { LeagueView } from './LeagueView';
import './streak.css';

/** Open the panel; `detail.tab` may pick 'quests', 'badges', 'rank' or 'league'. */
export const SHOW_STREAK_PANEL_EVENT = 'sunday:show-streak-panel';

type Tab = 'streak' | 'quests' | 'badges' | 'rank' | 'league';
const TABS: Array<{ id: Tab; label: string }> = [
  { id: 'streak', label: 'Streak' },
  { id: 'quests', label: 'Quests' },
  { id: 'badges', label: 'Badges' },
  { id: 'rank', label: 'Rank' },
  { id: 'league', label: 'League' },
];

const METRIC_LABEL: Record<string, [string, string]> = {
  commits: ['commit', 'commits'],
  aiTasks: ['agent task', 'agent tasks'],
  testsRun: ['passing test run', 'passing test runs'],
};

function questProgressText(q: ProgressOut['quests'][number]): string {
  return q.progress
    .map((p) => {
      const [one, many] = METRIC_LABEL[p.metric] ?? [p.metric, p.metric];
      return `${p.have}/${p.need} ${p.need === 1 ? one : many}`;
    })
    .join(' · ');
}

function questFraction(q: ProgressOut['quests'][number]): number {
  const total = q.progress.reduce((n, p) => n + p.need, 0);
  return total ? q.progress.reduce((n, p) => n + Math.min(p.have, p.need), 0) / total : 0;
}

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
  const [tab, setTab] = useState<Tab>('streak');
  const [progress, setProgress] = useState<ProgressOut | null>(null);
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
    try {
      setProgress(await streakService.progress());
    } catch {
      setProgress(null);
    }
  }, []);

  useEffect(() => {
    const onShow = (e: Event) => {
      const want = (e as CustomEvent<{ tab?: Tab } | undefined>).detail?.tab;
      setTab(want && TABS.some((t) => t.id === want) ? want : 'streak');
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
        aria-label="Progress"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="sunday-modal-header">
          <div className="title">PROGRESS</div>
          <button className="sunday-icon-btn" aria-label="Close" onClick={() => setOpen(false)}>
            ✕
          </button>
        </div>
        <div className="sunday-progress-tabs" role="tablist">
          {TABS.map((t) => (
            <button
              key={t.id}
              role="tab"
              aria-selected={tab === t.id}
              className={`sunday-progress-tab${tab === t.id ? ' active' : ''}`}
              data-progress-tab={t.id}
              onClick={() => setTab(t.id)}
            >
              {t.label}
            </button>
          ))}
        </div>
        {tab === 'quests' ? (
          <QuestsView progress={progress} />
        ) : tab === 'badges' ? (
          <BadgesView progress={progress} />
        ) : tab === 'rank' ? (
          <RankView progress={progress} />
        ) : tab === 'league' ? (
          <LeagueView />
        ) : !info ? (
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

const LEVEL_LABEL = { easy: 'Easy', medium: 'Medium', hard: 'Hard' } as const;

function QuestsView({ progress }: { progress: ProgressOut | null }) {
  if (!progress) return <div className="sunday-streak-body">Quests are not available.</div>;
  return (
    <div className="sunday-streak-body">
      <div className="sunday-streak-stats two">
        <div className="stat">
          <div className="label">XP today</div>
          <div className="value" data-xp-today={progress.xpToday}>{progress.xpToday}</div>
        </div>
        <div className="stat">
          <div className="label">Total XP</div>
          <div className="value" data-xp-total={progress.xpTotal}>{progress.xpTotal}</div>
        </div>
      </div>
      <div className="sunday-quests" aria-label="Today's quests">
        {progress.quests.map((q) => (
          <div key={q.id} className={`sunday-quest${q.done ? ' done' : ''}`} data-quest={q.id} data-done={q.done}>
            <span className="mark" aria-hidden="true">{q.done ? '✓' : ''}</span>
            <div className="main">
              <div className="title">
                {q.title} <span className="level">{LEVEL_LABEL[q.level]}</span>
              </div>
              <div className="bar" aria-hidden="true">
                <span style={{ width: `${Math.round(questFraction(q) * 100)}%` }} />
              </div>
              <div className="sub">{q.done ? 'Done' : questProgressText(q)}</div>
            </div>
            <span className="xp">+{q.xp} XP</span>
          </div>
        ))}
      </div>
      <div className="sunday-progress-note">
        New quests each day. XP comes from shipped work: commits, finished agent tasks and passing test tasks
        (each up to a daily limit), plus 25 for a streak day. Opening Sunday earns nothing.
      </div>
    </div>
  );
}

function BadgesView({ progress }: { progress: ProgressOut | null }) {
  if (!progress) return <div className="sunday-streak-body">Badges are not available.</div>;
  const earned = progress.achievements.filter((a) => a.earnedOn).length;
  const groups: Array<{ tier: 'starter' | 'rare'; label: string }> = [
    { tier: 'starter', label: 'Starter' },
    { tier: 'rare', label: 'Rare' },
  ];
  return (
    <div className="sunday-streak-body">
      <div className="sunday-streak-sub" data-badges-earned={earned}>
        {earned} of {progress.achievements.length} earned
      </div>
      {groups.map((g) => (
        <div key={g.tier} className="sunday-badge-group">
          <div className="label">{g.label}</div>
          <div className="sunday-badges">
            {progress.achievements
              .filter((a) => a.tier === g.tier)
              .map((a) => (
                <div
                  key={a.id}
                  className={`sunday-badge${a.earnedOn ? ' earned' : ''}`}
                  data-badge={a.id}
                  data-earned={!!a.earnedOn}
                >
                  <span className="mark" aria-hidden="true">{a.earnedOn ? '★' : '☆'}</span>
                  <div className="main">
                    <div className="title">{a.title}</div>
                    <div className="sub">
                      {a.description} · {a.earnedOn ? `earned ${prettyDay(a.earnedOn)}` : `${a.have}/${a.need}`}
                    </div>
                  </div>
                </div>
              ))}
          </div>
        </div>
      ))}
    </div>
  );
}

const SIGNAL_LABEL = { 'bug-fixed': 'Fixed', 'first-pass': 'New test', regression: 'Broke' } as const;

function RankView({ progress }: { progress: ProgressOut | null }) {
  const r = progress?.rank;
  if (!r) return <div className="sunday-streak-body">Rank is not available.</div>;
  return (
    <div className="sunday-streak-body">
      <div className="sunday-streak-hero">
        <div className="sunday-rank-title" data-rank={r.rank.id}>
          {r.rank.title}
          <span className="unit">
            {r.points} {r.points === 1 ? 'point' : 'points'}
          </span>
        </div>
        <div className="sunday-rank-bar" aria-hidden="true">
          <span style={{ width: `${Math.round(r.progress * 100)}%` }} />
        </div>
        <div className="sunday-streak-sub" data-rank-next={r.next ? r.toNext : 0}>
          {r.next ? `${r.toNext} to ${r.next.title}` : 'Top rank'}
          {r.comebackUntil ? ` · New points count double until ${prettyDay(r.comebackUntil)}` : ''}
        </div>
      </div>
      <div className="sunday-badge-group">
        <div className="label">Recent</div>
        {r.recent.length === 0 ? (
          <div className="sunday-streak-sub">Nothing yet. Run your tests in the Testing view.</div>
        ) : (
          <div className="sunday-rank-recent">
            {r.recent.slice(0, 8).map((e, i) => (
              <div key={`${e.day}:${e.test}:${i}`} className={`row ${e.signal}`} data-rank-event={e.signal}>
                <span className="pts">{e.points > 0 ? `+${e.points}` : e.points}</span>
                <span className="what">{SIGNAL_LABEL[e.signal]}</span>
                <span className="test" title={e.test}>{e.test}</span>
                <span className="day">{prettyDay(e.day)}</span>
              </div>
            ))}
          </div>
        )}
      </div>
      <div className="sunday-progress-note">
        Points come from the Testing view: +20 when a failing test passes, +10 for a new test that passes on its first
        run, −2 when a passing test fails, each up to a daily limit. A folder&apos;s first run only records its tests.
        Thirty days without points take 10%; ninety take a rank.
      </div>
    </div>
  );
}
