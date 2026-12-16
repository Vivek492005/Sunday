/**
 * Sunday Run & Debug — real debugging through js-debug (Node.js programs).
 *
 * Launch a program from the open folder; it stops at gutter breakpoints.
 * While paused: continue / step over / step into / step out, the call stack
 * (click a frame to see its variables and jump to it), and expandable
 * variables. "Run" starts it without stopping at breakpoints. Output streams
 * into the debug console.
 */
import React, { useEffect, useRef, useState } from 'react';
import { useIde } from '../../state/ideStore';
import {
  debugService,
  getAllBreakpoints,
  clearBreakpoints,
  onBreakpointsChanged,
  getDebugSession,
  onDebugSessionChanged,
  type DebugOutput,
  type DebugSessionState,
  type DebugVariable,
  type DebugControl,
} from '../../services/debugService';
import { fileService } from '../../services/fileService';
import { chooseLaunch, parseLaunchJson, type LaunchConfig } from '../../services/launchConfig';
import './debug.css';

/** .vscode/launch.json under a folder (keeps the folder's own separator). */
function launchJsonPath(root: string): string {
  const sep = root.includes('\\') && !root.includes('/') ? '\\' : '/';
  return `${root.replace(/[\\/]+$/, '')}${sep}.vscode${sep}launch.json`;
}

async function readLaunchConfigs(root: string | null): Promise<LaunchConfig[]> {
  if (!root) return [];
  try {
    const { content, isBinary } = await fileService.readFile(launchJsonPath(root));
    return isBinary ? [] : parseLaunchJson(content);
  } catch {
    return []; // no launch.json
  }
}

const CONFIG_KEY = 'sunday.debug.config.v1';

interface DebugConfig {
  program: string;
  args: string;
}

function loadConfig(): DebugConfig {
  try {
    const raw = localStorage.getItem(CONFIG_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<DebugConfig>;
      return { program: parsed.program ?? '', args: parsed.args ?? '' };
    }
  } catch {
    // corrupted — defaults
  }
  return { program: '', args: '' };
}

function baseName(p: string | null): string {
  return p ? (p.split(/[\\/]/).pop() ?? p) : '';
}

/** One variable; objects and arrays expand on click (children fetched lazily). */
function VariableRow({ v, depth }: { v: DebugVariable; depth: number }) {
  const [open, setOpen] = useState(false);
  const [children, setChildren] = useState<DebugVariable[] | null>(null);
  const expandable = v.variablesReference > 0;
  const toggle = () => {
    if (!expandable) return;
    if (!open && children === null) {
      void debugService
        .variables(v.variablesReference)
        .then(setChildren)
        .catch(() => setChildren([]));
    }
    setOpen((o) => !o);
  };
  return (
    <>
      <div
        className="sunday-debug-var"
        style={{ paddingLeft: 4 + depth * 12 }}
        onClick={toggle}
        data-name={v.name}
        title={v.type ? `${v.name}: ${v.type}` : v.name}
      >
        <span className="var-twisty">{expandable ? (open ? '▾' : '▸') : ''}</span>
        <span className="var-name">{v.name}</span>
        <span className="var-sep">:</span>
        <span className="var-value">{v.value}</span>
      </div>
      {open && children?.map((c) => <VariableRow key={c.name} v={c} depth={depth + 1} />)}
    </>
  );
}

export function Debug() {
  const { state, dispatch } = useIde();
  const [config, setConfig] = useState<DebugConfig>(loadConfig);
  const [session, setSession] = useState<DebugSessionState>(getDebugSession);
  const [output, setOutput] = useState<DebugOutput[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [breakpoints, setBreakpoints] = useState(getAllBreakpoints());
  const [launchConfigs, setLaunchConfigs] = useState<LaunchConfig[]>([]);
  const [selectedConfig, setSelectedConfig] = useState<string>('');

  useEffect(() => {
    let live = true;
    void readLaunchConfigs(state.rootFolder).then((c) => live && setLaunchConfigs(c));
    return () => {
      live = false;
    };
  }, [state.rootFolder]);
  const consoleRef = useRef<HTMLDivElement>(null);
  const running = session.status !== 'idle';
  const paused = session.status === 'paused';

  useEffect(() => {
    setBreakpoints(getAllBreakpoints());
    return onBreakpointsChanged(() => setBreakpoints(getAllBreakpoints()));
  }, []);

  useEffect(() => onDebugSessionChanged(setSession), []);

  useEffect(() => {
    const offOut = debugService.onOutput((info) => {
      setOutput((prev) => [...prev.slice(-500), info]);
    });
    const offExit = debugService.onExit((info) => {
      if (info.error) setError(info.error);
      setOutput((prev) => [
        ...prev.slice(-500),
        { stream: info.error ? 'stderr' : 'stdout', text: `\n— session ended${info.error ? ` (${info.error})` : ''} —\n` },
      ]);
    });
    return () => {
      offOut();
      offExit();
    };
  }, []);

  // auto-scroll the console
  useEffect(() => {
    const el = consoleRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [output]);

  const saveConfig = (next: DebugConfig) => {
    setConfig(next);
    try {
      localStorage.setItem(CONFIG_KEY, JSON.stringify(next));
    } catch {
      // non-fatal
    }
  };

  // Run menu / F5 with nothing running: start with the saved configuration.
  const launchRef = useRef<(noDebug: boolean) => Promise<void>>(async () => undefined);
  useEffect(() => {
    const onStart = (e: Event) => void launchRef.current(Boolean((e as CustomEvent<{ noDebug?: boolean }>).detail?.noDebug));
    window.addEventListener('sunday:debug-start', onStart);
    return () => window.removeEventListener('sunday:debug-start', onStart);
  }, []);

  const launch = async (noDebug: boolean) => {
    if (running) return;
    setError(null);
    // launch.json is read fresh so edits to it apply without reopening.
    const configs = await readLaunchConfigs(state.rootFolder);
    setLaunchConfigs(configs);
    const choice = chooseLaunch({
      panelProgram: config.program,
      panelArgs: config.args,
      launchConfigs: configs,
      selected: selectedConfig,
      ctx: { workspaceFolder: state.rootFolder ?? '', file: state.activePath },
    });
    if (!choice.ok) {
      setError(choice.error);
      return;
    }
    const { program, args } = choice;
    const from = choice.source === 'launch.json' ? ` (launch.json: ${choice.name})` : choice.source === 'active file' ? ' (the open file)' : '';
    setOutput([{ stream: 'stdout', text: `— ${noDebug ? 'running' : 'debugging'}: ${program} ${args.join(' ')}${from}\n` }]);
    try {
      const r = await debugService.launch(choice.cwd, program, args, { noDebug });
      if (!r.ok) setError(r.error ?? 'Launch failed');
      else if (r.runtime) {
        const which = r.runtime === 'node' ? 'Node.js from PATH' : "Sunday's built-in Node.js (no node on PATH)";
        setOutput((prev) => [...prev, { stream: 'stdout', text: `— using ${which}\n` }]);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Launch failed');
    }
  };
  launchRef.current = launch;

  const control = (cmd: DebugControl) => void debugService.control(cmd).catch(() => undefined);
  const stop = () => void debugService.stop().catch(() => undefined);

  const openAt = (filePath: string, line: number) => {
    dispatch({ type: 'OPEN_FILE', path: filePath });
    // let the editor open first, then reveal the line
    setTimeout(() => {
      window.dispatchEvent(new CustomEvent('sunday:reveal-line', { detail: { filePath, line } }));
    }, 150);
  };

  const selectFrame = (index: number) => {
    const f = session.frames[index];
    void debugService.selectFrame(index).catch(() => undefined);
    if (f?.path) openAt(f.path, f.line);
  };

  const statusText = paused ? `Paused on ${session.reason}` : running ? 'Running…' : 'Idle';

  return (
    <div className="sunday-debug-root">
      <div className="sunday-sidebar-header">
        <span className="title">RUN & DEBUG</span>
      </div>

      <div className="sunday-debug-body">
        <div className="sunday-debug-section">
          <div className="sunday-debug-section-title">LAUNCH · NODE.JS</div>
          {launchConfigs.length > 0 && (
            <label className="sunday-debug-label">
              Configuration (.vscode/launch.json)
              <select
                className="sunday-input sunday-debug-config"
                value={selectedConfig || launchConfigs[0].name}
                disabled={running}
                onChange={(e) => setSelectedConfig(e.target.value)}
              >
                {launchConfigs.map((c) => (
                  <option key={c.name} value={c.name}>
                    {c.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label className="sunday-debug-label">
            Program
            <input
              className="sunday-input sunday-debug-input"
              placeholder={launchConfigs.length ? 'empty: use the configuration above' : 'empty: debug the open .js file'}
              value={config.program}
              spellCheck={false}
              disabled={running}
              onChange={(e) => saveConfig({ ...config, program: e.target.value })}
            />
          </label>
          <label className="sunday-debug-label">
            Arguments
            <input
              className="sunday-input sunday-debug-input"
              placeholder="--port 3000"
              value={config.args}
              spellCheck={false}
              disabled={running}
              onChange={(e) => saveConfig({ ...config, args: e.target.value })}
            />
          </label>
          <div className="sunday-debug-runrow">
            {!running ? (
              <>
                <button
                  className="sunday-btn sunday-debug-run"
                  onClick={() => void launch(false)}
                  title="Start debugging: stops at breakpoints"
                >
                  ▶ Debug
                </button>
                <button
                  className="sunday-btn ghost sunday-debug-run-nodebug"
                  onClick={() => void launch(true)}
                  title="Run without stopping at breakpoints"
                >
                  Run
                </button>
              </>
            ) : (
              <div className="sunday-debug-toolbar" role="toolbar" aria-label="Debug controls">
                <button className="dbg-tool" disabled={!paused} onClick={() => control('continue')} title="Continue (F5)" aria-label="Continue">
                  ▶
                </button>
                <button className="dbg-tool" disabled={paused} onClick={() => control('pause')} title="Pause" aria-label="Pause">
                  ❚❚
                </button>
                <button className="dbg-tool" disabled={!paused} onClick={() => control('next')} title="Step Over (F10)" aria-label="Step Over">
                  ↷
                </button>
                <button className="dbg-tool" disabled={!paused} onClick={() => control('stepIn')} title="Step Into (F11)" aria-label="Step Into">
                  ↓
                </button>
                <button className="dbg-tool" disabled={!paused} onClick={() => control('stepOut')} title="Step Out (Shift+F11)" aria-label="Step Out">
                  ↑
                </button>
                <button className="dbg-tool stop" onClick={stop} title="Stop (Shift+F5)" aria-label="Stop">
                  ■
                </button>
              </div>
            )}
          </div>
          <div className={`sunday-debug-status${running ? ' on' : ''}${paused ? ' paused' : ''}`}>{statusText}</div>
          {error && <div className="sunday-debug-error">{error}</div>}
        </div>

        {paused && (
          <>
            <div className="sunday-debug-section">
              <div className="sunday-debug-section-title">VARIABLES{session.scope ? ` · ${session.scope.toUpperCase()}` : ''}</div>
              <div className="sunday-debug-vars">
                {session.variables.length === 0 && <div className="sunday-debug-hint">No variables in this scope.</div>}
                {session.variables.map((v) => (
                  <VariableRow key={`${session.selectedFrame}:${v.name}`} v={v} depth={0} />
                ))}
              </div>
            </div>
            <div className="sunday-debug-section">
              <div className="sunday-debug-section-title">CALL STACK</div>
              <div className="sunday-debug-stack">
                {session.frames.map((f, i) => (
                  <button
                    key={`${f.id}`}
                    className={`sunday-debug-frame${i === session.selectedFrame ? ' active' : ''}`}
                    onClick={() => selectFrame(i)}
                    disabled={!f.path}
                    title={f.path ?? f.name}
                  >
                    <span className="frame-name">{f.name || '(anonymous)'}</span>
                    <span className="frame-loc">
                      {baseName(f.path)}
                      {f.path ? `:${f.line}` : ''}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          </>
        )}

        <div className="sunday-debug-section">
          <div className="sunday-debug-section-title">
            BREAKPOINTS · {breakpoints.reduce((n, b) => n + b.lines.length, 0)}
            <button className="sunday-sc-link" onClick={() => clearBreakpoints()}>
              Clear all
            </button>
          </div>
          {breakpoints.length === 0 && (
            <div className="sunday-debug-hint">Click the editor gutter to add a breakpoint.</div>
          )}
          {breakpoints.map((b) => (
            <div key={b.filePath} className="sunday-debug-bpfile">
              <div className="sunday-debug-bpfile-name" title={b.filePath}>
                {b.filePath.split('/').pop()}
              </div>
              {b.lines.map((line) => (
                <button key={line} className="sunday-debug-bpline" onClick={() => openAt(b.filePath, line)}>
                  <span className="bp-dot" />
                  Line {line}
                </button>
              ))}
            </div>
          ))}
        </div>

        <div className="sunday-debug-section sunday-debug-console-section">
          <div className="sunday-debug-section-title">
            DEBUG CONSOLE
            <button className="sunday-sc-link" onClick={() => setOutput([])}>
              Clear
            </button>
          </div>
          <div className="sunday-debug-console" ref={consoleRef}>
            {output.length === 0 && <span className="sunday-debug-hint">Program output appears here.</span>}
            {output.map((o, i) => (
              <span key={i} className={o.stream === 'stderr' ? 'dbg-err' : 'dbg-out'}>
                {o.text}
              </span>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
