import { describe, expect, it } from 'vitest';
import type { BlameLine } from '../../electron/preload';
import { blameDecorationFor } from './gitBlame';

const NOW = Date.UTC(2026, 11, 20);
const alice: BlameLine = {
  sha: 'abcdef0123456789abcdef0123456789abcdef01',
  author: 'Alice',
  authorMail: 'alice@example.com',
  authorTime: Math.floor(NOW / 1000) - 2 * 3600,
  summary: 'Fix the total',
  path: 'a.ts',
  uncommitted: false,
};

describe('blameDecorationFor', () => {
  it("puts who changed the line after the line's end", () => {
    expect(blameDecorationFor([alice, alice], 2, 18, NOW)).toEqual([
      {
        range: { startLineNumber: 2, startColumn: 18, endLineNumber: 2, endColumn: 18 },
        options: { after: { content: 'Alice, 2 hours ago • Fix the total', inlineClassName: 'sunday-blame-inline' }, showIfCollapsed: true },
      },
    ]);
  });

  it('shows nothing without blame for the line', () => {
    expect(blameDecorationFor(null, 1, 1, NOW)).toEqual([]);
    expect(blameDecorationFor([alice], 5, 1, NOW)).toEqual([]);
  });
});
