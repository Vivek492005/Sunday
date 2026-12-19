import { describe, expect, it } from 'vitest';
import { THEMES, buildTheme, contrastRatio, themeById, DEFAULT_THEME_ID } from './themes';

describe('theme registry', () => {
  it('has unique ids and the two original themes', () => {
    const ids = THEMES.map((t) => t.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toContain('sunday-dark');
    expect(ids).toContain('sunday-light');
    expect(THEMES.length).toBeGreaterThanOrEqual(6);
  });

  it('falls back to Sunday Dark for unknown or missing ids', () => {
    expect(themeById('no-such-theme').id).toBe(DEFAULT_THEME_ID);
    expect(themeById(undefined).id).toBe(DEFAULT_THEME_ID);
    expect(themeById('sunday-ocean').id).toBe('sunday-ocean');
  });

  it('computes the WCAG contrast ratio correctly', () => {
    expect(contrastRatio('#000000', '#ffffff')).toBeCloseTo(21, 5);
    expect(contrastRatio('#777777', '#777777')).toBeCloseTo(1, 5);
  });
});

describe.each(THEMES.map((t) => [t.id, t] as const))('theme %s', (_id, def) => {
  const built = buildTheme(def);
  const p = def.palette;
  // Body text must be readable on every surface it is drawn on (WCAG AA 4.5:1).
  const minBody = def.id === 'sunday-contrast' ? 7 : 4.5;

  it.each([
    ['editor', p.bg],
    ['sidebar', p.sidebar],
    ['rail', p.rail],
    ['active tab', p.tabActive],
    ['terminal', p.bgDeep],
  ])('main text is readable on the %s background', (_where, bg) => {
    expect(contrastRatio(p.fg, bg)).toBeGreaterThanOrEqual(minBody);
  });

  it('dimmed text stays readable (AA 4.5:1) on editor and sidebar', () => {
    expect(contrastRatio(p.fgDim, p.bg)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(p.fgDim, p.sidebar)).toBeGreaterThanOrEqual(4.5);
  });

  it('faint text (hints, line numbers) meets 3:1', () => {
    expect(contrastRatio(p.fgFaint, p.bg)).toBeGreaterThanOrEqual(3);
  });

  it('small accent text (file badges) is readable on plain, hovered and selected rows', () => {
    const t = buildTheme(def);
    const text = t.cssVars['--sunday-accent-text'];
    for (const bg of [p.sidebar, p.hover, p.active]) expect(contrastRatio(text, bg), bg).toBeGreaterThanOrEqual(4.5);
  });

  it('text on the accent (status bar, primary buttons) is readable', () => {
    expect(contrastRatio(p.accentFg, p.accent)).toBeGreaterThanOrEqual(4.5);
  });

  it('syntax colours are readable on the editor background', () => {
    for (const [token, colour] of Object.entries(p.syntax)) {
      expect(contrastRatio(colour, p.bg), `${token} ${colour}`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('terminal ANSI colours are readable on the terminal background', () => {
    for (const [name, colour] of Object.entries(p.ansi)) {
      expect(contrastRatio(colour, p.bgDeep), `${name} ${colour}`).toBeGreaterThanOrEqual(3);
    }
  });

  it('builds every CSS variable the stylesheet uses, plus Monaco and terminal themes', () => {
    for (const v of ['--sunday-bg', '--sunday-fg', '--sunday-accent', '--sunday-statusbar', '--sunday-scrollbar']) {
      expect(built.cssVars[v], v).toMatch(/^(#|rgba)/);
    }
    expect(built.monaco.colors['editor.background']).toBe(p.bg);
    expect(built.monaco.base).toBe(def.id === 'sunday-contrast' ? 'hc-black' : def.kind === 'light' ? 'vs' : 'vs-dark');
    expect(built.terminal.background).toBe(p.bgDeep);
    expect(built.terminal.foreground).toBe(p.fg);
    // Monaco token rules take colours without '#'.
    for (const r of built.monaco.rules) expect(r.foreground).toMatch(/^[0-9a-f]{6}$/i);
  });
});
