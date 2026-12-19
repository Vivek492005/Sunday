/**
 * The PATH Windows would give a program started now: the machine and user
 * values saved in the registry, with %VARIABLES% expanded.
 *
 * Sunday's own environment is fixed when it starts, so a compiler installed
 * while Sunday is open (say with winget) is not on its PATH. Run File reads
 * the saved PATH again, so the new tool is found without restarting Sunday.
 */
import { execFileSync } from 'node:child_process';

const MACHINE_KEY = 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment';
const USER_KEY = 'HKCU\\Environment';

/** The Path value from `reg query <key> /v Path` output, or '' if absent. */
export function parseRegPath(output: string): string {
  for (const line of output.split(/\r?\n/)) {
    const m = line.match(/^\s*Path\s+REG_(?:EXPAND_)?SZ\s+(.*)$/i);
    if (m) return m[1].trim();
  }
  return '';
}

/** Expand %NAME% from env, ignoring case like Windows; unknown names stay. */
export function expandWindowsVars(value: string, env: NodeJS.ProcessEnv): string {
  const lower = new Map(Object.entries(env).map(([k, v]) => [k.toLowerCase(), v]));
  return value.replace(/%([^%]+)%/g, (all, name: string) => lower.get(name.toLowerCase()) ?? all);
}

/**
 * Saved entries first (machine, then user, as Windows orders them), then any
 * entry only the running process has (one Sunday itself added, say), with
 * duplicates dropped ignoring case and a trailing backslash.
 */
export function mergePaths(saved: string[], current: string): string {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const entry of [...saved.flatMap((s) => s.split(';')), ...current.split(';')]) {
    const e = entry.trim();
    if (!e) continue;
    const key = e.toLowerCase().replace(/[\\/]+$/, '');
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(e);
  }
  return out.join(';');
}

export type RegQuery = (key: string) => string;

const defaultQuery: RegQuery = (key) =>
  execFileSync('reg.exe', ['query', key, '/v', 'Path'], { encoding: 'utf8', timeout: 3000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });

/** PATH for running tools now. Falls back to the process's own PATH on any error. */
export function freshWindowsPath(env: NodeJS.ProcessEnv = process.env, query: RegQuery = defaultQuery): string {
  const current = env.PATH ?? env.Path ?? '';
  const saved: string[] = [];
  for (const key of [MACHINE_KEY, USER_KEY]) {
    try {
      const raw = parseRegPath(query(key));
      if (raw) saved.push(expandWindowsVars(raw, env));
    } catch {
      /* key missing or reg unavailable: keep what we have */
    }
  }
  return saved.length ? mergePaths(saved, current) : current;
}
