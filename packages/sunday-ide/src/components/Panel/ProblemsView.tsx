/**
 * Problems: errors and warnings from task runs (problem matchers) and from
 * the language servers / Monaco, grouped by file. Click one to open it.
 */
import React, { useEffect, useMemo, useState } from 'react';
import { useIde } from '../../state/ideStore';
import { monaco } from '../../services/monacoSetup';
import {
  getTaskRuns,
  groupProblemsByFile,
  latestProblems,
  onTaskRunsChanged,
  type Problem,
} from '../../services/taskService';

const SEVERITY_FROM_MONACO: Record<number, Problem['severity']> = { 8: 'error', 4: 'warning', 2: 'info', 1: 'info' };

function editorProblems(): Problem[] {
  return monaco.editor
    .getModelMarkers({})
    .filter((m) => m.owner !== 'sunday-tasks' && m.resource.scheme === 'file')
    .map((m) => {
      const fsPath = m.resource.fsPath;
      return {
        file: /^[a-z]:[\\/]/.test(fsPath) ? fsPath[0].toUpperCase() + fsPath.slice(1) : fsPath,
        line: m.startLineNumber,
        column: m.startColumn,
        severity: SEVERITY_FROM_MONACO[m.severity] ?? 'info',
        message: m.message,
        code: typeof m.code === 'string' ? m.code : m.code?.value,
        source: m.source || m.owner,
      };
    });
}

export function problemCounts(problems: Problem[]): { errors: number; warnings: number } {
  return {
    errors: problems.filter((p) => p.severity === 'error').length,
    warnings: problems.filter((p) => p.severity === 'warning').length,
  };
}

/** A problem plus where it came from: a task run or the editor's markers. */
export type ShownProblem = Problem & { origin: 'task' | 'editor' };

const problemKey = (p: Problem): string => `${p.file.toLowerCase()}|${p.line}|${p.column}|${p.message}`;

/**
 * Task problems first, then editor problems that a task did not already
 * report (tsc and tsserver word the same error identically).
 */
export function mergeProblems(fromTasks: Problem[], fromEditor: Problem[]): ShownProblem[] {
  const seen = new Set(fromTasks.map(problemKey));
  return [
    ...fromTasks.map((p) => ({ ...p, origin: 'task' as const })),
    ...fromEditor.filter((p) => !seen.has(problemKey(p))).map((p) => ({ ...p, origin: 'editor' as const })),
  ];
}

/** All problems, refreshed when tasks or editor markers change. */
export function useProblems(): ShownProblem[] {
  const [taskProblems, setTaskProblems] = useState<Problem[]>(() => latestProblems(getTaskRuns()));
  const [fromEditor, setFromEditor] = useState<Problem[]>(editorProblems);
  useEffect(() => onTaskRunsChanged((runs) => setTaskProblems(latestProblems(runs))), []);
  useEffect(() => {
    const d = monaco.editor.onDidChangeMarkers(() => setFromEditor(editorProblems()));
    return () => d.dispose();
  }, []);
  return useMemo(() => mergeProblems(taskProblems, fromEditor), [taskProblems, fromEditor]);
}

function relative(file: string, root: string | null): string {
  if (!root) return file;
  const r = root.replace(/[\\/]+$/, '');
  return file.toLowerCase().startsWith(r.toLowerCase()) ? file.slice(r.length + 1) || file : file;
}

export function ProblemsView() {
  const { state, dispatch } = useIde();
  const problems = useProblems();
  const groups = useMemo(() => groupProblemsByFile(problems) as { file: string; problems: ShownProblem[] }[], [problems]);

  const open = (p: ShownProblem) => {
    dispatch({ type: 'OPEN_FILE', path: p.file });
    setTimeout(() => {
      window.dispatchEvent(new CustomEvent('sunday:reveal-line', { detail: { filePath: p.file, line: p.line } }));
    }, 150);
  };

  if (groups.length === 0) {
    return <div className="sunday-problems-empty">No problems found. Build errors from tasks and language errors show up here.</div>;
  }
  return (
    <div className="sunday-problems" role="tree" aria-label="Problems">
      {groups.map((g) => (
        <div key={g.file} className="sunday-problems-file" role="treeitem" aria-expanded="true">
          <div className="sunday-problems-filename" title={g.file}>
            {relative(g.file, state.rootFolder)}
            <span className="count">{g.problems.length}</span>
          </div>
          {g.problems.map((p, i) => (
            <button
              key={`${p.line}:${p.column}:${i}`}
              className={`sunday-problem sev-${p.severity}`}
              data-origin={p.origin}
              onClick={() => open(p)}
              title={`${p.source}${p.code ? ` ${p.code}` : ''}: ${p.message}`}
            >
              <span className="sev-dot" aria-label={p.severity} />
              <span className="msg">{p.message}</span>
              <span className="meta">
                {p.source}
                {p.code ? `(${p.code})` : ''} [Ln {p.line}, Col {p.column}]
              </span>
            </button>
          ))}
        </div>
      ))}
    </div>
  );
}
