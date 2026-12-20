/**
 * Debugging C, C++, Rust and Go with the debugger already on the machine, as
 * Run File uses the installed compiler: gdb 14 or newer (`gdb -i dap`),
 * lldb-dap (LLVM, or Xcode on macOS) or Delve (`dlv dap`). Nothing is
 * downloaded; a missing debugger gets an install hint.
 *
 * Behaviour checked on GitHub's machines (gdb 17.1 with gcc/g++ on Windows,
 * Xcode 26 lldb-dap with clang and rustc on macOS):
 *   - gdb sends `initialized` before it answers `initialize`, and answers
 *     `launch` only after configurationDone, so breakpoints and
 *     configurationDone must not wait for that answer: they go once `launch`
 *     has been sent (gdb keeps them pending until the program loads).
 *   - lldb-dap sends `initialized` after launch; configure then.
 *   - breakpoints match the path the compiler was given, so the source is
 *     compiled by its real path (macOS: /var is /private/var), the path
 *     DebugSession sends breakpoints with.
 *   - both forward the program's stdout as `output` events. gdb also prints
 *     its banner and thread notices there unless told not to (-q, -iex).
 *   - scopes: gdb Arguments + Locals + Registers, lldb Locals + Globals +
 *     Registers, none marked expensive; show only locals and arguments.
 * No Electron imports, so it is unit-tested.
 */
import { spawn as nodeSpawn, type ChildProcess } from 'node:child_process';
import path from 'node:path';
import { findOnPath, type PathEnv } from './detectedLanguageServers.js';

export type NativeLanguage = 'c' | 'cpp' | 'rust' | 'go';
export type NativeDebuggerKind = 'gdb' | 'lldb-dap' | 'dlv';

export interface NativeDebugger {
  kind: NativeDebuggerKind;
  /** Full path of the debugger. */
  command: string;
  args: string[];
  /** Delve prints a TCP port and speaks DAP there; gdb and lldb-dap use stdin/stdout. */
  transport: 'stdio' | 'tcp';
}

const LANGUAGE_BY_EXT: Record<string, NativeLanguage> = {
  '.c': 'c',
  '.cc': 'cpp',
  '.cpp': 'cpp',
  '.cxx': 'cpp',
  '.c++': 'cpp',
  '.rs': 'rust',
  '.go': 'go',
};

const LANGUAGE_NAME: Record<NativeLanguage, string> = { c: 'C', cpp: 'C++', rust: 'Rust', go: 'Go' };

/** The language a source file is debugged as, or null for other files. */
export function nativeLanguageOf(file: string): NativeLanguage | null {
  return LANGUAGE_BY_EXT[path.extname(file).toLowerCase()] ?? null;
}

/** gdb's debug adapter mode (`-i dap`) arrived in gdb 14. */
export const MIN_GDB_MAJOR = 14;

/**
 * The major version in `gdb --version`'s first line: "GNU gdb (GDB) 17.1",
 * "GNU gdb (Ubuntu 15.0.50.20240403-0ubuntu1) 15.0.50.20240403-git",
 * "GNU gdb (GDB) Red Hat Enterprise Linux 14.2-1.el9".
 */
export function gdbMajor(versionText: string | null): number | null {
  const first = (versionText ?? '').split(/\r?\n/)[0] ?? '';
  if (!/^GNU gdb\b/.test(first)) return null;
  const m = /(\d+)\.\d+/.exec(first.replace(/\([^)]*\)/g, ' '));
  return m ? Number(m[1]) : null;
}

/** Arguments that start gdb as a quiet debug adapter. */
export const GDB_ARGS = ['-q', '-i', 'dap', '-iex', 'set print thread-events off', '-iex', 'set print inferior-events off'];

export interface DebuggerLookup extends PathEnv {
  /** First line of `<gdb> --version`, or null when it cannot run. */
  gdbVersion: (gdb: string) => Promise<string | null>;
  /** macOS: `xcrun -f lldb-dap` (Xcode keeps lldb-dap off PATH). */
  xcrunFind?: (tool: string) => Promise<string | null>;
  /** Folders Delve is often installed in but that are not on PATH (GOPATH/bin, ~/go/bin). */
  goBinDirs?: string[];
}

export type DebuggerResult = { ok: true; debugger: NativeDebugger } | { ok: false; error: string };

/** Which debuggers to try, best first. */
export function debuggerOrder(language: NativeLanguage, platform: NodeJS.Platform): NativeDebuggerKind[] {
  if (language === 'go') return ['dlv'];
  // Rust on Windows writes PDB debug info (the MSVC toolchain), which gdb cannot read.
  if (platform === 'darwin' || (platform === 'win32' && language === 'rust')) return ['lldb-dap', 'gdb'];
  return ['gdb', 'lldb-dap'];
}

/** What to install, per language and OS. */
export function installHint(language: NativeLanguage, platform: NodeJS.Platform): string {
  if (language === 'go') return 'Install Delve with: go install github.com/go-delve/delve/cmd/dlv@latest';
  if (platform === 'darwin') return 'Install Xcode or its command line tools (xcode-select --install), which include lldb-dap';
  if (platform === 'win32') {
    return language === 'rust'
      ? 'Install LLVM, which includes lldb-dap: winget install LLVM.LLVM'
      : 'Install GCC with gdb: winget install BrechtSanders.WinLibs.POSIX.UCRT';
  }
  return 'Install gdb: sudo apt install gdb (or your distro\'s gdb package, version 14 or newer)';
}

export async function findNativeDebugger(language: NativeLanguage, env: DebuggerLookup): Promise<DebuggerResult> {
  const win = env.platform === 'win32';
  const p = win ? path.win32 : path.posix;
  let oldGdb: number | null = null;
  for (const kind of debuggerOrder(language, env.platform)) {
    if (kind === 'gdb') {
      const gdb = findOnPath('gdb', env);
      if (!gdb) continue;
      const major = gdbMajor(await env.gdbVersion(gdb));
      if (major !== null && major >= MIN_GDB_MAJOR) return { ok: true, debugger: { kind, command: gdb, args: GDB_ARGS, transport: 'stdio' } };
      oldGdb = major ?? 0;
    } else if (kind === 'lldb-dap') {
      const found =
        findOnPath('lldb-dap', env) ??
        findOnPath('lldb-vscode', env) ??
        (env.platform === 'darwin' && env.xcrunFind ? await env.xcrunFind('lldb-dap') : null);
      if (found) return { ok: true, debugger: { kind, command: found, args: [], transport: 'stdio' } };
    } else {
      const exe = win ? 'dlv.exe' : 'dlv';
      const found = findOnPath('dlv', env) ?? (env.goBinDirs ?? []).map((d) => p.join(d, exe)).find((f) => env.isFile(f)) ?? null;
      if (found) return { ok: true, debugger: { kind, command: found, args: ['dap', '--listen=127.0.0.1:0'], transport: 'tcp' } };
    }
  }
  const name = LANGUAGE_NAME[language];
  const hint = installHint(language, env.platform);
  if (language === 'go') return { ok: false, error: `Debugging Go needs Delve (dlv), and it was not found. ${hint}, then debug again.` };
  if (oldGdb !== null) {
    return {
      ok: false,
      error: `Debugging ${name} needs gdb ${MIN_GDB_MAJOR} or newer, or lldb-dap. ${oldGdb ? `gdb ${oldGdb} was found` : 'The gdb found did not report its version'}, and it has no debug adapter mode. ${hint}, then debug again.`,
    };
  }
  return { ok: false, error: `Debugging ${name} needs gdb ${MIN_GDB_MAJOR} or newer, or lldb-dap, and neither was found. ${hint}, then debug again.` };
}

/** A compile step before debugging (Go needs none: Delve builds the program). */
export interface DebugBuildStep {
  command: string;
  args: string[];
  cwd: string;
}

export type DebugBuildPlan =
  | { ok: true; build: DebugBuildStep | null; program: string; cwd: string }
  | { ok: false; error: string };

export interface BuildEnv extends PathEnv {
  /** Folder for the compiled program (a temp folder, so the project stays clean). */
  outDir: string;
  /** File contents, for Cargo.toml; null when missing. */
  readFile: (file: string) => string | null;
  /** The file's real path (symlinks resolved), which the compiler records for breakpoints. */
  realpath?: (file: string) => string;
}

const COMPILERS: Record<'c' | 'cpp', Record<'gdb' | 'lldb-dap', string[]>> = {
  // The compiler that matches the debugger's debug-info format comes first.
  c: { gdb: ['gcc', 'clang', 'cc'], 'lldb-dap': ['clang', 'gcc', 'cc'] },
  cpp: { gdb: ['g++', 'clang++', 'c++'], 'lldb-dap': ['clang++', 'g++', 'c++'] },
};

/** The folder holding `marker` at or above `dir`, or null. */
function findUp(dir: string, marker: string, env: BuildEnv): string | null {
  const p = env.platform === 'win32' ? path.win32 : path.posix;
  let cur = dir;
  for (;;) {
    if (env.isFile(p.join(cur, marker))) return cur;
    const up = p.dirname(cur);
    if (up === cur) return null;
    cur = up;
  }
}

/** The binary name of a Cargo package: [package] name (Cargo keeps dashes in it). */
export function cargoPackageName(toml: string): string | null {
  let inPackage = false;
  for (const raw of toml.split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, '').trim();
    if (/^\[.*\]$/.test(line)) {
      inPackage = line === '[package]';
      continue;
    }
    const m = inPackage ? /^name\s*=\s*"([^"]+)"/.exec(line) : null;
    if (m) return m[1];
  }
  return null;
}

/** How to build `file` with debug info for `debuggerKind`, and the program to debug. */
export function planDebugBuild(file: string, language: NativeLanguage, debuggerKind: NativeDebuggerKind, env: BuildEnv): DebugBuildPlan {
  const win = env.platform === 'win32';
  const p = win ? path.win32 : path.posix;
  const resolved = p.resolve(file);
  let abs = resolved;
  try {
    abs = env.realpath ? env.realpath(resolved) : resolved;
  } catch {
    /* a missing file is reported by the compiler */
  }
  const dir = p.dirname(abs);
  const stem = p.basename(abs, p.extname(abs));
  const exe = win ? '.exe' : '';
  if (language === 'go') {
    // A file in a module builds as its package, so the other files of package main come along.
    const program = findUp(dir, 'go.mod', env) ? dir : abs;
    return { ok: true, build: null, program, cwd: dir };
  }
  if (language === 'rust') {
    const crate = findUp(dir, 'Cargo.toml', env);
    const cargo = crate ? findOnPath('cargo', env) : null;
    if (crate && cargo) {
      const name = cargoPackageName(env.readFile(p.join(crate, 'Cargo.toml')) ?? '');
      if (!name) return { ok: false, error: `Cannot debug: ${p.join(crate, 'Cargo.toml')} has no [package] name.` };
      return { ok: true, build: { command: cargo, args: ['build'], cwd: crate }, program: p.join(crate, 'target', 'debug', name + exe), cwd: crate };
    }
    const rustc = findOnPath('rustc', env);
    if (!rustc) return { ok: false, error: 'Debugging Rust needs rustc, and it was not found. Install Rust from https://rustup.rs, then debug again.' };
    const out = p.join(env.outDir, `${stem}-debug${exe}`);
    return { ok: true, build: { command: rustc, args: ['-g', '-C', 'opt-level=0', abs, '-o', out], cwd: dir }, program: out, cwd: dir };
  }
  const names = COMPILERS[language][debuggerKind === 'dlv' ? 'gdb' : debuggerKind];
  let compiler: string | null = null;
  for (const n of names) {
    compiler = findOnPath(n, env);
    if (compiler) break;
  }
  if (!compiler) {
    return { ok: false, error: `Debugging ${LANGUAGE_NAME[language]} needs a compiler (${names.join(', ')}), and none was found. ${installHint(language, env.platform)}, then debug again.` };
  }
  const out = p.join(env.outDir, `${stem}-debug${exe}`);
  return { ok: true, build: { command: compiler, args: ['-g', '-O0', abs, '-o', out], cwd: dir }, program: out, cwd: dir };
}

/** The `launch` request arguments for each debugger. */
export function nativeLaunchArgs(kind: NativeDebuggerKind, program: string, cwd: string, args: string[]): Record<string, unknown> {
  const base = { name: 'Sunday', request: 'launch', program, cwd, args };
  if (kind === 'gdb') return { ...base, stopAtBeginningOfMainSubprogram: false };
  if (kind === 'lldb-dap') return { ...base, stopOnEntry: false };
  // Delve: outputMode remote sends the program's output over DAP.
  return { ...base, mode: 'debug', stopOnEntry: false, outputMode: 'remote' };
}

/**
 * Environment changes (for DebugSession's runtimeEnv) that give a child `value`
 * as its PATH. Windows names it Path or PATH; every other spelling is removed
 * so the child does not get two.
 */
export function pathOverride(env: NodeJS.ProcessEnv, value: string): Record<string, string | null> {
  const out: Record<string, string | null> = {};
  for (const k of Object.keys(env)) if (k.toUpperCase() === 'PATH' && k !== 'PATH') out[k] = null;
  out.PATH = value;
  return out;
}

/** `env` with `changes` applied (null removes a variable). */
export function withEnv(env: NodeJS.ProcessEnv, changes: Record<string, string | null>): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = { ...env };
  for (const [k, v] of Object.entries(changes)) {
    if (v === null) delete out[k];
    else out[k] = v;
  }
  return out;
}

export type BuildSpawn = (command: string, args: string[], options: { cwd: string; env: NodeJS.ProcessEnv; windowsHide: boolean }) => ChildProcess;

/** The program's file name, for either separator (a Windows path read anywhere). */
function commandName(command: string): string {
  return command.split(/[\\/]/).pop() || command;
}

/** The command line shown before a build, quoting arguments with spaces. */
export function buildCommandLine(step: DebugBuildStep): string {
  return [step.command, ...step.args].map((a) => (/[\s"]/.test(a) ? `"${a.replace(/"/g, '\\"')}"` : a)).join(' ');
}

/**
 * Runs a compile step, sending its output as it comes. Resolves with the exit
 * code (null when it could not start or was stopped) and never rejects.
 */
export function runBuildStep(
  step: DebugBuildStep,
  env: NodeJS.ProcessEnv,
  onOutput: (text: string, stream: 'stdout' | 'stderr' | 'console') => void,
  spawn: BuildSpawn = (c, a, o) => nodeSpawn(c, a, o),
  timeoutMs = 600_000,
): Promise<{ code: number | null; error?: string }> {
  onOutput(`> ${buildCommandLine(step)}\n`, 'console');
  return new Promise((resolve) => {
    let child: ChildProcess;
    try {
      child = spawn(step.command, step.args, { cwd: step.cwd, env, windowsHide: true });
    } catch (err) {
      resolve({ code: null, error: `could not start ${commandName(step.command)}: ${(err as Error)?.message ?? String(err)}` });
      return;
    }
    const timer = setTimeout(() => {
      child.kill();
      finish({ code: null, error: `the build took longer than ${Math.round(timeoutMs / 60_000)} minutes and was stopped` });
    }, timeoutMs);
    let settled = false;
    const finish = (r: { code: number | null; error?: string }): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(r);
    };
    child.stdout?.on('data', (d: Buffer) => onOutput(d.toString('utf8'), 'stdout'));
    child.stderr?.on('data', (d: Buffer) => onOutput(d.toString('utf8'), 'stderr'));
    child.on('error', (err) => finish({ code: null, error: `could not start ${commandName(step.command)}: ${err.message}` }));
    child.on('close', (code) => finish({ code }));
  });
}

/** Windows' "a DLL was not found" exit status (0xC0000135). */
export const STATUS_DLL_NOT_FOUND = 3221225781;

/** A readable reason for a debugger that exited before the session started. */
export function nativeStartFailure(kind: NativeDebuggerKind, exitCode: number | null, stderr: string): string {
  if (exitCode === STATUS_DLL_NOT_FOUND) {
    return kind === 'lldb-dap'
      ? 'lldb-dap could not start: a DLL it needs is missing (LLVM\'s lldb on Windows needs the Python version it was built with on PATH). Install gdb instead: winget install BrechtSanders.WinLibs.POSIX.UCRT'
      : `${kind} could not start: a DLL it needs is missing.`;
  }
  const line = stderr.split(/\r?\n/).map((l) => l.trim()).find(Boolean);
  return `${kind} stopped before debugging started${exitCode === null ? '' : ` (exit code ${exitCode})`}${line ? `: ${line}` : '.'}`;
}
