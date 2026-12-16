import { describe, expect, it } from 'vitest';
import { KEYBINDINGS, keysFor, matchKeybinding, parseKeybinding, type KeyLike } from './keybindings';

const ev = (key: string, mods: Partial<KeyLike> = {}): KeyLike => ({
  key,
  ctrlKey: false,
  metaKey: false,
  shiftKey: false,
  altKey: false,
  ...mods,
});

describe('parseKeybinding', () => {
  it('parses modifiers and the key', () => {
    expect(parseKeybinding('Ctrl+Shift+P')).toEqual({ ctrl: true, shift: true, alt: false, key: 'p' });
    expect(parseKeybinding('Ctrl+-')).toEqual({ ctrl: true, shift: false, alt: false, key: '-' });
    expect(parseKeybinding('F5')).toEqual({ ctrl: false, shift: false, alt: false, key: 'f5' });
    expect(parseKeybinding('Ctrl+K Ctrl+T')).toBeNull();
  });
});

describe('matchKeybinding', () => {
  it('matches the exact modifier set only', () => {
    expect(matchKeybinding(ev('p', { ctrlKey: true }))?.action).toBe('go.file');
    expect(matchKeybinding(ev('P', { ctrlKey: true, shiftKey: true }))?.action).toBe('view.palette');
    expect(matchKeybinding(ev('p'))).toBeNull();
    expect(matchKeybinding(ev('p', { ctrlKey: true, altKey: true }))).toBeNull();
  });

  it('treats Cmd like Ctrl (macOS)', () => {
    expect(matchKeybinding(ev('n', { metaKey: true }))?.action).toBe('file.newFile');
  });

  it('maps shifted symbols back: Ctrl+Shift+` is a new terminal, Ctrl+` toggles', () => {
    expect(matchKeybinding(ev('~', { ctrlKey: true, shiftKey: true }))?.action).toBe('terminal.new');
    expect(matchKeybinding(ev('`', { ctrlKey: true }))?.action).toBe('view.terminal');
    expect(matchKeybinding(ev('=', { ctrlKey: true }))?.action).toBe('view.zoomIn');
  });

  it('never intercepts keys the editor owns', () => {
    expect(matchKeybinding(ev('/', { ctrlKey: true }))).toBeNull();
    expect(matchKeybinding(ev('z', { ctrlKey: true }))).toBeNull();
    expect(matchKeybinding(ev('F12'))).toBeNull();
  });

  it('F5 starts debugging and Ctrl+F5 runs without it', () => {
    expect(matchKeybinding(ev('F5'))?.action).toBe('run.debug');
    expect(matchKeybinding(ev('F5', { ctrlKey: true }))?.action).toBe('run.noDebug');
  });
});

describe('the table', () => {
  it('has no duplicate key combinations among global bindings', () => {
    const seen = new Map<string, string>();
    for (const kb of KEYBINDINGS) {
      if (kb.editorOwned) continue;
      const k = kb.keys.toLowerCase();
      expect(seen.get(k), `${kb.keys} used by ${seen.get(k)} and ${kb.action}`).toBeUndefined();
      seen.set(k, kb.action);
    }
  });

  it('every global binding parses', () => {
    for (const kb of KEYBINDINGS.filter((k) => !k.editorOwned)) expect(parseKeybinding(kb.keys), kb.keys).not.toBeNull();
  });

  it('keysFor finds the display keys', () => {
    expect(keysFor('file.save')).toBe('Ctrl+S');
    expect(keysFor('nope')).toBeUndefined();
  });
});
