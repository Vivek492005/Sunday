/**
 * Monaco editor bootstrap for Sunday IDE.
 * Monaco is used ONLY as the text-editing engine — the surrounding UI is
 * 100% Sunday's own. Defines the `sunday-dark` editor theme from Sunday tokens.
 */
import * as monaco from 'monaco-editor';
import editorWorker from 'monaco-editor/editor/editor.worker?worker';
import jsonWorker from 'monaco-editor/language/json/json.worker?worker';
import cssWorker from 'monaco-editor/language/css/css.worker?worker';
import htmlWorker from 'monaco-editor/language/html/html.worker?worker';
import tsWorker from 'monaco-editor/language/typescript/ts.worker?worker';

self.MonacoEnvironment = {
  getWorker(_: unknown, label: string) {
    if (label === 'json') return new jsonWorker();
    if (label === 'css' || label === 'scss' || label === 'less') return new cssWorker();
    if (label === 'html') return new htmlWorker();
    if (label === 'typescript' || label === 'javascript') return new tsWorker();
    return new editorWorker();
  },
};

let themeDefined = false;

export function ensureSundayTheme(): void {
  if (themeDefined) return;
  themeDefined = true;
  monaco.editor.defineTheme('sunday-dark', {
    base: 'vs-dark',
    inherit: true,
    rules: [
      { token: 'comment', foreground: '8a7a5c', fontStyle: 'italic' },
      { token: 'keyword', foreground: 'f5b942' },
      { token: 'string', foreground: 'a8c98a' },
      { token: 'number', foreground: 'e08a5c' },
      { token: 'type', foreground: '7cc9c9' },
    ],
    colors: {
      'editor.background': '#1a1611',
      'editor.foreground': '#e8e0d0',
      'editor.lineHighlightBackground': '#221c1433',
      'editorLineNumber.foreground': '#5c4f38',
      'editorLineNumber.activeForeground': '#f5b942',
      'editorCursor.foreground': '#f5b942',
      'editor.selectionBackground': '#4a3d2855',
      'editor.inactiveSelectionBackground': '#4a3d2833',
      'editorIndentGuide.background1': '#33291a',
      'editorIndentGuide.activeBackground1': '#4a3d28',
      'editorWidget.background': '#262016',
      'editorWidget.border': '#4a3d28',
      'editorSuggestWidget.selectedBackground': '#4a3d28',
      'editorGutter.background': '#1a1611',
      'scrollbarSlider.background': '#3a2f1e88',
      'scrollbarSlider.hoverBackground': '#4a3d28aa',
      'minimap.background': '#1a1611',
    },
  });
  // Wave 3: light variant for the Sunday Light theme.
  monaco.editor.defineTheme('sunday-light', {
    base: 'vs',
    inherit: true,
    rules: [
      { token: 'comment', foreground: '8a7a5c', fontStyle: 'italic' },
      { token: 'keyword', foreground: 'b07818' },
      { token: 'string', foreground: '4a7a3a' },
      { token: 'number', foreground: 'b05c2a' },
      { token: 'type', foreground: '2a7a7a' },
    ],
    colors: {
      'editor.background': '#f7f2e8',
      'editor.foreground': '#2a2318',
      'editor.lineHighlightBackground': '#eadfc833',
      'editorLineNumber.foreground': '#a89a7c',
      'editorLineNumber.activeForeground': '#b07818',
      'editorCursor.foreground': '#b07818',
      'editor.selectionBackground': '#f5b94255',
      'editorIndentGuide.background1': '#e0d5bc',
      'editorWidget.background': '#fffdf7',
      'editorWidget.border': '#d8cba8',
      'editorGutter.background': '#f7f2e8',
      'minimap.background': '#f7f2e8',
    },
  });
}

let languageConfigured = false;

/**
 * Configure Monaco's built-in language services for VS Code-level editing:
 * - TypeScript/JavaScript: full IntelliSense, diagnostics, JSX, module resolution
 * - JSON: schema validation off by default (schemas added per-workspace later)
 * Called once at startup (from App / EditorArea mount).
 */
export function ensureLanguageServices(): void {
  if (languageConfigured) return;
  languageConfigured = true;

  // Monaco 0.55+ moved the TypeScript API from monaco.languages.typescript to
  // the top-level monaco.typescript namespace, which no longer exports the
  // option types; derive them from the setters instead.
  const ts = monaco.typescript;
  type CompilerOptions = Parameters<typeof ts.typescriptDefaults.setCompilerOptions>[0];
  type DiagnosticsOptions = Parameters<typeof ts.typescriptDefaults.setDiagnosticsOptions>[0];
  const compilerOptions: CompilerOptions = {
    target: ts.ScriptTarget.ES2020,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.NodeJs,
    jsx: ts.JsxEmit.ReactJSX,
    allowJs: true,
    checkJs: false,
    esModuleInterop: true,
    allowSyntheticDefaultImports: true,
    strict: false,
    noEmit: true,
    allowNonTsExtensions: true,
    resolveJsonModule: true,
    isolatedModules: true,
    skipLibCheck: true,
  };
  ts.typescriptDefaults.setCompilerOptions(compilerOptions);
  ts.javascriptDefaults.setCompilerOptions({ ...compilerOptions, checkJs: false });

  // Report ALL semantic + syntactic errors (real red squiggles like VS Code),
  // but don't demand a full program — suggestions stay enabled.
  const diagnostics: DiagnosticsOptions = {
    noSemanticValidation: false,
    noSyntaxValidation: false,
    noSuggestionDiagnostics: false,
    onlyVisible: false,
  };
  ts.typescriptDefaults.setDiagnosticsOptions(diagnostics);
  ts.javascriptDefaults.setDiagnosticsOptions({ ...diagnostics, noSemanticValidation: false });

  ts.typescriptDefaults.setEagerModelSync(true);
  ts.javascriptDefaults.setEagerModelSync(true);
  baseTsDiagnostics = diagnostics;

  // A language server answers completion, hover, go-to-definition, rename,
  // references, signature help, quick fixes and formatting for these
  // languages; two providers would show everything twice (and Monaco's own
  // rename sees only open files). Monaco 0.58 reads this only when its
  // TypeScript mode starts (tsMode.js registerProviders), so it is set now.
  const owned = lspOwnedLanguages();
  const withoutProviders = {
    completionItems: false,
    hovers: false,
    definitions: false,
    diagnostics: true, // switched off at runtime once the server is ready
    documentSymbols: true,
    references: false,
    documentHighlights: true,
    rename: false,
    documentRangeFormattingEdits: false,
    signatureHelp: false,
    onTypeFormattingEdits: true,
    codeActions: false,
    inlayHints: true,
  };
  if (owned.includes('typescript')) ts.typescriptDefaults.setModeConfiguration(withoutProviders);
  if (owned.includes('javascript')) ts.javascriptDefaults.setModeConfiguration(withoutProviders);

  // JSON: allow comments + trailing commas off by default; keep validation on.
  monaco.json.jsonDefaults.setDiagnosticsOptions({
    validate: true,
    allowComments: true,
    trailingCommas: 'error',
  });
}

let baseTsDiagnostics: Parameters<typeof monaco.typescript.typescriptDefaults.setDiagnosticsOptions>[0] = {};

/** Languages a language server owns in this window (fixed at startup by main). */
export function lspOwnedLanguages(): string[] {
  const w = window as unknown as { sunday?: { lsp?: { ownedLanguages?: unknown } } };
  const v = w.sunday?.lsp?.ownedLanguages;
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
}

/**
 * Monaco's own TypeScript/JavaScript errors on (true) or off (false).
 * Off once tsserver is ready, so errors are not shown twice; back on if it
 * stops. Unlike the providers, diagnostics react to option changes.
 */
export function setMonacoTypeScriptDiagnostics(enabled: boolean): void {
  const ts = monaco.typescript;
  const opts = enabled
    ? baseTsDiagnostics
    : { ...baseTsDiagnostics, noSemanticValidation: true, noSyntaxValidation: true, noSuggestionDiagnostics: true };
  ts.typescriptDefaults.setDiagnosticsOptions(opts);
  ts.javascriptDefaults.setDiagnosticsOptions(opts);
  if (!enabled) {
    for (const model of monaco.editor.getModels()) {
      monaco.editor.setModelMarkers(model, 'typescript', []);
      monaco.editor.setModelMarkers(model, 'javascript', []);
    }
  }
}

export { monaco };
