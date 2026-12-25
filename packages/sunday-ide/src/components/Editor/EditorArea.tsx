/**
 * Sunday editor area — custom tab bar + Monaco editing surface.
 * One Monaco view; models are cached per file. Dirty tracking via
 * content comparison against the last-saved snapshot.
 */
import React, { useEffect, useRef } from 'react';
import { useIde } from '../../state/ideStore';
import { fileService } from '../../services/fileService';
import { ensureSundayTheme, ensureLanguageServices, monaco } from '../../services/monacoSetup';
import { registerDebugHover } from '../../services/debugHover';
import { registerPythonFormatter } from '../../services/pythonFormat';
import { registerPrettierFormatter } from '../../services/prettierFormat';
import { formattingOnSave } from '../../services/formatterRegistry';
import { eslintFixAll, registerEslint } from '../../services/eslintEditor';
import { attachErrorLens } from '../../services/errorLens';
import { attachNextEdit } from '../../services/nextEdit';
import { registerSpellCheck } from '../../services/spellEditor';
import { attachEditorExtras, registerPathCompletion, TODO_SEARCH } from '../../services/editorExtras';
import { settingsService } from '../../services/settingsService';
import { registerStylelint, stylelintFixAll } from '../../services/stylelintEditor';
import { attachBlameDecoration } from '../../services/blameDecoration';
import { attachMergeDecorations, registerMergeConflicts } from '../../services/mergeConflictUi';
import { attachHttpClient, registerHttpClient } from '../../services/httpClientEditor';
import { editorOptionsFor } from '../../services/editorOptions';
import { applyFileIndentation, forgetEditorConfig, loadEditorConfig, saveRulesFor } from '../../services/editorConfigEditor';
import { isEditorConfigFile } from '../../services/editorConfigCore';
import { registerEmmet } from '../../services/emmetSupport';
import { registerMarkdownlint } from '../../services/markdownlintEditor';
import { registerSqlSupport } from '../../services/sqlEditor';
import { FORMAT_ON_SAVE_WAIT_MS, formatWithin, saveEdits } from '../../services/saveParticipants';
import { SETTINGS_APPLIED_EVENT, currentSettings, type SundaySettings } from '../../services/settingsService';
import { monacoThemeName, themeById } from '../../theme/themes';
import { FileIcon, useFileIcons } from '../FileIcon';
import { isEditableElement, sameFilePath, shouldFocusAfterReveal } from './revealFocus';
import { autoSaveOnSettingChange, hasUnsavedModels } from '../../services/unsaved';
import { flushAllNotebooks, flushNotebook, setShownNotebook } from '../../services/notebookFlush';
import { NotebookView } from '../Notebook/NotebookView';
import {
  toggleBreakpoint,
  getBreakpointSpecs,
  onBreakpointsChanged,
  debugKeyCommand,
  debugService,
  getDebugSession,
  onDebugSessionChanged,
  pausedLocation,
  sameDebugPath,
} from '../../services/debugService';
import {
  configureLsp,
  ensureLspForLanguage,
  lspCloseDocument,
  lspHtmlAutoInsert,
  lspServerFor,
  lspSyncDocument,
  registerLspCommands,
  setLanguageServerSettings,
  setTailwindEnabled,
  setWorkspaceModelHost,
  type LspWorkspace,
} from '../../services/lspService';
import { languageForFile } from '../../services/languageMap';
import {
  EXTENSION_LANGUAGES_EVENT,
  relanguageAfterExtensions,
  reloadExtensionContributions,
} from '../../services/extensionContributionsService';
import { streakService } from '../../services/streakService';
import { decideReload, samePath, saveConflict } from '../../services/externalChange';
import { setOpenModelsHost } from '../../services/openModels';
import { replaceLines } from '../../services/searchQuery';
import { SaveConflictModal, type SaveConflictChoice } from './SaveConflictModal';
import { keepRenameBoxFocused } from './renameFocus';
import { CloseIcon } from '../icons';

/** Engagement: report editing activity at most once per 10s (the
 *  main-process tracker accrues active minutes from the gaps). */
let lastStreakNoteMs = 0;
import { WelcomePage } from './WelcomePage';
import { EditorActions } from './EditorActions';
import { attachHtmlAutoInsert } from '../../services/htmlAutoInsert';
import { revealActiveTab } from './tabReveal';
import { loadIntoEditor, type FocusCarry } from './firstOpen';

/** Ensure the LSP server for a language is up and sync the model with it. */
async function lspEnsureAndSync(languageId: string, model: monaco.editor.ITextModel): Promise<void> {
  // No server (configured, built-in or on PATH) for this language: Monaco's built-ins handle it.
  if (!(await ensureLspForLanguage(languageId))) return;
  await lspSyncDocument(languageId, model);
}

/** Edits reach the language server at most every 250 ms per document. */
const lspSyncTimers = new Map<string, ReturnType<typeof setTimeout>>();
function scheduleLspSync(model: monaco.editor.ITextModel): void {
  const key = model.uri.toString();
  clearTimeout(lspSyncTimers.get(key));
  lspSyncTimers.set(
    key,
    setTimeout(() => {
      lspSyncTimers.delete(key);
      if (!model.isDisposed()) void lspSyncDocument(model.getLanguageId(), model);
    }, 250),
  );
}

/** Windows: LSP file URIs give a lower-case drive letter; the explorer uses upper case. */
function fsPathFromUri(uri: monaco.Uri): string {
  const p = uri.fsPath;
  return /^[a-z]:[\\/]/.test(p) ? p[0].toUpperCase() + p.slice(1) : p;
}

/** After a cross-file go-to-definition, reveal the target in the newly shown model. */
function revealPending(
  editor: monaco.editor.IStandaloneCodeEditor,
  path: string,
  pending: { current: { path: string; at?: monaco.IRange | monaco.IPosition; requestedAt?: number } | null },
): void {
  const p = pending.current;
  if (!p || !sameFilePath(p.path, path)) return;
  pending.current = null;
  if (!p.at) return;
  if ('startLineNumber' in p.at) {
    editor.setSelection(p.at);
    editor.revealRangeInCenter(p.at);
  } else {
    editor.setPosition(p.at);
    editor.revealPositionInCenter(p.at);
  }
  focusUnlessTypingElsewhere(editor, p.requestedAt);
}

/** Move the keyboard to the editor, unless a late reveal would pull it out of a box being typed in. */
function focusUnlessTypingElsewhere(editor: monaco.editor.IStandaloneCodeEditor, requestedAt?: number): void {
  const active = document.activeElement;
  const dom = editor.getDomNode();
  const ok = shouldFocusAfterReveal({
    ageMs: requestedAt === undefined ? 0 : Date.now() - requestedAt,
    activeIsEditable: isEditableElement(active),
    activeInsideEditor: !!dom && !!active && dom.contains(active),
  });
  if (ok) editor.focus();
}

interface ModelEntry {
  model: monaco.editor.ITextModel;
  savedContent: string;
}

/** A file loaded for a cross-file edit or reference list, not (yet) a tab. */
interface PreviewEntry {
  path: string;
  model: monaco.editor.ITextModel;
  disk: string;
  listener: monaco.IDisposable;
}
/** At most this many untouched preview models are kept. */
const MAX_PREVIEWS = 200;

const isNotebookFile = (p: string): boolean => /\.ipynb$/i.test(p);
function withoutPath(set: ReadonlySet<string>, p: string): Set<string> {
  const next = new Set(set);
  next.delete(p);
  return next;
}

export function EditorArea() {
  const { state, dispatch } = useIde();
  const icons = useFileIcons();
  const hostRef = useRef<HTMLDivElement>(null);
  const editorRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
  const modelsRef = useRef<Map<string, ModelEntry>>(new Map());
  /** Preview models by model URI string. */
  const previewsRef = useRef<Map<string, PreviewEntry>>(new Map());

  /**
   * A tab's model: tracked with its own listener, so an edit that lands in a
   * tab that is not on screen (rename, quick fix) still marks it unsaved and
   * reaches the language server.
   */
  const autoSaveTimer = useRef<number | null>(null);
  /** Auto Save as last applied, to see it being turned on or off. */
  const autoSaveOnRef = useRef(currentSettings().autoSave === true);
  /** Auto Save: write every unsaved tab once the delay passes with no new edit. */
  const scheduleAutoSaveRef = useRef(() => {
    if (autoSaveTimer.current !== null) window.clearTimeout(autoSaveTimer.current);
    autoSaveTimer.current = window.setTimeout(() => {
      autoSaveTimer.current = null;
      window.dispatchEvent(new CustomEvent('sunday:save-all', { detail: { auto: true } }));
    }, Math.max(100, currentSettings().autoSaveDelay || 1000));
  });
  const allowCloseRef = useRef(false);
  const trackModelRef = useRef<(path: string, model: monaco.editor.ITextModel, savedContent: string) => void>(
    () => undefined,
  );
  trackModelRef.current = (path, model, savedContent) => {
    const prev = previewsRef.current.get(model.uri.toString());
    if (prev) {
      prev.listener.dispose();
      previewsRef.current.delete(model.uri.toString());
    }
    modelsRef.current.set(path, { model, savedContent });
    applyFileIndentation(model, path, currentSettings());
    // The project's .editorconfig (Settings > Formatting), once main has read it.
    void loadEditorConfig(model, path, currentSettings);
    model.onDidChangeContent(() => {
      const entry = modelsRef.current.get(path);
      if (!entry || entry.model !== model) return;
      dispatch({ type: 'SET_DIRTY', path, dirty: model.getValue() !== entry.savedContent });
      if (lspServerFor(model.getLanguageId())) scheduleLspSync(model);
      // Auto Save (File menu / setting): write once typing stops (Auto Save delay).
      if (currentSettings().autoSave) scheduleAutoSaveRef.current();
    });
  };

  /**
   * Writes a tab's text. If another program changed the file after it was
   * opened or saved, asks first (Overwrite / Compare / Cancel); Auto Save
   * leaves such a file unsaved instead. Resolves true when nothing is left
   * unsaved (written, or the disk version taken).
   */
  /** Notebooks the user opened as text (their JSON) instead of as cells. */
  const [notebookAsText, setNotebookAsText] = React.useState<ReadonlySet<string>>(() => new Set());
  const [conflict, setConflict] = React.useState<{
    path: string;
    disk: string;
    mine: string;
    resolve: (c: SaveConflictChoice) => void;
  } | null>(null);
  /**
   * Format on save, trim trailing whitespace and the final newline (settings),
   * applied as edits so Ctrl+Z undoes them. Auto Save never formats and
   * leaves the cursor's line alone, as in VS Code.
   */
  const runSaveParticipants = async (model: monaco.editor.ITextModel, auto: boolean): Promise<void> => {
    const s = currentSettings();
    const ed = editorRef.current;
    const active = !!ed && ed.getModel() === model;
    // ESLint's fixes first, then the formatter (as VS Code runs codeActionsOnSave).
    if (s.eslintFixOnSave && s.eslintEnabled && !auto && window.sunday?.lint) {
      const lint = window.sunday.lint;
      await formatWithin(() => eslintFixAll(monaco, lint, model, false), FORMAT_ON_SAVE_WAIT_MS);
      if (model.isDisposed()) return;
    }
    if (s.stylelintFixOnSave && s.stylelintEnabled && !auto && window.sunday?.lint) {
      const lint = window.sunday.lint;
      await formatWithin(() => stylelintFixAll(monaco, lint, model, false), FORMAT_ON_SAVE_WAIT_MS);
      if (model.isDisposed()) return;
    }
    if (s.editorFormatOnSave && !auto && active) {
      const format = ed.getAction('editor.action.formatDocument');
      if (format?.isSupported()) {
        // On save a formatter never stops to ask (Prettier and project code).
        await formattingOnSave(() => formatWithin(() => format.run(), FORMAT_ON_SAVE_WAIT_MS));
      }
    }
    if (model.isDisposed()) return;
    // The settings, or the project's .editorconfig where it says otherwise.
    const rules = await saveRulesFor(model.uri.scheme === 'file' ? model.uri.fsPath : null, s);
    if (model.isDisposed()) return;
    if (rules.eol && model.getEOL() !== (rules.eol === 'CRLF' ? '\r\n' : '\n')) {
      // One undoable step, like VS Code's end-of-line switch.
      model.pushEOL(rules.eol === 'CRLF' ? monaco.editor.EndOfLineSequence.CRLF : monaco.editor.EndOfLineSequence.LF);
    }
    const skipLines = auto && active ? (ed.getSelections() ?? []).map((sel) => sel.positionLineNumber) : [];
    const edits = saveEdits(model.getLinesContent(), {
      trimTrailingWhitespace: rules.trimTrailingWhitespace,
      insertFinalNewline: rules.insertFinalNewline && !auto,
      languageId: model.getLanguageId(),
      eol: model.getEOL(),
      skipLines,
    });
    if (edits.length === 0) return;
    model.pushEditOperations(
      ed && active ? ed.getSelections() : [],
      edits.map((e) => ({ range: new monaco.Range(e.startLineNumber, e.startColumn, e.endLineNumber, e.endColumn), text: e.text })),
      () => null,
    );
  };
  const saveEntryRef = useRef<(path: string, entry: ModelEntry, auto?: boolean) => Promise<boolean>>(async () => false);
  saveEntryRef.current = async (path, entry, auto = false) => {
    if (entry.model.isDisposed()) return false;
    flushNotebook(path);
    let disk: string | null = null;
    try {
      const read = await fileService.readFile(path);
      disk = read.isBinary ? null : read.content;
    } catch {
      disk = null; // deleted: saving writes it again
    }
    const mine = entry.model.getValue();
    if (disk !== null && saveConflict(mine, entry.savedContent, disk)) {
      if (auto) return false;
      const name = path.split(/[\\/]/).pop() ?? path;
      const asked = await (window.sunday?.dialog
        .ask({
          message: `"${name}" was changed on disk`,
          detail: 'Another program changed this file after you opened or last saved it. Overwrite replaces that version with yours.',
          buttons: ['Overwrite', 'Compare', 'Cancel'],
          cancelId: 2,
        })
        .catch(() => 2) ?? Promise.resolve(2));
      let choice: SaveConflictChoice = asked === 0 ? 'mine' : 'cancel';
      if (asked === 1) {
        const onDisk = disk;
        choice = await new Promise<SaveConflictChoice>((resolve) =>
          setConflict({
            path,
            disk: onDisk,
            mine,
            resolve: (c) => {
              setConflict(null);
              resolve(c);
              // Back to typing where you were.
              requestAnimationFrame(() => editorRef.current?.focus());
            },
          }),
        );
      }
      if (choice === 'cancel') return false;
      if (choice === 'disk') {
        entry.savedContent = disk;
        // An edit, not setValue: Ctrl+Z brings the unsaved version back.
        entry.model.pushEditOperations([], [{ range: entry.model.getFullModelRange(), text: disk }], () => null);
        dispatch({ type: 'SET_DIRTY', path, dirty: false });
        return true;
      }
    }
    await runSaveParticipants(entry.model, auto);
    const content = entry.model.getValue();
    try {
      await fileService.writeFile(path, content);
    } catch (err) {
      console.error('save failed', path, err);
      return false;
    }
    entry.savedContent = content;
    dispatch({ type: 'SET_DIRTY', path, dirty: entry.model.getValue() !== content });
    // A saved .editorconfig applies again to every open file.
    if (isEditorConfigFile(path)) {
      for (const [p, e] of modelsRef.current) if (!e.model.isDisposed()) void loadEditorConfig(e.model, p, currentSettings);
    }
    return true;
  };

  // Replace All in the Search view changes open files here, in their
  // editors, so the change can be undone like any other edit.
  useEffect(() => {
    const find = (p: string): [string, ModelEntry] | null => {
      for (const [path, entry] of modelsRef.current) {
        if (!entry.model.isDisposed() && samePath(path, p)) return [path, entry];
      }
      return null;
    };
    setOpenModelsHost({
      openPaths: () => [...modelsRef.current.entries()].filter(([, e]) => !e.model.isDisposed()).map(([p]) => p),
      isDirty: (p) => {
        const f = find(p);
        return !!f && f[1].model.getValue() !== f[1].savedContent;
      },
      replaceIn: (p, query, options, replacement) => {
        const f = find(p);
        if (!f) return 0;
        const model = f[1].model;
        const { edits, count } = replaceLines(model.getLinesContent(), query, options, replacement);
        if (!count) return 0;
        model.pushStackElement();
        model.pushEditOperations(
          [],
          edits.map((e) => ({
            range: new monaco.Range(e.index + 1, 1, e.index + 1, model.getLineMaxColumn(e.index + 1)),
            text: e.text,
          })),
          () => null,
        );
        model.pushStackElement();
        return count;
      },
      save: async (paths) => {
        for (const p of paths) {
          const f = find(p);
          if (f) await saveEntryRef.current(f[0], f[1]);
        }
      },
      forget: (paths) => {
        for (const [key, p] of previewsRef.current) {
          if (!paths.some((x) => samePath(x, p.path))) continue;
          previewsRef.current.delete(key);
          p.listener.dispose();
          p.model.dispose();
        }
      },
    });
    return () => setOpenModelsHost(null);
  }, []);

  // Load files that are not open, for the language server's cross-file
  // edits and reference lists. An edited one becomes an unsaved tab.
  useEffect(() => {
    const previews = previewsRef.current;
    setWorkspaceModelHost({
      async ensureModel(uriString) {
        const uri = monaco.Uri.parse(uriString);
        if (uri.scheme !== 'file') return false;
        if (monaco.editor.getModel(uri)) return true;
        const path = fsPathFromUri(uri);
        let read: { content: string; isBinary: boolean };
        try {
          read = await fileService.readFile(path);
        } catch {
          return false;
        }
        if (read.isBinary) return false;
        if (monaco.editor.getModel(uri)) return true; // loaded meanwhile
        const model = monaco.editor.createModel(read.content, languageForFile(path), uri);
        const listener = model.onDidChangeContent(() => {
          const p = previews.get(uri.toString());
          if (!p) return;
          // First edit: adopt it as a background tab, unsaved.
          trackModelRef.current(p.path, p.model, p.disk);
          dispatch({ type: 'OPEN_FILE', path: p.path, background: true });
          dispatch({ type: 'SET_DIRTY', path: p.path, dirty: p.model.getValue() !== p.disk });
          if (lspServerFor(p.model.getLanguageId())) scheduleLspSync(p.model);
        });
        previews.set(uri.toString(), { path, model, disk: read.content, listener });
        // Keep memory bounded: drop the oldest untouched previews.
        while (previews.size > MAX_PREVIEWS) {
          const [oldKey, old] = previews.entries().next().value as [string, PreviewEntry];
          previews.delete(oldKey);
          old.listener.dispose();
          old.model.dispose();
        }
        return true;
      },
    });
    return () => {
      setWorkspaceModelHost(null);
      for (const p of previews.values()) {
        p.listener.dispose();
        p.model.dispose();
      }
      previews.clear();
    };
  }, [dispatch]);

  // An open file changed on disk (git checkout, a formatter, the agent):
  // reload it if it has no unsaved edits. Edits in progress are kept.
  useEffect(() => {
    let off = (): void => undefined;
    try {
      off = fileService.onFsChanged(({ paths }) => {
        if (!paths?.length) return;
        for (const filePath of modelsRef.current.keys()) {
          if (!paths.some((p) => samePath(p, filePath))) continue;
          void fileService
            .readFile(filePath)
            .then(({ content: disk, isBinary }) => {
              if (isBinary) return;
              const live = modelsRef.current.get(filePath);
              if (!live || live.model.isDisposed()) return;
              if (decideReload(live.model.getValue(), live.savedContent, disk) !== 'reload') return;
              live.savedContent = disk;
              // An edit (not setValue) keeps undo history: Ctrl+Z brings the old text back.
              live.model.pushEditOperations([], [{ range: live.model.getFullModelRange(), text: disk }], () => null);
              dispatch({ type: 'SET_DIRTY', path: filePath, dirty: false });
            })
            .catch(() => undefined); // deleted or unreadable: leave the tab as it is
        }
      });
    } catch {
      // no bridge (tests)
    }
    return () => off();
  }, [dispatch]);
  const saveHandlerRef = useRef<() => void>(() => undefined);
  const activePathRef = useRef<string | null>(null);
  const rootFolderRef = useRef<string | null>(null);
  /** The workspace folders after the primary one, for language servers. */
  const lspWorkspaceRef = useRef<LspWorkspace>({ extraFolders: [], names: {} });
  const tabsRef = useRef<HTMLDivElement>(null);
  // With more tabs than fit, the strip scrolls: keep the active tab in view (as VS Code does).
  useEffect(() => {
    revealActiveTab(tabsRef.current);
  }, [state.activePath, state.openFiles.length]);
  // The strip also narrows after a tab opens, e.g. when the Run button's label
  // grows from "Go Live" to "Run Dev Server": reveal the active tab again.
  const stripShown = state.openFiles.length > 0;
  useEffect(() => {
    const strip = tabsRef.current;
    if (!stripShown || !strip || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => revealActiveTab(strip));
    ro.observe(strip);
    return () => ro.disconnect();
  }, [stripShown]);
  const bpDecorationsRef = useRef<string[]>([]);
  const pausedDecorationsRef = useRef<string[]>([]);
  const openFilesRef = useRef<string[]>([]);
  openFilesRef.current = state.openFiles.map((f) => f.path);
  const openLanguagesRef = useRef<{ path: string; language: string }[]>([]);
  openLanguagesRef.current = state.openFiles.map((f) => ({ path: f.path, language: f.language }));
  const pendingRevealRef = useRef<{ path: string; at?: monaco.IRange | monaco.IPosition; requestedAt?: number } | null>(null);
  const lspSettingsRef = useRef<{ servers: Record<string, string[]>; builtin: boolean; detect: boolean }>({
    servers: {},
    builtin: true,
    detect: true,
  });

  // create the Monaco instance once
  useEffect(() => {
    if (!hostRef.current || editorRef.current) return;
    ensureSundayTheme();
    ensureLanguageServices();
    registerDebugHover(monaco);
    registerPythonFormatter(monaco);
    registerPrettierFormatter(monaco);
    registerEslint(monaco, { activeModel: () => editorRef.current?.getModel() ?? null });
    registerStylelint(monaco, { activeModel: () => editorRef.current?.getModel() ?? null });
    const spellApi = window.sunday?.spell;
    if (spellApi) {
      registerSpellCheck(monaco, {
        check: (filePath, text, languageId, words, folder) => spellApi.check(filePath, text, languageId, words, folder),
        folder: () => rootFolderRef.current ?? '',
        saveWords: (words) => settingsService.set({ spellWords: words }),
      });
    }
    // Emmet abbreviations, SQL formatting and completion, markdownlint.
    registerEmmet(monaco);
    registerSqlSupport(monaco);
    const markdownlintApi = window.sunday?.markdownlint;
    if (markdownlintApi) {
      registerMarkdownlint(monaco, {
        host: {
          lint: (filePath, text, folder, fix) => markdownlintApi.lint(filePath, text, folder, fix),
          folder: () => rootFolderRef.current ?? '',
        },
        activeModel: () => editorRef.current?.getModel() ?? null,
      });
    }
    registerMergeConflicts();
    registerHttpClient();
    void reloadExtensionContributions();
    const editor = monaco.editor.create(hostRef.current, {
      theme: monacoThemeName(themeById(currentSettings().theme).id),
      automaticLayout: true,
      fontSize: 13.5,
      fontFamily: "'JetBrains Mono', 'Cascadia Code', ui-monospace, Menlo, Consolas, monospace",
      minimap: { enabled: true },
      scrollBeyondLastLine: false,
      padding: { top: 12 },
      renderLineHighlight: 'all',
      smoothScrolling: true,
      cursorBlinking: 'smooth',
      glyphMargin: true, // Wave 3: breakpoint gutter
      // VS Code-level editing behaviour
      quickSuggestions: { other: true, comments: false, strings: true },
      suggestOnTriggerCharacters: true,
      acceptSuggestionOnEnter: 'on',
      tabCompletion: 'on',
      wordBasedSuggestions: 'matchingDocuments',
      parameterHints: { enabled: true, cycle: true },
      hover: { enabled: 'on' },
      links: true,
      colorDecorators: true,
      bracketPairColorization: { enabled: true },
      guides: { bracketPairs: 'active', indentation: true },
      formatOnPaste: true,
      autoIndent: 'full',
      folding: true,
      foldingHighlight: true,
      showFoldingControls: 'mouseover',
      occurrencesHighlight: 'singleFile',
      selectionHighlight: true,
      // Merge conflict actions (Accept Current / Incoming / Both) are CodeLens, as in VS Code.
      codeLens: true,
      inlayHints: { enabled: 'on' },
      stickyScroll: { enabled: true },
      multiCursorModifier: 'alt',
      find: { addExtraSpaceOnTop: false },
      // The user's settings win over the defaults above.
      ...editorOptionsFor(currentSettings()),
    });
    editorRef.current = editor;

    editor.onDidChangeModelContent(() => {
      const now = Date.now();
      if (now - lastStreakNoteMs > 10_000) {
        lastStreakNoteMs = now;
        void streakService.noteEdit();
      }
      // Unsaved state and language-server sync: per model (trackModelRef).
    });
    // HTML: typing ">" adds the closing tag, "=" adds quotes (as in VS Code).
    attachHtmlAutoInsert(editor, lspHtmlAutoInsert);

    // Go to definition in another file (tsserver/Pyright answer across the
    // project): open that file as a tab, then reveal the target once loaded.
    const openerDisp = monaco.editor.registerEditorOpener({
      openCodeEditor(source, resource, selectionOrPosition) {
        if (resource.scheme !== 'file') return false;
        // Same file (F12 on a local function): Monaco moves the cursor itself.
        // Taking it here would open the tab that is already open, which changes
        // nothing, so the cursor would never move.
        if (source.getModel()?.uri.toString() === resource.toString()) return false;
        const target = fsPathFromUri(resource);
        pendingRevealRef.current = { path: target, at: selectionOrPosition, requestedAt: Date.now() };
        dispatch({ type: 'OPEN_FILE', path: target });
        return true;
      },
    });

    editor.onDidChangeCursorPosition((ev) => {
      dispatch({ type: 'SET_CURSOR', line: ev.position.lineNumber, column: ev.position.column });
    });
    // Monaco reports no cursor move when it switches files: report the new file's position.
    editor.onDidChangeModel(() => {
      const p = editor.getPosition();
      if (p) dispatch({ type: 'SET_CURSOR', line: p.lineNumber, column: p.column });
    });
    // Settings > Source Control: who changed the cursor's line, after its end.
    attachBlameDecoration(editor);
    // Settings > Error Lens: each line's most serious problem after its end.
    attachErrorLens(editor);
    // Next-edit suggestions: after a rename by typing, Tab renames the next place.
    attachNextEdit(editor);
    // Merge conflict blocks: the two sides coloured.
    attachMergeDecorations(editor);
    // REST Client: Ctrl+Alt+R sends the request under the cursor in a .http file.
    const httpClient = attachHttpClient(editor);
    // Rainbow CSV, indent rainbow, Better Comments, Bookmarks and "TODOs: Show All".
    const extras = attachEditorExtras(editor, {
      openAt: (file, line) => {
        dispatch({ type: 'OPEN_FILE', path: file });
        // A file still loading is revealed once its text is in the editor.
        window.dispatchEvent(new CustomEvent('sunday:reveal-line', { detail: { filePath: file, line } }));
      },
      root: () => rootFolderRef.current ?? '',
      readDir: async (dir) => (await window.sunday?.fs.readDir(dir)) ?? [],
      searchTodos: async (root) => (await window.sunday?.search.text(TODO_SEARCH.query, root, { ...TODO_SEARCH.options })) ?? [],
    });
    // File names in HTML src/href, CSS url() and Markdown links.
    registerPathCompletion({ readDir: async (dir) => (await window.sunday?.fs.readDir(dir)) ?? [] });

    // Menu-driven find/replace (Edit menu → triggers Monaco's built-in widget).
    const onFind = () => editor.getAction('actions.find')?.run();
    const onReplace = () => editor.getAction('editor.action.startFindReplaceAction')?.run();
    window.addEventListener('sunday:editor-find', onFind);
    window.addEventListener('sunday:editor-replace', onReplace);
    // Status bar "Ln X, Col Y" / Go menu → Monaco's own Go to Line box.
    // (window.prompt is not supported in Electron: it always returned null.)
    const onGotoLine = () => {
      if (!editor.getModel()) return;
      editor.focus();
      void editor.getAction('editor.action.gotoLine')?.run();
    };
    window.addEventListener('sunday:editor-goto-line', onGotoLine);

    // Edit / Selection / Go menu items that act on the editor.
    const onEditorCommand = (ev: Event) => {
      const id = (ev as CustomEvent<{ id: string }>).detail?.id;
      if (!id || !editor.getModel()) return;
      editor.focus();
      const action = editor.getAction(id);
      if (action) void action.run();
      else editor.trigger('menu', id, null);
    };
    window.addEventListener('sunday:editor-command', onEditorCommand);

    // Change Language Mode for the active tab.
    const onSetLanguage = (ev: Event) => {
      const language = (ev as CustomEvent<{ language: string }>).detail?.language;
      const model = editor.getModel();
      const path = activePathRef.current;
      if (!language || !model || !path) return;
      monaco.editor.setModelLanguage(model, language);
      dispatch({ type: 'SET_LANGUAGE', path, language });
    };
    window.addEventListener('sunday:set-language', onSetLanguage);

    // Extensions added or took away languages: open files follow.
    const onExtensionLanguages = () => {
      for (const f of openLanguagesRef.current) {
        const next = relanguageAfterExtensions(f.language, languageForFile(f.path));
        if (!next) continue;
        const model = monaco.editor.getModel(monaco.Uri.file(f.path));
        if (model) monaco.editor.setModelLanguage(model, next);
        dispatch({ type: 'SET_LANGUAGE', path: f.path, language: next });
      }
    };
    window.addEventListener(EXTENSION_LANGUAGES_EVENT, onExtensionLanguages);

    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        saveHandlerRef.current();
      }
    };
    window.addEventListener('keydown', onKey);

    const stopRenameFocus = keepRenameBoxFocused(editor.getContainerDomNode());

    // Wave 3: gutter click toggles breakpoints (debug service).
    const mouseDisp = editor.onMouseDown((ev) => {
      if (ev.target.type !== monaco.editor.MouseTargetType.GUTTER_GLYPH_MARGIN) return;
      const line = ev.target.position?.lineNumber;
      const filePath = activePathRef.current;
      if (!line || !filePath) return;
      toggleBreakpoint(filePath, line);
    });

    // Wave 3: live-apply settings (theme + editor options).
    const onSettings = (ev: Event) => {
      const s = (ev as CustomEvent<SundaySettings>).detail;
      if (!s) return;
      editor.updateOptions(editorOptionsFor(s));
      for (const [p, { model }] of modelsRef.current) if (!model.isDisposed()) applyFileIndentation(model, p, s);
      monaco.editor.setTheme(monacoThemeName(themeById(s.theme).id));
      lspSettingsRef.current = {
        servers: s.lspServers ?? {},
        builtin: s.builtinLanguageServers !== false,
        detect: s.detectLanguageServers !== false,
      };
      const l = lspSettingsRef.current;
      configureLsp(l.servers, rootFolderRef.current ?? '', l.builtin, l.detect, lspWorkspaceRef.current);
      setLanguageServerSettings({ schemaDownloads: s.schemaDownloads !== false });
      setTailwindEnabled(s.tailwindEnabled !== false);
      // Auto Save turned on with edits already typed: save them too.
      const isOn = s.autoSave === true;
      const action = autoSaveOnSettingChange(autoSaveOnRef.current, isOn, hasUnsavedModels(modelsRef.current));
      autoSaveOnRef.current = isOn;
      if (action === 'schedule') scheduleAutoSaveRef.current();
      if (action === 'cancel' && autoSaveTimer.current !== null) {
        window.clearTimeout(autoSaveTimer.current);
        autoSaveTimer.current = null;
      }
    };
    window.addEventListener(SETTINGS_APPLIED_EVENT, onSettings);
    setLanguageServerSettings({ schemaDownloads: currentSettings().schemaDownloads !== false });
    setTailwindEnabled(currentSettings().tailwindEnabled !== false);
    registerLspCommands();

    // Wave 3: debug panel asks us to reveal a breakpoint line.
    const onReveal = (ev: Event) => {
      const { filePath, line, column, endColumn } =
        (ev as CustomEvent<{ filePath?: string; line: number; column?: number; endColumn?: number }>).detail ?? {};
      if (typeof line !== 'number') return;
      const col = typeof column === 'number' && column > 0 ? column : 1;
      // With an end column (a search result), the match is selected.
      const at: monaco.IRange | monaco.IPosition =
        typeof endColumn === 'number' && endColumn > col
          ? { startLineNumber: line, startColumn: col, endLineNumber: line, endColumn }
          : { lineNumber: line, column: col };
      const current = editor.getModel()?.uri.fsPath;
      if (filePath && !(current && sameFilePath(current, filePath))) {
        // That file is still loading: reveal once its text is in the editor,
        // never in whichever file happens to be showing now.
        pendingRevealRef.current = { path: filePath, at, requestedAt: Date.now() };
        return;
      }
      if ('startLineNumber' in at) {
        editor.setSelection(at);
        editor.revealRangeInCenter(at);
      } else {
        editor.revealLineInCenter(line);
        editor.setPosition(at);
      }
      focusUnlessTypingElsewhere(editor, Date.now());
    };
    window.addEventListener('sunday:reveal-line', onReveal);

    // Debug keys, only while a session runs (capture: before Monaco).
    const onDebugKey = (ev: KeyboardEvent) => {
      if (getDebugSession().status === 'idle') return;
      const cmd = debugKeyCommand(ev);
      if (!cmd) return;
      ev.preventDefault();
      ev.stopPropagation();
      if (cmd === 'stop') void debugService.stop().catch(() => undefined);
      else void debugService.control(cmd).catch(() => undefined);
    };
    window.addEventListener('keydown', onDebugKey, true);

    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('sunday:editor-find', onFind);
      window.removeEventListener('sunday:editor-replace', onReplace);
      window.removeEventListener('sunday:editor-goto-line', onGotoLine);
      window.removeEventListener('sunday:editor-command', onEditorCommand);
      window.removeEventListener('sunday:set-language', onSetLanguage);
      window.removeEventListener(EXTENSION_LANGUAGES_EVENT, onExtensionLanguages);
      window.removeEventListener(SETTINGS_APPLIED_EVENT, onSettings);
      window.removeEventListener('sunday:reveal-line', onReveal);
      window.removeEventListener('keydown', onDebugKey, true);
      extras.dispose();
      httpClient.dispose();
      openerDisp.dispose();
      mouseDisp.dispose();
      stopRenameFocus();
      modelsRef.current.forEach((e) => e.model.dispose());
      modelsRef.current.clear();
      editor.dispose();
      editorRef.current = null;
    };
  }, [dispatch]);

  // save handler (also triggered from the File menu)
  useEffect(() => {
    saveHandlerRef.current = () => {
      const path = state.activePath;
      const editor = editorRef.current;
      if (!path || !editor) return;
      const entry = modelsRef.current.get(path);
      if (!entry) return;
      void saveEntryRef.current(path, entry);
    };
    const onSaveEvent = () => saveHandlerRef.current();
    // Save As: write the text to a new file and swap the tab to it. The
    // original file keeps what it had on disk, as in VS Code.
    const onSaveAs = async () => {
      const path = state.activePath;
      const entry = path ? modelsRef.current.get(path) : undefined;
      if (!path || !entry) return;
      flushNotebook(path);
      const target = await window.sunday?.dialog.saveFile(path).catch(() => null);
      if (!target) return;
      const content = entry.model.getValue();
      try {
        await fileService.writeFile(target, content);
      } catch (err) {
        console.error('save as failed', err);
        return;
      }
      if (target.toLowerCase() === path.toLowerCase()) {
        entry.savedContent = content;
        dispatch({ type: 'SET_DIRTY', path, dirty: false });
        return;
      }
      entry.model.setValue(entry.savedContent);
      dispatch({ type: 'SET_DIRTY', path, dirty: false });
      dispatch({ type: 'OPEN_FILE', path: target });
      dispatch({ type: 'CLOSE_FILE', path });
    };
    const onSaveAsEvent = () => void onSaveAs();
    window.addEventListener('sunday:save-as', onSaveAsEvent);
    window.addEventListener('sunday:save-active', onSaveEvent);
    // Save All: every tab with unsaved edits (a rename can touch several),
    // one at a time so a "changed on disk" question is asked per file.
    // Resolves true only when nothing is left unsaved.
    const saveAll = async (auto = false): Promise<boolean> => {
      flushAllNotebooks();
      let ok = true;
      for (const [path, entry] of [...modelsRef.current]) {
        if (entry.model.isDisposed() || entry.model.getValue() === entry.savedContent) continue;
        if (!(await saveEntryRef.current(path, entry, auto))) ok = false;
      }
      return ok;
    };
    const onSaveAll = (ev: Event) => void saveAll((ev as CustomEvent<{ auto?: boolean } | null>).detail?.auto === true);
    window.addEventListener('sunday:save-all', onSaveAll);

    // Closing the window with unsaved files: block the unload so the main
    // process can ask Save All / Don't Save / Cancel.
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      flushAllNotebooks();
      if (allowCloseRef.current || !hasUnsavedModels(modelsRef.current)) return;
      e.preventDefault();
      e.returnValue = false;
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    const offSaveAndClose = window.sunday?.window.onSaveAllAndClose(() => {
      void saveAll().then((ok) => {
        if (!ok) return; // a write failed: keep the window open
        allowCloseRef.current = true;
        void window.sunday?.window.close();
      });
    });
    return () => {
      window.removeEventListener('sunday:save-active', onSaveEvent);
      window.removeEventListener('sunday:save-as', onSaveAsEvent);
      window.removeEventListener('sunday:save-all', onSaveAll);
      window.removeEventListener('beforeunload', onBeforeUnload);
      offSaveAndClose?.();
    };
  }, [state.activePath, dispatch]);

  // open the active file's model when tabs change
  useEffect(() => {
    const editor = editorRef.current;
    if (!editor) return;
    const activePath = state.activePath;
    if (!activePath) {
      editor.setModel(null);
      return;
    }
    const openFile = state.openFiles.find((f) => f.path === activePath);
    if (!openFile) {
      editor.setModel(null);
      return;
    }
    let existing = modelsRef.current.get(activePath);
    if (existing?.model.isDisposed()) {
      console.error('[editor] the open file\'s text model was disposed; loading it again:', activePath);
      modelsRef.current.delete(activePath);
      existing = undefined;
    }
    if (existing) {
      if (editor.getModel() !== existing.model) {
        monaco.editor.setModelLanguage(existing.model, openFile.language);
        editor.setModel(existing.model);
      }
      revealPending(editor, activePath, pendingRevealRef);
      void lspEnsureAndSync(openFile.language, existing.model);
      return;
    }
    // first open: load content from disk. Until it arrives the editor shows no
    // file, and a read that finishes after another tab was picked is dropped
    // (see firstOpen.ts). The container stays while no file is shown; the
    // editor's own DOM node does not.
    const area = editor.getContainerDomNode();
    const carry: FocusCarry = {
      hadFocus: editor.hasTextFocus(),
      idle: document.activeElement === document.body || document.activeElement === null,
      area,
      typingElsewhere: () => {
        const active = document.activeElement;
        return isEditableElement(active) && !(active && area.contains(active));
      },
      focus: () => editor.focus(),
    };
    return loadIntoEditor(
      editor,
      () => fileService.readFile(activePath),
      ({ content, isBinary }) => {
        if (isBinary) {
          const model = monaco.editor.createModel(
            'This file looks binary and cannot be edited as text.',
            'plaintext',
          );
          trackModelRef.current(activePath, model, model.getValue());
          editor.setModel(model);
          return;
        }
        const uri = monaco.Uri.file(activePath);
        // A preview model (loaded for references/rename) becomes the tab's.
        const preview = previewsRef.current.get(uri.toString());
        const model =
          monaco.editor.getModel(uri) ??
          monaco.editor.createModel(content, openFile.language, uri);
        monaco.editor.setModelLanguage(model, openFile.language);
        trackModelRef.current(activePath, model, preview ? preview.disk : content);
        editor.setModel(model);
        revealPending(editor, activePath, pendingRevealRef);
        void lspEnsureAndSync(openFile.language, model);
      },
      (err) => console.error('open failed', err),
      carry,
    );
  }, [state.activePath, state.openFiles]);

  // dispose models for closed tabs
  useEffect(() => {
    const open = new Set(state.openFiles.map((f) => f.path));
    for (const [path, entry] of modelsRef.current) {
      if (!open.has(path)) {
        if (editorRef.current?.getModel() === entry.model) editorRef.current.setModel(null);
        lspCloseDocument(entry.model.uri.toString());
        entry.model.dispose();
        modelsRef.current.delete(path);
        forgetEditorConfig(path);
      }
    }
  }, [state.openFiles]);

  // Wave 3: keep a ref of the active path for the gutter-click handler.
  useEffect(() => {
    activePathRef.current = state.activePath;
  }, [state.activePath]);

  // Track the root folder for LSP rootUri.
  useEffect(() => {
    const rootChanged = rootFolderRef.current !== state.rootFolder;
    rootFolderRef.current = state.rootFolder;
    lspWorkspaceRef.current = { extraFolders: state.workspace.extraFolders, names: state.workspace.names };
    if (rootChanged) {
      for (const p of previewsRef.current.values()) {
        p.listener.dispose();
        p.model.dispose();
      }
      previewsRef.current.clear();
    }
    // A different folder is a different project: the servers restart there.
    // Added or removed workspace folders are only sent to them.
    const l = lspSettingsRef.current;
    configureLsp(l.servers, state.rootFolder ?? '', l.builtin, l.detect, lspWorkspaceRef.current);
  }, [state.rootFolder, state.workspace.extraFolders, state.workspace.names]);

  // Wave 3: paint breakpoint gutter decorations for the active file.
  useEffect(() => {
    const editor = editorRef.current;
    if (!editor) return;
    const paint = () => {
      const ed = editorRef.current;
      const filePath = activePathRef.current;
      if (!ed || !filePath) return;
      const specs = getBreakpointSpecs(filePath);
      bpDecorationsRef.current = ed.deltaDecorations(
        bpDecorationsRef.current,
        specs.map(({ line, condition, logMessage }) => ({
          range: new monaco.Range(line, 1, line, 1),
          options: {
            isWholeLine: false,
            glyphMarginClassName: `sunday-bp-glyph${logMessage ? ' log' : condition ? ' conditional' : ''}`,
            glyphMarginHoverMessage: logMessage ? { value: `Logpoint: ${logMessage}` } : condition ? { value: `Breakpoint if ${condition}` } : undefined,
            stickiness: monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges,
          },
        })),
      );
    };
    paint();
    return onBreakpointsChanged(paint);
  }, [state.activePath]);

  // Debugger paused: highlight the line, opening its file when needed.
  useEffect(() => {
    let lastShown = '';
    const paint = () => {
      const ed = editorRef.current;
      if (!ed) return;
      const at = pausedLocation(getDebugSession());
      const here = at && sameDebugPath(at.path, activePathRef.current);
      pausedDecorationsRef.current = ed.deltaDecorations(
        pausedDecorationsRef.current,
        here && at
          ? [
              {
                range: new monaco.Range(at.line, 1, at.line, 1),
                options: {
                  isWholeLine: true,
                  className: 'sunday-paused-line',
                  glyphMarginClassName: 'sunday-paused-glyph',
                  stickiness: monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges,
                },
              },
            ]
          : [],
      );
      const key = at ? `${at.path}:${at.line}` : '';
      if (!at || key === lastShown) return;
      lastShown = key;
      if (here) {
        ed.revealLineInCenterIfOutsideViewport(at.line);
      } else {
        const open = openFilesRef.current.find((p) => sameDebugPath(p, at.path));
        const target = open ?? at.path;
        dispatch({ type: 'OPEN_FILE', path: target });
        setTimeout(() => {
          window.dispatchEvent(new CustomEvent('sunday:reveal-line', { detail: { filePath: target, line: at.line } }));
        }, 150);
      }
    };
    paint();
    return onDebugSessionChanged(paint);
  }, [state.activePath, dispatch]);

  /** Closing an unsaved tab asks Save / Don't Save / Cancel, as VS Code does. */
  const closeFile = async (path: string) => {
    const file = state.openFiles.find((f) => f.path === path);
    // A notebook's last edit may not have reached its text yet.
    flushNotebook(path);
    const open = modelsRef.current.get(path);
    const unsaved = file?.dirty || (!!open && !open.model.isDisposed() && open.model.getValue() !== open.savedContent);
    if (unsaved && file) {
      const choice = await (window.sunday?.dialog
        .ask({
          message: `Do you want to save the changes you made to ${file.name}?`,
          detail: "Your changes will be lost if you don't save them.",
          buttons: ['Save', "Don't Save", 'Cancel'],
          cancelId: 2,
        })
        .catch(() => 2) ?? Promise.resolve(2));
      if (choice === 2) return;
      if (choice === 0) {
        const entry = modelsRef.current.get(path);
        // A save that failed or was cancelled (changed on disk) keeps the tab open.
        if (!entry || !(await saveEntryRef.current(path, entry))) return;
      }
    }
    dispatch({ type: 'CLOSE_FILE', path });
  };
  const closeTab = (e: React.MouseEvent, path: string) => {
    e.stopPropagation();
    void closeFile(path);
  };
  // File > Close Editor (Ctrl+W): the active tab, with the same unsaved check.
  const closeFileRef = useRef(closeFile);
  closeFileRef.current = closeFile;
  useEffect(() => {
    const onClose = () => {
      if (state.activePath) void closeFileRef.current(state.activePath);
    };
    window.addEventListener('sunday:close-editor', onClose);
    return () => window.removeEventListener('sunday:close-editor', onClose);
  }, [state.activePath]);

  const hasTabs = state.openFiles.length > 0;
  const notebooks = state.openFiles.filter((f) => isNotebookFile(f.path));
  const activeIsNotebook = !!state.activePath && isNotebookFile(state.activePath);
  const showNotebook = activeIsNotebook && !notebookAsText.has(state.activePath!);
  const shownNotebookPath = showNotebook ? state.activePath : null;
  useEffect(() => setShownNotebook(shownNotebookPath), [shownNotebookPath]);

  return (
    <div className="sunday-editor-area">
      {hasTabs && (
        <div className="sunday-tabbar">
        <div className="sunday-tabs" role="tablist" aria-label="Open files" ref={tabsRef}>
          {state.openFiles.map((f) => (
            <div
              key={f.path}
              role="tab"
              aria-selected={state.activePath === f.path}
              className={`sunday-tab${state.activePath === f.path ? ' active' : ''}`}
              onClick={() => dispatch({ type: 'SET_ACTIVE', path: f.path })}
              title={f.path}
            >
              {f.dirty && <span className="dirty-dot" title="Unsaved changes" />}
              <FileIcon icons={icons} name={f.name} size={14} badge={false} />
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{f.name}</span>
              <button
                className="tab-close"
                aria-label={`Close ${f.name}`}
                onClick={(e) => closeTab(e, f.path)}
              >
                <CloseIcon size={12} />
              </button>
            </div>
          ))}
        </div>
        {activeIsNotebook && !showNotebook && (
          <button
            type="button"
            className="sunday-run-btn sunday-run-solo"
            title="Show this notebook as cells"
            onClick={() => setNotebookAsText((s) => withoutPath(s, state.activePath!))}
          >
            Open as Notebook
          </button>
        )}
        <EditorActions file={state.openFiles.find((f) => f.path === state.activePath) ?? null} root={state.rootFolder ?? null} />
        </div>
      )}
      <div className="sunday-editor-host">
        {/* Monaco host stays mounted so the editor instance survives tab/welcome switches */}
        <div className="monaco-host" ref={hostRef} style={{ display: hasTabs && !showNotebook ? 'block' : 'none' }} />
        {/* One view per open notebook, kept while its tab is in the background so outputs and Python stay. */}
        {notebooks.map((f) => (
          <NotebookView
            key={f.path}
            path={f.path}
            active={showNotebook && f.path === state.activePath}
            onOpenAsText={() => setNotebookAsText((s) => new Set(s).add(f.path))}
          />
        ))}
        {!hasTabs && <WelcomePage />}
      </div>
      {conflict && (
        <SaveConflictModal path={conflict.path} disk={conflict.disk} mine={conflict.mine} onChoose={conflict.resolve} />
      )}
    </div>
  );
}
