import { describe, expect, it } from 'vitest';
import { filesToPicks, filterPicks, scoreMatch } from './quickOpen';

describe('scoreMatch', () => {
  it('matches characters in order, case-insensitively', () => {
    expect(scoreMatch('uts', 'utils.ts')).not.toBeNull();
    expect(scoreMatch('UTS', 'utils.ts')).not.toBeNull();
    expect(scoreMatch('stu', 'utils.ts')).toBeNull();
    expect(scoreMatch('', 'anything')).toBe(0);
  });

  it('prefers consecutive matches and word starts', () => {
    expect(scoreMatch('app', 'app.ts')!).toBeGreaterThan(scoreMatch('app', 'a_p_p.ts')!);
    expect(scoreMatch('ma', 'main.ts')!).toBeGreaterThan(scoreMatch('ma', 'gamma.ts')!);
  });
});

describe('filesToPicks', () => {
  it('splits paths into name and folder relative to the root (Windows and POSIX)', () => {
    const picks = filesToPicks('C:\\ws\\proj', ['C:\\ws\\proj\\src\\lib\\util.ts', 'C:\\ws\\proj\\README.md']);
    expect(picks).toEqual([
      { id: 'C:\\ws\\proj\\src\\lib\\util.ts', label: 'util.ts', detail: 'src/lib' },
      { id: 'C:\\ws\\proj\\README.md', label: 'README.md', detail: undefined },
    ]);
    expect(filesToPicks('/home/a/p/', ['/home/a/p/x/y.py'])[0]).toMatchObject({ label: 'y.py', detail: 'x' });
  });
});

describe('filterPicks', () => {
  const picks = filesToPicks('/p', ['/p/src/ui/tests/x.ts', '/p/src/utils.ts', '/p/docs/usage.md', '/p/src/main.ts']);

  it('ranks file-name matches above folder-only matches', () => {
    expect(filterPicks('uts', picks)[0].label).toBe('utils.ts');
  });

  it('can match through the folder path', () => {
    expect(filterPicks('docs/us', picks).map((p) => p.label)).toEqual(['usage.md']);
  });

  it('returns everything (capped) for an empty query and nothing for no match', () => {
    expect(filterPicks('', picks)).toHaveLength(4);
    expect(filterPicks('', picks, 2)).toHaveLength(2);
    expect(filterPicks('zzz', picks)).toEqual([]);
  });
});
