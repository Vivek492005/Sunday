/**
 * Typed access to Sunday settings (`~/.sunday-ide/settings.json` via IPC).
 * `applySettings` pushes values live: CSS theme on <html>, Monaco options
 * via a window event the editor subscribes to.
 */
import type { SundayAPI, SundaySettings } from '../../electron/preload';
import { buildTheme, themeById } from '../theme/themes';

declare global {
  interface Window {
    sunday?: SundayAPI;
  }
}

function bridge(): SundayAPI {
  const api = window.sunday;
  if (!api) {
    throw new Error(
      'Sunday bridge unavailable — the Sunday IDE renderer must run inside the Electron shell (`pnpm dev`).',
    );
  }
  return api;
}

export const DEFAULT_SETTINGS: SundaySettings = {
  theme: 'sunday-dark',
  fileIconTheme: 'sunday',
  editorFontSize: 13.5,
  editorFontFamily: "'JetBrains Mono', 'Cascadia Code', ui-monospace, Menlo, Consolas, monospace",
  editorTabSize: 2,
  editorWordWrap: false,
  editorMinimap: true,
  autoSave: false,
  terminalFontSize: 13,
  checkForUpdatesOnStartup: true,
  // LSP servers by Monaco language id. Edit in Settings → Language Servers.
  lspServers: {},
  // TS/JS (tsserver) and Python (Pyright) servers that ship with Sunday.
  builtinLanguageServers: true,
  // rust-analyzer, gopls, clangd, … when they are on PATH.
  detectLanguageServers: true,
  showStreak: true,
  streakReminders: true,
  progressNotices: true,
  voiceInput: true,
  syncIncludeSessions: false,
  voiceLanguage: 'auto',
  agentBrowser: false,
  // VS Code's defaults, except where Sunday already looked different
  // (sticky scroll on, smooth caret, bar cursor in the terminal).
  editorLineNumbers: 'on',
  editorRenderWhitespace: 'selection',
  editorCursorStyle: 'line',
  editorCursorBlinking: 'smooth',
  editorFontLigatures: false,
  editorLineHeight: 0,
  editorInsertSpaces: true,
  editorDetectIndentation: true,
  editorBracketPairColorization: true,
  editorStickyScroll: true,
  editorRulers: '',
  editorMultiCursorModifier: 'alt',
  editorAutoClosingBrackets: 'languageDefined',
  editorFormatOnSave: false,
  editorFormatOnPaste: true,
  pythonFormatWithRuff: true,
  formatWithPrettier: true,
  eslintEnabled: true,
  eslintFixOnSave: false,
  stylelintEnabled: true,
  stylelintFixOnSave: false,
  schemaDownloads: true,
  tailwindEnabled: true,
  errorLens: true,
  nextEditSuggestions: true,
  spellCheck: true,
  spellWords: '',
  rainbowCsv: true,
  emmet: true,
  markdownlint: true,
  editorconfig: true,
  sqlDialect: 'sql',
  indentRainbow: true,
  betterComments: true,
  pathCompletion: true,
  gitBlameStatusBar: true,
  gitBlameEditorDecoration: false,
  editorMouseWheelZoom: false,
  editorSmoothScrolling: true,
  editorQuickSuggestions: true,
  editorAcceptSuggestionOnEnter: 'on',
  editorScrollBeyondLastLine: false,
  autoSaveDelay: 1000,
  filesTrimTrailingWhitespace: false,
  filesInsertFinalNewline: false,
  filesExclude: '**/.git, **/.DS_Store, **/Thumbs.db',
  explorerConfirmDelete: true,
  terminalCursorStyle: 'bar',
  terminalCursorBlink: true,
  terminalScrollback: 1000,
  terminalLineHeight: 1.3,
  terminalCopyOnSelection: false,
  windowRestoreFolder: true,
};

/** Merge a partial settings object over the defaults (pure, tested). */
export function withDefaults(partial: Partial<SundaySettings>): SundaySettings {
  return { ...DEFAULT_SETTINGS, ...partial };
}

export const SETTINGS_APPLIED_EVENT = 'sunday:settings-applied';

let lastApplied: SundaySettings = { ...DEFAULT_SETTINGS };

/** The settings most recently applied (defaults until the first load). */
export function currentSettings(): SundaySettings {
  return lastApplied;
}

/**
 * Paint a theme on the app chrome: every CSS variable from the theme
 * registry, plus data-theme for the few CSS rules keyed on it. Used by
 * applySettings and by the theme picker's live preview (which must not save).
 */
export function applyThemeToDocument(themeId: string): string {
  const built = buildTheme(themeById(themeId));
  const root = document.documentElement;
  root.dataset.theme = built.def.id;
  root.dataset.themeKind = built.def.kind;
  for (const [name, value] of Object.entries(built.cssVars)) root.style.setProperty(name, value);
  return built.def.id;
}

/** Preview a theme everywhere (chrome, editor, terminal) without saving it. */
export function previewTheme(themeId: string): void {
  const id = applyThemeToDocument(themeId);
  window.dispatchEvent(
    new CustomEvent<SundaySettings>(SETTINGS_APPLIED_EVENT, { detail: { ...lastApplied, theme: id } }),
  );
}

/**
 * Apply settings live: theme via data-theme on <html>, editor options via a
 * CustomEvent that EditorArea listens for.
 */
export function applySettings(settings: SundaySettings): void {
  const theme = applyThemeToDocument(settings.theme);
  lastApplied = { ...settings, theme };
  window.dispatchEvent(new CustomEvent<SundaySettings>(SETTINGS_APPLIED_EVENT, { detail: lastApplied }));
}

export const settingsService = {
  async get(): Promise<SundaySettings> {
    try {
      const s = await bridge().settings.get();
      return withDefaults(s ?? {});
    } catch {
      return { ...DEFAULT_SETTINGS };
    }
  },
  async set(patch: Partial<SundaySettings>): Promise<SundaySettings> {
    const next = await bridge().settings.set(patch);
    const merged = withDefaults(next ?? {});
    applySettings(merged);
    return merged;
  },
};

export type { SundaySettings };
