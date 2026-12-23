import { describe, expect, it } from 'vitest';
import { commentTag, csvFieldRanges, folderToList, indentSteps, nextBookmark, todoIn, toggleBookmark, typedPath } from './editorExtrasCore';

describe('csvFieldRanges', () => {
  it('splits on the separator, keeping quoted fields (with commas and doubled quotes) whole', () => {
    const line = 'id,"Smith, J","say ""hi""",42';
    expect(csvFieldRanges(line, ',').map(([a, b]) => line.slice(a, b))).toEqual(['id', '"Smith, J"', '"say ""hi"""', '42']);
    expect(csvFieldRanges('a\tb\t', '\t').map(([a, b]) => 'a\tb\t'.slice(a, b))).toEqual(['a', 'b', '']);
    expect(csvFieldRanges('', ',')).toEqual([[0, 0]]);
  });
});

describe('indentSteps', () => {
  it('gives each indentation step its level, spaces or tabs', () => {
    expect(indentSteps('      x', 2)).toEqual([
      { start: 0, end: 2, level: 0 },
      { start: 2, end: 4, level: 1 },
      { start: 4, end: 6, level: 2 },
    ]);
    expect(indentSteps('\t\tx', 4)).toEqual([
      { start: 0, end: 1, level: 0 },
      { start: 1, end: 2, level: 1 },
    ]);
    expect(indentSteps('x', 2)).toEqual([]);
    expect(indentSteps('    ', 2)).toEqual([]);
  });
});

describe('commentTag', () => {
  it('marks comments that start with !, ?, TODO, * or a second marker', () => {
    expect(commentTag('  // ! careful', '//')).toEqual({ start: 2, end: 14, tag: 'alert' });
    expect(commentTag('x = 1  # ? why', '#')?.tag).toBe('query');
    expect(commentTag('// todo: later', '//')?.tag).toBe('todo');
    expect(commentTag('// * see this', '//')?.tag).toBe('highlight');
    expect(commentTag('// // old code', '//')?.tag).toBe('strike');
    expect(commentTag('-- ! drop', '--')?.tag).toBe('alert');
  });

  it('leaves plain comments and "//" inside text alone', () => {
    expect(commentTag('// a plain note', '//')).toBeNull();
    expect(commentTag('const u = "https://x.dev"; // ! not this one either', '//')?.tag).toBe('alert');
    expect(commentTag('const u = "https://x.dev";', '//')).toBeNull();
  });
});

describe('todoIn', () => {
  it('finds the tag and what follows', () => {
    expect(todoIn('  // TODO: write the test')).toEqual({ tag: 'TODO', text: 'write the test', column: 5 });
    expect(todoIn('# FIXME - leaks')).toEqual({ tag: 'FIXME', text: 'leaks', column: 2 });
    expect(todoIn('const todoList = 1;')).toBeNull();
  });
});

describe('path completion', () => {
  it('finds the path typed in HTML, CSS and Markdown, never a web or absolute one', () => {
    expect(typedPath('<img src="./assets/lo', 'html')).toBe('./assets/lo');
    expect(typedPath('background: url(../img/', 'css')).toBe('../img/');
    expect(typedPath('see [the guide](docs/gu', 'markdown')).toBe('docs/gu');
    expect(typedPath('<a href="https://x', 'html')).toBeNull();
    expect(typedPath('<a href="/abs', 'html')).toBeNull();
    expect(typedPath('const x = "./a', 'typescript')).toBeNull();
  });

  it('lists the folder the path points at, relative to the file', () => {
    expect(folderToList('/p/site/pages', './assets/lo', '/')).toEqual({ dir: '/p/site/pages/assets', partial: 'lo' });
    expect(folderToList('/p/site/pages', '../img/', '/')).toEqual({ dir: '/p/site/img', partial: '' });
    expect(folderToList('C:\\p\\site', 'a', '\\')).toEqual({ dir: 'C:\\p\\site', partial: 'a' });
  });
});

describe('bookmarks', () => {
  it('toggles a line, and goes to the next or previous one across files, wrapping', () => {
    let list = toggleBookmark([], '/p/b.ts', 10);
    list = toggleBookmark(list, '/p/a.ts', 3);
    list = toggleBookmark(list, '/p/b.ts', 2);
    expect(list).toEqual([{ file: '/p/a.ts', line: 3 }, { file: '/p/b.ts', line: 2 }, { file: '/p/b.ts', line: 10 }]);
    expect(nextBookmark(list, '/p/b.ts', 2)).toEqual({ file: '/p/b.ts', line: 10 });
    expect(nextBookmark(list, '/p/b.ts', 10)).toEqual({ file: '/p/a.ts', line: 3 });
    expect(nextBookmark(list, '/p/a.ts', 3, true)).toEqual({ file: '/p/b.ts', line: 10 });
    expect(toggleBookmark(list, '/p/b.ts', 2)).toHaveLength(2);
    expect(nextBookmark([], '/p/a.ts', 1)).toBeNull();
  });
});
