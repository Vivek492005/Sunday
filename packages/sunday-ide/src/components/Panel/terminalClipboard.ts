/**
 * What a key press in the terminal means for the clipboard, VS Code style:
 * Ctrl+C copies when text is selected (otherwise it is ^C for the program),
 * Ctrl+V pastes, Ctrl+Shift+C / Ctrl+Shift+V always copy / paste, and
 * Ctrl+Insert / Shift+Insert work as on any Windows console. On macOS the
 * Cmd key does both.
 */
export type TerminalKeyAction = 'copy' | 'paste' | 'pass';

export interface KeyLike {
  type: string;
  key: string;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  metaKey: boolean;
}

export function terminalKeyAction(e: KeyLike, hasSelection: boolean, isMac: boolean): TerminalKeyAction {
  if (e.type !== 'keydown' || e.altKey) return 'pass';
  const key = e.key.toLowerCase();
  if (isMac) {
    if (!e.metaKey || e.ctrlKey) return 'pass';
    if (key === 'c') return hasSelection ? 'copy' : 'pass';
    if (key === 'v') return 'paste';
    return 'pass';
  }
  if (e.metaKey) return 'pass';
  if (key === 'insert') {
    if (e.ctrlKey && !e.shiftKey) return hasSelection ? 'copy' : 'pass';
    if (e.shiftKey && !e.ctrlKey) return 'paste';
    return 'pass';
  }
  if (!e.ctrlKey) return 'pass';
  // Ctrl+C and Ctrl+Shift+C copy a selection; with none, Ctrl+C is ^C.
  if (key === 'c') return hasSelection ? 'copy' : 'pass';
  if (key === 'v') return 'paste';
  return 'pass';
}

/** Right-click: copy the selection if there is one, otherwise paste (Windows console behaviour). */
export function terminalRightClickAction(hasSelection: boolean): Exclude<TerminalKeyAction, 'pass'> {
  return hasSelection ? 'copy' : 'paste';
}
