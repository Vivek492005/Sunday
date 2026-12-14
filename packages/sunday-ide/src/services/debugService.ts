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
import type { DebugControl, DebugEvent, DebugFrame, DebugVariable } from '../../electron/debugManager';

export type { DebugFrame, DebugVariable, DebugControl };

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
}

// ---------------------------------------------------------------- breakpoints

type BreakpointListener = () => void;

const breakpoints = new Map<string, Set<number>>();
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
    void bridge().debug.setBreakpoints(key, getBreakpoints(key)).catch(() => undefined);
  } catch {
    // no bridge (tests / browser preview)
  }
}

export function toggleBreakpoint(filePath: string, line: number): boolean {
  const key = normalize(filePath);
  let set = breakpoints.get(key);
  if (!set) {
    set = new Set<number>();
    breakpoints.set(key, set);
  }
  const nowOn = !set.has(line);
  if (nowOn) set.add(line);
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
  return set ? [...set].sort((a, b) => a - b) : [];
}

export function getAllBreakpoints(): { filePath: string; lines: number[] }[] {
  return [...breakpoints.entries()]
    .map(([filePath, set]) => ({ filePath, lines: [...set].sort((a, b) => a - b) }))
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
}

export const IDLE_DEBUG_STATE: DebugSessionState = {
  status: 'idle',
  reason: '',
  frames: [],
  selectedFrame: 0,
  scope: '',
  variables: [],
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
      };
    case 'continued':
      return state.status === 'idle' ? state : { ...IDLE_DEBUG_STATE, status: 'running' };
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
    opts?: { noDebug?: boolean },
  ): Promise<{ ok: boolean; error?: string; runtime?: string }> {
    hookBridge();
    const bps = getAllBreakpoints().map((b) => ({ path: b.filePath, lines: b.lines }));
    setSession(reduceDebugState(session, { type: 'launched' }));
    const r = await bridge().debug.launch(cwd, program, args, { breakpoints: bps, noDebug: !!opts?.noDebug });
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
