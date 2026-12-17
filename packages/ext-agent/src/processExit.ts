// sunday-agent — knowing when a child process is really gone.
//
// Node sets `exitCode` when a process exits by itself, but `signalCode`
// (and leaves `exitCode` null) when it was killed. Waiting for `exitCode`
// alone after `kill()` therefore always ran into the full timeout, even when
// the process had died at once.

import type { ChildProcess } from 'node:child_process';

/** True once the process has ended, whether it exited or was killed. */
export function hasExited(proc: Pick<ChildProcess, 'exitCode' | 'signalCode'>): boolean {
  return proc.exitCode !== null || proc.signalCode !== null;
}

/** Wait for the process to end, at most `ms`. Resolves true when it has. */
export function waitForExit(proc: ChildProcess, ms: number): Promise<boolean> {
  if (hasExited(proc)) return Promise.resolve(true);
  return new Promise((resolve) => {
    const done = (): void => {
      clearTimeout(timer);
      proc.off('exit', done);
      resolve(hasExited(proc));
    };
    const timer = setTimeout(done, ms);
    proc.once('exit', done);
  });
}
