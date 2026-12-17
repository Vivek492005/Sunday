/**
 * Finds a Python that can run debugpy's adapter. Sunday does not ship
 * debugpy: it uses the one installed in the user's Python, as VS Code's
 * Python extension can. No Electron imports, so it is unit-tested.
 */
import { execFile } from 'node:child_process';
import { findOnPath } from './debugManager.js';

export type PythonForDebug = { ok: true; python: string } | { ok: false; error: string };

export const NEEDS_PYTHON_MESSAGE =
  'Debugging Python needs Python, and none was found on PATH. Install it from https://www.python.org and restart Sunday.';

export function needsDebugpyMessage(python: string): string {
  return `Debugging Python needs debugpy. Install it with: "${python}" -m pip install debugpy`;
}

/** True when `python -c "import debugpy"` succeeds (15 s limit). */
export function canImportDebugpy(python: string): Promise<boolean> {
  return new Promise((resolve) => {
    execFile(python, ['-c', 'import debugpy'], { windowsHide: true, timeout: 15_000 }, (err) => resolve(!err));
  });
}

/**
 * The first Python on PATH that can import debugpy: on Windows `python`, then
 * the `py` launcher; elsewhere `python3`, then `python`. When Python is found
 * but none has debugpy, the error names the first one found, so the install
 * command it shows goes into that Python.
 */
export async function findPythonForDebug(
  deps: {
    platform?: NodeJS.Platform;
    find?: (name: string) => string | null;
    check?: (python: string) => Promise<boolean>;
  } = {},
): Promise<PythonForDebug> {
  const platform = deps.platform ?? process.platform;
  const find = deps.find ?? ((name: string) => findOnPath(name));
  const check = deps.check ?? canImportDebugpy;
  const names = platform === 'win32' ? ['python', 'py'] : ['python3', 'python'];
  let first: string | null = null;
  for (const name of names) {
    const exe = find(name);
    if (!exe) continue;
    first ??= exe;
    if (await check(exe)) return { ok: true, python: exe };
  }
  return { ok: false, error: first ? needsDebugpyMessage(first) : NEEDS_PYTHON_MESSAGE };
}
