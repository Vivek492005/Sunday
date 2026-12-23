/**
 * Test cleanup for temporary folders a debuggee or a language server ran in.
 *
 * On Windows a folder cannot be deleted while any process still has it as its
 * working directory or holds a file in it open. A debug session reports
 * "terminated" before the operating system has finished tearing the debuggee
 * and the adapter down, and on a busy machine that can take several seconds.
 * So: keep trying for a while, and if the folder is still held, leave it in
 * the temp directory (the system clears it) rather than fail a test whose
 * checks all passed.
 */
import { rmSync } from 'node:fs';

/** Errors that mean "something still holds the folder", not a real problem. */
const HELD = new Set(['EPERM', 'EBUSY', 'ENOTEMPTY', 'EACCES']);

export interface RemoveOptions {
  /** How long to keep trying, in milliseconds. */
  timeoutMs?: number;
  /** Pause between tries. */
  intervalMs?: number;
  /** Injectable for tests. */
  rm?: (dir: string) => void;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  warn?: (message: string) => void;
}

/** True when the folder is gone; false when it was still held at the deadline. */
export async function removeTempDir(dir: string, opts: RemoveOptions = {}): Promise<boolean> {
  const timeoutMs = opts.timeoutMs ?? 20_000;
  const intervalMs = opts.intervalMs ?? 250;
  const rm = opts.rm ?? ((d: string) => rmSync(d, { recursive: true, force: true }));
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = opts.now ?? Date.now;
  const warn = opts.warn ?? ((m: string) => console.warn(m));
  const deadline = now() + timeoutMs;
  for (;;) {
    try {
      rm(dir);
      return true;
    } catch (e) {
      const code = (e as NodeJS.ErrnoException)?.code ?? '';
      if (!HELD.has(code)) throw e;
      if (now() >= deadline) {
        warn(`Left ${dir} in the temp folder: still in use after ${timeoutMs} ms (${code}).`);
        return false;
      }
      await sleep(intervalMs);
    }
  }
}
