/**
 * Sizes of the resizable areas (sidebar width, bottom panel height), kept
 * between runs like VS Code's. Pure helpers, so they are easy to test.
 */
export const SIDEBAR = { key: 'sunday.layout.sidebarWidth', fallback: 284, min: 170 } as const;
export const PANEL = { key: 'sunday.layout.panelHeight', fallback: 280, min: 100 } as const;

export function clampSize(n: number, min: number, max: number): number {
  return Math.round(Math.max(min, Math.min(Math.max(min, max), n)));
}

/** The saved size, or the default when nothing (or nonsense) is saved. */
export function readSize(storage: Pick<Storage, 'getItem'> | undefined, key: string, fallback: number, min: number): number {
  const n = Number(storage?.getItem(key));
  return Number.isFinite(n) && n >= min ? Math.round(n) : fallback;
}

/** New size while dragging: the sidebar grows to the right, the panel grows upward. */
export function dragSize(start: number, from: number, to: number, grows: 'forward' | 'backward'): number {
  return grows === 'forward' ? start + (to - from) : start - (to - from);
}
