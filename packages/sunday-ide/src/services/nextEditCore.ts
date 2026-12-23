/**
 * Next-edit suggestions, the part with no editor in it. After you rename one
 * place of a name by typing over it, Sunday points at the next place the old
 * name still stands; Tab renames it there (src/services/nextEdit.ts). No
 * model is involved: the old and new names come from the line as it was
 * before your edit and as it is now, and the other places are the old name's
 * whole-word occurrences in the file, outside strings and comments.
 */

const IDENT_CHAR = /[A-Za-z0-9_$]/;
const IDENT = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
/** One-letter names (i, e, x…) are left alone: far too many false matches. */
export const MIN_NAME = 2;
/** At most this many places are offered, so a huge file stays fast. */
export const MAX_PLACES = 500;

export interface LineRename {
  oldName: string;
  newName: string;
  /** 0-based column where the name starts on the edited line. */
  start: number;
}

function identChar(c: string | undefined): boolean {
  return c !== undefined && IDENT_CHAR.test(c);
}

/**
 * The one name a line edit changed, or null. The line before and after
 * differ in one place; widening that place to whole identifiers on both
 * sides must give two different identifiers (a new word, a deleted word, a
 * changed number or two changed words are not renames).
 */
export function renameInLine(before: string, after: string): LineRename | null {
  if (before === after) return null;
  let p = 0;
  while (p < before.length && p < after.length && before[p] === after[p]) p++;
  let s = 0;
  while (s < before.length - p && s < after.length - p && before[before.length - 1 - s] === after[after.length - 1 - s]) s++;
  // The common prefix and suffix are the same in both lines, so widening
  // into them moves both ends by the same amount.
  let a = p;
  while (a > 0 && identChar(before[a - 1])) a--;
  let eb = before.length - s;
  let ea = after.length - s;
  while (eb < before.length && identChar(before[eb])) {
    eb++;
    ea++;
  }
  const oldName = before.slice(a, eb);
  const newName = after.slice(a, ea);
  if (oldName === newName || oldName.length < MIN_NAME) return null;
  if (!IDENT.test(oldName) || !IDENT.test(newName)) return null;
  return { oldName, newName, start: a };
}

export interface Place {
  /** 1-based line and column, as Monaco counts. */
  line: number;
  column: number;
}

/**
 * Every whole-word place of `name` in `lines`, in order, for which
 * `isCode(line, column)` holds (the editor says whether a place is inside a
 * string or a comment). At most MAX_PLACES.
 */
export function namePlaces(lines: readonly string[], name: string, isCode: (p: Place) => boolean = () => true): Place[] {
  const out: Place[] = [];
  if (!IDENT.test(name)) return out;
  for (let i = 0; i < lines.length && out.length < MAX_PLACES; i++) {
    const text = lines[i]!;
    let from = 0;
    for (;;) {
      const at = text.indexOf(name, from);
      if (at < 0) break;
      from = at + name.length;
      if (identChar(text[at - 1]) || identChar(text[at + name.length])) continue;
      const place = { line: i + 1, column: at + 1 };
      if (isCode(place)) out.push(place);
      if (out.length >= MAX_PLACES) break;
    }
  }
  return out;
}

/** The first place after `from` (same line: further right), wrapping to the top. */
export function nextPlace(places: readonly Place[], from: Place): Place | null {
  if (places.length === 0) return null;
  const after = places.find((p) => p.line > from.line || (p.line === from.line && p.column > from.column));
  return after ?? places[0]!;
}

/** Token types (Monaco's) that are not code: a name there is text, not the name. */
export function isTextToken(type: string): boolean {
  return /(^|\.)(string|comment|regexp)(\.|$)/.test(type);
}

/** The hint after the next place: what Tab will write there. */
export function hintText(newName: string): string {
  return ` → ${newName}  Tab`;
}

/** The hover over the next place. */
export function hoverText(oldName: string, newName: string, remaining: number): string {
  const more = remaining > 1 ? ` ${remaining - 1} more after this one.` : '';
  return `Rename '${oldName}' to '${newName}' here: Tab. Esc dismisses.${more}`;
}
