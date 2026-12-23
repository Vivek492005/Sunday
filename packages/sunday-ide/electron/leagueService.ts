/**
 * Weekly leagues and squads, IDE side (E.4 of the engagement plan).
 *
 * Opt-in and minimal: nothing is sent until the user joins from the League
 * tab, and then only the display name they typed and this week's XP total.
 * Ranks, quests, the heatmap and every activity detail stay on this PC.
 *
 * The gateway is the truth for standings (packages/hosted-gateway/src/
 * leagues.ts). Every answer is checked field by field before it reaches the
 * window, so a broken or hostile response can only show "unavailable".
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { GatewayCallResult } from './accountManager.js';

/** The weekly cap the gateway applies too (7 days × the most XP a day can pay). */
export const MAX_WEEK_XP = 7 * 485;

export interface LeagueStanding {
  name: string;
  xp: number;
  you: boolean;
}

export interface LeagueSquad {
  name: string;
  code: string;
  members: string[];
  weekXp: number;
  goal: number;
  celebrations: string[];
}

export interface LeagueView {
  name: string;
  tier: { index: number; name: string };
  week: string;
  weekEnds: string;
  xp: number;
  group: LeagueStanding[];
  moveUp: number;
  moveDown: number;
  squad: LeagueSquad | null;
}

/** What the League tab shows. `error` is the last action's failure, if any. */
export type LeagueState =
  | { state: 'signed-out'; error?: string }
  | { state: 'not-joined'; error?: string }
  | { state: 'joined'; view: LeagueView; error?: string }
  | { state: 'unavailable'; error: string };

export type LeagueCall = (
  method: 'GET' | 'POST',
  route: string,
  body?: Record<string, unknown>,
) => Promise<GatewayCallResult>;

export interface LeagueDeps {
  call: LeagueCall;
  /** Local XP earned from `week` (a YYYY-MM-DD Monday) to today. */
  weekXp: (week: string) => number;
  /** Folder for league.json, the "joined" flag; default ~/.sunday/engagement. */
  baseDir?: string;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const TIER_NAMES = ['Bronze', 'Silver', 'Gold', 'Diamond', 'Legendary'];

function text(v: unknown, max: number): string | null {
  return typeof v === 'string' && v.length > 0 && v.length <= max ? v : null;
}

function count(v: unknown, max: number): number | null {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= max ? v : null;
}

function parseSquad(raw: unknown): LeagueSquad | null | undefined {
  if (raw === null) return null;
  if (!raw || typeof raw !== 'object') return undefined;
  const s = raw as Record<string, unknown>;
  const name = text(s.name, 40);
  const code = typeof s.code === 'string' && /^[A-Z0-9]{8}$/.test(s.code) ? s.code : null;
  const weekXp = count(s.weekXp, MAX_WEEK_XP * 50);
  const goal = count(s.goal, 1_000_000);
  if (!name || !code || weekXp === null || goal === null) return undefined;
  if (!Array.isArray(s.members) || s.members.length > 50) return undefined;
  const members = s.members.map((m) => text(m, 40));
  if (members.some((m) => m === null)) return undefined;
  const celebrations = Array.isArray(s.celebrations)
    ? s.celebrations.map((c) => text(c, 120)).filter((c): c is string => c !== null).slice(0, 20)
    : [];
  return { name, code, members: members as string[], weekXp, goal, celebrations };
}

/**
 * Check a gateway league answer field by field. Returns `{ joined: false }`,
 * a LeagueView, or null when anything is missing or out of range.
 */
export function parseLeagueAnswer(raw: unknown): { joined: false } | LeagueView | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (r.joined === false) return { joined: false };
  if (r.joined !== true) return null;
  const name = text(r.name, 40);
  const tierRaw = r.tier as Record<string, unknown> | undefined;
  const tierIndex = count(tierRaw?.index, TIER_NAMES.length - 1);
  const tierName = tierIndex !== null && tierRaw?.name === TIER_NAMES[tierIndex] ? TIER_NAMES[tierIndex]! : null;
  const week = typeof r.week === 'string' && DAY.test(r.week) ? r.week : null;
  const weekEnds = typeof r.weekEnds === 'string' && DAY.test(r.weekEnds) ? r.weekEnds : null;
  const xp = count(r.xp, MAX_WEEK_XP);
  const moveUp = count(r.moveUp, 30);
  const moveDown = count(r.moveDown, 30);
  if (!name || tierIndex === null || !tierName || !week || !weekEnds || xp === null || moveUp === null || moveDown === null) return null;
  if (!Array.isArray(r.group) || r.group.length === 0 || r.group.length > 50) return null;
  const group: LeagueStanding[] = [];
  for (const g of r.group) {
    const e = g as Record<string, unknown> | null;
    const gName = text(e?.name, 40);
    const gXp = count(e?.xp, MAX_WEEK_XP);
    if (!gName || gXp === null || typeof e?.you !== 'boolean') return null;
    group.push({ name: gName, xp: gXp, you: e.you });
  }
  if (group.filter((g) => g.you).length !== 1) return null;
  const squad = parseSquad(r.squad ?? null);
  if (squad === undefined) return null;
  return { name, tier: { index: tierIndex, name: tierName }, week, weekEnds, xp, group, moveUp, moveDown, squad };
}

export class LeagueService {
  constructor(private readonly deps: LeagueDeps) {}

  private flagFile(): string {
    return path.join(this.deps.baseDir ?? path.join(os.homedir(), '.sunday', 'engagement'), 'league.json');
  }

  /** Has this PC joined a league? Read before any background report. */
  joinedHere(): boolean {
    try {
      const v = JSON.parse(fs.readFileSync(this.flagFile(), 'utf8')) as { joined?: unknown };
      return v.joined === true;
    } catch {
      return false;
    }
  }

  private setJoinedHere(joined: boolean): void {
    try {
      if (joined) {
        fs.mkdirSync(path.dirname(this.flagFile()), { recursive: true });
        fs.writeFileSync(this.flagFile(), JSON.stringify({ joined: true }), 'utf8');
      } else {
        fs.rmSync(this.flagFile(), { force: true });
      }
    } catch {
      // The flag only gates background reports; the next League tab visit fixes it.
    }
  }

  /** Turn one gateway answer into the tab's state, reporting this week's XP when it grew. */
  private async settle(result: GatewayCallResult, error?: string): Promise<LeagueState> {
    if (!result.ok) {
      if (result.signedOut) return { state: 'signed-out', ...(error ? { error } : {}) };
      return { state: 'unavailable', error: error ?? result.error };
    }
    const answer = parseLeagueAnswer(result.body);
    if (!answer) return { state: 'unavailable', error: error ?? 'Sunday sent a league answer this version cannot read.' };
    if ('joined' in answer) {
      this.setJoinedHere(false);
      return { state: 'not-joined', ...(error ? { error } : {}) };
    }
    this.setJoinedHere(true);
    let view = answer;
    // Report only growth: XP never falls within a week, and a second PC
    // that has seen less of the week must not pull the total down.
    const local = Math.min(MAX_WEEK_XP, Math.max(0, Math.floor(this.deps.weekXp(view.week))));
    if (local > view.xp) {
      const sent = await this.deps.call('POST', '/leagues/xp', { week: view.week, xp: local });
      const after = sent.ok ? parseLeagueAnswer(sent.body) : null;
      if (after && !('joined' in after)) view = after;
    }
    return { state: 'joined', view, ...(error ? { error } : {}) };
  }

  /** The League tab's state, fetched now. */
  async get(): Promise<LeagueState> {
    return this.settle(await this.deps.call('GET', '/leagues/me'));
  }

  /** A background report after work changed the XP: only when joined here. */
  async report(): Promise<void> {
    if (!this.joinedHere()) return;
    await this.get();
  }

  private async act(route: string, body?: Record<string, unknown>): Promise<LeagueState> {
    const r = await this.deps.call('POST', route, body ?? {});
    if (r.ok || r.signedOut) return this.settle(r);
    // Show the failure with the current state underneath it.
    return this.settle(await this.deps.call('GET', '/leagues/me'), r.error);
  }

  join(name: string): Promise<LeagueState> {
    return this.act('/leagues/join', { name: String(name ?? '').slice(0, 64) });
  }

  async leave(): Promise<LeagueState> {
    const s = await this.act('/leagues/leave');
    if (s.state === 'not-joined') this.setJoinedHere(false);
    return s;
  }

  createSquad(name: string): Promise<LeagueState> {
    return this.act('/squads/create', { name: String(name ?? '').slice(0, 64) });
  }

  joinSquad(code: string): Promise<LeagueState> {
    return this.act('/squads/join', { code: String(code ?? '').trim().toUpperCase().slice(0, 16) });
  }

  leaveSquad(): Promise<LeagueState> {
    return this.act('/squads/leave');
  }
}
