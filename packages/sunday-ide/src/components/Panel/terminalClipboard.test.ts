import { describe, expect, it } from 'vitest';
import { terminalKeyAction, terminalRightClickAction, type KeyLike } from './terminalClipboard';

const k = (key: string, mods: Partial<KeyLike> = {}): KeyLike => ({
  type: 'keydown', key, ctrlKey: false, shiftKey: false, altKey: false, metaKey: false, ...mods,
});

describe('terminalKeyAction (Windows/Linux)', () => {
  it('Ctrl+C copies only when text is selected, otherwise stays ^C', () => {
    expect(terminalKeyAction(k('c', { ctrlKey: true }), true, false)).toBe('copy');
    expect(terminalKeyAction(k('c', { ctrlKey: true }), false, false)).toBe('pass');
  });
  it('Ctrl+V and Ctrl+Shift+V paste; Ctrl+Shift+C copies a selection', () => {
    expect(terminalKeyAction(k('v', { ctrlKey: true }), false, false)).toBe('paste');
    expect(terminalKeyAction(k('V', { ctrlKey: true, shiftKey: true }), false, false)).toBe('paste');
    expect(terminalKeyAction(k('C', { ctrlKey: true, shiftKey: true }), true, false)).toBe('copy');
    expect(terminalKeyAction(k('C', { ctrlKey: true, shiftKey: true }), false, false)).toBe('pass');
  });
  it('Ctrl+Insert copies, Shift+Insert pastes, other keys and keyup pass', () => {
    expect(terminalKeyAction(k('Insert', { ctrlKey: true }), true, false)).toBe('copy');
    expect(terminalKeyAction(k('Insert', { shiftKey: true }), false, false)).toBe('paste');
    expect(terminalKeyAction(k('a', { ctrlKey: true }), true, false)).toBe('pass');
    expect(terminalKeyAction({ ...k('v', { ctrlKey: true }), type: 'keyup' }, false, false)).toBe('pass');
    expect(terminalKeyAction(k('v', { ctrlKey: true, altKey: true }), false, false)).toBe('pass');
  });
});

describe('terminalKeyAction (macOS)', () => {
  it('Cmd+C copies a selection, Cmd+V pastes, Ctrl+C stays ^C', () => {
    expect(terminalKeyAction(k('c', { metaKey: true }), true, true)).toBe('copy');
    expect(terminalKeyAction(k('v', { metaKey: true }), false, true)).toBe('paste');
    expect(terminalKeyAction(k('c', { ctrlKey: true }), true, true)).toBe('pass');
  });
});

describe('terminalRightClickAction', () => {
  it('copies a selection, otherwise pastes', () => {
    expect(terminalRightClickAction(true)).toBe('copy');
    expect(terminalRightClickAction(false)).toBe('paste');
  });
});
