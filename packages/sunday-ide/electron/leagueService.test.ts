import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { GatewayCallResult } from './accountManager.js';
import { LeagueService, MAX_WEEK_XP, parseLeagueAnswer, type LeagueCall } from './leagueService.js';

function view(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    joined: true,
    name: 'Vivek',
    tier: { index: 1, name: 'Silver' },
    week: '2026-12-21',
    weekEnds: '2026-12-28',
    xp: 40,
    group: [
      { name: 'Asha', xp: 90, you: false },
      { name: 'Vivek', xp: 40, you: true },
    ],
    moveUp: 0,
    moveDown: 0,
    squad: null,
    ...over,
  };
}

const ok = (body: unknown): GatewayCallResult => ({ ok: true, body });

interface Call {
  method: string;
  route: string;
  body?: Record<string, unknown>;
}

/** A gateway that answers from a queue and records every call. */
function fakeGateway(answers: GatewayCallResult[]): LeagueCall & { calls: Call[] } {
  const calls: Call[] = [];
  const fn: LeagueCall = async (method, route, body) => {
    calls.push({ method, route, ...(body ? { body } : {}) });
    const next = answers.shift();
    if (!next) throw new Error(`unexpected call ${method} ${route}`);
    return next;
  };
  return Object.assign(fn, { calls });
}

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sunday-league-'));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const flag = (): string => path.join(dir, 'league.json');

describe('parseLeagueAnswer', () => {
  it('reads a joined view, a not-joined answer and a squad', () => {
    expect(parseLeagueAnswer({ joined: false })).toEqual({ joined: false });
    const squad = { name: 'Night owls', code: 'AB2CD3EF', members: ['Vivek', 'Asha'], weekXp: 130, goal: 600, celebrations: ['Asha passed 100 XP this week'] };
    const v = parseLeagueAnswer(view({ squad }));
    expect(v).toMatchObject({ name: 'Vivek', tier: { index: 1, name: 'Silver' }, xp: 40, squad });
  });

  it('refuses anything missing, out of range or inconsistent', () => {
    const bad: Array<Record<string, unknown> | null | string> = [
      null,
      'joined',
      { joined: 'yes' },
      view({ name: '' }),
      view({ name: 'x'.repeat(41) }),
      view({ tier: { index: 1, name: 'Gold' } }),
      view({ tier: { index: 9, name: 'Silver' } }),
      view({ week: 'monday' }),
      view({ xp: MAX_WEEK_XP + 1 }),
      view({ xp: 1.5 }),
      view({ moveUp: -1 }),
      view({ group: [] }),
      view({ group: [{ name: 'A', xp: 1, you: false }] }),
      view({ group: [{ name: 'A', xp: 1, you: true }, { name: 'B', xp: 1, you: true }] }),
      view({ squad: { name: 'S', code: 'lower123', members: [], weekXp: 0, goal: 0, celebrations: [] } }),
      view({ squad: { name: 'S', code: 'AB2CD3EF', members: [7], weekXp: 0, goal: 0, celebrations: [] } }),
    ];
    for (const b of bad) expect(parseLeagueAnswer(b)).toBeNull();
  });
});

describe('LeagueService', () => {
  it('signed out: says so and makes no league report', async () => {
    const call = fakeGateway([{ ok: false, error: 'not signed in', signedOut: true }]);
    const s = new LeagueService({ call, weekXp: () => 500, baseDir: dir });
    expect(await s.get()).toEqual({ state: 'signed-out' });
    expect(call.calls).toHaveLength(1);
    expect(fs.existsSync(flag())).toBe(false);
  });

  it('not joined: clears the local flag', async () => {
    fs.writeFileSync(flag(), JSON.stringify({ joined: true }));
    const call = fakeGateway([ok({ joined: false })]);
    const s = new LeagueService({ call, weekXp: () => 500, baseDir: dir });
    expect(await s.get()).toEqual({ state: 'not-joined' });
    expect(s.joinedHere()).toBe(false);
  });

  it('joined: sends this week’s local XP only when it is higher, capped at the weekly maximum', async () => {
    const after = view({ xp: 120, group: [{ name: 'Vivek', xp: 120, you: true }, { name: 'Asha', xp: 90, you: false }] });
    const call = fakeGateway([ok(view()), ok(after)]);
    const weeks: string[] = [];
    const s = new LeagueService({ call, weekXp: (w) => (weeks.push(w), 120), baseDir: dir });
    const st = await s.get();
    expect(weeks).toEqual(['2026-12-21']);
    expect(call.calls[1]).toEqual({ method: 'POST', route: '/leagues/xp', body: { week: '2026-12-21', xp: 120 } });
    expect(st).toMatchObject({ state: 'joined', view: { xp: 120 } });
    expect(s.joinedHere()).toBe(true);

    // Equal or lower local XP (another PC saw more of the week): nothing is sent.
    const quiet = fakeGateway([ok(view({ xp: 120, group: [{ name: 'Vivek', xp: 120, you: true }] }))]);
    await new LeagueService({ call: quiet, weekXp: () => 80, baseDir: dir }).get();
    expect(quiet.calls).toHaveLength(1);

    // A runaway local number is capped before it leaves the PC.
    const capped = fakeGateway([ok(view()), ok(view({ xp: MAX_WEEK_XP, group: [{ name: 'Vivek', xp: MAX_WEEK_XP, you: true }] }))]);
    await new LeagueService({ call: capped, weekXp: () => 99_999, baseDir: dir }).get();
    expect(capped.calls[1]?.body).toEqual({ week: '2026-12-21', xp: MAX_WEEK_XP });
  });

  it('a background report does nothing at all until this PC has joined', async () => {
    const none = fakeGateway([]);
    await new LeagueService({ call: none, weekXp: () => 50, baseDir: dir }).report();
    expect(none.calls).toHaveLength(0);

    fs.writeFileSync(flag(), JSON.stringify({ joined: true }));
    const some = fakeGateway([ok(view({ xp: 50, group: [{ name: 'Vivek', xp: 50, you: true }] }))]);
    await new LeagueService({ call: some, weekXp: () => 50, baseDir: dir }).report();
    expect(some.calls).toEqual([{ method: 'GET', route: '/leagues/me' }]);
  });

  it('join sends only the typed name, then the current XP', async () => {
    const call = fakeGateway([ok(view({ xp: 0, group: [{ name: 'Vivek', xp: 0, you: true }] })), ok(view())]);
    const s = new LeagueService({ call, weekXp: () => 40, baseDir: dir });
    const st = await s.join('Vivek');
    expect(call.calls[0]).toEqual({ method: 'POST', route: '/leagues/join', body: { name: 'Vivek' } });
    expect(Object.keys(call.calls[0]!.body!)).toEqual(['name']);
    expect(call.calls[1]).toEqual({ method: 'POST', route: '/leagues/xp', body: { week: '2026-12-21', xp: 40 } });
    expect(st.state).toBe('joined');
  });

  it('a failed action shows its error over the current state', async () => {
    const call = fakeGateway([
      { ok: false, error: 'no squad has that invite code', signedOut: false, code: 'no_such_squad' },
      ok(view()),
    ]);
    const s = new LeagueService({ call, weekXp: () => 0, baseDir: dir });
    const st = await s.joinSquad(' ab2cd3ef ');
    expect(call.calls[0]).toEqual({ method: 'POST', route: '/squads/join', body: { code: 'AB2CD3EF' } });
    expect(st).toMatchObject({ state: 'joined', error: 'no squad has that invite code' });
  });

  it('leave clears the flag; an unreadable answer is "unavailable", never a guess', async () => {
    fs.writeFileSync(flag(), JSON.stringify({ joined: true }));
    const call = fakeGateway([ok({ joined: false })]);
    const s = new LeagueService({ call, weekXp: () => 0, baseDir: dir });
    expect(await s.leave()).toEqual({ state: 'not-joined' });
    expect(s.joinedHere()).toBe(false);

    const garbage = fakeGateway([ok({ joined: true, name: 'X' })]);
    const g = await new LeagueService({ call: garbage, weekXp: () => 0, baseDir: dir }).get();
    expect(g.state).toBe('unavailable');
  });
});
