/**
 * Lets the JavaScript debugger use Sunday's own runtime as Node.js when no
 * Node.js is installed.
 *
 * Sunday's executable runs as plain Node.js when ELECTRON_RUN_AS_NODE=1 is
 * set, but js-debug removes that variable from the program it starts (VS
 * Code needs that), so it cannot start Sunday's executable as Node directly.
 * A two-line wrapper sets the variable again and starts the executable.
 * js-debug runs a `.cmd` wrapper through the shell on Windows and a script
 * wrapper directly elsewhere.
 */
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export function shimFileName(platform: NodeJS.Platform = process.platform): string {
  return platform === 'win32' ? 'sunday-node.cmd' : 'sunday-node';
}

/** The wrapper's text: set ELECTRON_RUN_AS_NODE, then start `execPath` with every argument. */
export function shimContent(execPath: string, platform: NodeJS.Platform = process.platform): string {
  if (/[\r\n]/.test(execPath)) throw new Error('The runtime path has a line break');
  if (platform === 'win32') {
    if (execPath.includes('"')) throw new Error('The runtime path has a quote');
    // In a batch file `%%` is a literal `%`.
    return `@echo off\r\nset ELECTRON_RUN_AS_NODE=1\r\n"${execPath.replace(/%/g, '%%')}" %*\r\n`;
  }
  return `#!/bin/sh\nELECTRON_RUN_AS_NODE=1 exec '${execPath.replace(/'/g, `'\\''`)}' "$@"\n`;
}

/**
 * On Windows js-debug passes the program and its arguments to cmd.exe,
 * quoting only those with a space. Returns the first one cmd.exe would
 * change (expand `%NAME%`, split at `&`, drop an empty one), or null when
 * all of them arrive as written.
 */
export function cmdUnsafeArg(argv: readonly string[]): string | null {
  for (const a of argv) {
    if (a === '' || /["%\r\n]/.test(a)) return a;
    if (!a.includes(' ') && /[&|<>^]/.test(a)) return a;
  }
  return null;
}

/** Writes the wrapper into `dir` when it is missing or out of date; returns its path. */
export function ensureNodeShim(
  dir: string,
  execPath: string = process.execPath,
  platform: NodeJS.Platform = process.platform,
): string {
  const file = path.join(dir, shimFileName(platform));
  const want = shimContent(execPath, platform);
  let have = '';
  try {
    have = readFileSync(file, 'utf8');
  } catch {
    // Not written yet.
  }
  if (have !== want) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(file, want);
  }
  if (platform !== 'win32') chmodSync(file, 0o755);
  return file;
}
