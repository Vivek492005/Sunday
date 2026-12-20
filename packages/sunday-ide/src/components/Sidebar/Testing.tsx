/**
 * Testing: the open folder's tests (vitest, jest, pytest, go) as a tree of
 * files and tests. Run all, a file or one test; failures show their message
 * under the test, a name opens the test where it is defined, and the
 * runner's own output is one click away. The runners are the project's own.
 */
import React from 'react';
import type { TestCase, TestFramework, TestStatus } from '../../../electron/preload';
import { useIde } from '../../state/ideStore';
import { mergeTests, shortFailure, testKey, testSummary, testTree } from '../../services/testExplorer';
import { ChevronDown, ChevronRight, PlayIcon, RefreshIcon } from '../icons';
import './testing.css';

const FRAMEWORK_NAME: Record<TestFramework, string> = { vitest: 'Vitest', jest: 'Jest', pytest: 'pytest', go: 'Go' };
const STATUS_WORD: Record<TestStatus, string> = { passed: 'Passed', failed: 'Failed', skipped: 'Skipped', unknown: 'Not run' };

function StatusDot({ status }: { status: TestStatus }) {
  return <span className={`sunday-test-dot st-${status}`} role="img" aria-label={STATUS_WORD[status]} title={STATUS_WORD[status]} />;
}

export function Testing() {
  const { state, dispatch } = useIde();
  const root = state.rootFolder;
  const [frameworks, setFrameworks] = React.useState<TestFramework[]>([]);
  const [tests, setTests] = React.useState<TestCase[]>([]);
  const [problems, setProblems] = React.useState<Array<{ framework: TestFramework; message: string }>>([]);
  const [busy, setBusy] = React.useState<string | null>('Finding tests…');
  const [output, setOutput] = React.useState('');
  const [showOutput, setShowOutput] = React.useState(false);
  const [collapsed, setCollapsed] = React.useState<Set<string>>(new Set());
  const [runError, setRunError] = React.useState<string | null>(null);

  const discover = React.useCallback(async () => {
    if (!root || !window.sunday?.tests) return;
    setBusy('Finding tests…');
    try {
      const d = await window.sunday.tests.discover(root);
      setFrameworks(d.frameworks);
      setTests((prev) => mergeTests(d.tests, prev.filter((p) => p.status !== 'unknown')));
      setProblems(d.problems);
    } finally {
      setBusy(null);
    }
  }, [root]);

  React.useEffect(() => {
    setTests([]);
    setOutput('');
    setRunError(null);
    void discover();
  }, [discover]);

  const run = async (framework: TestFramework, only?: { file: string; name?: string }) => {
    if (!root || !window.sunday?.tests) return;
    setBusy(only?.name ? `Running ${only.name}…` : `Running ${FRAMEWORK_NAME[framework]} tests…`);
    setRunError(null);
    try {
      const r = await window.sunday.tests.run(root, framework, only);
      setTests((prev) => mergeTests(prev, r.tests));
      setOutput(r.output);
      if (r.error) setRunError(r.error);
    } finally {
      setBusy(null);
    }
  };

  const runAll = async () => {
    for (const fw of frameworks) await run(fw);
  };

  const openAt = (file: string, line?: number) => {
    dispatch({ type: 'OPEN_FILE', path: file });
    if (line) setTimeout(() => window.dispatchEvent(new CustomEvent('sunday:reveal-line', { detail: { filePath: file, line } })), 120);
  };

  const toggle = (file: string) =>
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(file)) next.delete(file);
      else next.add(file);
      return next;
    });

  if (!root) {
    return (
      <div className="sunday-testing-root">
        <div className="sunday-sidebar-header"><span className="title">TESTING</span></div>
        <div className="sunday-testing-hint">Open a folder to find its tests.</div>
      </div>
    );
  }

  const tree = testTree(tests, root);
  return (
    <div className="sunday-testing-root">
      <div className="sunday-sidebar-header">
        <span className="title">TESTING</span>
        <div className="sunday-icon-actions">
          <button className="sunday-icon-btn" title="Run All Tests" aria-label="Run All Tests" disabled={!!busy || !frameworks.length} onClick={() => void runAll()}>
            <PlayIcon size={15} />
          </button>
          <button className="sunday-icon-btn" title="Find Tests Again" aria-label="Find Tests Again" disabled={!!busy} onClick={() => void discover()}>
            <RefreshIcon size={15} />
          </button>
        </div>
      </div>
      <div className="sunday-testing-status" aria-live="polite">
        {busy ?? (frameworks.length ? `${frameworks.map((f) => FRAMEWORK_NAME[f]).join(', ')} · ${testSummary(tests)}` : 'No tests found')}
      </div>
      <div className="sunday-testing-body">
        {!busy && !frameworks.length && (
          <div className="sunday-testing-hint">Sunday runs Vitest, Jest, pytest and Go tests. None of them is set up in this folder.</div>
        )}
        {problems.map((p) => (
          <div key={p.framework} className="sunday-testing-problem">{p.message}</div>
        ))}
        {runError && <div className="sunday-testing-problem">{runError}</div>}
        {frameworks.includes('jest') && !tests.some((t) => t.framework === 'jest') && (
          <div className="sunday-testing-hint">Jest tests appear after a run: Jest cannot list them without running them.</div>
        )}
        {tree.map((f) => {
          const open = !collapsed.has(f.file);
          return (
            <div key={f.file} className="sunday-test-file" data-file={f.label}>
              <div className="sunday-test-row file-row">
                <button className="sunday-test-twisty" aria-expanded={open} aria-label={`${open ? 'Collapse' : 'Expand'} ${f.label}`} onClick={() => toggle(f.file)}>
                  {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                </button>
                <StatusDot status={f.status} />
                <button className="sunday-test-name" title={f.file} onClick={() => openAt(f.file)}>{f.label}</button>
                <button className="sunday-test-run" title={`Run ${f.label}`} aria-label={`Run ${f.label}`} disabled={!!busy} onClick={() => void run(f.tests[0]!.framework, { file: f.file })}>
                  <PlayIcon size={13} />
                </button>
              </div>
              {open &&
                f.tests.map((t) => (
                  <div key={testKey(t)} className="sunday-test-case" data-status={t.status} data-name={t.name}>
                    <div className="sunday-test-row">
                      <StatusDot status={t.status} />
                      <button className="sunday-test-name" title={t.line ? `${t.name} (line ${t.line})` : t.name} onClick={() => openAt(t.file, t.line)}>
                        {t.name}
                      </button>
                      {typeof t.duration === 'number' && t.status !== 'skipped' && <span className="sunday-test-time">{t.duration} ms</span>}
                      <button className="sunday-test-run" title={`Run ${t.name}`} aria-label={`Run ${t.name}`} disabled={!!busy} onClick={() => void run(t.framework, { file: t.file, name: t.name })}>
                        <PlayIcon size={13} />
                      </button>
                    </div>
                    {t.status === 'failed' && t.message && <pre className="sunday-test-failure">{shortFailure(t.message)}</pre>}
                  </div>
                ))}
            </div>
          );
        })}
      </div>
      {output && (
        <div className={`sunday-testing-output${showOutput ? ' open' : ''}`}>
          <button className="sunday-testing-output-toggle" aria-expanded={showOutput} onClick={() => setShowOutput((s) => !s)}>
            {showOutput ? <ChevronDown size={12} /> : <ChevronRight size={12} />} TEST OUTPUT
          </button>
          {showOutput && <pre className="sunday-testing-output-text">{output}</pre>}
        </div>
      )}
    </div>
  );
}
