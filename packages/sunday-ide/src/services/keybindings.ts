/**
 * Sunday's global keyboard shortcuts, in one table.
 *
 * The title-bar menus show these, Help > Keyboard Shortcuts lists them, and
 * App's key handler dispatches them, so a shortcut shown in a menu always
 * works. Editor-only keys that Monaco already handles itself (Ctrl+/, Ctrl+G,
 * F2, F12, Ctrl+Z…) are listed with `editorOwned: true`: shown, never
 * intercepted, because Monaco needs them when the editor has focus.
 *
 * Pure: `parseKeybinding` and `matchKeybinding` are unit-tested.
 */

export interface Keybinding {
  /** Workbench action id (see App's action table). */
  action: string;
  /** Display form, e.g. "Ctrl+Shift+P". "Ctrl" means Cmd on macOS. */
  keys: string;
  /** What it does, for the shortcuts list. */
  title: string;
  /** Monaco handles this key itself; the global handler leaves it alone. */
  editorOwned?: boolean;
}

export const KEYBINDINGS: readonly Keybinding[] = [
  { action: 'view.palette', keys: 'Ctrl+Shift+P', title: 'Show all commands' },
  { action: 'go.file', keys: 'Ctrl+P', title: 'Go to file' },
  { action: 'file.newFile', keys: 'Ctrl+N', title: 'New file' },
  { action: 'file.openFolder', keys: 'Ctrl+O', title: 'Open folder' },
  { action: 'file.save', keys: 'Ctrl+S', title: 'Save' },
  { action: 'file.saveAs', keys: 'Ctrl+Shift+S', title: 'Save as' },
  { action: 'file.closeEditor', keys: 'Ctrl+W', title: 'Close editor' },
  { action: 'view.settings', keys: 'Ctrl+,', title: 'Open settings' },
  { action: 'view.sidebar', keys: 'Ctrl+B', title: 'Toggle sidebar' },
  { action: 'view.explorer', keys: 'Ctrl+Shift+E', title: 'Show Explorer' },
  { action: 'view.search', keys: 'Ctrl+Shift+F', title: 'Search in files' },
  { action: 'view.searchReplace', keys: 'Ctrl+Shift+H', title: 'Replace in files' },
  { action: 'view.source', keys: 'Ctrl+Shift+G', title: 'Show Source Control' },
  { action: 'view.debug', keys: 'Ctrl+Shift+D', title: 'Show Run and Debug' },
  { action: 'view.extensions', keys: 'Ctrl+Shift+X', title: 'Show Extensions' },
  { action: 'view.agent', keys: 'Ctrl+Shift+A', title: 'Show Agent' },
  { action: 'chat.open', keys: 'Ctrl+Alt+I', title: 'Open Sunday Chat (a separate chat window)' },
  { action: 'view.problems', keys: 'Ctrl+Shift+M', title: 'Show Problems' },
  { action: 'view.terminal', keys: 'Ctrl+`', title: 'Toggle terminal' },
  { action: 'terminal.new', keys: 'Ctrl+Shift+`', title: 'New terminal' },
  { action: 'view.zoomIn', keys: 'Ctrl+=', title: 'Zoom in' },
  { action: 'view.zoomOut', keys: 'Ctrl+-', title: 'Zoom out' },
  { action: 'view.zoomReset', keys: 'Ctrl+0', title: 'Reset zoom' },
  { action: 'view.wordWrap', keys: 'Alt+Z', title: 'Toggle word wrap' },
  { action: 'run.buildTask', keys: 'Ctrl+Shift+B', title: 'Run build task' },
  { action: 'run.debug', keys: 'F5', title: 'Start debugging' },
  { action: 'run.noDebug', keys: 'Ctrl+F5', title: 'Run without debugging' },
  { action: 'run.file', keys: 'Ctrl+Alt+N', title: 'Run file (compile and run in a terminal)' },
  { action: 'live.preview', keys: 'Ctrl+Alt+L', title: 'Go Live: preview the page in Sunday' },
  // Monaco's own keys: listed for discovery, handled by the editor.
  { action: 'edit.undo', keys: 'Ctrl+Z', title: 'Undo', editorOwned: true },
  { action: 'edit.redo', keys: 'Ctrl+Y', title: 'Redo', editorOwned: true },
  { action: 'edit.find', keys: 'Ctrl+F', title: 'Find', editorOwned: true },
  { action: 'edit.replace', keys: 'Ctrl+H', title: 'Replace', editorOwned: true },
  { action: 'edit.toggleComment', keys: 'Ctrl+/', title: 'Toggle line comment', editorOwned: true },
  { action: 'edit.format', keys: 'Shift+Alt+F', title: 'Format document', editorOwned: true },
  { action: 'sel.selectAll', keys: 'Ctrl+A', title: 'Select all', editorOwned: true },
  { action: 'sel.expand', keys: 'Shift+Alt+Right', title: 'Expand selection', editorOwned: true },
  { action: 'sel.addCursorBelow', keys: 'Ctrl+Alt+Down', title: 'Add cursor below', editorOwned: true },
  { action: 'sel.copyLineDown', keys: 'Shift+Alt+Down', title: 'Copy line down', editorOwned: true },
  { action: 'go.line', keys: 'Ctrl+G', title: 'Go to line', editorOwned: true },
  { action: 'go.symbol', keys: 'Ctrl+Shift+O', title: 'Go to symbol in file', editorOwned: true },
  { action: 'go.definition', keys: 'F12', title: 'Go to definition', editorOwned: true },
  { action: 'go.references', keys: 'Shift+F12', title: 'Find all references', editorOwned: true },
  { action: 'edit.rename', keys: 'F2', title: 'Rename symbol', editorOwned: true },
  { action: 'edit.quickFix', keys: 'Ctrl+.', title: 'Quick fix', editorOwned: true },
  { action: 'view.theme', keys: 'Ctrl+K Ctrl+T', title: 'Color theme', editorOwned: true },
  { action: 'bookmarks.toggle', keys: 'Ctrl+Alt+K', title: 'Bookmarks: toggle on the line', editorOwned: true },
  { action: 'bookmarks.next', keys: 'Ctrl+Alt+.', title: 'Bookmarks: go to next', editorOwned: true },
  { action: 'bookmarks.previous', keys: 'Ctrl+Alt+,', title: 'Bookmarks: go to previous', editorOwned: true },
];

export interface ParsedKey {
  ctrl: boolean;
  shift: boolean;
  alt: boolean;
  /** Lower-case KeyboardEvent.key, or a named key like "f5", "right", "`". */
  key: string;
}

/** "Ctrl+Shift+P" → { ctrl, shift, alt, key: "p" }. Chords are not parsed. */
export function parseKeybinding(keys: string): ParsedKey | null {
  if (keys.includes(' ')) return null; // chords (Ctrl+K Ctrl+T) are handled separately
  const parts = keys.split('+');
  // "Ctrl+=" splits cleanly; "Ctrl+-" too. A trailing "+" would be the plus key.
  const key = parts.pop()?.toLowerCase() ?? '';
  const mods = new Set(parts.map((p) => p.toLowerCase()));
  return { ctrl: mods.has('ctrl'), shift: mods.has('shift'), alt: mods.has('alt'), key };
}

export interface KeyLike {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
}

const NAMED: Record<string, string> = { arrowright: 'right', arrowleft: 'left', arrowup: 'up', arrowdown: 'down' };

/** Normalised key of an event: lower-case, Shift-shifted symbols mapped back. */
function eventKey(e: KeyLike): string {
  let k = e.key.toLowerCase();
  if (NAMED[k]) k = NAMED[k];
  // With Shift held, US layouts report "~" for "`" and "+" for "=".
  if (k === '~') k = '`';
  if (k === '+') k = '=';
  if (k === '_') k = '-';
  return k;
}

/** The global (not editor-owned) binding this key event triggers, if any. */
export function matchKeybinding(e: KeyLike, table: readonly Keybinding[] = KEYBINDINGS): Keybinding | null {
  const ctrl = e.ctrlKey || e.metaKey;
  const key = eventKey(e);
  for (const kb of table) {
    if (kb.editorOwned) continue;
    const p = parseKeybinding(kb.keys);
    if (!p) continue;
    if (p.key === key && p.ctrl === ctrl && p.shift === e.shiftKey && p.alt === e.altKey) return kb;
  }
  return null;
}

/** The display keys for an action (menus show them next to the label). */
export function keysFor(action: string, table: readonly Keybinding[] = KEYBINDINGS): string | undefined {
  return table.find((k) => k.action === action)?.keys;
}
