/**
 * Reads the real saved PATH (Windows only). The point is that reading it
 * never blocks: reg.exe can take most of a second to start where antivirus
 * checks each new process, and a blocking read froze every window's IPC.
 */
import { describe, expect, it } from 'vitest';
import { freshWindowsPath } from './windowsPath.js';

describe.runIf(process.platform === 'win32')('fresh Windows PATH (real registry)', { timeout: 30_000 }, () => {
  it('reads the saved PATH while timers keep running', async () => {
    let ticks = 0;
    const timer = setInterval(() => ticks++, 5);
    const started = Date.now();
    const fresh = await freshWindowsPath();
    const elapsed = Date.now() - started;
    clearInterval(timer);
    // System32 is on every Windows machine's saved PATH.
    expect(fresh.toLowerCase()).toContain('system32');
    // A blocking read would let no timer run until it returned. Only a read
    // slow enough for timers to be due can tell the two apart.
    if (elapsed >= 50) expect(ticks).toBeGreaterThan(0);
  });
});
