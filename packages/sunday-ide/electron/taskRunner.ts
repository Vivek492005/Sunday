/**
 * Tasks: what to run (from .vscode/tasks.json and package.json scripts) and
 * running it, with problem matchers turning the output into problems.
 *
 * Only the user starts a task (Run Task / Run Build Task); nothing here runs
 * on its own when a folder opens. No Electron imports, so it is tested with
 * real processes and no app.
 */
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import {
  DEFAULT_SCRIPT_MATCHERS,
  ProblemCollector,
  resolveMatchers,
  type Problem,
} from '../src/services/problemMatchers.js';

export interface TaskDefinition {
  /** Stable within one folder: "tasks.json:<label>" or "npm:<script>". */
  id: string;
  label: string;
  source: 'tasks.json' | 'package.json';
  /** One shell command line. */
  command: string;
  cwd: string;
  env?: Record<string, string>;
  /** problemMatcher as written (names and/or objects). */
  problemMatcher: unknown;
  isDefaultBuild: boolean;
  group?: string;
  detail?: string;
}

/** JSON with comments and trailing commas, as VS Code writes tasks.json. */
export function parseJsonc(text: string): unknown {
  let out = '';
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const next = text[i + 1];
    if (inString) {
      out += ch;
      if (ch === '\\') {
        out += next ?? '';
        i++;
      } else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
    } else if (ch === '/' && next === '/') {
      while (i < text.length && text[i] !== '\n') i++;
      out += '\n';
    } else if (ch === '/' && next === '*') {
      i += 2;
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i++;
      i++;
    } else out += ch;
  }
  // Second pass: drop commas that are followed only by spaces and } or ].
  let clean = '';
  inString = false;
  for (let i = 0; i < out.length; i++) {
    const ch = out[i];
    if (inString) {
      clean += ch;
      if (ch === '\\') {
        clean += out[i + 1] ?? '';
        i++;
      } else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    if (ch === ',' && /^\s*[}\]]/.test(out.slice(i + 1))) continue;
    clean += ch;
  }
  return JSON.parse(clean);
}

/** pnpm, yarn or npm, from the lockfile in the folder. */
export function detectPackageManager(root: string, exists: (p: string) => boolean = existsSync): 'pnpm' | 'yarn' | 'npm' {
  if (exists(path.join(root, 'pnpm-lock.yaml'))) return 'pnpm';
  if (exists(path.join(root, 'yarn.lock'))) return 'yarn';
  return 'npm';
}

function platformKey(platform: NodeJS.Platform): 'windows' | 'osx' | 'linux' {
  return platform === 'win32' ? 'windows' : platform === 'darwin' ? 'osx' : 'linux';
}

function quoteArg(a: string, platform: NodeJS.Platform): string {
  // Backslashes are path separators for cmd, not escapes.
  if ((platform === 'win32' ? /^[\w./:@=+\\-]+$/ : /^[\w./:@=+-]+$/).test(a)) return a;
  return platform === 'win32' ? `"${a.replace(/"/g, '\\"')}"` : `'${a.replace(/'/g, `'\\''`)}'`;
}

/** ${workspaceFolder} and friends; other variables are left as written. */
export function substituteVariables(s: string, root: string): string {
  return s
    .replace(/\$\{workspaceFolder\}|\$\{workspaceRoot\}/g, root)
    .replace(/\$\{workspaceFolderBasename\}/g, path.basename(root))
    .replace(/\$\{pathSeparator\}/g, path.sep)
    .replace(/\$\{env:([^}]+)\}/g, (_m, name: string) => process.env[name] ?? '');
}

type RawTask = Record<string, unknown>;

function groupOf(t: RawTask): { group?: string; isDefault: boolean } {
  const g = t.group;
  if (typeof g === 'string') return { group: g, isDefault: false };
  if (g && typeof g === 'object') {
    const o = g as { kind?: string; isDefault?: unknown };
    return { group: o.kind, isDefault: o.isDefault === true || typeof o.isDefault === 'string' };
  }
  return { isDefault: false };
}

/** Tasks from a parsed tasks.json. Unknown shapes are skipped, not thrown. */
export function tasksFromTasksJson(
  json: unknown,
  root: string,
  pm: string,
  platform: NodeJS.Platform = process.platform,
): TaskDefinition[] {
  const tasks = (json as { tasks?: unknown })?.tasks;
  if (!Array.isArray(tasks)) return [];
  const out: TaskDefinition[] = [];
  for (const raw of tasks as RawTask[]) {
    if (!raw || typeof raw !== 'object') continue;
    // Platform section overrides the top level (VS Code: "windows": {...}).
    const t: RawTask = { ...raw, ...((raw[platformKey(platform)] as RawTask | undefined) ?? {}) };
    const type = String(t.type ?? 'shell');
    let command: string;
    let label = typeof t.label === 'string' ? t.label : '';
    if (type === 'npm') {
      const script = typeof t.script === 'string' ? t.script : '';
      if (!script) continue;
      command = `${pm} run ${script}`;
      label ||= `npm: ${script}`;
    } else {
      if (typeof t.command !== 'string' || !t.command.trim()) continue;
      const args = Array.isArray(t.args) ? t.args.map((a) => (typeof a === 'string' ? a : String((a as { value?: unknown })?.value ?? ''))) : [];
      command = [t.command, ...args.map((a) => quoteArg(substituteVariables(a, root), platform))].join(' ');
      label ||= t.command;
    }
    const options = (t.options ?? {}) as { cwd?: unknown; env?: unknown };
    const cwd = typeof options.cwd === 'string' ? path.resolve(root, substituteVariables(options.cwd, root)) : root;
    const env =
      options.env && typeof options.env === 'object'
        ? Object.fromEntries(Object.entries(options.env as Record<string, unknown>).map(([k, v]) => [k, substituteVariables(String(v), root)]))
        : undefined;
    const { group, isDefault } = groupOf(t);
    out.push({
      id: `tasks.json:${label}`,
      label,
      source: 'tasks.json',
      command: substituteVariables(command, root),
      cwd,
      env,
      problemMatcher: t.problemMatcher ?? (type === 'npm' ? DEFAULT_SCRIPT_MATCHERS : []),
      isDefaultBuild: group === 'build' && isDefault,
      group,
      detail: typeof t.detail === 'string' ? t.detail : undefined,
    });
  }
  return out;
}

/** One task per package.json script, run with the folder's package manager. */
export function tasksFromPackageJson(json: unknown, root: string, pm: string): TaskDefinition[] {
  const scripts = (json as { scripts?: unknown })?.scripts;
  if (!scripts || typeof scripts !== 'object') return [];
  return Object.entries(scripts as Record<string, unknown>)
    .filter(([, body]) => typeof body === 'string')
    .map(([name, body]) => ({
      id: `npm:${name}`,
      label: `npm: ${name}`,
      source: 'package.json' as const,
      command: `${pm} run ${name}`,
      cwd: root,
      problemMatcher: DEFAULT_SCRIPT_MATCHERS,
      isDefaultBuild: false,
      group: name === 'build' ? 'build' : name === 'test' ? 'test' : undefined,
      detail: String(body),
    }));
}

export interface TaskList {
  tasks: TaskDefinition[];
  /** Problems reading the files (bad JSON), shown to the user. */
  errors: string[];
}

export function discoverTasks(root: string): TaskList {
  const errors: string[] = [];
  const pm = detectPackageManager(root);
  const read = (file: string, parse: (s: string) => unknown): unknown => {
    const p = path.join(root, file);
    if (!existsSync(p)) return undefined;
    try {
      return parse(readFileSync(p, 'utf8'));
    } catch (err) {
      errors.push(`${file}: ${err instanceof Error ? err.message : String(err)}`);
      return undefined;
    }
  };
  const fromTasks = tasksFromTasksJson(read(path.join('.vscode', 'tasks.json'), parseJsonc), root, pm);
  const fromPkg = tasksFromPackageJson(read('package.json', JSON.parse), root, pm);
  // A tasks.json entry for the same script wins over the plain script.
  const covered = new Set(fromTasks.map((t) => t.command));
  return { tasks: [...fromTasks, ...fromPkg.filter((t) => !covered.has(t.command))], errors };
}

/** The task Ctrl+Shift+B runs: the default build task, else a "build" script. */
export type TaskEvent =
  | { type: 'output'; runId: number; text: string }
  | { type: 'problems'; runId: number; problems: Problem[] }
  | { type: 'exit'; runId: number; exitCode: number | null; problems: Problem[]; error?: string };

let nextRunId = 1;

/** One run of a task. Emits 'event' (TaskEvent); 'exit' comes exactly once. */
export class TaskRun extends EventEmitter {
  readonly runId = nextRunId++;
  private proc: ChildProcess | null = null;
  private collector: ProblemCollector;
  private ended = false;

  constructor(readonly task: TaskDefinition) {
    super();
    this.collector = new ProblemCollector(resolveMatchers(task.problemMatcher), task.cwd);
  }

  get problems(): Problem[] {
    return this.collector.problems;
  }

  start(): void {
    const posix = process.platform !== 'win32';
    const proc = spawn(this.task.command, {
      cwd: this.task.cwd,
      shell: true,
      env: { ...process.env, ...(this.task.env ?? {}), FORCE_COLOR: '0', NO_COLOR: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      // Own process group on POSIX, so stop() ends the shell and its children.
      detached: posix,
    });
    this.proc = proc;
    const onData = (d: Buffer): void => {
      const text = d.toString('utf8');
      this.emit('event', { type: 'output', runId: this.runId, text } satisfies TaskEvent);
      const found = this.collector.push(text);
      if (found.length) this.emit('event', { type: 'problems', runId: this.runId, problems: found } satisfies TaskEvent);
    };
    proc.stdout?.on('data', onData);
    proc.stderr?.on('data', onData);
    proc.on('error', (err) => this.finish(null, err.message));
    proc.on('close', (code) => this.finish(code));
  }

  stop(): void {
    const proc = this.proc;
    if (!proc || this.ended || proc.pid === undefined) return;
    if (process.platform === 'win32') {
      // The shell started the real program as a child: end the whole tree.
      execFile('taskkill', ['/pid', String(proc.pid), '/T', '/F'], { windowsHide: true }, () => undefined);
    } else {
      try {
        process.kill(-proc.pid, 'SIGTERM');
      } catch {
        proc.kill('SIGTERM');
      }
    }
  }

  private finish(exitCode: number | null, error?: string): void {
    if (this.ended) return;
    this.ended = true;
    const last = this.collector.end();
    if (last.length) this.emit('event', { type: 'problems', runId: this.runId, problems: last } satisfies TaskEvent);
    this.emit('event', { type: 'exit', runId: this.runId, exitCode, problems: this.collector.problems, error } satisfies TaskEvent);
  }
}
