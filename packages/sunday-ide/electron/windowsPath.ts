/**
 * The PATH Windows would give a program started now: the machine and user
 * values saved in the registry, with %VARIABLES% expanded.
 *
 * Sunday's own environment is fixed when it starts, so a compiler installed
 * while Sunday is open (say with winget) is not on its PATH. Run File reads
 * the saved PATH again, so the new tool is found without restarting Sunday.
 *
 * Reading it starts reg.exe twice, which can take most of a second each on a
 * machine whose antivirus checks every new process. It runs asynchronously, so
 * the app's main process (every window's IPC) keeps answering meanwhile.
 */
import { execFile } from 'node:child_process';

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

export type RegQuery = (key: string) => Promise<string>;

const defaultQuery: RegQuery = (key) =>
  new Promise((resolve, reject) => {
    execFile('reg.exe', ['query', key, '/v', 'Path'], { encoding: 'utf8', timeout: 3000, windowsHide: true }, (err, stdout) =>
      err ? reject(err) : resolve(stdout),
    );
  });

/**
 * PATH for running tools now. Both keys are read at the same time; a key that
 * cannot be read (missing, or reg.exe unavailable) is skipped, and with
 * neither the process's own PATH is returned.
 */
export async function freshWindowsPath(env: NodeJS.ProcessEnv = process.env, query: RegQuery = defaultQuery): Promise<string> {
  const current = env.PATH ?? env.Path ?? '';
  const read = (key: string): Promise<string> =>
    Promise.resolve()
      .then(() => query(key))
      .then(parseRegPath, () => '');
  const saved = (await Promise.all([MACHINE_KEY, USER_KEY].map(read))).filter(Boolean).map((raw) => expandWindowsVars(raw, env));
  return saved.length ? mergePaths(saved, current) : current;
}
