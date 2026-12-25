/** How the Extensions view writes numbers, as VS Code does: 10.2M, 193K, 4.4. */

export function formatDownloads(n: number | null | undefined): string | null {
  if (typeof n !== 'number' || !Number.isFinite(n) || n < 0) return null;
  const short = (v: number, unit: string) => `${Number(v.toFixed(v < 10 ? 1 : 0))}${unit}`;
  if (n >= 1_000_000_000) return short(n / 1_000_000_000, 'B');
  if (n >= 1_000_000) return short(n / 1_000_000, 'M');
  if (n >= 1_000) return short(n / 1_000, 'K');
  return String(Math.round(n));
}

export function formatRating(r: number | null | undefined): string | null {
  if (typeof r !== 'number' || !Number.isFinite(r) || r <= 0) return null;
  return (Math.round(Math.min(r, 5) * 10) / 10).toFixed(1);
}

/** The letter shown when an extension has no icon. */
export function iconInitial(displayName: string): string {
  const m = displayName.trim().match(/[\p{L}\p{N}]/u);
  return m ? m[0].toUpperCase() : '?';
}
