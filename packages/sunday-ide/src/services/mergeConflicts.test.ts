import { describe, expect, it } from 'vitest';
import { conflictDecorations, findConflicts, hasConflictMarkers, resolveEdit, resolvedLines } from './mergeConflicts';

const FILE = [
  'const a = 1;', // 1
  '<<<<<<< HEAD', // 2
  'const total = a + 1;', // 3
  '=======', // 4
  'const total = a + 2;', // 5
  'const extra = true;', // 6
  '>>>>>>> feature/plus-two', // 7
  'export { total };', // 8
];

/** Apply one resolveEdit to lines, the way Monaco applies a range edit. */
function apply(lines: string[], edit: ReturnType<typeof resolveEdit>): string[] {
  const text = lines.join('\n');
  const offset = (line: number, col: number): number => {
    if (line > lines.length) return text.length;
    let o = 0;
    for (let i = 1; i < line; i++) o += lines[i - 1]!.length + 1;
    return o + Math.min(col - 1, lines[line - 1]!.length);
  };
  const a = offset(edit.startLineNumber, edit.startColumn);
  const b = offset(edit.endLineNumber, edit.endColumn);
  return (text.slice(0, a) + edit.text + text.slice(b)).split('\n');
}

describe('findConflicts', () => {
  it('finds a block with both sides and their labels', () => {
    expect(findConflicts(FILE)).toEqual([
      {
        start: 2,
        base: undefined,
        separator: 4,
        end: 7,
        currentLabel: 'HEAD',
        incomingLabel: 'feature/plus-two',
        current: ['const total = a + 1;'],
        incoming: ['const total = a + 2;', 'const extra = true;'],
      },
    ]);
  });

  it('reads the diff3 style, leaving the base out of the current side', () => {
    const lines = ['<<<<<<< HEAD', 'mine', '||||||| merged common ancestors', 'base', '=======', 'theirs', '>>>>>>> other'];
    const [b] = findConflicts(lines);
    expect(b).toMatchObject({ start: 1, base: 3, separator: 5, end: 7, current: ['mine'], incoming: ['theirs'] });
  });

  it('finds several blocks, and ignores markers that do not make a block', () => {
    const lines = [...FILE, '<<<<<<< HEAD', 'x', '=======', 'y', '>>>>>>> b', '<<<<<<< lonely', 'no end', '=======  not a separator'];
    expect(findConflicts(lines).map((b) => [b.start, b.end])).toEqual([[2, 7], [9, 13]]);
    expect(findConflicts(['=======', '>>>>>>> x'])).toEqual([]);
    expect(findConflicts(['<<<<<<<< eight', '=======', '>>>>>>> x'])).toEqual([]);
  });
});

describe('resolving a block', () => {
  const [block] = findConflicts(FILE);

  it('keeps the chosen side and drops the markers', () => {
    expect(apply(FILE, resolveEdit(block!, 'current', FILE.length))).toEqual(['const a = 1;', 'const total = a + 1;', 'export { total };']);
    expect(apply(FILE, resolveEdit(block!, 'incoming', FILE.length))).toEqual(['const a = 1;', 'const total = a + 2;', 'const extra = true;', 'export { total };']);
    expect(apply(FILE, resolveEdit(block!, 'both', FILE.length))).toEqual([
      'const a = 1;',
      'const total = a + 1;',
      'const total = a + 2;',
      'const extra = true;',
      'export { total };',
    ]);
  });

  it('works for a block at the end of the file and for an empty side', () => {
    const lines = ['top', '<<<<<<< HEAD', '=======', 'theirs', '>>>>>>> b'];
    const [b] = findConflicts(lines);
    expect(resolvedLines(b!, 'current')).toEqual([]);
    expect(apply(lines, resolveEdit(b!, 'incoming', lines.length))).toEqual(['top', 'theirs']);
    expect(apply(lines, resolveEdit(b!, 'current', lines.length))).toEqual(['top', '']);
  });

  it('uses the file\u2019s line ending', () => {
    expect(resolveEdit(block!, 'both', FILE.length, '\r\n').text).toBe('const total = a + 1;\r\nconst total = a + 2;\r\nconst extra = true;\r\n');
  });
});

describe('conflictDecorations', () => {
  it('colours each side and labels the marker lines', () => {
    const d = conflictDecorations(findConflicts(FILE), FILE);
    expect(d.map((x) => [x.range.startLineNumber, x.range.endLineNumber, x.options.className ?? '', x.options.after?.content ?? ''])).toEqual([
      [2, 2, 'sunday-merge-current-header', ''],
      [2, 2, '', '  (Current Change)'],
      [3, 3, 'sunday-merge-current', ''],
      [4, 4, 'sunday-merge-separator', ''],
      [5, 6, 'sunday-merge-incoming', ''],
      [7, 7, 'sunday-merge-incoming-header', ''],
      [7, 7, '', '  (Incoming Change)'],
    ]);
    // The labels sit after the end of the marker lines, and show although their range is empty.
    const labels = d.filter((x) => x.options.after);
    expect(labels.map((x) => [x.range.startColumn, x.range.endColumn, x.options.showIfCollapsed])).toEqual([
      [FILE[1]!.length + 1, FILE[1]!.length + 1, true],
      [FILE[6]!.length + 1, FILE[6]!.length + 1, true],
    ]);
  });

  it('dims a diff3 base and skips an empty side', () => {
    const lines = ['<<<<<<< HEAD', '||||||| base', 'b', '=======', 'theirs', '>>>>>>> x'];
    expect(conflictDecorations(findConflicts(lines), lines).filter((x) => x.options.className).map((x) => x.options.className)).toEqual([
      'sunday-merge-current-header',
      'sunday-merge-base',
      'sunday-merge-separator',
      'sunday-merge-incoming',
      'sunday-merge-incoming-header',
    ]);
  });
});

describe('hasConflictMarkers', () => {
  it('needs all three markers at line starts', () => {
    expect(hasConflictMarkers(FILE.join('\n'))).toBe(true);
    expect(hasConflictMarkers('a <<<<<<< b\n=======\n>>>>>>> c')).toBe(false);
    expect(hasConflictMarkers('<<<<<<< HEAD\nno separator\n>>>>>>> x')).toBe(false);
  });
});
