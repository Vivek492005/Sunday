import { describe, expect, it, vi } from 'vitest';
import { loadIntoEditor, type FocusCarry, type ModelHolder } from './firstOpen';

/** A fake editor that holds whatever model it was given. */
function fakeEditor(initial: unknown): ModelHolder & { model: unknown } {
  const e = {
    model: initial,
    getModel: () => e.model,
    setModel: (m: null) => {
      e.model = m;
    },
  };
  return e;
}

/** A read the test finishes by hand. */
function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const settle = () => new Promise((r) => setTimeout(r, 0));

describe('loadIntoEditor', () => {
  it('takes the previous tab\'s file out of the editor while the new one loads', () => {
    const editor = fakeEditor('previous file');
    const read = deferred<string>();
    loadIntoEditor(editor, () => read.promise, vi.fn(), vi.fn());
    expect(editor.getModel()).toBeNull();
  });

  it('shows the file once it is read', async () => {
    const editor = fakeEditor('previous file');
    const read = deferred<string>();
    const show = vi.fn();
    loadIntoEditor(editor, () => read.promise, show, vi.fn());
    expect(show).not.toHaveBeenCalled();
    read.resolve('new file text');
    await settle();
    expect(show).toHaveBeenCalledWith('new file text');
  });

  it('drops a read that finishes after another tab was picked', async () => {
    const editor = fakeEditor('previous file');
    const read = deferred<string>();
    const show = vi.fn();
    const cancel = loadIntoEditor(editor, () => read.promise, show, vi.fn());
    cancel();
    read.resolve('late file text');
    await settle();
    expect(show).not.toHaveBeenCalled();
  });

  it('reports a failed read, unless it was cancelled first', async () => {
    const editor = fakeEditor(null);
    const first = deferred<string>();
    const onError = vi.fn();
    loadIntoEditor(editor, () => first.promise, vi.fn(), onError);
    first.reject(new Error('gone'));
    await settle();
    expect(onError).toHaveBeenCalledTimes(1);

    const second = deferred<string>();
    const onError2 = vi.fn();
    const cancel = loadIntoEditor(editor, () => second.promise, vi.fn(), onError2);
    cancel();
    second.reject(new Error('gone'));
    await settle();
    expect(onError2).not.toHaveBeenCalled();
  });

  it('reports an error thrown while showing the file instead of leaving it unhandled', async () => {
    const editor = fakeEditor(null);
    const read = deferred<string>();
    const onError = vi.fn();
    loadIntoEditor(editor, () => read.promise, () => {
      throw new Error('cannot make the model');
    }, onError);
    read.resolve('text');
    await settle();
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ message: 'cannot make the model' }));
  });

  it('leaves an empty editor alone', () => {
    const editor = fakeEditor(null);
    const setModel = vi.spyOn(editor, 'setModel');
    loadIntoEditor(editor, () => deferred<string>().promise, vi.fn(), vi.fn());
    expect(setModel).not.toHaveBeenCalled();
  });
});

describe('loadIntoEditor gives the keyboard back to the editor', () => {
  /** A carry whose answers the test sets, counting focus() calls. */
  function carryWith(over: Partial<Omit<FocusCarry, 'area'>> = {}) {
    const area = new EventTarget();
    const c = { hadFocus: false, idle: false, typingElsewhere: () => false, focused: 0, focus: () => void c.focused++, ...over, area };
    return c;
  }
  const open = async (c: FocusCarry & { focused: number }, during?: () => void) => {
    const read = deferred<string>();
    loadIntoEditor(fakeEditor('previous file'), () => read.promise, vi.fn(), vi.fn(), c);
    during?.();
    read.resolve('text');
    await settle();
    return c.focused;
  };

  it('when the editor had it as the load began (Ctrl+Tab, F12)', async () => {
    expect(await open(carryWith({ hadFocus: true }))).toBe(1);
  });

  it('when the editor area was clicked while it showed no file', async () => {
    const c = carryWith();
    expect(await open(c, () => c.area.dispatchEvent(new Event('mousedown')))).toBe(1);
  });

  it("when nothing had the keyboard (Ctrl+P's picker just closed)", async () => {
    expect(await open(carryWith({ idle: true }))).toBe(1);
  });

  it('not when the file was opened from somewhere that keeps the keyboard (the Explorer)', async () => {
    expect(await open(carryWith())).toBe(0);
  });

  it('not when the keyboard is now in a box elsewhere, such as the terminal', async () => {
    const c = carryWith({ hadFocus: true, typingElsewhere: () => true });
    expect(await open(c, () => c.area.dispatchEvent(new Event('mousedown')))).toBe(0);
  });

  it('not for a read that was dropped, and stops listening once the load ends', async () => {
    /** An area that counts its listeners. */
    class CountingArea extends EventTarget {
      listeners = 0;
      override addEventListener(...a: Parameters<EventTarget['addEventListener']>) {
        this.listeners++;
        super.addEventListener(...a);
      }
      override removeEventListener(...a: Parameters<EventTarget['removeEventListener']>) {
        this.listeners--;
        super.removeEventListener(...a);
      }
    }
    const dropped = { ...carryWith(), area: new CountingArea() };
    const read = deferred<string>();
    const cancel = loadIntoEditor(fakeEditor('previous file'), () => read.promise, vi.fn(), vi.fn(), dropped);
    expect(dropped.area.listeners).toBe(1);
    cancel();
    expect(dropped.area.listeners).toBe(0);
    dropped.area.dispatchEvent(new Event('mousedown'));
    read.resolve('late');
    await settle();
    expect(dropped.focused).toBe(0);

    for (const finish of ['shown', 'failed'] as const) {
      const done = { ...carryWith(), area: new CountingArea() };
      const r = deferred<string>();
      loadIntoEditor(fakeEditor('previous file'), () => r.promise, vi.fn(), vi.fn(), done);
      if (finish === 'shown') r.resolve('text');
      else r.reject(new Error('gone'));
      await settle();
      expect(done.area.listeners).toBe(0);
    }
  });
});
