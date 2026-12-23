/**
 * Sunday's small editor extras, built in (as the VS Code extensions Rainbow
 * CSV, indent-rainbow, Better Comments, Path IntelliSense, Bookmarks and Todo
 * Tree give them):
 *
 * - CSV and TSV columns each in their own colour;
 * - each indentation step of a line tinted;
 * - comments starting with !, ?, TODO, * or a second marker coloured (or struck);
 * - file and folder names completed in HTML src/href, CSS url() and Markdown links;
 * - bookmarks in the gutter (Ctrl+Alt+K; Ctrl+Alt+. and Ctrl+Alt+, to move), kept
 *   with their lines as you type, and listed with "Bookmarks: List";
 * - "TODOs: Show All": every TODO, FIXME, HACK, XXX and BUG of the workspace.
 *
 * The parts with no Monaco in them are in editorExtrasCore.ts (unit-tested).
 */
import { monaco } from './monacoSetup';
import { registerCommand } from './commands';
import { openQuickPick } from '../components/QuickPick';
import { currentSettings, SETTINGS_APPLIED_EVENT } from './settingsService';
import {
  commentTag,
  csvFieldRanges,
  folderToList,
  indentSteps,
  LINE_COMMENT,
  nextBookmark,
  todoIn,
  TODO_PATTERN,
  toggleBookmark,
  typedPath,
  type Bookmark,
} from './editorExtrasCore';

export interface ExtrasHost {
  /** Opens a file at a line (1-based). */
  openAt(file: string, line: number): void;
  /** The workspace folder. */
  root(): string;
  readDir(dir: string): Promise<{ name: string; isDirectory: boolean }[]>;
  searchTodos(root: string): Promise<{ path: string; line: number; text: string }[]>;
}

/** Longer files get no colours (decorating every line would lag). */
const MAX_LINES = 20_000;
const BOOKMARKS_KEY = 'sunday.bookmarks.v1';
const CSV_COLOURS = 6;
const INDENT_COLOURS = 4;
/** Languages whose leading spaces mean nothing to tint. */
const NO_INDENT_RAINBOW = new Set(['plaintext', 'markdown', 'csv', 'tsv']);
const PATH_LANGUAGES = ['html', 'css', 'scss', 'less', 'markdown'];

const isOn = (key: 'rainbowCsv' | 'indentRainbow' | 'betterComments' | 'pathCompletion'): boolean => currentSettings()[key] !== false;

/** The decorations of one model: CSV columns, indentation steps, tagged comments. */
export function extraDecorations(model: monaco.editor.ITextModel, tabSize: number): monaco.editor.IModelDeltaDecoration[] {
  const lineCount = model.getLineCount();
  if (lineCount > MAX_LINES) return [];
  const language = model.getLanguageId();
  const out: monaco.editor.IModelDeltaDecoration[] = [];
  const inline = (line: number, start: number, end: number, className: string): void => {
    if (end > start) out.push({ range: new monaco.Range(line, start + 1, line, end + 1), options: { inlineClassName: className } });
  };
  const csv = (language === 'csv' || language === 'tsv') && isOn('rainbowCsv');
  const indent = !NO_INDENT_RAINBOW.has(language) && isOn('indentRainbow');
  const marker = isOn('betterComments') ? LINE_COMMENT[language] : undefined;
  for (let line = 1; line <= lineCount; line++) {
    const text = model.getLineContent(line);
    if (csv) {
      csvFieldRanges(text, language === 'tsv' ? '\t' : ',').forEach(([a, b], i) => inline(line, a, b, `sunday-csv-${i % CSV_COLOURS}`));
      continue;
    }
    if (indent) for (const s of indentSteps(text, tabSize)) inline(line, s.start, s.end, `sunday-indent-${s.level % INDENT_COLOURS}`);
    if (marker) {
      const tag = commentTag(text, marker);
      if (tag) inline(line, tag.start, tag.end, `sunday-bc-${tag.tag}`);
    }
  }
  return out;
}

function loadBookmarks(): Bookmark[] {
  try {
    const v = JSON.parse(localStorage.getItem(BOOKMARKS_KEY) ?? '[]') as unknown;
    return Array.isArray(v) ? v.filter((b): b is Bookmark => typeof b?.file === 'string' && Number.isInteger(b?.line)) : [];
  } catch {
    return [];
  }
}

function saveBookmarks(list: Bookmark[]): void {
  try {
    localStorage.setItem(BOOKMARKS_KEY, JSON.stringify(list));
  } catch {
    /* kept for this session */
  }
}

/** Every bookmark, of every file (kept between runs). */
let bookmarks: Bookmark[] = [];
let bookmarksLoaded = false;
/** What the palette commands act on: the editor attached now. */
let active: { toggle(): void; go(back: boolean): void; showMarks(): void; host: ExtrasHost } | null = null;
let commandsRegistered = false;

export function attachEditorExtras(editor: monaco.editor.IStandaloneCodeEditor, host: ExtrasHost): monaco.IDisposable {
  const colours = editor.createDecorationsCollection();
  const marks = editor.createDecorationsCollection();
  if (!bookmarksLoaded) {
    bookmarks = loadBookmarks();
    bookmarksLoaded = true;
  }
  let timer: number | undefined;

  const tabSize = (): number => editor.getModel()?.getOptions().tabSize ?? 2;
  const paint = (): void => {
    const model = editor.getModel();
    colours.set(model && model.uri.scheme === 'file' ? extraDecorations(model, tabSize()) : []);
  };
  const paintSoon = (): void => {
    window.clearTimeout(timer);
    timer = window.setTimeout(paint, 150);
  };
  const showMarks = (): void => {
    const model = editor.getModel();
    const file = model?.uri.scheme === 'file' ? model.uri.fsPath : '';
    marks.set(
      bookmarks
        .filter((b) => b.file === file && model && b.line <= model.getLineCount())
        .map((b) => ({
          range: new monaco.Range(b.line, 1, b.line, 1),
          options: {
            isWholeLine: true,
            // In the glyph margin, as VS Code's Bookmarks: its own lane, so a
            // breakpoint on the same line stays visible next to it.
            glyphMarginClassName: 'sunday-bookmark',
            glyphMargin: { position: monaco.editor.GlyphMarginLane.Right },
            glyphMarginHoverMessage: { value: 'Bookmark (Ctrl+Alt+K removes it)' },
            stickiness: monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges,
          },
        })),
    );
  };
  /** Bookmarks move with their lines as you type. */
  const followEdits = (): void => {
    const model = editor.getModel();
    if (!model || model.uri.scheme !== 'file') return;
    const file = model.uri.fsPath;
    const lines = marks.getRanges().map((r) => r.startLineNumber);
    bookmarks = [...bookmarks.filter((b) => b.file !== file), ...[...new Set(lines)].map((line) => ({ file, line }))];
    saveBookmarks(bookmarks);
  };
  const here = (): { file: string; line: number } | null => {
    const model = editor.getModel();
    const pos = editor.getPosition();
    return model && pos && model.uri.scheme === 'file' ? { file: model.uri.fsPath, line: pos.lineNumber } : null;
  };
  const toggle = (): void => {
    const h = here();
    if (!h) return;
    bookmarks = toggleBookmark(bookmarks, h.file, h.line);
    saveBookmarks(bookmarks);
    showMarks();
  };
  const go = (back: boolean): void => {
    const h = here();
    const b = h ? nextBookmark(bookmarks, h.file, h.line, back) : null;
    if (b) host.openAt(b.file, b.line);
  };

  const subs: monaco.IDisposable[] = [
    editor.onDidChangeModel(() => {
      paint();
      showMarks();
    }),
    editor.onDidChangeModelContent(() => {
      paintSoon();
      followEdits();
    }),
    editor.onDidChangeModelLanguage(paint),
    editor.addAction({ id: 'sunday.bookmarks.toggle', label: 'Bookmarks: Toggle', keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyMod.Alt | monaco.KeyCode.KeyK], run: toggle }),
    editor.addAction({ id: 'sunday.bookmarks.next', label: 'Bookmarks: Go to Next', keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyMod.Alt | monaco.KeyCode.Period], run: () => go(false) }),
    editor.addAction({ id: 'sunday.bookmarks.previous', label: 'Bookmarks: Go to Previous', keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyMod.Alt | monaco.KeyCode.Comma], run: () => go(true) }),
  ];
  const onSettings = (): void => paint();
  window.addEventListener(SETTINGS_APPLIED_EVENT, onSettings);
  paint();
  showMarks();
  const mine = { toggle, go, showMarks, host };
  active = mine;
  registerExtrasCommands();

  return {
    dispose() {
      window.clearTimeout(timer);
      for (const s of subs) s.dispose();
      window.removeEventListener(SETTINGS_APPLIED_EVENT, onSettings);
      colours.clear();
      marks.clear();
      if (active === mine) active = null;
    },
  };
}

function registerExtrasCommands(): void {
  if (!commandsRegistered) {
    commandsRegistered = true;
    registerCommand({ id: 'sunday.bookmarks.toggleCmd', title: 'Bookmarks: Toggle', hint: 'Ctrl+Alt+K: mark or unmark the line', run: () => active?.toggle() });
    registerCommand({ id: 'sunday.bookmarks.nextCmd', title: 'Bookmarks: Go to Next', hint: 'Ctrl+Alt+.', run: () => active?.go(false) });
    registerCommand({ id: 'sunday.bookmarks.previousCmd', title: 'Bookmarks: Go to Previous', hint: 'Ctrl+Alt+,', run: () => active?.go(true) });
    registerCommand({
      id: 'sunday.bookmarks.list',
      title: 'Bookmarks: List',
      hint: 'Every bookmark, to go to',
      run: () =>
        openQuickPick({
          placeholder: 'Go to a bookmark',
          emptyText: 'No bookmarks: Ctrl+Alt+K marks the line',
          load: () =>
            bookmarks.map((b, i) => ({
              id: String(i),
              label: `${b.file.split(/[\\/]/).pop() ?? b.file}:${b.line}`,
              detail: b.file,
            })),
          onPick: (item) => {
            const b = bookmarks[Number(item.id)];
            if (b) active?.host.openAt(b.file, b.line);
          },
        }),
    });
    registerCommand({
      id: 'sunday.bookmarks.clear',
      title: 'Bookmarks: Clear All',
      hint: 'Remove every bookmark',
      run: () => {
        bookmarks = [];
        saveBookmarks(bookmarks);
        active?.showMarks();
      },
    });
    registerCommand({
      id: 'sunday.todos.show',
      title: 'TODOs: Show All',
      hint: 'Every TODO, FIXME, HACK, XXX and BUG in the workspace',
      run: () => {
        const host = active?.host;
        if (!host) return;
        const root = host.root();
        // What the list shows; a pick opens the one it names.
        let shown: { path: string; line: number }[] = [];
        openQuickPick({
          placeholder: 'Go to a TODO',
          emptyText: root ? 'No TODO, FIXME, HACK, XXX or BUG in this folder' : 'Open a folder first',
          load: async () => {
            if (!root) return [];
            const found = await host.searchTodos(root);
            shown = found;
            return found.flatMap((r, i) => {
              const t = todoIn(r.text);
              if (!t) return [];
              const rel = r.path.startsWith(root) ? r.path.slice(root.length + 1) : r.path;
              return [{ id: String(i), label: `${t.tag}: ${t.text || '(no text)'}`, detail: `${rel}:${r.line}` }];
            });
          },
          onPick: (item) => {
            const r = shown[Number(item.id)];
            if (r) host.openAt(r.path, r.line);
          },
        });
      },
    });
  }
}

let pathsRegistered = false;

/** File and folder names, in HTML src/href, CSS url() and Markdown links. */
export function registerPathCompletion(host: Pick<ExtrasHost, 'readDir'>): void {
  if (pathsRegistered) return;
  pathsRegistered = true;
  for (const language of PATH_LANGUAGES) {
    monaco.languages.registerCompletionItemProvider(
      { language, scheme: 'file' },
      {
        triggerCharacters: ['/', '"', "'", '('],
        provideCompletionItems: async (model, position) => {
          if (!isOn('pathCompletion')) return { suggestions: [] };
          const before = model.getValueInRange({ startLineNumber: position.lineNumber, startColumn: 1, endLineNumber: position.lineNumber, endColumn: position.column });
          const typed = typedPath(before, model.getLanguageId());
          if (typed === null) return { suggestions: [] };
          const file = model.uri.fsPath;
          const sep = file.includes('\\') ? '\\' : '/';
          const { dir, partial } = folderToList(file.slice(0, file.lastIndexOf(sep)), typed, sep);
          let entries: { name: string; isDirectory: boolean }[];
          try {
            entries = await host.readDir(dir);
          } catch {
            return { suggestions: [] };
          }
          const range = new monaco.Range(position.lineNumber, position.column - partial.length, position.lineNumber, position.column);
          return {
            suggestions: entries
              .filter((e) => e.name !== '.git' && e.name !== 'node_modules')
              .map((e) => ({
                label: e.isDirectory ? `${e.name}/` : e.name,
                kind: e.isDirectory ? monaco.languages.CompletionItemKind.Folder : monaco.languages.CompletionItemKind.File,
                insertText: e.isDirectory ? `${e.name}/` : e.name,
                range,
                sortText: `${e.isDirectory ? '0' : '1'}${e.name}`,
                // A folder: list what is in it next.
                ...(e.isDirectory ? { command: { id: 'editor.action.triggerSuggest', title: 'more' } } : {}),
              })),
          };
        },
      },
    );
  }
}

/** For "TODOs: Show All": the search the Search view runs, with the TODO pattern. */
export const TODO_SEARCH = { query: TODO_PATTERN, options: { regex: true, caseSensitive: true } } as const;
