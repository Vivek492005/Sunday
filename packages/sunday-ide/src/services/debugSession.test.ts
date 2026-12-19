import { describe, expect, it } from 'vitest';
import {
  debugKeyCommand,
  IDLE_DEBUG_STATE,
  pausedLocation,
  reduceDebugState,
  sameDebugPath,
  type DebugSessionState,
} from './debugService';

const frames = [
  { id: 1, name: 'double', path: 'C:\\p\\calc.js', line: 2, column: 3 },
  { id: 2, name: '<anonymous>', path: 'C:\\p\\calc.js', line: 6, column: 11 },
  { id: 3, name: 'internal', path: null, line: 0, column: 0 },
];
const stopped = {
  type: 'stopped' as const,
  reason: 'breakpoint',
  threadId: 0,
  frames,
  scope: 'Local',
  variables: [{ name: 'n', value: '21', variablesReference: 0 }],
};

describe('reduceDebugState', () => {
  it('goes idle → running → paused → running → idle', () => {
    let s: DebugSessionState = IDLE_DEBUG_STATE;
    s = reduceDebugState(s, { type: 'launched' });
    expect(s.status).toBe('running');
    s = reduceDebugState(s, stopped);
    expect(s).toMatchObject({ status: 'paused', reason: 'breakpoint', selectedFrame: 0, scope: 'Local' });
    expect(s.variables[0].value).toBe('21');
    s = reduceDebugState(s, { type: 'continued' });
    expect(s).toMatchObject({ status: 'running', frames: [], variables: [] });
    s = reduceDebugState(s, { type: 'terminated' });
    expect(s).toBe(IDLE_DEBUG_STATE);
  });

  it('counts every stop, even when the debugger reuses the frame id', () => {
    // debugpy keeps the module frame's id across stops; views key their
    // refresh on this counter so watches are read again after each step.
    let s = reduceDebugState(IDLE_DEBUG_STATE, { type: 'launched' });
    s = reduceDebugState(s, stopped);
    expect(s.stops).toBe(1);
    s = reduceDebugState(s, { type: 'continued' });
    expect(s.stops).toBe(1);
    s = reduceDebugState(s, stopped);
    expect(s.stops).toBe(2);
    expect(s.frames[0].id).toBe(stopped.frames[0].id);
    expect(reduceDebugState(s, { type: 'terminated' }).stops).toBe(0);
  });

  it('ignores output, and a late continued after the session ended', () => {
    const paused = reduceDebugState(IDLE_DEBUG_STATE, stopped);
    expect(reduceDebugState(paused, { type: 'output', category: 'stdout', text: 'x' })).toBe(paused);
    expect(reduceDebugState(IDLE_DEBUG_STATE, { type: 'continued' })).toBe(IDLE_DEBUG_STATE);
  });
});

describe('pausedLocation', () => {
  it('is the selected frame while paused, nothing otherwise', () => {
    const paused = reduceDebugState(IDLE_DEBUG_STATE, stopped);
    expect(pausedLocation(paused)).toEqual({ path: 'C:\\p\\calc.js', line: 2 });
    expect(pausedLocation({ ...paused, selectedFrame: 1 })).toEqual({ path: 'C:\\p\\calc.js', line: 6 });
    expect(pausedLocation({ ...paused, selectedFrame: 2 })).toBeNull(); // no source
    expect(pausedLocation(IDLE_DEBUG_STATE)).toBeNull();
  });
});

describe('sameDebugPath', () => {
  it('matches Windows paths regardless of drive case and slashes', () => {
    expect(sameDebugPath('c:\\Proj\\a.js', 'C:/Proj/a.js')).toBe(true);
    expect(sameDebugPath('C:\\proj\\a.js', 'C:\\proj\\b.js')).toBe(false);
  });
  it('keeps POSIX paths case-sensitive and rejects empties', () => {
    expect(sameDebugPath('/home/u/A.js', '/home/u/a.js')).toBe(false);
    expect(sameDebugPath('/home/u/a.js', '/home/u/a.js')).toBe(true);
    expect(sameDebugPath(null, '/a')).toBe(false);
  });
});

describe('debugKeyCommand', () => {
  const k = (key: string, mods: Partial<Record<'shiftKey' | 'ctrlKey' | 'metaKey' | 'altKey', boolean>> = {}) =>
    debugKeyCommand({ key, shiftKey: false, ctrlKey: false, metaKey: false, altKey: false, ...mods });
  it('maps the standard debugger keys', () => {
    expect(k('F5')).toBe('continue');
    expect(k('F5', { shiftKey: true })).toBe('stop');
    expect(k('F10')).toBe('next');
    expect(k('F11')).toBe('stepIn');
    expect(k('F11', { shiftKey: true })).toBe('stepOut');
  });
  it('leaves other keys and modified keys alone', () => {
    expect(k('F12')).toBeNull();
    expect(k('F5', { ctrlKey: true })).toBeNull();
    expect(k('a')).toBeNull();
  });
});
