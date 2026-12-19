import { describe, expect, it } from 'vitest';
import { toggleTerminal } from './panelToggle';

describe('toggleTerminal (Ctrl+`)', () => {
  it('opens a closed panel on the terminal, whatever tab it was left on', () => {
    expect(toggleTerminal({ open: false, view: 'terminal' })).toEqual({ open: true, view: 'terminal' });
    expect(toggleTerminal({ open: false, view: 'tasks' })).toEqual({ open: true, view: 'terminal' });
  });
  it('switches an open panel from Problems or Tasks to the terminal instead of hiding it', () => {
    expect(toggleTerminal({ open: true, view: 'problems' })).toEqual({ open: true, view: 'terminal' });
    expect(toggleTerminal({ open: true, view: 'tasks' })).toEqual({ open: true, view: 'terminal' });
  });
  it('hides the panel when the terminal is showing', () => {
    expect(toggleTerminal({ open: true, view: 'terminal' })).toEqual({ open: false, view: 'terminal' });
  });
});
