// sunday-agent — engagement: proficiency ranks (plan E.3, Mechanic 3).
//
// XP counts activity; rank points count quality, from signals Sunday can
// see for itself. Today those come from the Test Explorer: a test that
// failed and now passes (a bug fixed), a new test that passes on its first
// run, and a test that passed and now fails (a regression). Each kind is
// capped per day, and each rank needs about three times the points of the
// one before, so running the same tests again or adding trivial ones does
// not climb far. Merged pull requests, reviews and kept agent changes are
// in the plan but not counted: Sunday cannot see them yet.
//
// A folder's first recorded run is its baseline: tests that already existed
// earn nothing then. Thirty days without a signal take 10% of the points
// (once per 30 days), ninety drop a rank; the first week back doubles new
// points. Stored in ~/.sunday/engagement/rank.json. Nothing here may throw.

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { addDaysKey, localDayKey } from './activity.js';

export interface RankDef {
  id: string;
  title: string;
  /** Points needed to reach this rank. */
  min: number;
}

/** The ladder: each rank needs about 3x the points of the one before. */
export const RANKS: readonly RankDef[] = [
  { id: 'novice', title: 'Novice', min: 0 },
  { id: 'apprentice', title: 'Apprentice', min: 100 },
  { id: 'coder', title: 'Coder', min: 300 },
  { id: 'developer', title: 'Developer', min: 900 },
  { id: 'craftsman', title: 'Craftsman', min: 2_700 },
  { id: 'expert', title: 'Expert', min: 8_100 },
  { id: 'master', title: 'Master', min: 24_300 },
];

export type RankSignal = 'bug-fixed' | 'first-pass' | 'regression';

/** Points per event and how many events of a kind count per day. */
export const RANK_SIGNALS: Record<RankSignal, { points: number; dailyCap: number; label: string }> = {
  'bug-fixed': { points: 20, dailyCap: 5, label: 'A failing test now passes' },
  'first-pass': { points: 10, dailyCap: 5, label: 'A new test passes on its first run' },
  regression: { points: -2, dailyCap: 10, label: 'A passing test now fails' },
};

export const DECAY_IDLE_DAYS = 30;
export const DECAY_FACTOR = 0.9;
export const DROP_IDLE_DAYS = 90;
export const COMEBACK_DAYS = 7;
/** Test outcomes remembered (most recent first kept). */
export const MAX_TESTS = 5_000;
const MAX_RECENT = 20;

export type TestState = 'passed' | 'failed';

export interface TestOutcome {
  /** Stable for a test: its folder, file and name. */
  key: string;
  /** The folder the test belongs to (its first run there is a baseline). */
  root: string;
  status: string;
}

export interface RankEvent {
  day: string;
  signal: RankSignal;
  points: number;
  test: string;
}

export interface RankSnapshot {
  points: number;
  rank: RankDef & { index: number };
  next: (RankDef & { index: number }) | null;
  /** Points still needed for the next rank (0 at the top). */
  toNext: number;
  /** 0 to 1: how far from this rank's floor to the next rank. */
  progress: number;
  recent: RankEvent[];
  /** New points count double until this day (inclusive), or null. */
  comebackUntil: string | null;
}

interface RankState {
  version: 1;
  points: number;
  tests: Record<string, TestState>;
  days: Record<string, Partial<Record<RankSignal, number>>>;
  recent: RankEvent[];
  lastActive: string | null;
  /** The day the idle stretch's last decay or drop was applied. */
  decayedThrough: string | null;
  dropped: boolean;
  comebackUntil: string | null;
}

const DAY_KEY = /^\d{4}-\d{2}-\d{2}$/;
const SIGNALS: RankSignal[] = ['bug-fixed', 'first-pass', 'regression'];

function emptyState(): RankState {
  return { version: 1, points: 0, tests: {}, days: {}, recent: [], lastActive: null, decayedThrough: null, dropped: false, comebackUntil: null };
}

function count(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0;
}

function day(v: unknown): string | null {
  return typeof v === 'string' && DAY_KEY.test(v) ? v : null;
}

/** Parse a rank file, dropping anything malformed instead of failing. */
export function parseRankState(raw: string): RankState {
  const out = emptyState();
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return out;
  }
  if (!data || typeof data !== 'object') return out;
  const d = data as Record<string, unknown>;
  out.points = typeof d.points === 'number' && Number.isFinite(d.points) && d.points > 0 ? d.points : 0;
  if (d.tests && typeof d.tests === 'object') {
    for (const [k, v] of Object.entries(d.tests as Record<string, unknown>)) {
      if (v === 'passed' || v === 'failed') out.tests[k] = v;
    }
  }
  if (d.days && typeof d.days === 'object') {
    for (const [k, v] of Object.entries(d.days as Record<string, unknown>)) {
      if (!DAY_KEY.test(k) || !v || typeof v !== 'object') continue;
      const counts: Partial<Record<RankSignal, number>> = {};
      for (const s of SIGNALS) {
        const n = count((v as Record<string, unknown>)[s]);
        if (n) counts[s] = n;
      }
      out.days[k] = counts;
    }
  }
  if (Array.isArray(d.recent)) {
    for (const e of d.recent.slice(0, MAX_RECENT)) {
      if (!e || typeof e !== 'object') continue;
      const r = e as Record<string, unknown>;
      const when = day(r.day);
      if (when && SIGNALS.includes(r.signal as RankSignal) && typeof r.points === 'number' && typeof r.test === 'string') {
        out.recent.push({ day: when, signal: r.signal as RankSignal, points: r.points, test: r.test });
      }
    }
  }
  out.lastActive = day(d.lastActive);
  out.decayedThrough = day(d.decayedThrough);
  out.dropped = d.dropped === true;
  out.comebackUntil = day(d.comebackUntil);
  return out;
}

/** The rank for a number of points. */
export function rankIndex(points: number): number {
  let i = 0;
  for (let j = 0; j < RANKS.length; j++) if (points >= RANKS[j]!.min) i = j;
  return i;
}

function daysBetween(from: string, to: string): number {
  const a = Date.UTC(+from.slice(0, 4), +from.slice(5, 7) - 1, +from.slice(8, 10));
  const b = Date.UTC(+to.slice(0, 4), +to.slice(5, 7) - 1, +to.slice(8, 10));
  return Math.round((b - a) / 86_400_000);
}

/**
 * Apply inactivity up to `today`: 10% off for every full 30 days without a
 * signal (each period once), and one rank down at 90 days (once per idle
 * stretch). Pure: returns a new state.
 */
export function applyDecay(state: RankState, today: string): RankState {
  if (!state.lastActive) return state;
  const idle = daysBetween(state.lastActive, today);
  if (idle < DECAY_IDLE_DAYS) return state;
  const s = { ...state };
  const applied = s.decayedThrough ? Math.max(0, daysBetween(s.lastActive!, s.decayedThrough)) : 0;
  const periodsDue = Math.floor(idle / DECAY_IDLE_DAYS) - Math.floor(applied / DECAY_IDLE_DAYS);
  for (let i = 0; i < periodsDue; i++) s.points = Math.floor(s.points * DECAY_FACTOR);
  if (idle >= DROP_IDLE_DAYS && !s.dropped) {
    const r = rankIndex(s.points);
    if (r > 0) s.points = RANKS[r]!.min - 1;
    s.dropped = true;
  }
  s.decayedThrough = today;
  return s;
}

/**
 * The signals in one run's outcomes, given each test's last outcome. A
 * folder seen for the first time is a baseline: its tests earn nothing.
 */
export function signalsFor(known: Record<string, TestState>, outcomes: readonly TestOutcome[]): Array<{ signal: RankSignal; key: string }> {
  const roots = new Set<string>();
  for (const k of Object.keys(known)) roots.add(k.slice(0, k.indexOf('\u0000')));
  const out: Array<{ signal: RankSignal; key: string }> = [];
  for (const o of outcomes) {
    if (o.status !== 'passed' && o.status !== 'failed') continue;
    const before = known[o.key];
    if (before === 'failed' && o.status === 'passed') out.push({ signal: 'bug-fixed', key: o.key });
    else if (before === 'passed' && o.status === 'failed') out.push({ signal: 'regression', key: o.key });
    else if (before === undefined && o.status === 'passed' && roots.has(o.root)) out.push({ signal: 'first-pass', key: o.key });
  }
  return out;
}

/** The key the Test Explorer's tests are remembered by. */
export function testKey(root: string, file: string, name: string): string {
  return `${root}\u0000${file}\u0000${name}`;
}

function label(key: string): string {
  const parts = key.split('\u0000');
  return parts[2] || parts[1] || key;
}

export function zeroRankSnapshot(): RankSnapshot {
  return snapshotOf(emptyState(), localDayKey(new Date()));
}

function snapshotOf(s: RankState, today: string): RankSnapshot {
  const index = rankIndex(s.points);
  const rank = { ...RANKS[index]!, index };
  const nextDef = RANKS[index + 1];
  const next = nextDef ? { ...nextDef, index: index + 1 } : null;
  const span = next ? next.min - rank.min : 1;
  return {
    points: s.points,
    rank,
    next,
    toNext: next ? Math.max(0, next.min - s.points) : 0,
    progress: next ? Math.min(1, Math.max(0, (s.points - rank.min) / span)) : 1,
    recent: s.recent.slice(0, MAX_RECENT),
    comebackUntil: s.comebackUntil && s.comebackUntil >= today ? s.comebackUntil : null,
  };
}

/** Rank points: ~/.sunday/engagement/rank.json. */
export class RankStore {
  constructor(
    private readonly baseDir?: string,
    private readonly now: () => Date = () => new Date(),
  ) {}

  private file(): string {
    const dir = this.baseDir ?? path.join(os.homedir(), '.sunday', 'engagement');
    return path.join(dir, 'rank.json');
  }

  private load(): RankState {
    try {
      return parseRankState(fs.readFileSync(this.file(), 'utf8'));
    } catch {
      return emptyState();
    }
  }

  private save(state: RankState): void {
    try {
      const f = this.file();
      fs.mkdirSync(path.dirname(f), { recursive: true });
      const tmp = `${f}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(state), 'utf8');
      fs.renameSync(tmp, f);
    } catch {
      // Decorative: a failed write only loses this run's points.
    }
  }

  /** Points, rank and recent events, after inactivity is applied. */
  snapshot(): RankSnapshot {
    const today = localDayKey(this.now());
    try {
      const before = this.load();
      const s = applyDecay(before, today);
      if (s !== before) this.save(s);
      return snapshotOf(s, today);
    } catch {
      return snapshotOf(emptyState(), today);
    }
  }

  /** Fold one Test Explorer run into the rank. */
  recordTestRun(outcomes: readonly TestOutcome[]): RankSnapshot {
    const today = localDayKey(this.now());
    try {
      let s = applyDecay(this.load(), today);
      s = { ...s, tests: { ...s.tests }, days: { ...s.days }, recent: [...s.recent] };
      const signals = signalsFor(s.tests, outcomes);
      if (signals.length > 0) {
        // Back after 30 idle days: the first week's new points count double.
        if (s.lastActive && daysBetween(s.lastActive, today) >= DECAY_IDLE_DAYS) s.comebackUntil = addDaysKey(today, COMEBACK_DAYS - 1);
        s.lastActive = today;
        s.decayedThrough = null;
        s.dropped = false;
      }
      const counts = { ...(s.days[today] ?? {}) };
      for (const { signal, key } of signals) {
        const def = RANK_SIGNALS[signal];
        const used = counts[signal] ?? 0;
        if (used >= def.dailyCap) continue;
        counts[signal] = used + 1;
        const double = def.points > 0 && s.comebackUntil !== null && today <= s.comebackUntil;
        const points = double ? def.points * 2 : def.points;
        s.points = Math.max(0, s.points + points);
        s.recent.unshift({ day: today, signal, points, test: label(key) });
      }
      s.days[today] = counts;
      s.recent = s.recent.slice(0, MAX_RECENT);
      for (const o of outcomes) {
        if (o.status !== 'passed' && o.status !== 'failed') continue;
        delete s.tests[o.key];
        s.tests[o.key] = o.status;
      }
      const keys = Object.keys(s.tests);
      for (const k of keys.slice(0, Math.max(0, keys.length - MAX_TESTS))) delete s.tests[k];
      for (const d of Object.keys(s.days)) if (daysBetween(d, today) > 120) delete s.days[d];
      this.save(s);
      return snapshotOf(s, today);
    } catch {
      return this.snapshot();
    }
  }

}
