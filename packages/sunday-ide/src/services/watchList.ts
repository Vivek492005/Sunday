/**
 * Debug panel WATCH list: expressions the user keeps an eye on. Pure helpers
 * (unit-tested) plus localStorage persistence, so the list survives restarts
 * as it does in VS Code.
 */
import type { EvaluateResult } from './debugService';

export const WATCH_KEY = 'sunday.debug.watch';
const MAX_WATCHES = 50;

/** Adds an expression (trimmed; blank or duplicate ignored; at most 50). */
export function addWatch(list: string[], expression: string): string[] {
  const expr = expression.trim();
  if (!expr || list.includes(expr) || list.length >= MAX_WATCHES) return list;
  return [...list, expr];
}

export function removeWatch(list: string[], expression: string): string[] {
  return list.filter((e) => e !== expression);
}

/** What a watch row shows: the value, the error, or why there is none. */
export function watchText(r: EvaluateResult | undefined, paused: boolean): { text: string; error: boolean } {
  if (!paused) return { text: 'not available', error: false };
  if (!r) return { text: '…', error: false };
  return r.ok ? { text: r.result, error: false } : { text: r.error, error: true };
}

export function loadWatches(storage: Pick<Storage, 'getItem'> | undefined = globalThis.localStorage): string[] {
  try {
    const raw = storage?.getItem(WATCH_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((e): e is string => typeof e === 'string' && !!e.trim()).slice(0, MAX_WATCHES) : [];
  } catch {
    return [];
  }
}

export function saveWatches(list: string[], storage: Pick<Storage, 'setItem'> | undefined = globalThis.localStorage): void {
  try {
    storage?.setItem(WATCH_KEY, JSON.stringify(list));
  } catch {
    // storage full or unavailable: the list still works for this session
  }
}
