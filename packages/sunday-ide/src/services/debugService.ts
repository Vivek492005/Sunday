/**
 * Sunday debug service: breakpoints, the debugging session state, and the
 * bridge calls into js-debug (electron/debugManager.ts).
 *
 * Breakpoints live here (file → set of 1-based line numbers) with a tiny
 * subscriber model so EditorArea can paint gutter decorations. While a
 * session runs, every change is sent to the debugger at once.
 *
 * Session state (running / paused, call stack, variables) is a small store
 * fed by the main process's `sunday:debug-event`; `reduceDebugState` is pure
 * so it is unit-tested without Electron.
 */
import type { SundayAPI } from '../../electron/preload';
import type { BreakpointSpec, DebugControl, DebugEvent, DebugFrame, DebugVariable, EvaluateResult } from '../../electron/debugManager';

export type { BreakpointSpec, DebugFrame, DebugVariable, DebugControl, EvaluateResult };

/** A breakpoint's options: pause only when `condition` holds; print `logMessage` instead of pausing. */
export interface BreakpointOptions {
  condition?: string;
  logMessage?: string;
}

declare global {
  interface Window {
    sunday?: SundayAPI;
  }
}

function bridge(): SundayAPI {
  const api = window.sunday;
  if (!api) {
    throw new Error(
      'Sunday bridge unavailable — the Sunday IDE renderer must run inside the Electron shell (`pnpm dev`).',
    );
  }
  return api;
}

export interface DebugOutput {
  stream: 'stdout' | 'stderr';
  text: string;
  /** Debug Console input echo and its result. */
  kind?: 'eval-in' | 'eval-out';
}

// ---------------------------------------------------------------- breakpoints

type BreakpointListener = () => void;

const breakpoints = new Map<string, Map<number, BreakpointOptions>>();
const listeners = new Set<BreakpointListener>();

function normalize(filePath: string): string {
  return filePath.replace(/\\/g, '/');
}

function emit(): void {
  listeners.forEach((l) => {
    try {
      l();
    } catch {
      // listener fault — never break the service
    }
  });
}

/** Sends one file's breakpoints to a running session (no-op when idle). */
function syncFile(key: string): void {
  if (session.status === 'idle') return;
  try {
    void bridge().debug.setBreakpoints(key, getBreakpointSpecs(key)).catch(() => undefined);
  } catch {
    // no bridge (tests / browser preview)
  }
}

export function toggleBreakpoint(filePath: string, line: number): boolean {
  const key = normalize(filePath);
  let set = breakpoints.get(key);
  if (!set) {
    set = new Map<number, BreakpointOptions>();
    breakpoints.set(key, set);
  }
  const nowOn = !set.has(line);
  if (nowOn) set.set(line, {});
  else {
    set.delete(line);
    if (set.size === 0) breakpoints.delete(key);
  }
  emit();
  syncFile(key);
  return nowOn;
}

export function getBreakpoints(filePath: string): number[] {
  const set = breakpoints.get(normalize(filePath));
  return set ? [...set.keys()].sort((a, b) => a - b) : [];
}

/** One file's breakpoints with their options, sorted by line. */
export function getBreakpointSpecs(filePath: string): BreakpointSpec[] {
  const set = breakpoints.get(normalize(filePath));
  if (!set) return [];
  return [...set.entries()]
    .sort(([a], [b]) => a - b)
    .map(([line, o]) => ({
      line,
      ...(o.condition ? { condition: o.condition } : {}),
      ...(o.logMessage ? { logMessage: o.logMessage } : {}),
    }));
}

/**
 * Sets a breakpoint's condition and log message (blank clears one), adding
 * the breakpoint when the line has none. Applied live to a running session.
 */
export function setBreakpointOptions(filePath: string, line: number, opts: BreakpointOptions): void {
  const key = normalize(filePath);
  let set = breakpoints.get(key);
  if (!set) {
    set = new Map<number, BreakpointOptions>();
    breakpoints.set(key, set);
  }
  const clean: BreakpointOptions = {};
  if (opts.condition?.trim()) clean.condition = opts.condition.trim();
  if (opts.logMessage?.trim()) clean.logMessage = opts.logMessage.trim();
  set.set(line, clean);
  emit();
  syncFile(key);
}

export function getAllBreakpoints(): { filePath: string; lines: number[]; specs: BreakpointSpec[] }[] {
  return [...breakpoints.keys()]
    .map((filePath) => ({ filePath, lines: getBreakpoints(filePath), specs: getBreakpointSpecs(filePath) }))
    .sort((a, b) => a.filePath.localeCompare(b.filePath));
}

export function clearBreakpoints(filePath?: string): void {
  const files = filePath ? [normalize(filePath)] : [...breakpoints.keys()];
  if (filePath) breakpoints.delete(normalize(filePath));
  else breakpoints.clear();
  emit();
  files.forEach(syncFile);
}

export function onBreakpointsChanged(cb: BreakpointListener): () => void {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

// ---------------------------------------------------------------- session state

export interface DebugSessionState {
  status: 'idle' | 'running' | 'paused';
  reason: string;
  frames: DebugFrame[];
  /** Index into frames of the frame whose variables are shown. */
  selectedFrame: number;
  scope: string;
  variables: DebugVariable[];
  /**
   * Counts the stops in this session. Some debuggers (debugpy) keep the same
   * frame id for a frame across stops, so this is what tells the views that
   * the program stopped again and values must be read again.
   */
  stops: number;
}

export const IDLE_DEBUG_STATE: DebugSessionState = {
  status: 'idle',
  reason: '',
  frames: [],
  selectedFrame: 0,
  scope: '',
  variables: [],
  stops: 0,
};

/** Session state after one event from the debugger. Output does not change it. */
export function reduceDebugState(state: DebugSessionState, ev: DebugEvent | { type: 'launched' }): DebugSessionState {
  switch (ev.type) {
    case 'launched':
      return { ...IDLE_DEBUG_STATE, status: 'running' };
    case 'stopped':
      return {
        status: 'paused',
        reason: ev.reason,
        frames: ev.frames,
        selectedFrame: 0,
        scope: ev.scope,
        variables: ev.variables,
        stops: state.stops + 1,
      };
    case 'continued':
      return state.status === 'idle' ? state : { ...IDLE_DEBUG_STATE, status: 'running', stops: state.stops };
    case 'terminated':
      return IDLE_DEBUG_STATE;
    default:
      return state;
  }
}

/** Same file? Windows paths compare without regard to case or slash style. */
export function sameDebugPath(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false;
  const norm = (p: string): string => {
    const s = p.replace(/\\/g, '/');
    return /^[a-zA-Z]:\//.test(s) ? s.toLowerCase() : s;
  };
  return norm(a) === norm(b);
}

let session: DebugSessionState = IDLE_DEBUG_STATE;
const sessionListeners = new Set<(s: DebugSessionState) => void>();
let bridgeHooked = false;

function setSession(next: DebugSessionState): void {
  if (next === session) return;
  session = next;
  sessionListeners.forEach((l) => {
    try {
      l(session);
    } catch {
      // listener fault
    }
  });
}

function hookBridge(): void {
  if (bridgeHooked) return;
  try {
    bridge().debug.onEvent((ev) => setSession(reduceDebugState(session, ev)));
    bridgeHooked = true;
  } catch {
    // no bridge yet
  }
}

export function getDebugSession(): DebugSessionState {
  return session;
}

export function onDebugSessionChanged(cb: (s: DebugSessionState) => void): () => void {
  hookBridge();
  sessionListeners.add(cb);
  return () => {
    sessionListeners.delete(cb);
  };
}

/** Where the selected frame is paused, if anywhere. */
export function pausedLocation(s: DebugSessionState = session): { path: string; line: number } | null {
  if (s.status !== 'paused') return null;
  const f = s.frames[s.selectedFrame];
  return f && f.path ? { path: f.path, line: f.line } : null;
}

export const debugService = {
  async launch(
    cwd: string,
    program: string,
    args: string[],
    opts?: { noDebug?: boolean; kind?: 'node' | 'python' | 'native' },
  ): Promise<{ ok: boolean; error?: string; runtime?: string }> {
    hookBridge();
    const bps = getAllBreakpoints().map((b) => ({ path: b.filePath, lines: b.lines, specs: b.specs }));
    setSession(reduceDebugState(session, { type: 'launched' }));
    const r = await bridge().debug.launch(cwd, program, args, { breakpoints: bps, noDebug: !!opts?.noDebug, kind: opts?.kind });
    if (!r.ok) setSession(IDLE_DEBUG_STATE);
    return r;
  },
  async control(cmd: DebugControl): Promise<void> {
    if (session.status === 'idle') return;
    await bridge().debug.control(cmd);
  },
  variables(ref: number): Promise<DebugVariable[]> {
    return bridge().debug.variables(ref);
  },
  /** Watch / Debug Console / hover: evaluates in the selected stack frame when paused. */
  async evaluate(expression: string, context: 'watch' | 'repl' | 'hover'): Promise<EvaluateResult> {
    if (session.status === 'idle') return { ok: false, error: 'No debug session is running' };
    const frame = session.status === 'paused' ? session.frames[session.selectedFrame] : undefined;
    try {
      return await bridge().debug.evaluate(expression, context, frame?.id);
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  },
  async selectFrame(index: number): Promise<void> {
    const frame = session.frames[index];
    if (session.status !== 'paused' || !frame) return;
    const { scope, variables } = await bridge().debug.frameVariables(frame.id);
    if (session.status !== 'paused' || session.frames[index] !== frame) return;
    setSession({ ...session, selectedFrame: index, scope, variables });
  },
  stop(): Promise<void> {
    setSession(IDLE_DEBUG_STATE);
    return bridge().debug.stop();
  },
  onOutput(cb: (info: DebugOutput) => void): () => void {
    try {
      return bridge().debug.onOutput(cb);
    } catch {
      return () => undefined;
    }
  },
  onExit(cb: (info: { exitCode: number; error?: string }) => void): () => void {
    try {
      return bridge().debug.onExit(cb);
    } catch {
      return () => undefined;
    }
  },
};

/** F5 continue · F10 step over · F11 step in · Shift+F11 step out · Shift+F5 stop. */
export function debugKeyCommand(e: {
  key: string;
  shiftKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
}): DebugControl | 'stop' | null {
  if (e.ctrlKey || e.metaKey || e.altKey) return null;
  if (e.key === 'F5') return e.shiftKey ? 'stop' : 'continue';
  if (e.key === 'F10' && !e.shiftKey) return 'next';
  if (e.key === 'F11') return e.shiftKey ? 'stepOut' : 'stepIn';
  return null;
}
