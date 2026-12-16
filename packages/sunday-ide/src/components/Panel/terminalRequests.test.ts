import { describe, expect, it } from 'vitest';
import { requestTerminal, takeTerminalRequests } from './terminalRequests';

describe('terminal requests', () => {
  it('keeps a request made before the panel is ready, and hands it over in order', () => {
    requestTerminal({ title: 'Run: a.c', command: 'gcc a.c' });
    requestTerminal({ title: 'Run: b.py', command: 'python b.py' });
    const got: string[] = [];
    const stop = takeTerminalRequests((r) => got.push(r.title));
    expect(got).toEqual(['Run: a.c', 'Run: b.py']);
    requestTerminal({ title: 'Install clangd', notice: 'winget install LLVM.LLVM' });
    expect(got).toEqual(['Run: a.c', 'Run: b.py', 'Install clangd']);
    stop();
  });

  it('queues again once the panel has gone (closed)', () => {
    const got: string[] = [];
    takeTerminalRequests((r) => got.push(r.title))();
    requestTerminal({ title: 'later' });
    expect(got).toEqual([]);
    const stop = takeTerminalRequests((r) => got.push(r.title));
    expect(got).toEqual(['later']);
    stop();
  });
});
