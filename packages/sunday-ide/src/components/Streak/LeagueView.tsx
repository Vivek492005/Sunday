/**
 * League tab of the Progress panel: opt-in weekly leagues and squads (E.4).
 *
 * Nothing is fetched until this tab opens, and nothing is shared until the
 * user joins: then only the display name they type and this week's XP total
 * reach Sunday's server (electron/leagueService.ts). Ranks, quests and
 * activity stay on this PC.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { leagueService, type LeagueStateOut } from '../../services/streakService';
import { moveText, rowZone, squadFraction } from './leagueText';

/** When the next league week starts (the gateway's week turns at Monday 00:00 UTC), in local time. */
function weekStart(weekEnds: string): string {
  const d = new Date(`${weekEnds}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return weekEnds;
  return d.toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
}

const SHARED =
  "Shared with Sunday's server: the display name you choose and your XP total for this week. Nothing else: no code, files, prompts or activity details. Leaving deletes your record.";

export function LeagueView() {
  const [s, setS] = useState<LeagueStateOut | null>(null);
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState('');
  const [squadName, setSquadName] = useState('');
  const [code, setCode] = useState('');
  const [copied, setCopied] = useState(false);
  const [confirmLeave, setConfirmLeave] = useState(false);

  const run = useCallback(async (f: () => Promise<LeagueStateOut>) => {
    setBusy(true);
    try {
      setS(await f());
    } catch (e) {
      setS({ state: 'unavailable', error: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    void run(() => leagueService.get());
  }, [run]);

  useEffect(() => {
    if (!confirmLeave) return;
    const t = setTimeout(() => setConfirmLeave(false), 5000);
    return () => clearTimeout(t);
  }, [confirmLeave]);

  if (!s) return <div className="sunday-streak-body">Loading the league…</div>;

  const error = s.state !== 'unavailable' && s.error ? (
    <div className="sunday-league-error" role="alert" data-league-error>
      {s.error}
    </div>
  ) : null;

  if (s.state === 'unavailable') {
    return (
      <div className="sunday-streak-body" data-league-state="unavailable">
        <div className="sunday-streak-hero">
          <div className="sunday-rank-title">Weekly league</div>
          <div className="sunday-streak-sub">{s.error}</div>
        </div>
        <div className="sunday-league-row">
          <button className="sunday-btn ghost" disabled={busy} onClick={() => void run(() => leagueService.get())}>
            Try again
          </button>
        </div>
      </div>
    );
  }

  if (s.state === 'signed-out') {
    return (
      <div className="sunday-streak-body" data-league-state="signed-out">
        <div className="sunday-streak-hero">
          <div className="sunday-rank-title">Weekly league</div>
          <div className="sunday-streak-sub">
            Leagues need a Sunday account, because standings are kept on Sunday&apos;s server. Sign in from the top of
            the window, then open this tab again.
          </div>
        </div>
        {error}
        <div className="sunday-progress-note">{SHARED}</div>
      </div>
    );
  }

  if (s.state === 'not-joined') {
    return (
      <div className="sunday-streak-body" data-league-state="not-joined">
        <div className="sunday-streak-hero">
          <div className="sunday-rank-title">Weekly league</div>
          <div className="sunday-streak-sub">
            Each week you are placed with up to 30 people in your tier and ranked by the XP of your shipped work. The top
            3 move up a tier and the bottom 3 move down. Off until you join.
          </div>
        </div>
        {error}
        <form
          className="sunday-league-row"
          onSubmit={(e) => {
            e.preventDefault();
            void run(() => leagueService.join(name));
          }}
        >
          <input
            className="sunday-league-input"
            data-league-name
            aria-label="Display name"
            placeholder="Display name"
            maxLength={24}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          <button className="sunday-btn" type="submit" data-league-join disabled={busy || !name.trim()}>
            Join league
          </button>
        </form>
        <div className="sunday-progress-note">{SHARED}</div>
      </div>
    );
  }

  const v = s.view;
  const squad = v.squad;
  return (
    <div className="sunday-streak-body" data-league-state="joined">
      <div className="sunday-streak-hero">
        <div className="sunday-rank-title" data-league-tier={v.tier.name}>
          {v.tier.name} league
          <span className="unit">{v.xp} XP this week</span>
        </div>
        <div className="sunday-streak-sub">
          {moveText(v)} Next week starts {weekStart(v.weekEnds)}.
        </div>
      </div>
      {error}
      <div className="sunday-badge-group">
        <div className="label">Your group</div>
        <ol className="sunday-league-group">
          {v.group.map((g, i) => (
            <li
              key={`${i}:${g.name}`}
              className={`row ${rowZone(i, v.group.length, v.moveUp, v.moveDown)}${g.you ? ' you' : ''}`}
              data-league-row={g.you ? 'you' : 'other'}
            >
              <span className="place">{i + 1}</span>
              <span className="name" title={g.name}>
                {g.name}
                {g.you ? <span className="tag">you</span> : null}
              </span>
              <span className="xp">{g.xp} XP</span>
            </li>
          ))}
        </ol>
      </div>
      <div className="sunday-badge-group" data-squad={squad ? 'in' : 'none'}>
        <div className="label">Squad</div>
        {squad ? (
          <div className="sunday-league-squad">
            <div className="head">
              <span className="name">{squad.name}</span>
              <span className="code" data-squad-code={squad.code} title="Invite code">
                {squad.code}
              </span>
              <button
                className="sunday-btn ghost"
                onClick={() => {
                  void navigator.clipboard.writeText(squad.code).then(() => setCopied(true));
                }}
              >
                {copied ? 'Copied' : 'Copy code'}
              </button>
            </div>
            <div className="sunday-rank-bar" aria-hidden="true">
              <span style={{ width: `${Math.round(squadFraction(squad) * 100)}%` }} />
            </div>
            <div className="sunday-streak-sub" data-squad-xp={squad.weekXp}>
              {squad.weekXp} of {squad.goal} XP together this week · {squad.members.join(', ')}
            </div>
            {squad.celebrations.length > 0 ? (
              <ul className="sunday-league-cheers">
                {squad.celebrations.map((c, i) => (
                  <li key={`${i}:${c}`} data-squad-cheer>
                    {c}
                  </li>
                ))}
              </ul>
            ) : null}
            <div className="sunday-league-row">
              <button className="sunday-btn ghost" disabled={busy} onClick={() => void run(() => leagueService.leaveSquad())}>
                Leave squad
              </button>
            </div>
          </div>
        ) : (
          <div className="sunday-league-forms">
            <div className="sunday-streak-sub">
              Team up with up to 10 friends: your XP adds up toward one weekly goal. No one is ranked inside a squad.
            </div>
            <form
              className="sunday-league-row"
              onSubmit={(e) => {
                e.preventDefault();
                void run(() => leagueService.createSquad(squadName));
              }}
            >
              <input
                className="sunday-league-input"
                data-squad-name
                aria-label="Squad name"
                placeholder="Squad name"
                maxLength={24}
                value={squadName}
                onChange={(e) => setSquadName(e.target.value)}
              />
              <button className="sunday-btn" type="submit" data-squad-create disabled={busy || !squadName.trim()}>
                Create squad
              </button>
            </form>
            <form
              className="sunday-league-row"
              onSubmit={(e) => {
                e.preventDefault();
                void run(() => leagueService.joinSquad(code));
              }}
            >
              <input
                className="sunday-league-input code"
                data-squad-join-code
                aria-label="Invite code"
                placeholder="Invite code"
                maxLength={12}
                value={code}
                onChange={(e) => setCode(e.target.value)}
              />
              <button className="sunday-btn ghost" type="submit" data-squad-join disabled={busy || !code.trim()}>
                Join squad
              </button>
            </form>
          </div>
        )}
      </div>
      <div className="sunday-progress-note">{SHARED}</div>
      <div className="sunday-league-row end">
        <button
          className={`sunday-btn ghost${confirmLeave ? ' danger' : ''}`}
          data-league-leave={confirmLeave ? 'confirm' : 'ask'}
          disabled={busy}
          onClick={() => {
            if (!confirmLeave) {
              setConfirmLeave(true);
              return;
            }
            setConfirmLeave(false);
            void run(() => leagueService.leave());
          }}
        >
          {confirmLeave ? 'Leave and delete my record' : 'Leave league'}
        </button>
      </div>
    </div>
  );
}
