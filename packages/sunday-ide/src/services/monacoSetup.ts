/**
 * Monaco editor bootstrap for Sunday IDE.
 * Monaco is used ONLY as the text-editing engine — the surrounding UI is
 * 100% Sunday's own. Defines one Monaco theme per entry in src/theme/themes.ts.
 */
import * as monaco from 'monaco-editor';
import editorWorker from 'monaco-editor/editor/editor.worker?worker';
import jsonWorker from 'monaco-editor/language/json/json.worker?worker';
import cssWorker from 'monaco-editor/language/css/css.worker?worker';
import htmlWorker from 'monaco-editor/language/html/html.worker?worker';
import tsWorker from 'monaco-editor/language/typescript/ts.worker?worker';
import { THEMES, buildTheme, monacoThemeName } from '../theme/themes';
import { BUNDLED_THEMES } from '../theme/bundledThemes';
import { registerExtraLanguages } from './extraLanguages';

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
  // Every built-in theme, generated from the same palette as the app chrome
  // and the terminal, so the three never drift apart.
  for (const def of [...THEMES, ...BUNDLED_THEMES]) monaco.editor.defineTheme(monacoThemeName(def.id), buildTheme(def).monaco);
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
  registerExtraLanguages(monaco);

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

  // HTML, CSS and JSON: VS Code's servers answer these; Monaco keeps colours,
  // folding and selection ranges (the client does not ask servers for them).
  const serverAnswers = {
    completionItems: false,
    hovers: false,
    documentSymbols: true,
    definitions: false,
    references: false,
    documentHighlights: true,
    rename: false,
    colors: true,
    foldingRanges: true,
    diagnostics: true, // switched off at runtime once the server is ready
    selectionRanges: true,
    documentFormattingEdits: false,
    documentRangeFormattingEdits: false,
    links: true,
    tokens: true,
  };
  type ModeTarget = { setModeConfiguration(c: typeof serverAnswers): void } | undefined;
  const modeTargets: Record<string, ModeTarget> = {
    html: monaco.html?.htmlDefaults as unknown as ModeTarget,
    css: monaco.css?.cssDefaults as unknown as ModeTarget,
    scss: monaco.css?.scssDefaults as unknown as ModeTarget,
    less: monaco.css?.lessDefaults as unknown as ModeTarget,
    json: monaco.json?.jsonDefaults as unknown as ModeTarget,
  };
  for (const lang of owned) modeTargets[lang]?.setModeConfiguration(serverAnswers);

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

/**
 * Monaco's own CSS/SCSS/Less or JSON errors on or off, like the TypeScript
 * switch above: off once VS Code's server for them is ready, on if it stops.
 */
export function setMonacoBuiltinDiagnostics(builtinKey: string, enabled: boolean): void {
  if (builtinKey === 'typescript') {
    setMonacoTypeScriptDiagnostics(enabled);
    return;
  }
  if (builtinKey === 'css') {
    for (const d of [monaco.css.cssDefaults, monaco.css.scssDefaults, monaco.css.lessDefaults]) {
      d.setOptions({ ...d.options, validate: enabled });
    }
  } else if (builtinKey === 'json') {
    const d = monaco.json.jsonDefaults;
    d.setDiagnosticsOptions({ ...d.diagnosticsOptions, validate: enabled });
  } else {
    return;
  }
  if (!enabled) {
    const owners = builtinKey === 'css' ? ['css', 'scss', 'less'] : ['json'];
    for (const model of monaco.editor.getModels()) for (const o of owners) monaco.editor.setModelMarkers(model, o, []);
  }
}

export { monaco };
