/**
 * Sunday's built-in colour themes, defined once.
 *
 * Each theme is a small palette. `buildTheme` turns it into everything that
 * paints the IDE: the CSS variables for the app chrome, a Monaco editor
 * theme, and the terminal's ANSI palette. Before this file those lived in
 * four places (sunday.css, monacoSetup.ts, Terminal.tsx, scrollbar CSS) and
 * drifted apart: the terminal stayed dark in Sunday Light.
 *
 * Pure: no DOM, no Monaco import, so it is unit-tested (contrast included).
 */

export type ThemeKind = 'dark' | 'light';

export interface ThemePalette {
  bg: string; // editor surface
  bgDeep: string; // terminal, deepest panels
  rail: string; // activity rail + title bar
  sidebar: string;
  tabActive: string;
  hover: string;
  active: string; // selected rows, selection
  border: string;
  borderStrong: string;
  fg: string;
  fgDim: string;
  fgFaint: string;
  accent: string;
  accentFg: string; // text drawn on the accent colour
  danger: string;
  ok: string;
  syntax: { comment: string; keyword: string; string: string; number: string; type: string; func: string };
  ansi: { red: string; green: string; yellow: string; blue: string; magenta: string; cyan: string };
}

export interface ThemeDef {
  id: string;
  label: string;
  kind: ThemeKind;
  description: string;
  palette: ThemePalette;
  /** Set for a theme an extension adds: the extension's name, shown next to the label. */
  source?: string;
  /** An extension theme's own editor rules and colours, laid over the ones built from the palette. */
  monaco?: { base?: MonacoThemeData['base']; rules: MonacoThemeData['rules']; colors: Record<string, string> };
}

export interface MonacoThemeData {
  base: 'vs' | 'vs-dark' | 'hc-black';
  inherit: boolean;
  rules: { token: string; foreground?: string; fontStyle?: string }[];
  colors: Record<string, string>;
}

export interface TerminalTheme {
  background: string;
  foreground: string;
  cursor: string;
  cursorAccent: string;
  selectionBackground: string;
  black: string;
  red: string;
  green: string;
  yellow: string;
  blue: string;
  magenta: string;
  cyan: string;
  white: string;
  brightBlack: string;
  brightRed: string;
  brightGreen: string;
  brightYellow: string;
  brightBlue: string;
  brightMagenta: string;
  brightCyan: string;
  brightWhite: string;
}

export interface BuiltTheme {
  def: ThemeDef;
  cssVars: Record<string, string>;
  monaco: MonacoThemeData;
  terminal: TerminalTheme;
}

import { BUNDLED_THEMES } from './bundledThemes.js';

export const DEFAULT_THEME_ID = 'sunday-dark';

export const THEMES: readonly ThemeDef[] = [
  {
    id: 'sunday-dark',
    label: 'Sunday Dark',
    kind: 'dark',
    description: 'Warm late-evening brown with a sun-gold accent.',
    palette: {
      bg: '#1a1611', bgDeep: '#14100b', rail: '#201a12', sidebar: '#221c14', tabActive: '#2a2318',
      hover: '#2a2318', active: '#4a3d28', border: '#33291a', borderStrong: '#4a3d28',
      fg: '#e8e0d0', fgDim: '#a89a7c', fgFaint: '#8a7a5c',
      accent: '#f5b942', accentFg: '#1a1611', danger: '#e05c5c', ok: '#7bc98a',
      syntax: { comment: '#978768', keyword: '#f5b942', string: '#a8c98a', number: '#e08a5c', type: '#7cc9c9', func: '#e8c47a' },
      ansi: { red: '#e05c5c', green: '#7bc98a', yellow: '#f5b942', blue: '#7aa5d2', magenta: '#c792ea', cyan: '#6fc3c3' },
    },
  },
  {
    id: 'sunday-light',
    label: 'Sunday Light',
    kind: 'light',
    description: 'Morning paper with an amber accent.',
    palette: {
      bg: '#f7f2e8', bgDeep: '#efe8d8', rail: '#e9e0cd', sidebar: '#f2ecdd', tabActive: '#fbf8f0',
      hover: '#e4d9bf', active: '#d9cba6', border: '#d5c7a4', borderStrong: '#b8a67e',
      fg: '#2a2318', fgDim: '#5c4f38', fgFaint: '#7a6a4c',
      accent: '#9a6812', accentFg: '#fffdf7', danger: '#b5302a', ok: '#2a7a3a',
      syntax: { comment: '#6f6044', keyword: '#87590c', string: '#3f6e31', number: '#a14f22', type: '#22706f', func: '#6c4a8a' },
      ansi: { red: '#b5302a', green: '#2a7a3a', yellow: '#8a5d10', blue: '#2a5a8a', magenta: '#7a3a8a', cyan: '#1f6f6f' },
    },
  },
  {
    id: 'sunday-midnight',
    label: 'Sunday Midnight',
    kind: 'dark',
    description: 'Twilight indigo from the Sunday website, with a gold accent.',
    palette: {
      bg: '#0f1330', bgDeep: '#0a0e22', rail: '#121739', sidebar: '#141a40', tabActive: '#1c2350',
      hover: '#1c2350', active: '#2c3570', border: '#232a58', borderStrong: '#343e7a',
      fg: '#e6e8f5', fgDim: '#a3a8cc', fgFaint: '#8187b0',
      accent: '#f5c25a', accentFg: '#0f1330', danger: '#ff6b7a', ok: '#7ad7a0',
      syntax: { comment: '#7a80aa', keyword: '#f5c25a', string: '#9fd8a8', number: '#ff9e7a', type: '#7ec8ff', func: '#c9b3ff' },
      ansi: { red: '#ff6b7a', green: '#7ad7a0', yellow: '#f5c25a', blue: '#7ea6ff', magenta: '#c9a0ff', cyan: '#6fd6e0' },
    },
  },
  {
    id: 'sunday-ocean',
    label: 'Sunday Ocean',
    kind: 'dark',
    description: 'Deep sea teal with an aqua accent.',
    palette: {
      bg: '#0e1d22', bgDeep: '#0a161a', rail: '#10232a', sidebar: '#122830', tabActive: '#18343d',
      hover: '#18343d', active: '#24505c', border: '#1d3a43', borderStrong: '#2c5662',
      fg: '#dcecef', fgDim: '#9bbcc2', fgFaint: '#7a9aa1',
      accent: '#4fd1c5', accentFg: '#0a161a', danger: '#ff7a7a', ok: '#8ee08e',
      syntax: { comment: '#6f9198', keyword: '#4fd1c5', string: '#c3e88d', number: '#ffb07a', type: '#82c8ff', func: '#f7d774' },
      ansi: { red: '#ff7a7a', green: '#8ee08e', yellow: '#f7d774', blue: '#82c8ff', magenta: '#d4a0ff', cyan: '#4fd1c5' },
    },
  },
  {
    id: 'sunday-forest',
    label: 'Sunday Forest',
    kind: 'dark',
    description: 'Evergreen with a fresh lime accent.',
    palette: {
      bg: '#141c16', bgDeep: '#0f1611', rail: '#17211a', sidebar: '#1a251d', tabActive: '#223026',
      hover: '#223026', active: '#33483a', border: '#26352b', borderStrong: '#38503f',
      fg: '#e1ead9', fgDim: '#a5b59c', fgFaint: '#85977c',
      accent: '#a6e05a', accentFg: '#0f1611', danger: '#f07a6a', ok: '#a6e05a',
      syntax: { comment: '#7c8f74', keyword: '#a6e05a', string: '#e6c87a', number: '#f0a06a', type: '#7ad0c0', func: '#9cc8f0' },
      ansi: { red: '#f07a6a', green: '#a6e05a', yellow: '#e6c87a', blue: '#7fb0e8', magenta: '#d09ae0', cyan: '#7ad0c0' },
    },
  },
  {
    id: 'sunday-dawn',
    label: 'Sunday Dawn',
    kind: 'light',
    description: 'Cool morning grey with a sky-blue accent.',
    palette: {
      bg: '#f6f8fb', bgDeep: '#eceff5', rail: '#e6eaf2', sidebar: '#eef1f6', tabActive: '#ffffff',
      hover: '#dfe5ef', active: '#cdd7e8', border: '#d3dae6', borderStrong: '#aab6cc',
      fg: '#1d2433', fgDim: '#4a556b', fgFaint: '#66718a',
      accent: '#2f63c4', accentFg: '#ffffff', danger: '#c0352b', ok: '#23804a',
      syntax: { comment: '#5c6782', keyword: '#2f63c4', string: '#23804a', number: '#b0511e', type: '#0f7a8a', func: '#7a3aa8' },
      ansi: { red: '#c0352b', green: '#23804a', yellow: '#8a6400', blue: '#2f63c4', magenta: '#7a3aa8', cyan: '#0f7a8a' },
    },
  },
  {
    id: 'sunday-contrast',
    label: 'Sunday High Contrast',
    kind: 'dark',
    description: 'Black and white with a yellow accent, for maximum readability.',
    palette: {
      bg: '#000000', bgDeep: '#000000', rail: '#000000', sidebar: '#000000', tabActive: '#1a1a1a',
      hover: '#1f1f1f', active: '#333333', border: '#6f6f6f', borderStrong: '#ffffff',
      fg: '#ffffff', fgDim: '#e0e0e0', fgFaint: '#c4c4c4',
      accent: '#ffd400', accentFg: '#000000', danger: '#ff6b6b', ok: '#5cff8a',
      syntax: { comment: '#b8f5b8', keyword: '#ffd400', string: '#ffb4ff', number: '#9fe6ff', type: '#7dfcff', func: '#ffffff' },
      ansi: { red: '#ff6b6b', green: '#5cff8a', yellow: '#ffd400', blue: '#80b4ff', magenta: '#ff9cff', cyan: '#7dfcff' },
    },
  },
];

let extensionThemes: readonly ThemeDef[] = [];
const themeListeners = new Set<() => void>();

/** Replace the themes installed extensions add (after Sunday's own in every list). */
export function setExtensionThemes(defs: readonly ThemeDef[]): void {
  extensionThemes = defs.filter((d) => !THEMES.some((t) => t.id === d.id) && !BUNDLED_THEMES.some((t) => t.id === d.id));
  for (const fn of themeListeners) fn();
}

/**
 * The name a theme is defined under in Monaco, which accepts only letters,
 * digits and '-' ("Illegal theme name!" otherwise). Sunday's own ids already
 * are; an extension theme's id ("ext:<extension>/<label>") gets a readable
 * part plus a hash of the whole id, so two themes never share a name.
 */
export function monacoThemeName(id: string): string {
  if (/^[a-z0-9-]+$/i.test(id)) return id;
  let h = 0x811c9dc5;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  const readable = id.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48);
  return `sunday-x-${readable}-${h.toString(16).padStart(8, '0')}`;
}

/** Sunday's themes, the two that ship with it (Dracula, One Dark Pro), then those of installed extensions. */
export function allThemes(): readonly ThemeDef[] {
  return [...THEMES, ...BUNDLED_THEMES, ...extensionThemes];
}

/** Called whenever the extension themes change; returns the unsubscribe. */
export function onThemesChanged(fn: () => void): () => void {
  themeListeners.add(fn);
  return () => themeListeners.delete(fn);
}

/** Look up a theme; unknown ids (old settings, typos, a removed extension) fall back to Sunday Dark. */
export function themeById(id: string | undefined): ThemeDef {
  return allThemes().find((t) => t.id === id) ?? (THEMES.find((t) => t.id === DEFAULT_THEME_ID) as ThemeDef);
}

/** `#rrggbb` + alpha (0..1) → `rgba(...)`. */
export function withAlpha(hex: string, alpha: number): string {
  const { r, g, b } = parseHex(hex);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

/** Monaco wants colours without `#` in token rules. */
function bare(hex: string): string {
  return hex.replace(/^#/, '');
}

/** `#rrggbb` + 2-digit alpha suffix, the form Monaco's colour table accepts. */
function hexA(hex: string, alpha: number): string {
  const a = Math.round(Math.max(0, Math.min(1, alpha)) * 255)
    .toString(16)
    .padStart(2, '0');
  return `${hex}${a}`;
}

export function buildTheme(def: ThemeDef): BuiltTheme {
  const p = def.palette;
  const cssVars: Record<string, string> = {
    '--sunday-bg': p.bg,
    '--sunday-bg-deep': p.bgDeep,
    '--sunday-rail': p.rail,
    '--sunday-sidebar': p.sidebar,
    '--sunday-tab-active': p.tabActive,
    '--sunday-tab-inactive': p.bg,
    '--sunday-titlebar': p.rail,
    '--sunday-hover': p.hover,
    '--sunday-active': p.active,
    '--sunday-border': p.border,
    '--sunday-border-strong': p.borderStrong,
    '--sunday-fg': p.fg,
    '--sunday-fg-dim': p.fgDim,
    '--sunday-fg-faint': p.fgFaint,
    '--sunday-accent': p.accent,
    '--sunday-accent-fg': p.accentFg,
    '--sunday-accent-soft': withAlpha(p.accent, 0.14),
    // Small accent-coloured text (file badges) must stay readable on selected rows too.
    '--sunday-accent-text': readableOn(p.accent, [p.sidebar, p.hover, p.active], def.kind),
    '--sunday-danger': p.danger,
    '--sunday-ok': p.ok,
    '--sunday-statusbar': p.accent,
    '--sunday-statusbar-fg': p.accentFg,
    '--sunday-scrollbar': p.borderStrong,
    '--sunday-scrollbar-hover': p.active,
    // Menus and popovers sit on the raised surface; a light theme needs a soft shadow.
    '--sunday-popover': p.tabActive,
    '--sunday-shadow': def.kind === 'light' ? 'rgba(60, 45, 20, 0.18)' : 'rgba(0, 0, 0, 0.55)',
  };

  const monaco: MonacoThemeData = {
    base: def.monaco?.base ?? (def.id === 'sunday-contrast' ? 'hc-black' : def.kind === 'light' ? 'vs' : 'vs-dark'),
    inherit: true,
    rules: [
      { token: 'comment', foreground: bare(p.syntax.comment), fontStyle: 'italic' },
      { token: 'keyword', foreground: bare(p.syntax.keyword) },
      { token: 'string', foreground: bare(p.syntax.string) },
      { token: 'number', foreground: bare(p.syntax.number) },
      { token: 'type', foreground: bare(p.syntax.type) },
      { token: 'function', foreground: bare(p.syntax.func) },
      // The same colours for TextMate scopes (languages coloured by an extension's grammar).
      { token: 'storage', foreground: bare(p.syntax.keyword) },
      { token: 'constant.numeric', foreground: bare(p.syntax.number) },
      { token: 'constant.language', foreground: bare(p.syntax.number) },
      { token: 'entity.name.type', foreground: bare(p.syntax.type) },
      { token: 'entity.name.class', foreground: bare(p.syntax.type) },
      { token: 'support.type', foreground: bare(p.syntax.type) },
      { token: 'support.class', foreground: bare(p.syntax.type) },
      { token: 'entity.name.function', foreground: bare(p.syntax.func) },
      { token: 'support.function', foreground: bare(p.syntax.func) },
      { token: 'entity.name.tag', foreground: bare(p.syntax.keyword) },
      { token: 'entity.other.attribute-name', foreground: bare(p.syntax.type) },
      { token: 'markup.heading', foreground: bare(p.syntax.keyword) },
      ...(def.monaco?.rules ?? []),
    ],
    colors: {
      'editor.background': p.bg,
      'editor.foreground': p.fg,
      'editor.lineHighlightBackground': hexA(p.hover, 0.45),
      'editorLineNumber.foreground': p.fgFaint,
      'editorLineNumber.activeForeground': p.accent,
      'editorCursor.foreground': p.accent,
      'editor.selectionBackground': hexA(p.active, def.kind === 'light' ? 0.7 : 0.6),
      'editor.inactiveSelectionBackground': hexA(p.active, 0.35),
      'editorIndentGuide.background1': p.border,
      'editorIndentGuide.activeBackground1': p.borderStrong,
      'editorWidget.background': p.sidebar,
      'editorWidget.border': p.borderStrong,
      'editorSuggestWidget.background': p.sidebar,
      'editorSuggestWidget.selectedBackground': p.active,
      'editorHoverWidget.background': p.sidebar,
      'editorHoverWidget.border': p.borderStrong,
      'editorGutter.background': p.bg,
      'scrollbarSlider.background': hexA(p.borderStrong, 0.55),
      'scrollbarSlider.hoverBackground': hexA(p.borderStrong, 0.8),
      'minimap.background': p.bg,
      'editorError.foreground': p.danger,
      'editorWarning.foreground': p.syntax.number,
      ...(def.monaco?.colors ?? {}),
    },
  };

  const terminal: TerminalTheme = {
    background: p.bgDeep,
    foreground: p.fg,
    cursor: p.accent,
    cursorAccent: p.bgDeep,
    selectionBackground: withAlpha(p.accent, 0.28),
    black: def.kind === 'light' ? p.fg : p.bgDeep,
    red: p.ansi.red,
    green: p.ansi.green,
    yellow: p.ansi.yellow,
    blue: p.ansi.blue,
    magenta: p.ansi.magenta,
    cyan: p.ansi.cyan,
    white: def.kind === 'light' ? p.fgDim : p.fg,
    brightBlack: p.fgFaint,
    brightRed: p.ansi.red,
    brightGreen: p.ansi.green,
    brightYellow: p.ansi.yellow,
    brightBlue: p.ansi.blue,
    brightMagenta: p.ansi.magenta,
    brightCyan: p.ansi.cyan,
    brightWhite: def.kind === 'light' ? p.fg : '#ffffff',
  };

  return { def, cssVars, monaco, terminal };
}

// ---------------------------------------------------------------- contrast

function parseHex(hex: string): { r: number; g: number; b: number } {
  const m = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!m) throw new Error(`not a #rrggbb colour: ${hex}`);
  const n = parseInt(m[1], 16);
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}

/** WCAG 2.x relative luminance. */
export function luminance(hex: string): number {
  const { r, g, b } = parseHex(hex);
  const lin = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

/**
 * The colour, darkened (light theme) or lightened (dark theme) just enough
 * to reach 4.5:1 on every given background. Unchanged when it already does.
 */
export function readableOn(hex: string, backgrounds: readonly string[], kind: 'light' | 'dark', min = 4.5): string {
  const { r, g, b } = parseHex(hex);
  const target = kind === 'light' ? 0 : 255;
  for (let t = 0; t <= 1.0001; t += 0.02) {
    const mix = (c: number) => Math.round(c + (target - c) * t);
    const out = '#' + [mix(r), mix(g), mix(b)].map((c) => c.toString(16).padStart(2, '0')).join('');
    if (backgrounds.every((bg) => contrastRatio(out, bg) >= min)) return out;
  }
  return kind === 'light' ? '#000000' : '#ffffff';
}

/** WCAG contrast ratio between two colours (1..21). */
export function contrastRatio(a: string, b: string): number {
  const la = luminance(a);
  const lb = luminance(b);
  const [hi, lo] = la > lb ? [la, lb] : [lb, la];
  return (hi + 0.05) / (lo + 0.05);
}
