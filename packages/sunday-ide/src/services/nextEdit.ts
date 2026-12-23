/**
 * Next-edit suggestions in the editor. Rename one place of a name by typing
 * over it; when you pause (or leave the line), the next place the old name
 * still stands is marked, with "→ newName  Tab" after it. Tab renames it
 * there and moves on to the next; when the next place is off screen, the
 * first Tab goes there and the second renames. Esc dismisses. Strings and
 * comments are skipped, and no model is involved (nextEditCore.ts).
 * Settings > Editor > Next-edit suggestions turns it off.
 */
import { monaco } from './monacoSetup';
import { hintText, hoverText, isTextToken, namePlaces, nextPlace, renameInLine, type Place } from './nextEditCore';
import { SETTINGS_APPLIED_EVENT, currentSettings } from './settingsService';

/** Pause after the last keystroke before the next place is looked for. */
export const NEXT_EDIT_PAUSE_MS = 500;
/** Above this many lines a file's strings and comments are found line by line. */
const WHOLE_FILE_TOKENIZE_LINES = 5000;

function on(): boolean {
  return currentSettings().nextEditSuggestions !== false;
}

interface Suggestion {
  oldName: string;
  newName: string;
  places: Place[];
  /** The next place is looked for after this one. */
  from: Place;
}

/** Does a place hold code (not a string or a comment)? From Monaco's own tokens. */
function codeTest(model: monaco.editor.ITextModel, lines: readonly string[]): (p: Place) => boolean {
  const lang = model.getLanguageId();
  let whole: monaco.Token[][] | null = null;
  try {
    if (lines.length <= WHOLE_FILE_TOKENIZE_LINES) whole = monaco.editor.tokenize(lines.join('\n'), lang);
  } catch {
    whole = null;
  }
  return (p) => {
    let lineTokens: monaco.Token[] | undefined;
    try {
      lineTokens = whole ? whole[p.line - 1] : monaco.editor.tokenize(lines[p.line - 1] ?? '', lang)[0];
    } catch {
      return true;
    }
    if (!lineTokens) return true;
    let type = '';
    for (const t of lineTokens) {
      if (t.offset <= p.column - 1) type = t.type;
      else break;
    }
    return !isTextToken(type);
  };
}

export function attachNextEdit(editor: monaco.editor.IStandaloneCodeEditor): monaco.IDisposable {
  const shown = editor.createDecorationsCollection();
  const visibleKey = editor.createContextKey<boolean>('sundayNextEdit', false);
  /** The cursor's line as it was before the edit being typed. */
  let snap: { line: number; text: string } | null = null;
  let pending = false;
  let applying = false;
  let timer: number | undefined;
  let suggestion: Suggestion | null = null;
  // While Monaco's completion list is open it takes Tab (and covers the line
  // below), so the hint waits until it closes: what the hint says Tab does is
  // then what Tab does. The list's show/hide events are not public Monaco API;
  // without them the hint shows as before and Tab still goes to the list.
  let listOpen = false;
  type ListEvents = { onDidShow?: monaco.IEvent<unknown>; onDidHide?: monaco.IEvent<unknown> };
  const list = (
    editor.getContribution('editor.contrib.suggestController') as unknown as { widget?: { value?: ListEvents } } | null
  )?.widget?.value;

  const takeSnap = (): void => {
    const model = editor.getModel();
    const pos = editor.getPosition();
    snap = model && pos ? { line: pos.lineNumber, text: model.getLineContent(pos.lineNumber) } : null;
    pending = false;
  };
  const clear = (): void => {
    suggestion = null;
    shown.clear();
    visibleKey.set(false);
  };
  const isVisible = (p: Place): boolean =>
    editor.getVisibleRanges().some((r) => p.line >= r.startLineNumber && p.line <= r.endLineNumber);

  const show = (): void => {
    const model = editor.getModel();
    const s = suggestion;
    const next = s ? nextPlace(s.places, s.from) : null;
    if (!model || !s || !next) {
      clear();
      return;
    }
    if (listOpen) {
      shown.clear();
      visibleKey.set(false);
      return;
    }
    const end = next.column + s.oldName.length;
    const decorations: monaco.editor.IModelDeltaDecoration[] = [
      {
        range: new monaco.Range(next.line, next.column, next.line, end),
        options: {
          inlineClassName: 'sunday-nextedit-old',
          hoverMessage: { value: hoverText(s.oldName, s.newName, s.places.length) },
          after: { content: hintText(s.newName), inlineClassName: 'sunday-nextedit-hint', cursorStops: monaco.editor.InjectedTextCursorStops.None },
        },
      },
      ...s.places
        .filter((p) => p !== next)
        .map((p) => ({
          range: new monaco.Range(p.line, p.column, p.line, p.column + s.oldName.length),
          options: { inlineClassName: 'sunday-nextedit-more' },
        })),
    ];
    // Off screen: say where at the end of the cursor's line, once.
    const pos = editor.getPosition();
    if (!isVisible(next) && pos) {
      const col = model.getLineMaxColumn(pos.lineNumber);
      decorations.push({
        range: new monaco.Range(pos.lineNumber, col, pos.lineNumber, col),
        options: {
          showIfCollapsed: true,
          after: {
            content: ` Tab: go to line ${next.line} to rename '${s.oldName}' → ${s.newName}`,
            inlineClassName: 'sunday-nextedit-hint sunday-nextedit-jump',
            cursorStops: monaco.editor.InjectedTextCursorStops.None,
          },
        },
      });
    }
    shown.set(decorations);
    visibleKey.set(true);
  };

  /** Compare the line with its state before the edit: a rename? */
  const evaluate = (): void => {
    window.clearTimeout(timer);
    pending = false;
    const model = editor.getModel();
    if (!model || !snap || !on() || snap.line > model.getLineCount()) {
      clear();
      return;
    }
    const r = renameInLine(snap.text, model.getLineContent(snap.line));
    if (!r) {
      clear();
      return;
    }
    const lines = model.getLinesContent();
    const isCode = codeTest(model, lines);
    const at = { line: snap.line, column: r.start + 1 };
    if (!isCode(at)) {
      clear();
      return;
    }
    const places = namePlaces(lines, r.oldName, isCode);
    if (places.length === 0) {
      clear();
      return;
    }
    suggestion = { oldName: r.oldName, newName: r.newName, places, from: at };
    show();
  };

  const accept = (): void => {
    const model = editor.getModel();
    const s = suggestion;
    const next = s ? nextPlace(s.places, s.from) : null;
    if (!model || !s || !next) return;
    if (!isVisible(next)) {
      editor.revealPositionInCenter({ lineNumber: next.line, column: next.column });
      editor.setPosition({ lineNumber: next.line, column: next.column });
      show();
      return;
    }
    const range = new monaco.Range(next.line, next.column, next.line, next.column + s.oldName.length);
    if (model.getValueInRange(range) !== s.oldName) {
      // The file changed under the suggestion: look again from here.
      const lines = model.getLinesContent();
      s.places = namePlaces(lines, s.oldName, codeTest(model, lines));
      show();
      return;
    }
    applying = true;
    try {
      editor.pushUndoStop();
      editor.executeEdits('sunday.nextEdit', [{ range, text: s.newName, forceMoveMarkers: true }]);
      editor.pushUndoStop();
    } finally {
      applying = false;
    }
    editor.setPosition({ lineNumber: next.line, column: next.column + s.newName.length });
    takeSnap();
    const lines = model.getLinesContent();
    s.places = namePlaces(lines, s.oldName, codeTest(model, lines));
    s.from = next;
    show();
  };

  const subs: monaco.IDisposable[] = [
    editor.onDidChangeModelContent((e) => {
      if (applying) return;
      // A reload, or undo/redo (which would read as renaming back): start over.
      if (e.isFlush || e.isUndoing || e.isRedoing) {
        window.clearTimeout(timer);
        clear();
        takeSnap();
        return;
      }
      const sameLine =
        !!snap &&
        e.changes.every((c) => c.range.startLineNumber === snap!.line && c.range.endLineNumber === snap!.line && !c.text.includes('\n'));
      if (!sameLine) {
        // Not one line's rename (a new line, a paste, a format): start over.
        window.clearTimeout(timer);
        clear();
        takeSnap();
        return;
      }
      pending = true;
      window.clearTimeout(timer);
      timer = window.setTimeout(evaluate, NEXT_EDIT_PAUSE_MS);
    }),
    editor.onDidChangeCursorPosition((e) => {
      if (applying || (snap && e.position.lineNumber === snap.line)) return;
      // Leaving the edited line ends the edit: look now, then remember the new line.
      if (pending) evaluate();
      takeSnap();
    }),
    editor.onDidChangeModel(() => {
      window.clearTimeout(timer);
      clear();
      takeSnap();
    }),
    editor.onDidScrollChange(() => {
      if (suggestion) show();
    }),
    ...[list?.onDidShow?.(() => {
      listOpen = true;
      if (suggestion) show();
    }), list?.onDidHide?.(() => {
      listOpen = false;
      if (suggestion) show();
    })].filter((d): d is monaco.IDisposable => !!d),
    editor.addAction({
      id: 'sunday.nextEdit.accept',
      label: 'Next Edit: Rename Here',
      keybindings: [monaco.KeyCode.Tab],
      precondition: 'sundayNextEdit',
      keybindingContext: 'editorTextFocus && sundayNextEdit && !suggestWidgetVisible && !inSnippetMode',
      run: accept,
    }),
    editor.addAction({
      id: 'sunday.nextEdit.dismiss',
      label: 'Next Edit: Dismiss',
      keybindings: [monaco.KeyCode.Escape],
      precondition: 'sundayNextEdit',
      keybindingContext: 'editorTextFocus && sundayNextEdit && !suggestWidgetVisible && !findWidgetVisible && !parameterHintsVisible && !inSnippetMode',
      run: clear,
    }),
  ];
  const onSettings = (): void => {
    if (!on()) clear();
  };
  window.addEventListener(SETTINGS_APPLIED_EVENT, onSettings);
  takeSnap();
  return {
    dispose() {
      window.clearTimeout(timer);
      for (const s of subs) s.dispose();
      window.removeEventListener(SETTINGS_APPLIED_EVENT, onSettings);
      shown.clear();
    },
  };
}
