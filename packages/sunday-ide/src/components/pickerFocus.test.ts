import { describe, expect, it } from 'vitest';
import { holdFocus, type FocusTimers } from './pickerFocus';

/** A box and a page that knows which element has focus. */
function setup() {
  const page = { active: 'editor' as string };
  const box = {
    focusCalls: 0,
    focus() {
      this.focusCalls++;
      page.active = 'box';
    },
  };
  return { page, box, hasFocus: () => page.active === 'box' };
}

/** Timers the test fires by hand. */
function manualTimers(): FocusTimers & { pending: Map<number, { fn: () => void; ms: number }>; fire(ms: number): void } {
  let next = 1;
  const pending = new Map<number, { fn: () => void; ms: number }>();
  return {
    pending,
    set(fn, ms) {
      const id = next++;
      pending.set(id, { fn, ms });
      return id;
    },
    clear(id) {
      pending.delete(id as number);
    },
    fire(ms) {
      for (const [id, t] of [...pending]) {
        if (t.ms === ms) {
          pending.delete(id);
          t.fn();
        }
      }
    },
  };
}

describe('holdFocus', () => {
  it('moves focus into the box at once, before any timer runs', () => {
    const { page, box, hasFocus } = setup();
    const timers = manualTimers();
    holdFocus(() => box, hasFocus, [50, 150], timers);
    expect(page.active).toBe('box');
    expect(box.focusCalls).toBe(1);
  });

  it('takes focus back a moment later if something handed it elsewhere', () => {
    const { page, box, hasFocus } = setup();
    const timers = manualTimers();
    holdFocus(() => box, hasFocus, [50, 150], timers);
    page.active = 'editor'; // the editor that had focus takes it back
    timers.fire(50);
    expect(page.active).toBe('box');
    expect(box.focusCalls).toBe(2);
  });

  it('does not focus again while the box already has focus', () => {
    const { box, hasFocus } = setup();
    const timers = manualTimers();
    holdFocus(() => box, hasFocus, [50, 150], timers);
    timers.fire(50);
    timers.fire(150);
    expect(box.focusCalls).toBe(1);
  });

  it('cancels the later tries when the picker closes', () => {
    const { page, box, hasFocus } = setup();
    const timers = manualTimers();
    const cleanup = holdFocus(() => box, hasFocus, [50, 150], timers);
    cleanup();
    expect(timers.pending.size).toBe(0);
    page.active = 'editor';
    timers.fire(50);
    expect(page.active).toBe('editor');
  });

  it('waits for a box that is not there yet', () => {
    const { page, box, hasFocus } = setup();
    const timers = manualTimers();
    let mounted: typeof box | null = null;
    holdFocus(() => mounted, hasFocus, [50, 150], timers);
    expect(page.active).toBe('editor');
    mounted = box;
    timers.fire(50);
    expect(page.active).toBe('box');
  });
});
