/**
 * Launch configurations for Run & Debug (pure; no Electron, no DOM).
 *
 * Reads the Node.js, Python and C/C++/Rust/Go "launch" entries of a VS Code `.vscode/launch.json`
 * (JSON with comments and trailing commas), substitutes the common
 * variables, and decides what F5 should start:
 *   1. the program typed in the Run & Debug panel, else
 *   2. the selected (or first) launch.json configuration, else
 *   3. the JavaScript, Python, C, C++, Rust or Go file in the active editor tab.
 */

/**
 * Which debugger runs a program: js-debug for JavaScript, debugpy for Python,
 * and for C, C++, Rust and Go the installed gdb, lldb-dap or Delve.
 */
export type DebugKind = 'node' | 'python' | 'native';

/** The debugger for a file by its extension, or null when Sunday cannot debug it. */
export function debugKindOf(file: string): DebugKind | null {
  if (/\.(c|m)?js$/i.test(file)) return 'node';
  if (/\.pyw?$/i.test(file)) return 'python';
  if (/\.(c|cc|cpp|cxx|c\+\+|rs|go)$/i.test(file)) return 'native';
  return null;
}

export interface LaunchConfig {
  name: string;
  kind: DebugKind;
  program: string;
  args: string[];
  /** Working directory; '' means the workspace folder. */
  cwd: string;
}

export interface LaunchContext {
  workspaceFolder: string;
  /** Absolute path of the active editor file, or null. */
  file: string | null;
}

export type LaunchChoice =
  | { ok: true; kind: DebugKind; program: string; args: string[]; cwd: string; source: 'panel' | 'launch.json' | 'active file'; name?: string }
  | { ok: false; error: string };

/** Strip // and /* *\/ comments and trailing commas, outside strings. */
export function stripJsonc(text: string): string {
  let out = '';
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    const n = text[i + 1];
    if (inString) {
      out += c;
      if (c === '\\') {
        out += n ?? '';
        i++;
      } else if (c === '"') inString = false;
      continue;
    }
    if (c === '"') {
      inString = true;
      out += c;
    } else if (c === '/' && n === '/') {
      while (i < text.length && text[i] !== '\n') i++;
      out += '\n';
    } else if (c === '/' && n === '*') {
      i += 2;
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i++;
      i++;
    } else out += c;
  }
  // Second pass: drop trailing commas before } or ], outside strings.
  let res = '';
  inString = false;
  for (let i = 0; i < out.length; i++) {
    const c = out[i];
    if (inString) {
      res += c;
      if (c === '\\') {
        res += out[i + 1] ?? '';
        i++;
      } else if (c === '"') inString = false;
      continue;
    }
    if (c === '"') inString = true;
    if (c === ',') {
      let j = i + 1;
      while (j < out.length && /\s/.test(out[j])) j++;
      if (out[j] === '}' || out[j] === ']') continue;
    }
    res += c;
  }
  return res;
}

/** launch.json "type" values Sunday can run, as VS Code names them. */
const LAUNCH_TYPES: Record<string, DebugKind> = {
  node: 'node',
  'pwa-node': 'node',
  python: 'python',
  debugpy: 'python',
  // C/C++ (Microsoft and CodeLLDB extensions), lldb-dap, gdb's own adapter, Go.
  cppdbg: 'native',
  lldb: 'native',
  'lldb-dap': 'native',
  gdb: 'native',
  go: 'native',
};

/** The launch configurations Sunday can run in a launch.json text (bad JSON → []). */
export function parseLaunchJson(text: string): LaunchConfig[] {
  let doc: unknown;
  try {
    doc = JSON.parse(stripJsonc(text));
  } catch {
    return [];
  }
  const configs = (doc as { configurations?: unknown })?.configurations;
  if (!Array.isArray(configs)) return [];
  const out: LaunchConfig[] = [];
  for (const raw of configs) {
    const c = raw as Record<string, unknown>;
    if (!c || typeof c !== 'object') continue;
    const kind = LAUNCH_TYPES[String(c.type)];
    if (!kind || c.request !== 'launch') continue;
    if (typeof c.program !== 'string' || !c.program.trim()) continue;
    out.push({
      name: typeof c.name === 'string' && c.name.trim() ? c.name : c.program,
      kind,
      program: c.program,
      args: Array.isArray(c.args) ? c.args.filter((a): a is string => typeof a === 'string') : [],
      cwd: typeof c.cwd === 'string' ? c.cwd : '',
    });
  }
  return out;
}

function baseName(p: string): string {
  return p.split(/[\\/]/).pop() ?? p;
}

/** Replace ${workspaceFolder}, ${file}, ${fileBasename}, ${fileDirname}, ${env:X} is left alone. */
export function substitute(value: string, ctx: LaunchContext): string {
  const file = ctx.file ?? '';
  const dir = file ? file.slice(0, Math.max(file.lastIndexOf('/'), file.lastIndexOf('\\'))) : '';
  return value
    .replace(/\$\{workspaceFolder\}/g, ctx.workspaceFolder)
    .replace(/\$\{workspaceRoot\}/g, ctx.workspaceFolder)
    .replace(/\$\{fileBasename\}/g, file ? baseName(file) : '')
    .replace(/\$\{fileDirname\}/g, dir)
    .replace(/\$\{file\}/g, file);
}

/** What F5 should start, or why it cannot start anything. */
export function chooseLaunch(opts: {
  panelProgram: string;
  panelArgs: string;
  launchConfigs: LaunchConfig[];
  selected?: string;
  ctx: LaunchContext;
}): LaunchChoice {
  const typed = opts.panelProgram.trim();
  if (typed) {
    return {
      ok: true,
      kind: debugKindOf(typed) ?? 'node',
      program: typed,
      args: opts.panelArgs.trim() ? opts.panelArgs.trim().split(/\s+/) : [],
      cwd: opts.ctx.workspaceFolder,
      source: 'panel',
    };
  }
  const cfg = opts.launchConfigs.find((c) => c.name === opts.selected) ?? opts.launchConfigs[0];
  if (cfg) {
    const program = substitute(cfg.program, opts.ctx);
    if (cfg.program.includes('${file}') && !opts.ctx.file) {
      return { ok: false, error: `"${cfg.name}" debugs the current file: open a file first.` };
    }
    return {
      ok: true,
      kind: cfg.kind,
      program,
      args: cfg.args.map((a) => substitute(a, opts.ctx)),
      cwd: cfg.cwd ? substitute(cfg.cwd, opts.ctx) : opts.ctx.workspaceFolder,
      source: 'launch.json',
      name: cfg.name,
    };
  }
  const file = opts.ctx.file;
  const kind = file ? debugKindOf(file) : null;
  if (file && kind) {
    return { ok: true, kind, program: file, args: [], cwd: opts.ctx.workspaceFolder, source: 'active file' };
  }
  if (file && /\.(c|m)?ts$/i.test(file)) {
    return {
      ok: false,
      error: 'TypeScript files need a build step: compile to JavaScript and debug the output, or add a launch.json configuration.',
    };
  }
  return {
    ok: false,
    error: 'Nothing to debug: type a program above, add .vscode/launch.json, or open a JavaScript, Python, C, C++, Rust or Go file.',
  };
}
