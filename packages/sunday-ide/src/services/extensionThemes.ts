/**
 * A VS Code colour theme from an extension → a Sunday theme. Sunday paints
 * its chrome, editor and terminal from one palette, so the palette is read
 * from the theme's workbench colours (editor, side bar, activity bar,
 * buttons, terminal ANSI colours) with sensible fallbacks; the theme's own
 * token colours and editor colours then go to Monaco unchanged.
 */
import type { ContributedTheme, TokenColorRule } from '../../electron/extensionContributions.js';
import type { MonacoThemeData, ThemeDef, ThemeKind, ThemePalette } from '../theme/themes.js';

interface Rgba {
  r: number;
  g: number;
  b: number;
  a: number;
}

const HEX = /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;

function parse(color: string | undefined): Rgba | null {
  if (!color || !HEX.test(color)) return null;
  let h = color.slice(1);
  if (h.length <= 4) h = [...h].map((c) => c + c).join('');
  const n = (i: number) => parseInt(h.slice(i, i + 2), 16);
  return { r: n(0), g: n(2), b: n(4), a: h.length === 8 ? n(6) / 255 : 1 };
}

function hex({ r, g, b }: { r: number; g: number; b: number }): string {
  const p = (v: number) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0');
  return `#${p(r)}${p(g)}${p(b)}`;
}

/** A colour (maybe with alpha) as the opaque `#rrggbb` it shows over `under`. */
export function flatten(color: string | undefined, under: string): string | null {
  const c = parse(color);
  if (!c) return null;
  const u = parse(under) ?? { r: 0, g: 0, b: 0, a: 1 };
  return hex({ r: c.r * c.a + u.r * (1 - c.a), g: c.g * c.a + u.g * (1 - c.a), b: c.b * c.a + u.b * (1 - c.a) });
}

/** `t` of the way from `a` to `b` (both opaque). */
export function mix(a: string, b: string, t: number): string {
  const x = parse(a) ?? { r: 0, g: 0, b: 0, a: 1 };
  const y = parse(b) ?? { r: 0, g: 0, b: 0, a: 1 };
  return hex({ r: x.r + (y.r - x.r) * t, g: x.g + (y.g - x.g) * t, b: x.b + (y.b - x.b) * t });
}

function lum(color: string): number {
  const c = parse(color) ?? { r: 0, g: 0, b: 0, a: 1 };
  const ch = (v: number) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * ch(c.r) + 0.7152 * ch(c.g) + 0.0722 * ch(c.b);
}

/** The selectors of a rule's scope: comma lists split, descendant selectors cut to their last scope. */
export function ruleSelectors(scope: TokenColorRule['scope']): string[] {
  const list = typeof scope === 'string' ? scope.split(',') : (scope ?? []).flatMap((s) => s.split(','));
  return list
    .map((s) => s.trim().split(/\s+/).pop() ?? '')
    .filter((s) => s && !s.startsWith('-'));
}

/**
 * The foreground a theme gives a scope, as TextMate picks it: the rule
 * whose selector is the longest prefix of the scope wins, a later rule
 * winning a tie.
 */
export function colorForScope(rules: readonly TokenColorRule[], scope: string): string | null {
  let best: { len: number; color: string } | null = null;
  for (const r of rules) {
    if (!r.settings.foreground) continue;
    for (const sel of ruleSelectors(r.scope)) {
      if (scope !== sel && !scope.startsWith(sel + '.')) continue;
      if (!best || sel.length >= best.len) best = { len: sel.length, color: r.settings.foreground };
    }
  }
  return best?.color ?? null;
}

/** Workbench colours Monaco understands, passed to it as the theme has them. */
const MONACO_COLOR = /^(editor|editorCursor|editorLineNumber|editorIndentGuide|editorWhitespace|editorBracket\w*|editorGutter|editorWidget|editorSuggestWidget|editorHoverWidget|editorOverviewRuler|editorError|editorWarning|editorInfo|editorLink|editorRuler|editorCodeLens|minimap\w*|scrollbarSlider|diffEditor|peekView\w*)\./;

function bare(color: string): string {
  return color.replace(/^#/, '');
}

export function themeDefFromContribution(t: ContributedTheme, extensionName: string): ThemeDef {
  const kind: ThemeKind = t.uiTheme === 'vs' || t.uiTheme === 'hc-light' ? 'light' : 'dark';
  const c = t.colors;
  const global = t.tokenColors.find((r) => r.scope === undefined)?.settings ?? {};
  const bg = flatten(c['editor.background'] ?? global.background, kind === 'light' ? '#ffffff' : '#000000') ?? (kind === 'light' ? '#ffffff' : '#1e1e1e');
  const pick = (keys: string[], fallback: string): string => {
    for (const k of keys) {
      const v = flatten(c[k], bg);
      if (v) return v;
    }
    return fallback;
  };
  const fg = pick(['editor.foreground', 'foreground'], flatten(global.foreground, bg) ?? (kind === 'light' ? '#1f1f1f' : '#d4d4d4'));
  const accent = pick(['button.background', 'focusBorder', 'activityBarBadge.background', 'statusBar.background'], kind === 'light' ? '#005fb8' : '#3794ff');
  const syntaxColor = (scopes: string[], fallback: string) => {
    for (const s of scopes) {
      const v = flatten(colorForScope(t.tokenColors, s) ?? undefined, bg);
      if (v) return v;
    }
    return fallback;
  };
  const palette: ThemePalette = {
    bg,
    bgDeep: pick(['terminal.background', 'panel.background'], mix(bg, '#000000', 0.06)),
    rail: pick(['activityBar.background', 'titleBar.activeBackground'], mix(bg, '#000000', 0.08)),
    sidebar: pick(['sideBar.background'], bg),
    tabActive: pick(['tab.activeBackground'], bg),
    hover: pick(['list.hoverBackground'], mix(bg, fg, 0.08)),
    active: pick(['list.activeSelectionBackground', 'editor.selectionBackground'], mix(bg, fg, 0.18)),
    border: pick(['panel.border', 'sideBar.border', 'editorGroup.border', 'tab.border'], mix(bg, fg, 0.12)),
    borderStrong: mix(bg, fg, 0.25),
    fg,
    fgDim: pick(['descriptionForeground'], mix(fg, bg, 0.3)),
    fgFaint: mix(fg, bg, 0.45),
    accent,
    accentFg: pick(['button.foreground'], lum(accent) > 0.35 ? '#111111' : '#ffffff'),
    danger: pick(['errorForeground', 'editorError.foreground'], '#f14c4c'),
    ok: pick(['terminal.ansiGreen', 'gitDecoration.addedResourceForeground'], '#89d185'),
    syntax: {
      comment: syntaxColor(['comment'], mix(fg, bg, 0.4)),
      keyword: syntaxColor(['keyword.control', 'keyword', 'storage.type'], accent),
      string: syntaxColor(['string.quoted', 'string'], fg),
      number: syntaxColor(['constant.numeric', 'constant'], fg),
      type: syntaxColor(['entity.name.type', 'support.type', 'entity.name.class'], fg),
      func: syntaxColor(['entity.name.function', 'support.function'], fg),
    },
    ansi: {
      red: pick(['terminal.ansiRed'], '#cd3131'),
      green: pick(['terminal.ansiGreen'], '#0dbc79'),
      yellow: pick(['terminal.ansiYellow'], '#e5e510'),
      blue: pick(['terminal.ansiBlue'], '#2472c8'),
      magenta: pick(['terminal.ansiMagenta'], '#bc3fbc'),
      cyan: pick(['terminal.ansiCyan'], '#11a8cd'),
    },
  };

  const rules: MonacoThemeData['rules'] = [];
  for (const r of t.tokenColors) {
    const foreground = r.settings.foreground && parse(r.settings.foreground) ? bare(r.settings.foreground) : undefined;
    const fontStyle = r.settings.fontStyle?.trim();
    if (!foreground && fontStyle === undefined) continue;
    for (const token of ruleSelectors(r.scope)) {
      rules.push({ token, ...(foreground ? { foreground } : {}), ...(fontStyle !== undefined ? { fontStyle } : {}) });
    }
  }
  const colors: Record<string, string> = {};
  for (const [k, v] of Object.entries(c)) if (MONACO_COLOR.test(k) && HEX.test(v)) colors[k] = v;

  return {
    id: t.id,
    label: t.label,
    kind,
    description: `From ${extensionName}`,
    source: extensionName,
    palette,
    monaco: { base: t.uiTheme === 'hc-black' ? 'hc-black' : kind === 'light' ? 'vs' : 'vs-dark', rules, colors },
  };
}
