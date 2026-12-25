import { describe, expect, it, vi } from 'vitest';
import { loadIntoEditor, type ModelHolder } from './firstOpen';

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
