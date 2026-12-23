/**
 * @sunday/hosted-gateway — weekly leagues and squads (engagement plan E.4).
 *
 * ============================================================================
 * OPT-IN, MINIMAL DATA — READ BEFORE TOUCHING THIS FILE
 * ============================================================================
 * Nothing is stored for a user who never joins. A user who joins sends two
 * things: a display name they choose, and their XP for the current week.
 * No email, no code, no prompts, no file or project names. Leaving deletes
 * the record (and the user's place in a squad) at once.
 * ============================================================================
 *
 * Leagues: five tiers, Bronze to Legendary. Each week (Monday 00:00 UTC)
 * the members of a tier are put in groups of up to GROUP_SIZE in the order
 * they joined. When the week ends, in a group of at least MIN_GROUP_TO_MOVE
 * members the top MOVE_COUNT with XP move up a tier and the bottom
 * MOVE_COUNT move down (never below Bronze or above Legendary).
 *
 * Squads: up to SQUAD_SIZE people, joined with an invite code. Celebration
 * only: a squad sees its combined weekly XP against a shared goal and who
 * passed an XP milestone this week, never who did nothing.
 *
 * The server trusts the weekly XP a client reports (as it trusts the streak
 * length for the bonus), capped at what a week can earn (MAX_WEEK_XP).
 *
 * Storage: <dataDir>/leagues.json, mode 0600, atomic writes.
 */

import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { defaultDataDir } from './accounts.js';

export const TIERS = ['Bronze', 'Silver', 'Gold', 'Diamond', 'Legendary'] as const;
export const GROUP_SIZE = 30;
export const MOVE_COUNT = 3;
export const MIN_GROUP_TO_MOVE = 6;
export const SQUAD_SIZE = 10;
/** The most a week can earn: 7 days at the IDE's daily XP limits (485). */
export const MAX_WEEK_XP = 7 * 485;
/** Shared weekly goal per squad member. */
export const SQUAD_GOAL_PER_MEMBER = 300;
/** Weekly XP milestones a squad celebrates. */
export const MILESTONES = [100, 250, 500, 1000, 2000] as const;
const NAME_MAX = 24;
/** Invite-code letters: upper case without O/0 or I/1, so a code read aloud or typed is unambiguous. */
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

/** An 8-letter invite code; 32 letters divide 256, so every letter is equally likely. */
export function newSquadCode(): string {
  let code = '';
  for (const b of randomBytes(8)) code += CODE_ALPHABET[b & 31];
  return code;
}

/** The Monday (UTC) that starts the week containing `now`, as YYYY-MM-DD. */
export function weekKey(now: Date): string {
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const back = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - back);
  return d.toISOString().slice(0, 10);
}

function nextWeekKey(week: string): string {
  const d = new Date(`${week}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 7);
  return d.toISOString().slice(0, 10);
}

/**
 * A display name: 1–24 letters, digits, spaces, dots, dashes or
 * underscores, starting with a letter or digit. Returns the trimmed name,
 * or null. Anything that could be an email or a link is refused.
 */
export function cleanDisplayName(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const name = raw.trim().replace(/\s+/g, ' ');
  if (name.length < 1 || name.length > NAME_MAX) return null;
  if (!/^[\p{L}\p{N}][\p{L}\p{M}\p{N} ._-]*$/u.test(name)) return null;
  if (/\.(com|net|org|io|dev|in|co)\b/i.test(name) || /www\./i.test(name)) return null;
  return name;
}

interface Member {
  name: string;
  tier: number;
  /** The week `xp` belongs to. */
  week: string;
  xp: number;
  /** Place in this week's groups: join order within the tier. */
  order: number;
  squad: string | null;
}

interface Squad {
  name: string;
  members: string[];
}

interface State {
  version: 1;
  week: string;
  nextOrder: number;
  members: Record<string, Member>;
  squads: Record<string, Squad>;
}

export interface Standing {
  name: string;
  xp: number;
  you: boolean;
}

export interface SquadView {
  name: string;
  code: string;
  members: string[];
  weekXp: number;
  goal: number;
  celebrations: string[];
}

export interface LeagueView {
  joined: true;
  name: string;
  tier: { index: number; name: string };
  week: string;
  weekEnds: string;
  xp: number;
  group: Standing[];
  /** How many move up and down at the week's end (0 when the group is too small). */
  moveUp: number;
  moveDown: number;
  squad: SquadView | null;
}

export type LeagueResult = { joined: false } | LeagueView;

export class LeagueError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

function emptyState(week: string): State {
  return { version: 1, week, nextOrder: 0, members: {}, squads: {} };
}

export class LeagueStore {
  private readonly file: string;
  private state: State;

  constructor(
    dataDir?: string,
    private readonly now: () => Date = () => new Date(),
  ) {
    const dir = dataDir ?? defaultDataDir();
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    this.file = join(dir, 'leagues.json');
    this.state = this.load();
  }

  private load(): State {
    const week = weekKey(this.now());
    if (!existsSync(this.file)) return emptyState(week);
    try {
      const raw: unknown = JSON.parse(readFileSync(this.file, 'utf8'));
      if (!raw || typeof raw !== 'object' || (raw as State).version !== 1) return emptyState(week);
      const s = raw as State;
      if (typeof s.week !== 'string' || !s.members || !s.squads) return emptyState(week);
      return s;
    } catch {
      return emptyState(week);
    }
  }

  private save(): void {
    const tmp = `${this.file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.state), 'utf8');
    chmodSync(tmp, 0o600);
    renameSync(tmp, this.file);
  }

  /** Groups of one tier for the current week, each a list of user ids. */
  private groups(tier: number): string[][] {
    const ids = Object.keys(this.state.members)
      .filter((id) => this.state.members[id]!.tier === tier)
      .sort((a, b) => this.state.members[a]!.order - this.state.members[b]!.order);
    const out: string[][] = [];
    for (let i = 0; i < ids.length; i += GROUP_SIZE) out.push(ids.slice(i, i + GROUP_SIZE));
    return out;
  }

  /** Close every week that has ended since the last request: move people, reset XP. */
  private rollOver(): void {
    const current = weekKey(this.now());
    let changed = false;
    while (this.state.week < current) {
      const moves: Record<string, number> = {};
      for (let tier = 0; tier < TIERS.length; tier++) {
        for (const group of this.groups(tier)) {
          // A week nobody in the group reported (or the server was idle) moves no one.
          if (group.length < MIN_GROUP_TO_MOVE || group.every((id) => this.xpOf(id) === 0)) continue;
          const ranked = [...group].sort((a, b) => {
            const d = this.xpOf(b) - this.xpOf(a);
            return d !== 0 ? d : this.state.members[a]!.order - this.state.members[b]!.order;
          });
          for (const id of ranked.slice(0, MOVE_COUNT)) if (this.xpOf(id) > 0 && tier < TIERS.length - 1) moves[id] = tier + 1;
          for (const id of ranked.slice(-MOVE_COUNT)) if (moves[id] === undefined && tier > 0) moves[id] = tier - 1;
        }
      }
      this.state.week = nextWeekKey(this.state.week);
      this.state.nextOrder = 0;
      const byOldOrder = Object.keys(this.state.members).sort((a, b) => this.state.members[a]!.order - this.state.members[b]!.order);
      for (const id of byOldOrder) {
        const m = this.state.members[id]!;
        if (moves[id] !== undefined) m.tier = moves[id]!;
        m.week = this.state.week;
        m.xp = 0;
        m.order = this.state.nextOrder++;
      }
      changed = true;
    }
    if (changed) this.save();
  }

  private xpOf(id: string): number {
    const m = this.state.members[id];
    return m && m.week === this.state.week ? m.xp : 0;
  }

  private member(userId: string): Member {
    const m = this.state.members[userId];
    if (!m) throw new LeagueError(404, 'not_in_league', 'join the league first');
    return m;
  }

  /** The league as `userId` sees it. */
  view(userId: string): LeagueResult {
    this.rollOver();
    const m = this.state.members[userId];
    if (!m) return { joined: false };
    const group = this.groups(m.tier).find((g) => g.includes(userId)) ?? [userId];
    const standings = group
      .map((id) => ({ name: this.state.members[id]!.name, xp: this.xpOf(id), you: id === userId, order: this.state.members[id]!.order }))
      .sort((a, b) => b.xp - a.xp || a.order - b.order)
      .map(({ name, xp, you }) => ({ name, xp, you }));
    const moves = group.length >= MIN_GROUP_TO_MOVE;
    return {
      joined: true,
      name: m.name,
      tier: { index: m.tier, name: TIERS[m.tier]! },
      week: this.state.week,
      weekEnds: nextWeekKey(this.state.week),
      xp: this.xpOf(userId),
      group: standings,
      moveUp: moves && m.tier < TIERS.length - 1 ? MOVE_COUNT : 0,
      moveDown: moves && m.tier > 0 ? MOVE_COUNT : 0,
      squad: m.squad ? this.squadView(m.squad) : null,
    };
  }

  /** Join (or rename): stores the display name only, at Bronze. */
  join(userId: string, rawName: unknown): LeagueView {
    this.rollOver();
    const name = cleanDisplayName(rawName);
    if (!name) throw new LeagueError(400, 'invalid_name', `a display name of 1–${NAME_MAX} letters, digits, spaces, dots, dashes or underscores`);
    const existing = this.state.members[userId];
    if (existing) existing.name = name;
    else this.state.members[userId] = { name, tier: 0, week: this.state.week, xp: 0, order: this.state.nextOrder++, squad: null };
    this.save();
    return this.view(userId) as LeagueView;
  }

  /** This week's XP, as the client counts it. */
  reportXp(userId: string, week: unknown, xp: unknown): LeagueView {
    this.rollOver();
    const m = this.member(userId);
    if (week !== this.state.week) throw new LeagueError(409, 'wrong_week', `the league week is ${this.state.week}`);
    if (typeof xp !== 'number' || !Number.isInteger(xp) || xp < 0) throw new LeagueError(400, 'invalid_xp', 'xp must be a whole number of 0 or more');
    m.week = this.state.week;
    m.xp = Math.min(xp, MAX_WEEK_XP);
    this.save();
    return this.view(userId) as LeagueView;
  }

  /** Leave: the record and the squad place go at once. */
  leave(userId: string): { joined: false } {
    this.rollOver();
    const m = this.state.members[userId];
    if (m?.squad) this.dropFromSquad(userId, m.squad);
    delete this.state.members[userId];
    this.save();
    return { joined: false };
  }

  createSquad(userId: string, rawName: unknown): LeagueView {
    this.rollOver();
    const m = this.member(userId);
    const name = cleanDisplayName(rawName);
    if (!name) throw new LeagueError(400, 'invalid_name', 'a squad name of 1–24 letters, digits, spaces, dots, dashes or underscores');
    if (m.squad) this.dropFromSquad(userId, m.squad);
    let code = '';
    do code = newSquadCode();
    while (this.state.squads[code]);
    this.state.squads[code] = { name, members: [userId] };
    m.squad = code;
    this.save();
    return this.view(userId) as LeagueView;
  }

  joinSquad(userId: string, rawCode: unknown): LeagueView {
    this.rollOver();
    const m = this.member(userId);
    // Codes are matched without regard to case or surrounding spaces.
    const code = typeof rawCode === 'string' ? rawCode.trim().toUpperCase() : '';
    const squad = this.state.squads[code];
    if (!squad) throw new LeagueError(404, 'no_such_squad', 'no squad has that invite code');
    if (m.squad === code) return this.view(userId) as LeagueView;
    if (squad.members.length >= SQUAD_SIZE) throw new LeagueError(409, 'squad_full', `a squad has at most ${SQUAD_SIZE} people`);
    if (m.squad) this.dropFromSquad(userId, m.squad);
    squad.members.push(userId);
    m.squad = code;
    this.save();
    return this.view(userId) as LeagueView;
  }

  leaveSquad(userId: string): LeagueView {
    this.rollOver();
    const m = this.member(userId);
    if (m.squad) this.dropFromSquad(userId, m.squad);
    m.squad = null;
    this.save();
    return this.view(userId) as LeagueView;
  }

  private dropFromSquad(userId: string, code: string): void {
    const squad = this.state.squads[code];
    if (squad) {
      squad.members = squad.members.filter((id) => id !== userId);
      if (squad.members.length === 0) delete this.state.squads[code];
    }
    const m = this.state.members[userId];
    if (m) m.squad = null;
  }

  private squadView(code: string): SquadView | null {
    const squad = this.state.squads[code];
    if (!squad) return null;
    const members = squad.members.filter((id) => this.state.members[id]);
    const celebrations: string[] = [];
    for (const id of members) {
      const xp = this.xpOf(id);
      const passed = [...MILESTONES].reverse().find((n) => xp >= n);
      if (passed) celebrations.push(`${this.state.members[id]!.name} passed ${passed} XP this week`);
    }
    return {
      name: squad.name,
      code,
      members: members.map((id) => this.state.members[id]!.name),
      weekXp: members.reduce((sum, id) => sum + this.xpOf(id), 0),
      goal: SQUAD_GOAL_PER_MEMBER * members.length,
      celebrations,
    };
  }
}
