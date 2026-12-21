import { describe, expect, it } from 'vitest';
import type { ContributedTheme } from '../../electron/extensionContributions';
import { buildTheme } from '../theme/themes';
import { colorForScope, flatten, mix, ruleSelectors, themeDefFromContribution } from './extensionThemes';

const night: ContributedTheme = {
  extensionId: 'pub.night',
  id: 'ext:pub.night/Night',
  label: 'Night',
  uiTheme: 'vs-dark',
  colors: {
    'editor.background': '#101820',
    'editor.foreground': '#e0e6f0',
    'activityBar.background': '#0a1018',
    'sideBar.background': '#0c141c',
    'list.hoverBackground': '#ffffff1a',
    'button.background': '#ff9e3b',
    'terminal.ansiRed': '#ff5370',
    'editorCursor.foreground': '#ff9e3b',
    'statusBar.background': '#0a1018',
    'editor.lineHighlightBackground': 'not-a-colour',
  },
  tokenColors: [
    { scope: 'comment', settings: { foreground: '#5c6773', fontStyle: 'italic' } },
    { scope: 'keyword, storage.type', settings: { foreground: '#ff9e3b' } },
    { scope: 'keyword.control', settings: { foreground: '#c792ea' } },
    { scope: ['string', 'meta.tag string.quoted'], settings: { foreground: '#c3e88d' } },
    { scope: 'constant.numeric', settings: { foreground: '#f78c6c' } },
    { scope: 'entity.name.function', settings: { fontStyle: 'bold' } },
  ],
};

describe('colour helpers', () => {
  it('flattens alpha over the background and mixes colours', () => {
    expect(flatten('#ffffff1a', '#000000')).toBe('#1a1a1a');
    expect(flatten('#abc', '#000000')).toBe('#aabbcc');
    expect(flatten('rgb(1,2,3)', '#000000')).toBeNull();
    expect(mix('#000000', '#ffffff', 0.5)).toBe('#808080');
  });

  it('reads selectors as TextMate does and picks the most specific rule', () => {
    expect(ruleSelectors('keyword, storage.type')).toEqual(['keyword', 'storage.type']);
    expect(ruleSelectors(['meta.tag string.quoted', '-comment'])).toEqual(['string.quoted']);
    expect(colorForScope(night.tokenColors, 'keyword.control.flow.ts')).toBe('#c792ea');
    expect(colorForScope(night.tokenColors, 'keyword.operator')).toBe('#ff9e3b');
    expect(colorForScope(night.tokenColors, 'keywordish')).toBeNull();
  });
});

describe('themeDefFromContribution', () => {
  const def = themeDefFromContribution(night, 'Night Owl Pack');

  it('builds the palette from the workbench colours', () => {
    expect(def).toMatchObject({ id: 'ext:pub.night/Night', label: 'Night', kind: 'dark', source: 'Night Owl Pack', description: 'From Night Owl Pack' });
    expect(def.palette).toMatchObject({
      bg: '#101820',
      fg: '#e0e6f0',
      rail: '#0a1018',
      sidebar: '#0c141c',
      hover: '#283037', // #ffffff1a (10% white) over #101820
      accent: '#ff9e3b',
      accentFg: '#111111', // dark text on a light accent
    });
    expect(def.palette.syntax).toEqual({ comment: '#5c6773', keyword: '#c792ea', string: '#c3e88d', number: '#f78c6c', type: '#e0e6f0', func: '#e0e6f0' });
    expect(def.palette.ansi.red).toBe('#ff5370');
  });

  it('gives Monaco the theme\'s own token rules and the editor colours it understands', () => {
    const built = buildTheme(def);
    expect(built.monaco.base).toBe('vs-dark');
    expect(built.monaco.rules).toEqual(expect.arrayContaining([
      { token: 'comment', foreground: '5c6773', fontStyle: 'italic' },
      { token: 'keyword.control', foreground: 'c792ea' },
      { token: 'string.quoted', foreground: 'c3e88d' },
      { token: 'entity.name.function', fontStyle: 'bold' },
    ]));
    // The theme's rules come after Sunday's palette rules, so they win.
    const idx = (token: string) => built.monaco.rules.map((r) => r.token).lastIndexOf(token);
    expect(built.monaco.rules[idx('comment')]).toEqual({ token: 'comment', foreground: '5c6773', fontStyle: 'italic' });
    expect(built.monaco.colors['editorCursor.foreground']).toBe('#ff9e3b');
    expect(built.monaco.colors['statusBar.background']).toBeUndefined();
    expect(built.monaco.colors['editor.lineHighlightBackground']).not.toBe('not-a-colour');
    expect(built.cssVars['--sunday-accent']).toBe('#ff9e3b');
  });

  it('treats vs and hc-light as light themes, with fallbacks for a theme that sets almost nothing', () => {
    const light = themeDefFromContribution({ ...night, uiTheme: 'vs', colors: {}, tokenColors: [] }, 'Pack');
    expect(light.kind).toBe('light');
    expect(light.palette.bg).toBe('#ffffff');
    expect(light.monaco?.base).toBe('vs');
    expect(themeDefFromContribution({ ...night, uiTheme: 'hc-light' }, 'Pack').kind).toBe('light');
    expect(themeDefFromContribution({ ...night, uiTheme: 'hc-black' }, 'Pack').monaco?.base).toBe('hc-black');
  });
});
