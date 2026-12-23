import { mkdtempSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  cleanDisplayName,
  GROUP_SIZE,
  LeagueError,
  LeagueStore,
  MAX_WEEK_XP,
  SQUAD_SIZE,
  weekKey,
  type LeagueView,
} from './leagues.js';

let dir: string;
let clock: Date;
const at = (iso: string) => {
  clock = new Date(iso);
};
const store = () => new LeagueStore(dir, () => clock);

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sunday-leagues-'));
  at('2026-12-23T10:00:00Z'); // a Wednesday; the week starts Monday 2026-12-21
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('weekKey', () => {
  it('is the Monday (UTC) that starts the week', () => {
    expect(weekKey(new Date('2026-12-21T00:00:00Z'))).toBe('2026-12-21');
    expect(weekKey(new Date('2026-12-27T23:59:59Z'))).toBe('2026-12-21');
    expect(weekKey(new Date('2026-12-28T00:00:00Z'))).toBe('2026-12-28');
  });
});

describe('cleanDisplayName', () => {
  it('keeps a plain name, trimmed, and refuses emails, links and odd characters', () => {
    expect(cleanDisplayName('  Asha  K ')).toBe('Asha K');
    expect(cleanDisplayName('dev_42')).toBe('dev_42');
    expect(cleanDisplayName('विवेक')).toBe('विवेक');
    for (const bad of ['', '   ', 'a'.repeat(25), 'me@example.com', 'www.site', 'site.com', '<b>x</b>', '-dash', 42]) {
      expect(cleanDisplayName(bad)).toBeNull();
    }
  });
});

describe('LeagueStore', () => {
  it('stores nothing for someone who never joins', () => {
    const s = store();
    expect(s.view('u1')).toEqual({ joined: false });
    expect(existsSync(join(dir, 'leagues.json'))).toBe(false);
  });

  it('joining keeps only the display name; reporting adds this week’s XP; leaving deletes both', () => {
    const s = store();
    const v = s.join('u1', 'Asha');
    expect(v).toMatchObject({ joined: true, name: 'Asha', tier: { index: 0, name: 'Bronze' }, week: '2026-12-21', weekEnds: '2026-12-28', xp: 0 });
    s.reportXp('u1', '2026-12-21', 120);
    const saved = JSON.parse(readFileSync(join(dir, 'leagues.json'), 'utf8'));
    expect(Object.keys(saved.members.u1).sort()).toEqual(['name', 'order', 'squad', 'tier', 'week', 'xp']);
    expect(saved.members.u1).toMatchObject({ name: 'Asha', xp: 120 });
    expect(s.leave('u1')).toEqual({ joined: false });
    expect(JSON.parse(readFileSync(join(dir, 'leagues.json'), 'utf8')).members).toEqual({});
  });

  it('refuses XP for another week, negative or fractional XP, and caps it at a week’s maximum', () => {
    const s = store();
    s.join('u1', 'Asha');
    const code = (f: () => unknown) => {
      try {
        f();
        return 'ok';
      } catch (e) {
        return (e as LeagueError).code;
      }
    };
    expect(code(() => s.reportXp('u1', '2026-12-14', 10))).toBe('wrong_week');
    expect(code(() => s.reportXp('u1', '2026-12-21', -1))).toBe('invalid_xp');
    expect(code(() => s.reportXp('u1', '2026-12-21', 1.5))).toBe('invalid_xp');
    expect(code(() => s.reportXp('nobody', '2026-12-21', 1))).toBe('not_in_league');
    expect(s.reportXp('u1', '2026-12-21', 99_999).xp).toBe(MAX_WEEK_XP);
  });

  it('ranks a group by this week’s XP, and marks you', () => {
    const s = store();
    s.join('a', 'Ann');
    s.join('b', 'Ben');
    s.reportXp('b', '2026-12-21', 50);
    const v = s.view('a') as LeagueView;
    expect(v.group).toEqual([
      { name: 'Ben', xp: 50, you: false },
      { name: 'Ann', xp: 0, you: true },
    ]);
    expect(v.moveUp).toBe(0); // fewer than six: nobody moves
  });

  it('at the week’s end the top three with XP move up and the bottom three move down; XP starts again', () => {
    const s = store();
    const ids = ['p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7'];
    ids.forEach((id) => s.join(id, id.toUpperCase()));
    ids.forEach((id, i) => s.reportXp(id, '2026-12-21', (7 - i) * 10));
    expect((s.view('p1') as LeagueView).moveUp).toBe(3);
    at('2026-12-28T09:00:00Z');
    const next = store();
    expect((next.view('p1') as LeagueView).tier.name).toBe('Silver');
    expect((next.view('p3') as LeagueView).tier.name).toBe('Silver');
    expect((next.view('p4') as LeagueView).tier.name).toBe('Bronze');
    expect((next.view('p7') as LeagueView).tier.name).toBe('Bronze'); // never below Bronze
    expect((next.view('p1') as LeagueView).xp).toBe(0);
    expect((next.view('p1') as LeagueView).week).toBe('2026-12-28');
  });

  it('demotes from Silver, and a week nobody reported moves no one', () => {
    const s = store();
    const ids = ['p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7', 'p8', 'p9'];
    ids.forEach((id) => s.join(id, id));
    ids.forEach((id, i) => s.reportXp(id, '2026-12-21', 100 - i));
    at('2026-12-28T09:00:00Z');
    let w = store();
    // p1–p3 are Silver now: three, too few to move. Promote three more from Bronze.
    ['p4', 'p5', 'p6', 'p7', 'p8', 'p9'].forEach((id, i) => w.reportXp(id, '2026-12-28', 60 - i));
    at('2027-01-04T09:00:00Z');
    w = store();
    expect(['p1', 'p2', 'p3', 'p4', 'p5', 'p6'].map((id) => (w.view(id) as LeagueView).tier.name)).toEqual(Array(6).fill('Silver'));
    // Silver now has six; give three of them XP and leave three at none.
    ['p4', 'p5', 'p6'].forEach((id) => w.reportXp(id, '2027-01-04', 40));
    at('2027-01-11T09:00:00Z');
    w = store();
    expect(['p1', 'p2', 'p3'].map((id) => (w.view(id) as LeagueView).tier.name)).toEqual(['Bronze', 'Bronze', 'Bronze']);
    expect(['p4', 'p5', 'p6'].map((id) => (w.view(id) as LeagueView).tier.name)).toEqual(['Gold', 'Gold', 'Gold']);
    // Three idle weeks: nobody reported, nobody moves.
    at('2027-02-01T09:00:00Z');
    w = store();
    expect((w.view('p4') as LeagueView).tier.name).toBe('Gold');
    expect((w.view('p1') as LeagueView).tier.name).toBe('Bronze');
  });

  it('groups a tier in join order, at most thirty to a group', () => {
    const s = store();
    for (let i = 0; i < GROUP_SIZE + 2; i++) s.join(`u${i}`, `N${i}`);
    expect((s.view('u0') as LeagueView).group).toHaveLength(GROUP_SIZE);
    expect((s.view(`u${GROUP_SIZE}`) as LeagueView).group.map((g) => g.name)).toEqual([`N${GROUP_SIZE}`, `N${GROUP_SIZE + 1}`]);
  });
});

describe('squads', () => {
  it('a squad is joined with its code, shows names, combined XP against a goal, and only milestones passed', () => {
    const s = store();
    s.join('a', 'Ann');
    s.join('b', 'Ben');
    s.join('c', 'Cal');
    const made = s.createSquad('a', 'Night owls').squad!;
    expect(made.code).toMatch(/^[A-HJ-NP-Z2-9]{8}$/);
    // Typed in lower case with stray spaces, the code still matches.
    s.joinSquad('b', ` ${made.code.toLowerCase()} `);
    s.joinSquad('c', made.code);
    s.reportXp('a', '2026-12-21', 260);
    s.reportXp('b', '2026-12-21', 40);
    const sq = (s.view('c') as LeagueView).squad!;
    expect(sq).toEqual({
      name: 'Night owls',
      code: made.code,
      members: ['Ann', 'Ben', 'Cal'],
      weekXp: 300,
      goal: 900,
      celebrations: ['Ann passed 250 XP this week'],
    });
  });

  it('is limited to ten, an unknown code is refused, and the last one out closes it', () => {
    const s = store();
    for (let i = 0; i <= SQUAD_SIZE; i++) s.join(`u${i}`, `N${i}`);
    const code = s.createSquad('u0', 'Team').squad!.code;
    for (let i = 1; i < SQUAD_SIZE; i++) s.joinSquad(`u${i}`, code);
    expect(() => s.joinSquad(`u${SQUAD_SIZE}`, code)).toThrow(/at most 10/);
    expect(() => s.joinSquad(`u${SQUAD_SIZE}`, 'nope')).toThrow(/no squad/);
    for (let i = 0; i < SQUAD_SIZE; i++) s.leaveSquad(`u${i}`);
    expect(JSON.parse(readFileSync(join(dir, 'leagues.json'), 'utf8')).squads).toEqual({});
  });

  it('leaving the league also leaves the squad', () => {
    const s = store();
    s.join('a', 'Ann');
    s.join('b', 'Ben');
    const code = s.createSquad('a', 'Pair').squad!.code;
    s.joinSquad('b', code);
    s.leave('b');
    expect((s.view('a') as LeagueView).squad!.members).toEqual(['Ann']);
  });
});
