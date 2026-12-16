/**
 * Text search through ripgrep, the engine VS Code uses.
 *
 * Sunday ships ripgrep (@vscode/ripgrep, one platform package per OS), so
 * search no longer depends on `rg` being installed. Order: the bundled
 * binary, then `rg` on PATH, then the caller's pure-Node fallback.
 *
 * Queries are literal and case-insensitive, matching the Node fallback, and
 * always passed after `-e`, so a query that starts with "-" (for example
 * "--pre=cmd") is searched for, never read as a flag.
 */
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

export interface SearchResult {
  path: string;
  line: number;
  column: number;
  text: string;
}

export interface SearchEngine {
  kind: 'bundled' | 'path' | 'node';
  /** Binary to run; empty for the Node fallback. */
  command: string;
}

/** Folders never searched, whatever .gitignore says. */
export const SEARCH_EXCLUDES = ['node_modules', '.git', 'dist', 'dist-electron'];

/**
 * A path inside app.asar cannot be executed; electron-builder unpacks the
 * binary to app.asar.unpacked (see asarUnpack in electron-builder.yml).
 */
export function unpackedPath(p: string): string {
  return p.replace(/([\\/])app\.asar([\\/])/, '$1app.asar.unpacked$2');
}

/** Where the platform package keeps rg, as @vscode/ripgrep itself resolves it. */
export function ripgrepBinarySpec(platform: string = process.platform, arch: string = process.arch): string {
  return `@vscode/ripgrep-${platform}-${arch}/bin/${platform === 'win32' ? 'rg.exe' : 'rg'}`;
}

/**
 * The bundled rg binary, resolved from the app's package.json (the platform
 * package is a dependency of @vscode/ripgrep), or null when it is missing.
 */
export function bundledRipgrep(appPackageJson: string): string | null {
  try {
    const fromApp = createRequire(appPackageJson);
    const fromRipgrep = createRequire(fromApp.resolve('@vscode/ripgrep'));
    const p = unpackedPath(fromRipgrep.resolve(ripgrepBinarySpec()));
    return existsSync(p) ? p : null;
  } catch {
    return null;
  }
}

export function ripgrepArgs(query: string, dirPath: string, maxPerFile = 20): string[] {
  const args = ['--json', '--fixed-strings', '--ignore-case', '--max-count', String(maxPerFile), '--max-filesize', '1M'];
  for (const d of SEARCH_EXCLUDES) args.push('-g', `!${d}`);
  args.push('-e', query, '--', dirPath);
  return args;
}

interface RgMessage {
  type: string;
  data?: {
    path?: { text?: string };
    line_number?: number;
    lines?: { text?: string };
    submatches?: { start: number }[];
  };
}

/** ripgrep --json output to results; columns are 1-based characters, not bytes. */
export function parseRipgrepJson(stdout: string, max: number): SearchResult[] {
  const results: SearchResult[] = [];
  for (const line of stdout.split('\n')) {
    if (results.length >= max) break;
    if (!line.trim()) continue;
    let msg: RgMessage;
    try {
      msg = JSON.parse(line) as RgMessage;
    } catch {
      continue;
    }
    if (msg.type !== 'match' || !msg.data?.path?.text) continue;
    const full = msg.data.lines?.text ?? '';
    const byteStart = msg.data.submatches?.[0]?.start ?? 0;
    // rg reports byte offsets; convert to a character column.
    const column = Buffer.from(full, 'utf8').subarray(0, byteStart).toString('utf8').length + 1;
    results.push({
      path: path.normalize(msg.data.path.text),
      line: msg.data.line_number ?? 1,
      column,
      text: full.replace(/\r?\n$/, '').trim().slice(0, 200),
    });
  }
  return results;
}

/**
 * Runs ripgrep. Resolves null when the binary cannot run (so the caller can
 * fall back); "no matches" (exit 1) resolves [].
 */
export function runRipgrep(command: string, query: string, dirPath: string, max: number): Promise<SearchResult[] | null> {
  return new Promise((resolve) => {
    execFile(
      command,
      ripgrepArgs(query, dirPath),
      { timeout: 15000, maxBuffer: 16 * 1024 * 1024, windowsHide: true },
      (err, stdout) => {
        const code = (err as { code?: unknown } | null)?.code;
        if (err && code !== 1) {
          // ENOENT / EACCES: no usable binary. Exit 2 with output means some
          // files were unreadable but matches were still found.
          if (typeof code === 'number' && code === 2 && stdout) return resolve(parseRipgrepJson(stdout, max));
          return resolve(null);
        }
        resolve(parseRipgrepJson(stdout ?? '', max));
      },
    );
  });
}

/** Search with the bundled rg, then rg on PATH; null means use the Node fallback. */
export async function searchText(
  query: string,
  dirPath: string,
  max: number,
  bundled: string | null,
): Promise<{ results: SearchResult[]; engine: SearchEngine } | null> {
  const candidates: SearchEngine[] = [];
  if (bundled) candidates.push({ kind: 'bundled', command: bundled });
  candidates.push({ kind: 'path', command: 'rg' });
  for (const engine of candidates) {
    const results = await runRipgrep(engine.command, query, dirPath, max);
    if (results) return { results, engine };
  }
  return null;
}

// ---------------------------------------------------------------- file list

/** `rg --files` arguments: every searchable file, .gitignore respected. */
export function ripgrepFilesArgs(dirPath: string): string[] {
  const args = ['--files', '--hidden', '-g', '!.git'];
  for (const d of SEARCH_EXCLUDES) args.push('-g', `!${d}`);
  args.push('--', dirPath);
  return args;
}

/** One `rg --files` run; null when the binary cannot run. Paths are absolute. */
export function runRipgrepFiles(command: string, dirPath: string, max: number): Promise<string[] | null> {
  return new Promise((resolve) => {
    execFile(
      command,
      ripgrepFilesArgs(dirPath),
      { timeout: 15000, maxBuffer: 32 * 1024 * 1024, windowsHide: true },
      (err, stdout) => {
        const code = (err as { code?: unknown } | null)?.code;
        if (err && code !== 1 && !(code === 2 && stdout)) return resolve(null);
        const files = (stdout ?? '')
          .split(/\r?\n/)
          .filter(Boolean)
          .slice(0, max)
          .map((f) => (path.isAbsolute(f) ? f : path.join(dirPath, f)));
        resolve(files);
      },
    );
  });
}

/** Files for Go to File: bundled rg, then rg on PATH; null means use a Node walk. */
export async function listFiles(dirPath: string, max: number, bundled: string | null): Promise<string[] | null> {
  const commands = bundled ? [bundled, 'rg'] : ['rg'];
  for (const command of commands) {
    const files = await runRipgrepFiles(command, dirPath, max);
    if (files) return files;
  }
  return null;
}
