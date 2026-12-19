import { afterEach, describe, expect, it, vi } from 'vitest';
import { binName, confirmAction } from './confirmDialog';

afterEach(() => vi.unstubAllGlobals());

function withAsk(ask: (o: { buttons: string[]; cancelId?: number }) => Promise<number>) {
  const calls: Array<{ message: string; detail?: string; buttons: string[]; cancelId?: number }> = [];
  vi.stubGlobal('window', {
    sunday: { dialog: { ask: (o: { message: string; detail?: string; buttons: string[]; cancelId?: number }) => { calls.push(o); return ask(o); } } },
    confirm: () => { throw new Error('window.confirm must not be used when the bridge exists'); },
  });
  return calls;
}

describe('confirmAction', () => {
  it('asks with the named buttons and goes ahead only on the first one', async () => {
    const calls = withAsk(async () => 0);
    await expect(confirmAction({ message: 'Delete x?', detail: 'You can restore it.', confirm: 'Move to Recycle Bin' })).resolves.toBe(true);
    expect(calls[0]).toMatchObject({ message: 'Delete x?', detail: 'You can restore it.', buttons: ['Move to Recycle Bin', 'Cancel'], cancelId: 1 });
  });
  it('Cancel, closing the dialog or a failed bridge all mean no', async () => {
    withAsk(async () => 1);
    await expect(confirmAction({ message: 'm', confirm: 'Go' })).resolves.toBe(false);
    withAsk(async () => { throw new Error('gone'); });
    await expect(confirmAction({ message: 'm', confirm: 'Go' })).resolves.toBe(false);
  });
  it('without the desktop bridge it falls back to window.confirm', async () => {
    const seen: string[] = [];
    vi.stubGlobal('window', { confirm: (m: string) => { seen.push(m); return true; } });
    await expect(confirmAction({ message: 'Uninstall "X"?', detail: 'It stops running.', confirm: 'Uninstall' })).resolves.toBe(true);
    expect(seen).toEqual(['Uninstall "X"?\n\nIt stops running.']);
  });
});

describe('binName', () => {
  it('uses the name each system uses', () => {
    expect(binName('Win32')).toBe('Recycle Bin');
    expect(binName('MacIntel')).toBe('Trash');
    expect(binName('Linux x86_64')).toBe('Trash');
  });
});
