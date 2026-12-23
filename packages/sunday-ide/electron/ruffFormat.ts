/**
 * Python formatting with Ruff (`ruff format`), behind Format Document and
 * format-on-save for .py files. Pyright, the built-in Python language server,
 * does not format, so Ruff is the only Python formatter and nothing competes.
 *
 * Sunday ships a pinned Ruff in resources/ruff (scripts/fetch-ruff.mjs); when
 * that is missing (a platform with no pinned build), a ruff on PATH is used.
 * The text goes in on stdin; --stdin-filename lets Ruff find the project's
 * pyproject.toml or ruff.toml, so line length, quote style and excludes apply.
 */
import { spawn as nodeSpawn, type ChildProcess } from 'node:child_process';
import path from 'node:path';
import { findOnPath, type PathEnv } from './detectedLanguageServers.js';

export type RuffFormatResult =
  | { ok: true; text: string; via: RuffVia }
  | { ok: false; error: string; missing?: true };

export type RuffVia = 'bundled' | 'path';

export interface RuffLocation {
  command: string;
  via: RuffVia;
}

/** The bundled Ruff when present, else one on PATH, else null. */
export function locateRuff(bundledDir: string | null, env: PathEnv): RuffLocation | null {
  const win = env.platform === 'win32';
  const bin = win ? 'ruff.exe' : 'ruff';
  if (bundledDir) {
    const bundled = (win ? path.win32 : path.posix).join(bundledDir, bin);
    if (env.isFile(bundled)) return { command: bundled, via: 'bundled' };
  }
  const onPath = findOnPath('ruff', env);
  return onPath ? { command: onPath, via: 'path' } : null;
}

/**
 * locateRuff, reading PATH only when no Ruff is bundled: on Windows the saved
 * PATH comes from reg.exe, which can take most of a second per format.
 */
export async function findRuff(
  bundledDir: string | null,
  env: Omit<PathEnv, 'path'>,
  readPath: () => Promise<string>,
): Promise<RuffLocation | null> {
  return locateRuff(bundledDir, { ...env, path: '' }) ?? locateRuff(null, { ...env, path: await readPath() });
}

/** Environment names that look like credentials; a formatter never needs them. */
const SECRET_NAME = /(TOKEN|SECRET|PASSWORD|PASSWD|API_?KEY|ACCESS_KEY|PRIVATE_KEY|CREDENTIALS?)$/i;

/**
 * PATH with its absolute folders only. A relative entry ("." or "bin") and,
 * on Linux and macOS, an empty one are resolved against the working folder
 * of whatever starts a program by bare name, and the programs Sunday starts
 * work in the project folder: Pyright starts `python` and the Bash server
 * `cmd.exe` or `bash` that way, so such an entry would start a program the
 * project contains. On Windows an absolute folder has a drive (C:\) or is a
 * share (\\server\); "\bin" would depend on the current drive.
 */
export function absolutePathValue(value: string, platform: NodeJS.Platform): string {
  const win = platform === 'win32';
  const sep = win ? ';' : ':';
  return value
    .split(sep)
    .filter((entry) => {
      const dir = entry.trim().replace(/^"(.*)"$/, '$1');
      return win ? /^[a-zA-Z]:[\\/]/.test(dir) || /^[\\/]{2}[^\\/]/.test(dir) : dir.startsWith('/');
    })
    .join(sep);
}

/**
 * The parent environment without credential-shaped variables or Sunday's
 * own, and with PATH's absolute folders only (absolutePathValue).
 *
 * On Windows it also sets NoDefaultCurrentDirectoryInExePath: a program
 * that starts another by bare name ("python") looks in its current folder
 * before PATH unless that variable is set, and the servers and formatters
 * run with the project folder as their current folder, so a python.exe the
 * project contains would run in place of the real one. The variable must
 * be in the environment of the program that does the lookup, so it is set
 * here, whatever the machine running Sunday has.
 */
export function formatterEnv(env: NodeJS.ProcessEnv, platform: NodeJS.Platform = process.platform): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined || SECRET_NAME.test(k) || /^SUNDAY_/i.test(k) || k === 'ELECTRON_RUN_AS_NODE') continue;
    if (/^NoDefaultCurrentDirectoryInExePath$/i.test(k)) continue;
    out[k] = /^path$/i.test(k) ? absolutePathValue(v, platform) : v;
  }
  if (platform === 'win32') out.NoDefaultCurrentDirectoryInExePath = '1';
  return out;
}

/** Ruff's first error line, without its "error: " prefix. */
export function ruffErrorMessage(stderr: string, code: number | null): string {
  const line = stderr
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => /^error:/i.test(l));
  if (line) return line.replace(/^error:\s*/i, '');
  const first = stderr.split(/\r?\n/).find((l) => l.trim());
  return first?.trim() || `ruff exited with code ${code ?? 'unknown'}`;
}

export interface RuffRunDeps {
  ruff: RuffLocation | null;
  spawn?: (command: string, args: string[], options: { cwd?: string; env: Record<string, string>; windowsHide: boolean }) => ChildProcess;
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
}

/** How long one format may take before Ruff is stopped. */
export const RUFF_TIMEOUT_MS = 10_000;

export const RUFF_MISSING_MESSAGE = 'Ruff is not available: install it with "pip install ruff" to format Python files.';

/**
 * Formats `text` as the Python file at `filePath`. Always resolves: a missing
 * Ruff, a syntax error (Ruff exits 2) or a timeout come back as { ok: false }.
 */
export function ruffFormat(text: string, filePath: string, deps: RuffRunDeps): Promise<RuffFormatResult> {
  const ruff = deps.ruff;
  if (!ruff) return Promise.resolve({ ok: false, error: RUFF_MISSING_MESSAGE, missing: true });
  const spawn = deps.spawn ?? ((c, a, o) => nodeSpawn(c, a, o));
  const name = filePath || 'untitled.py';
  const args = ['format', '--stdin-filename', name, '-'];
  const cwd = path.isAbsolute(name) ? path.dirname(name) : undefined;
  return new Promise((resolve) => {
    let child: ChildProcess;
    try {
      child = spawn(ruff.command, args, { cwd, env: formatterEnv(deps.env ?? process.env), windowsHide: true });
    } catch (err) {
      resolve({ ok: false, error: `could not start ruff: ${String((err as Error)?.message ?? err)}` });
      return;
    }
    // The timer exists before any handler can finish, so done() can always clear it.
    const timer = setTimeout(() => {
      child.kill();
      done({ ok: false, error: 'ruff took too long to format this file' });
    }, deps.timeoutMs ?? RUFF_TIMEOUT_MS);
    let settled = false;
    const done = (r: RuffFormatResult): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(r);
    };
    const out: Buffer[] = [];
    const errOut: Buffer[] = [];
    child.stdout?.on('data', (d: Buffer) => out.push(d));
    child.stderr?.on('data', (d: Buffer) => errOut.push(d));
    child.on('error', (err) => done({ ok: false, error: `could not start ruff: ${err.message}` }));
    child.on('close', (code) => {
      const stderr = Buffer.concat(errOut).toString('utf8');
      if (code === 0) done({ ok: true, text: Buffer.concat(out).toString('utf8'), via: ruff.via });
      else done({ ok: false, error: ruffErrorMessage(stderr, code) });
    });
    child.stdin?.on('error', () => undefined); // a child that exits early closes stdin; close reports why
    child.stdin?.end(text, 'utf8');
  });
}
