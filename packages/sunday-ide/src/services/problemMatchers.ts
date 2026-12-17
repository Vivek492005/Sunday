/**
 * Problem matchers: turn build output into problems (file, line, message),
 * like VS Code's `problemMatcher` in tasks.json.
 *
 * Built in: $tsc, $eslint-stylish, $eslint-compact, $gcc. A task can also
 * define its own matcher object with one pattern, or several for messages
 * that span lines (the last pattern may `loop`, as in eslint-stylish).
 *
 * Pure (no Electron, no DOM), so the main process and tests share it.
 */

export type ProblemSeverity = 'error' | 'warning' | 'info';

export interface Problem {
  /** Absolute path when the matcher's fileLocation allows it. */
  file: string;
  line: number;
  column: number;
  severity: ProblemSeverity;
  message: string;
  code?: string;
  /** Matcher owner, e.g. "typescript" or "eslint". */
  source: string;
}

export interface MatcherPattern {
  regexp: string;
  file?: number;
  line?: number;
  column?: number;
  /** 1-based "line:col" or "line" group (gcc-style location) */
  location?: number;
  severity?: number;
  message?: number;
  code?: number;
  /** Only on the last pattern: keep matching it for each following line. */
  loop?: boolean;
}

/**
 * How a watcher (a background task such as `tsc --watch`) marks one round
 * of work: a line matching beginsPattern starts it, endsPattern ends it.
 */
export interface BackgroundMatcher {
  /** The watcher is already working when the task starts. */
  activeBegins?: boolean;
  beginsPattern: string | { regexp: string };
  endsPattern: string | { regexp: string };
}

export interface ProblemMatcher {
  owner: string;
  /** "relative" (to the task cwd, the default), "absolute", or ["relative", base]. */
  fileLocation?: 'relative' | 'absolute' | 'autoDetect' | [string, string];
  severity?: ProblemSeverity;
  pattern: MatcherPattern | MatcherPattern[];
  /** Set for watchers: each round replaces the problems of the last one. */
  background?: BackgroundMatcher;
}

export const BUILTIN_MATCHERS: Record<string, ProblemMatcher> = {
  // tsc's non-pretty output: src/a.ts(3,7): error TS2322: Type ...
  // and the colon form some tools print: src/a.ts:3:7 - error TS2322: ...
  $tsc: {
    owner: 'typescript',
    fileLocation: 'relative',
    pattern: {
      regexp: '^([^\\s].*)[\\(:](\\d+)[,:](\\d+)(?:\\):\\s+|\\s+-\\s+)(error|warning|info)\\s+TS(\\d+)\\s*:\\s*(.*)$',
      file: 1,
      line: 2,
      column: 3,
      severity: 4,
      code: 5,
      message: 6,
    },
  },
  // eslint's default formatter: a file line, then indented "line:col  error  msg  rule" lines.
  '$eslint-stylish': {
    owner: 'eslint',
    fileLocation: 'absolute',
    pattern: [
      { regexp: '^((?:[a-zA-Z]:)?[\\\\/].*|\\.{1,2}[\\\\/].*)$', file: 1 },
      {
        regexp: '^\\s+(\\d+):(\\d+)\\s+(error|warning|info)\\s+(.+?)(?:\\s\\s+(\\S+))?$',
        line: 1,
        column: 2,
        severity: 3,
        message: 4,
        code: 5,
        loop: true,
      },
    ],
  },
  '$eslint-compact': {
    owner: 'eslint',
    fileLocation: 'relative',
    pattern: {
      regexp: '^(.+):\\sline\\s(\\d+),\\scol\\s(\\d+),\\s(Error|Warning|Info)\\s-\\s(.+)\\s\\((.+)\\)$',
      file: 1,
      line: 2,
      column: 3,
      severity: 4,
      message: 5,
      code: 6,
    },
  },
  // gcc / clang: file.c:12:5: error: message
  $gcc: {
    owner: 'cpp',
    fileLocation: 'relative',
    pattern: {
      regexp: '^(.*?):(\\d+):(\\d*):?\\s+(?:fatal\\s+)?(warning|error|note):\\s+(.*)$',
      file: 1,
      line: 2,
      column: 3,
      severity: 4,
      message: 5,
    },
  },
};

// tsc --watch: the $tsc lines, in rounds that start with "Starting
// compilation in watch mode..." or "File change detected. Starting
// incremental compilation..." and end with "Found N errors. Watching for
// file changes." (a time stamp comes first; its format follows the locale).
BUILTIN_MATCHERS['$tsc-watch'] = {
  ...BUILTIN_MATCHERS.$tsc,
  background: {
    activeBegins: true,
    beginsPattern: '(?:Starting compilation in watch mode|File change detected\\. Starting incremental compilation)\\.\\.\\.',
    endsPattern: 'Found \\d+ errors?\\. Watching for file changes\\.',
  },
};

/** Matchers used for package.json scripts, which carry no problemMatcher.
 * (eslint 9 no longer ships the compact formatter, so it is not a default.) */
export const DEFAULT_SCRIPT_MATCHERS = ['$tsc', '$eslint-stylish'];

const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007]*(?:\u0007|\u001b\\)/g;

export function stripAnsi(s: string): string {
  return s.replace(ANSI, '');
}

function toSeverity(raw: string | undefined, fallback: ProblemSeverity): ProblemSeverity {
  const s = (raw ?? '').toLowerCase();
  if (s.startsWith('err') || s === 'fatal') return 'error';
  if (s.startsWith('warn')) return 'warning';
  if (s.startsWith('info') || s === 'note' || s === 'hint') return 'info';
  return fallback;
}

function isAbsolutePath(p: string): boolean {
  return /^[a-zA-Z]:[\\/]/.test(p) || p.startsWith('/') || p.startsWith('\\\\');
}

/** Joins without node:path so the renderer can use it too. */
export function resolveProblemPath(file: string, cwd: string, location: ProblemMatcher['fileLocation']): string {
  const f = file.trim();
  if (isAbsolutePath(f)) return f;
  const base = Array.isArray(location) ? location[1] : cwd;
  if (!base || location === 'absolute') return f;
  const sep = base.includes('\\') && !base.includes('/') ? '\\' : '/';
  const parts = `${base.replace(/[\\/]+$/, '')}${sep}${f}`.split(/[\\/]/);
  const out: string[] = [];
  for (const part of parts) {
    if (part === '.' || (part === '' && out.length > 0)) continue;
    if (part === '..' && out.length > 1) out.pop();
    else out.push(part);
  }
  return out.join(sep);
}

/** Looks up "$tsc"-style names; keeps matcher objects; drops unknown names. */
export function resolveMatchers(spec: unknown): ProblemMatcher[] {
  const list = Array.isArray(spec) ? spec : spec === undefined || spec === null ? [] : [spec];
  const out: ProblemMatcher[] = [];
  for (const item of list) {
    if (typeof item === 'string') {
      const m = BUILTIN_MATCHERS[item];
      if (m) out.push(m);
    } else if (item && typeof item === 'object') {
      const obj = item as Partial<ProblemMatcher> & { base?: string };
      const base = typeof obj.base === 'string' ? BUILTIN_MATCHERS[obj.base] : undefined;
      const pattern = obj.pattern ?? base?.pattern;
      if (!pattern) continue;
      out.push({ ...(base ?? {}), ...obj, pattern, owner: obj.owner ?? base?.owner ?? 'task' } as ProblemMatcher);
    }
  }
  return out;
}

interface CompiledPattern extends MatcherPattern {
  re: RegExp;
}

function compile(m: ProblemMatcher): CompiledPattern[] {
  const pats = Array.isArray(m.pattern) ? m.pattern : [m.pattern];
  return pats.map((p) => ({ ...p, re: new RegExp(p.regexp) }));
}

/**
 * Feeds output one line at a time and collects problems. Keeps the state a
 * multi-line matcher needs (the file seen on an earlier line).
 */
export type BackgroundState = 'busy' | 'idle';

function backgroundRegExp(p: string | { regexp: string }): RegExp {
  return new RegExp(typeof p === 'string' ? p : p.regexp);
}

function problemKey(p: Problem): string {
  return `${p.file}|${p.line}|${p.column}|${p.message}`;
}

export class ProblemCollector {
  readonly problems: Problem[] = [];
  private readonly matchers: { m: ProblemMatcher; pats: CompiledPattern[]; step: number; acc: Record<string, string> }[];
  private partial = '';
  private readonly rounds: { begins: RegExp; ends: RegExp }[];
  /** Watchers only: busy inside a round, idle between rounds. */
  private state: BackgroundState | null = null;
  private stateChanged = false;
  /** Problems seen in the round now running; they replace the old list when it ends. */
  private round: Problem[] | null = null;
  private roundsEnded = 0;

  constructor(
    matchers: ProblemMatcher[],
    private readonly cwd: string,
  ) {
    this.matchers = matchers.map((m) => ({ m, pats: compile(m), step: 0, acc: {} }));
    const bg = matchers.filter((m) => m.background);
    this.rounds = bg.map((m) => ({ begins: backgroundRegExp(m.background!.beginsPattern), ends: backgroundRegExp(m.background!.endsPattern) }));
    if (bg.length) {
      const active = bg.some((m) => m.background!.activeBegins);
      this.state = active ? 'busy' : 'idle';
      this.round = active ? [] : null;
    }
  }

  /** True when a matcher has background patterns (the task is a watcher). */
  get watches(): boolean {
    return this.rounds.length > 0;
  }

  /** How many rounds have ended: a watcher is ready after the first. */
  get completedRounds(): number {
    return this.roundsEnded;
  }

  /** The watcher's state if it changed since the last call, else null. */
  takeStateChange(): BackgroundState | null {
    if (!this.stateChanged) return null;
    this.stateChanged = false;
    return this.state;
  }

  /** Raw output chunk; splits lines itself, keeps a trailing partial line. */
  push(chunk: string): Problem[] {
    const text = this.partial + chunk;
    const lines = text.split(/\r?\n/);
    this.partial = lines.pop() ?? '';
    const found: Problem[] = [];
    for (const l of lines) found.push(...this.line(l));
    return found;
  }

  /** Call when the process ends, to match a last line with no newline. */
  end(): Problem[] {
    const rest = this.partial;
    this.partial = '';
    return rest ? this.line(rest) : [];
  }

  private line(raw: string): Problem[] {
    const line = stripAnsi(raw);
    const found: Problem[] = [];
    for (const r of this.rounds) {
      if (r.begins.test(line)) {
        // A new round: old problems stay listed until it ends, so the list
        // does not flicker while the watcher works.
        this.round = [];
        this.setState('busy');
        for (const st of this.matchers) {
          st.step = 0;
          st.acc = {};
        }
        return found;
      }
      if (r.ends.test(line)) {
        if (this.round) this.problems.splice(0, this.problems.length, ...this.round);
        this.round = null;
        this.roundsEnded += 1;
        this.setState('idle');
        return found;
      }
    }
    for (const st of this.matchers) {
      const { pats } = st;
      const last = pats.length - 1;
      // In a loop, the last pattern keeps matching; anything else restarts.
      if (st.step === last && last > 0 && pats[last].loop) {
        const m = pats[last].re.exec(line);
        if (m) {
          const p = this.emit(st, pats[last], m);
          if (p) found.push(p);
          continue;
        }
        st.step = 0;
        st.acc = {};
      }
      const pat = pats[st.step];
      const m = pat.re.exec(line);
      if (!m) {
        if (st.step > 0) {
          st.step = 0;
          st.acc = {};
          const first = pats[0].re.exec(line);
          if (first) this.advance(st, pats[0], first, found);
        }
        continue;
      }
      this.advance(st, pat, m, found);
    }
    if (this.round) {
      // Inside a round: keep each problem once, though it may still be listed from the last round.
      const listed = new Set(this.problems.map(problemKey));
      this.round.push(...found);
      this.problems.push(...found.filter((p) => !listed.has(problemKey(p))));
    } else this.problems.push(...found);
    return found;
  }

  /** Every begin or end line is news, even when the state stays the same. */
  private setState(next: BackgroundState): void {
    this.state = next;
    this.stateChanged = true;
  }

  private advance(st: (typeof this.matchers)[number], pat: CompiledPattern, m: RegExpExecArray, found: Problem[]): void {
    const last = st.pats.length - 1;
    if (st.step < last) {
      for (const k of ['file', 'line', 'column', 'location', 'severity', 'message', 'code'] as const) {
        const g = pat[k];
        if (typeof g === 'number' && m[g] !== undefined) st.acc[k] = m[g];
      }
      st.step += 1;
      return;
    }
    const p = this.emit(st, pat, m);
    if (p) found.push(p);
    if (!pat.loop) {
      st.step = 0;
      st.acc = {};
    }
  }

  private emit(st: (typeof this.matchers)[number], pat: CompiledPattern, m: RegExpExecArray): Problem | null {
    const get = (k: keyof MatcherPattern): string | undefined => {
      const g = pat[k];
      return typeof g === 'number' && m[g] !== undefined ? m[g] : st.acc[k];
    };
    const file = get('file');
    const message = get('message');
    if (!file || !message) return null;
    let line = Number(get('line') ?? 0);
    let column = Number(get('column') ?? 0);
    const loc = get('location');
    if (loc) {
      const [l, c] = loc.split(/[,:]/).map(Number);
      line = l || line;
      column = c || column;
    }
    return {
      file: resolveProblemPath(file, this.cwd, st.m.fileLocation),
      line: Math.max(1, line || 1),
      column: Math.max(1, column || 1),
      severity: toSeverity(get('severity'), st.m.severity ?? 'error'),
      message: message.trim(),
      code: get('code') || undefined,
      source: st.m.owner,
    };
  }
}
