/**
 * Editor settings → Monaco options. One function for both creating the
 * editor and applying a change in Settings, so the two never disagree.
 */
import type * as Monaco from 'monaco-editor';
import type { SundaySettings } from './settingsService';

/** "80, 120" → [80, 120]; anything that is not a sane column is dropped. */
export function parseRulers(text: string | undefined): number[] {
  if (!text) return [];
  const cols = text
    .split(/[,\s]+/)
    .map((t) => Number(t))
    .filter((n) => Number.isInteger(n) && n > 0 && n <= 500);
  return [...new Set(cols)].sort((a, b) => a - b);
}

export function editorOptionsFor(s: SundaySettings): Monaco.editor.IEditorOptions & Monaco.editor.IGlobalEditorOptions {
  return {
    fontSize: s.editorFontSize,
    fontFamily: s.editorFontFamily,
    fontLigatures: s.editorFontLigatures,
    lineHeight: s.editorLineHeight > 0 ? s.editorLineHeight : 0,
    tabSize: s.editorTabSize,
    insertSpaces: s.editorInsertSpaces,
    detectIndentation: s.editorDetectIndentation,
    wordWrap: s.editorWordWrap ? 'on' : 'off',
    minimap: { enabled: s.editorMinimap !== false },
    lineNumbers: s.editorLineNumbers,
    renderWhitespace: s.editorRenderWhitespace,
    cursorStyle: s.editorCursorStyle,
    cursorBlinking: s.editorCursorBlinking,
    bracketPairColorization: { enabled: s.editorBracketPairColorization },
    stickyScroll: { enabled: s.editorStickyScroll },
    rulers: parseRulers(s.editorRulers),
    multiCursorModifier: s.editorMultiCursorModifier,
    autoClosingBrackets: s.editorAutoClosingBrackets,
    formatOnPaste: s.editorFormatOnPaste,
    mouseWheelZoom: s.editorMouseWheelZoom,
    smoothScrolling: s.editorSmoothScrolling,
    quickSuggestions: s.editorQuickSuggestions ? { other: true, comments: false, strings: true } : false,
    acceptSuggestionOnEnter: s.editorAcceptSuggestionOnEnter,
    scrollBeyondLastLine: s.editorScrollBeyondLastLine,
  };
}

/**
 * Indentation for one file: its own (when detection is on and it has any),
 * otherwise the Tab size and Insert spaces settings.
 */
export function applyIndentation(model: Monaco.editor.ITextModel, s: SundaySettings): void {
  if (s.editorDetectIndentation) model.detectIndentation(s.editorInsertSpaces, s.editorTabSize);
  else model.updateOptions({ tabSize: s.editorTabSize, insertSpaces: s.editorInsertSpaces });
}
