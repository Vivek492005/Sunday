/**
 * Shows task problems as squiggles in the editor (Monaco markers, owner
 * "sunday-tasks"), including in files opened after the task ran.
 */
import { monaco } from './monacoSetup';
import { getTaskRuns, groupProblemsByFile, latestProblems, onTaskRunsChanged, type Problem } from './taskService';

const OWNER = 'sunday-tasks';
const SEVERITY = { error: 8, warning: 4, info: 2 } as const; // monaco.MarkerSeverity

function key(file: string): string {
  return monaco.Uri.file(file).toString();
}

function toMarkers(problems: Problem[]): monaco.editor.IMarkerData[] {
  return problems.map((p) => ({
    severity: SEVERITY[p.severity],
    message: p.message,
    source: p.source,
    code: p.code,
    startLineNumber: p.line,
    startColumn: p.column,
    endLineNumber: p.line,
    endColumn: p.column + 1,
  }));
}

let installed = false;

export function installTaskMarkers(): () => void {
  if (installed) return () => undefined;
  installed = true;
  let byFile = new Map<string, Problem[]>();
  const apply = (model: monaco.editor.ITextModel): void => {
    const list = byFile.get(model.uri.toString());
    monaco.editor.setModelMarkers(model, OWNER, list ? toMarkers(list) : []);
  };
  const refresh = (): void => {
    byFile = new Map(groupProblemsByFile(latestProblems(getTaskRuns())).map((g) => [key(g.file), g.problems]));
    for (const model of monaco.editor.getModels()) apply(model);
  };
  const offRuns = onTaskRunsChanged(refresh);
  const created = monaco.editor.onDidCreateModel(apply);
  refresh();
  return () => {
    offRuns();
    created.dispose();
    installed = false;
  };
}
