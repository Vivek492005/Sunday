/**
 * Tasks: what the folder can run (.vscode/tasks.json and package.json
 * scripts), the output of the selected run, and Stop.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useIde } from '../../state/ideStore';
import {
  getTaskRuns,
  onTaskRunsChanged,
  taskService,
  type TaskDefinition,
  type TaskRunState,
} from '../../services/taskService';

const STATUS_TEXT: Record<TaskRunState['status'], string> = {
  running: 'Running…',
  succeeded: 'Succeeded',
  failed: 'Failed',
  stopped: 'Stopped',
};

export function TasksView() {
  const { state } = useIde();
  const root = state.rootFolder ?? '';
  const [tasks, setTasks] = useState<TaskDefinition[]>([]);
  const [errors, setErrors] = useState<string[]>([]);
  const [runs, setRuns] = useState<TaskRunState[]>(getTaskRuns);
  const [selected, setSelected] = useState<number | null>(null);
  const [startError, setStartError] = useState<string | null>(null);
  const outRef = useRef<HTMLPreElement>(null);

  const refresh = useCallback(() => {
    if (!root) {
      setTasks([]);
      setErrors([]);
      return;
    }
    void taskService
      .list(root)
      .then((l) => {
        setTasks(l.tasks);
        setErrors(l.errors);
      })
      .catch((err: unknown) => setErrors([String(err)]));
  }, [root]);

  useEffect(refresh, [refresh]);
  useEffect(() => onTaskRunsChanged(setRuns), []);

  const current = runs.find((r) => r.runId === selected) ?? runs[0];

  useEffect(() => {
    const el = outRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [current?.output]);

  const run = async (t: TaskDefinition) => {
    setStartError(null);
    const r = await taskService.run(root, t);
    if (!r.ok) setStartError(r.error ?? 'Could not start the task');
    else setSelected(null); // follow the newest run
  };

  const runningFor = (id: string) => runs.find((r) => r.taskId === id && r.status === 'running');

  return (
    <div className="sunday-tasks">
      <div className="sunday-tasks-list">
        <div className="sunday-tasks-head">
          <span>TASKS</span>
          <button className="sunday-sc-link" onClick={refresh} title="Read tasks.json and package.json again">
            Refresh
          </button>
        </div>
        {!root && <div className="sunday-tasks-hint">Open a folder to see its tasks.</div>}
        {root && tasks.length === 0 && errors.length === 0 && (
          <div className="sunday-tasks-hint">No tasks: add scripts to package.json or a .vscode/tasks.json.</div>
        )}
        {errors.map((e) => (
          <div key={e} className="sunday-tasks-error">
            {e}
          </div>
        ))}
        {tasks.map((t) => {
          const active = runningFor(t.id);
          return (
            <div key={t.id} className="sunday-task" data-task={t.label} title={t.detail ?? t.command}>
              <span className="sunday-task-label">
                {t.label}
                {t.isDefaultBuild && <span className="sunday-task-badge">build</span>}
              </span>
              {active ? (
                <button className="sunday-task-btn stop" onClick={() => void taskService.stop(active.runId)} aria-label={`Stop ${t.label}`}>
                  ■
                </button>
              ) : (
                <button className="sunday-task-btn" onClick={() => void run(t)} aria-label={`Run ${t.label}`}>
                  ▶
                </button>
              )}
            </div>
          );
        })}
        {startError && <div className="sunday-tasks-error">{startError}</div>}
      </div>
      <div className="sunday-tasks-output-wrap">
        {runs.length > 1 && (
          <div className="sunday-tasks-runs" role="tablist">
            {runs.map((r) => (
              <button
                key={r.runId}
                role="tab"
                aria-selected={r === current}
                className={`sunday-task-run${r === current ? ' active' : ''} st-${r.status}`}
                onClick={() => setSelected(r.runId)}
              >
                {r.label}
              </button>
            ))}
          </div>
        )}
        {current ? (
          <>
            <div className={`sunday-task-status st-${current.status}`}>
              {current.label} · {STATUS_TEXT[current.status]}
              {current.status !== 'running' && current.exitCode !== null ? ` (exit ${current.exitCode})` : ''}
              {current.problems.length ? ` · ${current.problems.length} problem${current.problems.length === 1 ? '' : 's'}` : ''}
              {current.error ? ` · ${current.error}` : ''}
            </div>
            <pre className="sunday-task-output" ref={outRef}>
              {current.output || (current.status === 'running' ? 'Waiting for output…' : '(no output)')}
            </pre>
          </>
        ) : (
          <div className="sunday-tasks-hint">Run a task to see its output here. Ctrl+Shift+B runs the build task.</div>
        )}
      </div>
    </div>
  );
}
