/**
 * Testing: the workspace's tests (vitest, jest, pytest, go) as a tree of
 * files and tests. Run all, a file or one test; failures show their message
 * under the test, a name opens the test where it is defined, and the
 * runner's own output is one click away. The runners are the project's own.
 * In a multi-root workspace each folder is found and run in its own folder,
 * under its own heading; one folder looks as it always did.
 */
import React from 'react';
import type { TestCase, TestFramework, TestStatus } from '../../../electron/preload';
import { useIde } from '../../state/ideStore';
import { mergeTests, shortFailure, testKey, testSummary, testTree } from '../../services/testExplorer';
import { folderLabel, workspaceFolders } from '../../services/workspaceRoots';
import { ChevronDown, ChevronRight, PlayIcon, RefreshIcon } from '../icons';
import './testing.css';

const FRAMEWORK_NAME: Record<TestFramework, string> = { vitest: 'Vitest', jest: 'Jest', pytest: 'pytest', go: 'Go' };
const STATUS_WORD: Record<TestStatus, string> = { passed: 'Passed', failed: 'Failed', skipped: 'Skipped', unknown: 'Not run' };

/** What Sunday knows about one workspace folder's tests. */
interface FolderTests {
  frameworks: TestFramework[];
  tests: TestCase[];
  problems: Array<{ framework: TestFramework; message: string }>;
  runError: string | null;
}

const EMPTY: FolderTests = { frameworks: [], tests: [], problems: [], runError: null };

function StatusDot({ status }: { status: TestStatus }) {
  return <span className={`sunday-test-dot st-${status}`} role="img" aria-label={STATUS_WORD[status]} title={STATUS_WORD[status]} />;
}

export function Testing() {
  const { state, dispatch } = useIde();
  const folders = React.useMemo(
    () => workspaceFolders(state.rootFolder, state.workspace.extraFolders),
    [state.rootFolder, state.workspace.extraFolders],
  );
  const names = state.workspace.names;
  const [byFolder, setByFolder] = React.useState<Record<string, FolderTests>>({});
  const [busy, setBusy] = React.useState<string | null>('Finding tests…');
  const [output, setOutput] = React.useState('');
  const [showOutput, setShowOutput] = React.useState(false);
  const [collapsed, setCollapsed] = React.useState<Set<string>>(new Set());

  const update = (folder: string, fn: (prev: FolderTests) => FolderTests) =>
    setByFolder((all) => ({ ...all, [folder]: fn(all[folder] ?? EMPTY) }));

  const discover = React.useCallback(async () => {
    const api = window.sunday?.tests;
    if (!folders.length || !api) return;
    setBusy('Finding tests…');
    try {
      const found = await Promise.all(folders.map(async (folder) => ({ folder, d: await api.discover(folder) })));
      setByFolder((all) => {
        const next: Record<string, FolderTests> = {};
        for (const { folder, d } of found) {
          const prev = all[folder] ?? EMPTY;
          next[folder] = {
            frameworks: d.frameworks,
            tests: mergeTests(d.tests, prev.tests.filter((p) => p.status !== 'unknown')),
            problems: d.problems,
            runError: prev.runError,
          };
        }
        return next;
      });
    } finally {
      setBusy(null);
    }
  }, [folders]);

  // A new primary folder starts afresh; adding or removing a folder keeps
  // the results of the folders that stay (discover drops the others).
  const primary = folders[0] ?? null;
  const lastPrimary = React.useRef(primary);
  React.useEffect(() => {
    if (lastPrimary.current !== primary) {
      lastPrimary.current = primary;
      setByFolder({});
      setOutput('');
    }
    void discover();
  }, [discover, primary]);

  const run = async (folder: string, framework: TestFramework, only?: { file: string; name?: string }) => {
    if (!window.sunday?.tests) return;
    setBusy(only?.name ? `Running ${only.name}…` : `Running ${FRAMEWORK_NAME[framework]} tests…`);
    update(folder, (p) => ({ ...p, runError: null }));
    try {
      const r = await window.sunday.tests.run(folder, framework, only);
      update(folder, (p) => ({ ...p, tests: mergeTests(p.tests, r.tests), runError: r.error ?? null }));
      setOutput(r.output);
    } finally {
      setBusy(null);
    }
  };

  const runAll = async () => {
    for (const folder of folders) {
      for (const fw of byFolder[folder]?.frameworks ?? []) await run(folder, fw);
    }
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

  if (!folders.length) {
    return (
      <div className="sunday-testing-root">
        <div className="sunday-sidebar-header"><span className="title">TESTING</span></div>
        <div className="sunday-testing-hint">Open a folder to find its tests.</div>
      </div>
    );
  }

  const several = folders.length > 1;
  const entries = folders.map((folder) => ({ folder, t: byFolder[folder] ?? EMPTY }));
  const allFrameworks = [...new Set(entries.flatMap((e) => e.t.frameworks))];
  const allTests = entries.flatMap((e) => e.t.tests);
  // With several folders, a folder with nothing to say gets no heading.
  const shown = several ? entries.filter((e) => e.t.frameworks.length || e.t.problems.length || e.t.runError) : entries;

  const folderBody = (folder: string, t: FolderTests) => (
    <>
      {t.problems.map((p) => (
        <div key={p.framework} className="sunday-testing-problem">{p.message}</div>
      ))}
      {t.runError && <div className="sunday-testing-problem">{t.runError}</div>}
      {t.frameworks.includes('jest') && !t.tests.some((x) => x.framework === 'jest') && (
        <div className="sunday-testing-hint">Jest tests appear after a run: Jest cannot list them without running them.</div>
      )}
      {testTree(t.tests, folder).map((f) => {
        const open = !collapsed.has(f.file);
        return (
          <div key={f.file} className="sunday-test-file" data-file={f.label}>
            <div className="sunday-test-row file-row">
              <button className="sunday-test-twisty" aria-expanded={open} aria-label={`${open ? 'Collapse' : 'Expand'} ${f.label}`} onClick={() => toggle(f.file)}>
                {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
              </button>
              <StatusDot status={f.status} />
              <button className="sunday-test-name" title={f.file} onClick={() => openAt(f.file)}>{f.label}</button>
              <button className="sunday-test-run" title={`Run ${f.label}`} aria-label={`Run ${f.label}`} disabled={!!busy} onClick={() => void run(folder, f.tests[0]!.framework, { file: f.file })}>
                <PlayIcon size={13} />
              </button>
            </div>
            {open &&
              f.tests.map((x) => (
                <div key={testKey(x)} className="sunday-test-case" data-status={x.status} data-name={x.name}>
                  <div className="sunday-test-row">
                    <StatusDot status={x.status} />
                    <button className="sunday-test-name" title={x.line ? `${x.name} (line ${x.line})` : x.name} onClick={() => openAt(x.file, x.line)}>
                      {x.name}
                    </button>
                    {typeof x.duration === 'number' && x.status !== 'skipped' && <span className="sunday-test-time">{x.duration} ms</span>}
                    <button className="sunday-test-run" title={`Run ${x.name}`} aria-label={`Run ${x.name}`} disabled={!!busy} onClick={() => void run(folder, x.framework, { file: x.file, name: x.name })}>
                      <PlayIcon size={13} />
                    </button>
                  </div>
                  {x.status === 'failed' && x.message && <pre className="sunday-test-failure">{shortFailure(x.message)}</pre>}
                </div>
              ))}
          </div>
        );
      })}
    </>
  );

  return (
    <div className="sunday-testing-root">
      <div className="sunday-sidebar-header">
        <span className="title">TESTING</span>
        <div className="sunday-icon-actions">
          <button className="sunday-icon-btn" title="Run All Tests" aria-label="Run All Tests" disabled={!!busy || !allFrameworks.length} onClick={() => void runAll()}>
            <PlayIcon size={15} />
          </button>
          <button className="sunday-icon-btn" title="Find Tests Again" aria-label="Find Tests Again" disabled={!!busy} onClick={() => void discover()}>
            <RefreshIcon size={15} />
          </button>
        </div>
      </div>
      <div className="sunday-testing-status" aria-live="polite">
        {busy ?? (allFrameworks.length ? `${allFrameworks.map((f) => FRAMEWORK_NAME[f]).join(', ')} · ${testSummary(allTests)}` : 'No tests found')}
      </div>
      <div className="sunday-testing-body">
        {!busy && !allFrameworks.length && (
          <div className="sunday-testing-hint">
            Sunday runs Vitest, Jest, pytest and Go tests. None of them is set up in {several ? 'these folders' : 'this folder'}.
          </div>
        )}
        {several
          ? shown.map(({ folder, t }) => (
              <div key={folder} className="sunday-test-folder" data-folder={folderLabel(folder, names)}>
                <div className="sunday-test-folder-header" title={folder}>
                  <span className="name">{folderLabel(folder, names)}</span>
                </div>
                {folderBody(folder, t)}
              </div>
            ))
          : folderBody(folders[0]!, entries[0]!.t)}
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
