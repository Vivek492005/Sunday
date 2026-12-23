import { describe, expect, it } from 'vitest';
import { BUNDLED_THEMES } from './bundledThemes';
import { THEMES, allThemes, buildTheme, contrastRatio, monacoThemeName, setExtensionThemes, themeById } from './themes';

describe('themes that ship with Sunday (Dracula, One Dark Pro)', () => {
  it("are listed right after Sunday's own, before an extension's, and found by id", () => {
    setExtensionThemes([{ ...THEMES[0], id: 'ext:a/b', label: 'From an extension' }]);
    const ids = allThemes().map((t) => t.id);
    expect(ids.slice(THEMES.length, THEMES.length + 2)).toEqual(['dracula', 'one-dark-pro']);
    expect(ids[ids.length - 1]).toBe('ext:a/b');
    expect(themeById('dracula').label).toBe('Dracula');
    expect(themeById('one-dark-pro').label).toBe('One Dark Pro');
    setExtensionThemes([]);
  });

  it("an extension cannot replace them", () => {
    setExtensionThemes([{ ...THEMES[0], id: 'dracula', label: 'Not Dracula' }]);
    expect(themeById('dracula').label).toBe('Dracula');
    expect(allThemes().filter((t) => t.id === 'dracula')).toHaveLength(1);
    setExtensionThemes([]);
  });

  it('credit their authors', () => {
    expect(BUNDLED_THEMES.map((t) => t.source)).toEqual(['Dracula Theme', 'Binaryify']);
    for (const t of BUNDLED_THEMES) expect(t.description).toMatch(/MIT/);
  });

  it('use ids Monaco accepts as they are', () => {
    for (const t of BUNDLED_THEMES) expect(monacoThemeName(t.id)).toBe(t.id);
  });

  it("paint the editor with the authors' own colours", () => {
    const dracula = buildTheme(themeById('dracula'));
    expect(dracula.monaco.colors['editor.background']).toBe('#282A36');
    expect(dracula.monaco.rules).toContainEqual({ token: 'comment', foreground: '6272A4' });
    expect(dracula.def.palette.syntax.keyword).toBe('#ff79c6');
    const oneDark = buildTheme(themeById('one-dark-pro'));
    expect(oneDark.monaco.colors['editor.background']).toBe('#282c34');
    expect(oneDark.def.palette.syntax.keyword).toBe('#c678dd');
    expect(oneDark.terminal.red).toBe('#e05561');
  });

  it("Sunday's chrome uses each theme's signature colour as its accent, not the authors' grey button", () => {
    expect(themeById('dracula').palette.accent).toBe('#bd93f9');
    expect(themeById('one-dark-pro').palette.accent).toBe('#61afef');
    // The authors' button colours, which would make a dull accent:
    expect(themeById('dracula').palette.accent.toLowerCase()).not.toBe('#44475a');
    expect(themeById('one-dark-pro').palette.accent.toLowerCase()).not.toBe('#404754');
  });
});

describe.each(BUNDLED_THEMES.map((t) => [t.id, t] as const))('theme %s', (_id, def) => {
  const p = def.palette;
  const built = buildTheme(def);

  it.each([
    ['editor', p.bg],
    ['sidebar', p.sidebar],
    ['rail', p.rail],
    ['active tab', p.tabActive],
    ['terminal', p.bgDeep],
  ])('main text is readable on the %s background', (_where, bg) => {
    expect(contrastRatio(p.fg, bg)).toBeGreaterThanOrEqual(4.5);
  });

  it('dimmed text stays readable, faint text meets 3:1', () => {
    expect(contrastRatio(p.fgDim, p.bg)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(p.fgDim, p.sidebar)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(p.fgFaint, p.bg)).toBeGreaterThanOrEqual(3);
  });

  it('the accent Sunday picked is readable: text on it, and small accent text on rows', () => {
    expect(contrastRatio(p.accentFg, p.accent)).toBeGreaterThanOrEqual(4.5);
    const text = built.cssVars['--sunday-accent-text'];
    for (const bg of [p.sidebar, p.hover, p.active]) expect(contrastRatio(text, bg), bg).toBeGreaterThanOrEqual(4.5);
  });

  it("syntax colours are readable; comments stay as the authors made them (3:1, like faint text)", () => {
    for (const [token, colour] of Object.entries(p.syntax)) {
      expect(contrastRatio(colour, p.bg), `${token} ${colour}`).toBeGreaterThanOrEqual(token === 'comment' ? 3 : 4.5);
    }
  });

  it('terminal ANSI colours are readable on the terminal background', () => {
    for (const [name, colour] of Object.entries(p.ansi)) expect(contrastRatio(colour, p.bgDeep), name).toBeGreaterThanOrEqual(3);
  });

  it('builds the CSS variables, and Monaco and terminal themes', () => {
    for (const v of ['--sunday-bg', '--sunday-fg', '--sunday-accent', '--sunday-statusbar', '--sunday-scrollbar']) expect(built.cssVars[v], v).toMatch(/^(#|rgba)/);
    expect(built.monaco.base).toBe('vs-dark');
    expect(built.terminal.background).toBe(p.bgDeep);
    for (const r of built.monaco.rules) if (r.foreground) expect(r.foreground).toMatch(/^[0-9a-f]{6}$/i);
  });
});
