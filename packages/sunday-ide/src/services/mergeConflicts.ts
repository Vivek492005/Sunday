/**
 * Merge conflicts in a file, as git writes them:
 *
 *   <<<<<<< HEAD            (current change: this branch)
 *   ...
 *   ||||||| base            (only with merge.conflictStyle diff3 / zdiff3)
 *   ...
 *   =======
 *   ...
 *   >>>>>>> feature         (incoming change: the other branch)
 *
 * Pure: finds the blocks and works out the text that replaces a block when
 * the user accepts the current change, the incoming change or both, as VS
 * Code's inline merge actions do. Lines are 1-based, as in Monaco.
 */
import type * as Monaco from 'monaco-editor';

export interface ConflictBlock {
  /** The <<<<<<< line. */
  start: number;
  /** The ||||||| line (diff3 style), if any. */
  base?: number;
  /** The ======= line. */
  separator: number;
  /** The >>>>>>> line. */
  end: number;
  /** Text after <<<<<<< (usually HEAD) and after >>>>>>> (the other branch). */
  currentLabel: string;
  incomingLabel: string;
  /** The lines of each side, without the markers. */
  current: string[];
  incoming: string[];
}

const START = /^<{7}(?: (.*))?$/;
const BASE = /^\|{7}(?: .*)?$/;
const SEP = /^={7}$/;
const END = /^>{7}(?: (.*))?$/;

/** The conflict blocks in `lines` (a block missing a marker is not one). */
export function findConflicts(lines: string[]): ConflictBlock[] {
  const blocks: ConflictBlock[] = [];
  let i = 0;
  while (i < lines.length) {
    const s = START.exec(lines[i]!);
    if (!s) {
      i++;
      continue;
    }
    let base: number | undefined;
    let sep: number | undefined;
    let end: number | undefined;
    let j = i + 1;
    for (; j < lines.length; j++) {
      const l = lines[j]!;
      if (START.test(l)) break; // a new block starts before this one ended
      if (sep === undefined && base === undefined && BASE.test(l)) base = j;
      else if (sep === undefined && SEP.test(l)) sep = j;
      else if (sep !== undefined) {
        const e = END.exec(l);
        if (e) {
          end = j;
          break;
        }
      }
    }
    if (sep === undefined || end === undefined) {
      i = j;
      continue;
    }
    blocks.push({
      start: i + 1,
      base: base === undefined ? undefined : base + 1,
      separator: sep + 1,
      end: end + 1,
      currentLabel: (s[1] ?? '').trim(),
      incomingLabel: (END.exec(lines[end]!)?.[1] ?? '').trim(),
      current: lines.slice(i + 1, base ?? sep),
      incoming: lines.slice(sep + 1, end),
    });
    i = end + 1;
  }
  return blocks;
}

export type ConflictChoice = 'current' | 'incoming' | 'both';

/** The lines that replace the whole block (markers included) for a choice. */
export function resolvedLines(block: ConflictBlock, choice: ConflictChoice): string[] {
  if (choice === 'current') return block.current;
  if (choice === 'incoming') return block.incoming;
  return [...block.current, ...block.incoming];
}

/**
 * The edit for a choice: replace lines start..end (whole lines, the end line's
 * line break included when another line follows) with the chosen lines.
 */
export function resolveEdit(
  block: ConflictBlock,
  choice: ConflictChoice,
  lineCount: number,
  eol = '\n',
): { startLineNumber: number; startColumn: number; endLineNumber: number; endColumn: number; text: string } {
  const chosen = resolvedLines(block, choice);
  if (block.end < lineCount) {
    // Up to the start of the line after the block: no trailing blank line is left behind.
    return {
      startLineNumber: block.start,
      startColumn: 1,
      endLineNumber: block.end + 1,
      endColumn: 1,
      text: chosen.length ? chosen.join(eol) + eol : '',
    };
  }
  // The block ends the file: replace to the end of its last line.
  return {
    startLineNumber: block.start,
    startColumn: 1,
    endLineNumber: block.end,
    endColumn: Number.MAX_SAFE_INTEGER,
    text: chosen.join(eol),
  };
}

/** The words above a block, as VS Code shows them. */
export const CONFLICT_ACTIONS: Array<{ choice: ConflictChoice; title: string }> = [
  { choice: 'current', title: 'Accept Current Change' },
  { choice: 'incoming', title: 'Accept Incoming Change' },
  { choice: 'both', title: 'Accept Both Changes' },
];

/** Whether a file's text still has conflict markers (a quick check before parsing). */
export function hasConflictMarkers(text: string): boolean {
  return /^<{7}(?: |$)/m.test(text) && /^={7}$/m.test(text) && /^>{7}(?: |$)/m.test(text);
}

/**
 * The colours for each block, as VS Code shows them: the current side and
 * its <<<<<<< line in green, the incoming side and its >>>>>>> line in blue,
 * a diff3 base section dimmed, and "(Current Change)" / "(Incoming Change)"
 * after the end of the marker lines. `lines` is the file's text.
 */
export function conflictDecorations(blocks: ConflictBlock[], lines: string[]): Monaco.editor.IModelDeltaDecoration[] {
  const out: Monaco.editor.IModelDeltaDecoration[] = [];
  const whole = (from: number, to: number, className: string, ruler?: string): void => {
    if (to < from) return;
    out.push({
      range: { startLineNumber: from, startColumn: 1, endLineNumber: to, endColumn: 1 },
      options: { isWholeLine: true, className, ...(ruler ? { overviewRuler: { color: ruler, position: 7 /* Full */ } } : {}) },
    });
  };
  const label = (line: number, content: string): void => {
    const end = (lines[line - 1] ?? '').length + 1;
    out.push({
      range: { startLineNumber: line, startColumn: end, endLineNumber: line, endColumn: end },
      options: { after: { content, inlineClassName: 'sunday-merge-label' }, showIfCollapsed: true },
    });
  };
  for (const b of blocks) {
    whole(b.start, b.start, 'sunday-merge-current-header', 'rgba(64, 200, 174, 0.8)');
    label(b.start, '  (Current Change)');
    whole(b.start + 1, (b.base ?? b.separator) - 1, 'sunday-merge-current');
    if (b.base !== undefined) whole(b.base, b.separator - 1, 'sunday-merge-base');
    whole(b.separator, b.separator, 'sunday-merge-separator');
    whole(b.separator + 1, b.end - 1, 'sunday-merge-incoming');
    whole(b.end, b.end, 'sunday-merge-incoming-header', 'rgba(64, 166, 255, 0.8)');
    label(b.end, '  (Incoming Change)');
  }
  return out;
}
