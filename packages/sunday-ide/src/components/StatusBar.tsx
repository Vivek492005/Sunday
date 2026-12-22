/**
 * Sunday status bar — signature yellow bar per the Sunday Dark theme.
 * Each item says one thing once: branch → source control, who changed the
 * cursor's line (git blame), cursor → go to line, language server status,
 * language → change language mode. The folder
 * name lives in the title bar, so it is not repeated here.
 */
import React from 'react';
import { useIde } from '../state/ideStore';
import { BranchIcon } from './icons';
import { runAction } from '../services/workbench';
import { StreakPill, useStreakInfo } from './Streak/StreakPill';
import { StreakReminder } from './Streak/StreakReminder';
import { ProgressNotice } from './Streak/ProgressNotice';
import { useSetting } from '../services/useSetting';
import { allowProjectCode, LSP_STATUS_EVENT, lspStatusFor, projectCodeStatusFor } from '../services/lspService';
import { languageLabel, lspStatusView, missingServerNotice } from '../services/lspStatusText';
import { monaco } from '../services/monacoSetup';
import { LiveStatus } from './LiveStatus';
import { BlameStatus } from './BlameStatus';
import { NOTEBOOK_SHOWN_EVENT, shownNotebook } from '../services/notebookFlush';
import { ESLINT_STATUS_EVENT, eslintStatusAction, eslintStatusFor } from '../services/eslintEditor';
import { eslintStatusView } from '../services/eslintProblems';
import { STYLELINT_STATUS_EVENT, stylelintStatusAction, stylelintStatusFor } from '../services/stylelintEditor';
import { lintStatusView, type LintStatus } from '../services/lintProblems';

/** The notebook shown as cells, if any (EditorArea says when it changes). */
function useShownNotebook(): string | null {
  const [path, setPath] = React.useState(shownNotebook);
  React.useEffect(() => {
    const on = (e: Event) => setPath((e as CustomEvent<string | null>).detail);
    window.addEventListener(NOTEBOOK_SHOWN_EVENT, on);
    setPath(shownNotebook());
    return () => window.removeEventListener(NOTEBOOK_SHOWN_EVENT, on);
  }, []);
  return path;
}

/** Re-reads the language-server status whenever it may have changed. */
function useLspStatus(language: string | undefined) {
  const [, bump] = React.useReducer((n: number) => n + 1, 0);
  React.useEffect(() => {
    window.addEventListener(LSP_STATUS_EVENT, bump);
    return () => window.removeEventListener(LSP_STATUS_EVENT, bump);
  }, []);
  return language ? lspStatusFor(language) : ({ state: 'none' } as const);
}

/** Re-reads a file's status from a project linter whenever that linter says it may have changed. */
function useLinterStatus(event: string, statusFor: (uri: string) => LintStatus, filePath: string | undefined): LintStatus {
  const [, bump] = React.useReducer((n: number) => n + 1, 0);
  React.useEffect(() => {
    window.addEventListener(event, bump);
    return () => window.removeEventListener(event, bump);
  }, [event]);
  return filePath ? statusFor(monaco.Uri.file(filePath).toString()) : { state: 'none' };
}

export function StatusBar() {
  const { state, dispatch } = useIde();
  const activeFile = state.openFiles.find((f) => f.path === state.activePath);
  // A notebook shown as cells has no text cursor or language of its own here.
  const notebook = useShownNotebook();
  const textEditor = !!activeFile && notebook !== activeFile.path;
  const streakInfo = useStreakInfo();
  const showStreak = useSetting('showStreak');
  const lspStatus = useLspStatus(activeFile?.language);
  const lspView = lspStatusView(lspStatus);
  // A companion server (Tailwind CSS) waiting for the user to allow the project's code.
  const projectCode = activeFile && textEditor ? projectCodeStatusFor(activeFile.language, activeFile.path) : null;
  const eslintStatus = useLinterStatus(ESLINT_STATUS_EVENT, eslintStatusFor, activeFile?.path);
  const eslintView = eslintStatusView(eslintStatus);
  const stylelintStatus = useLinterStatus(STYLELINT_STATUS_EVENT, stylelintStatusFor, activeFile?.path);
  const stylelintView = lintStatusView('Stylelint', stylelintStatus);
  const languageName = activeFile ? languageLabel(activeFile.language, monaco.languages.getLanguages()) : '';

  const ev = (name: string, detail?: unknown) =>
    window.dispatchEvent(new CustomEvent(name, { detail }));

  return (
    <div className="sunday-statusbar">
      {state.branch && (
        <button
          className="sb-item sb-btn"
          title="Git branch — open Source Control"
          onClick={() => dispatch({ type: 'SET_RAIL_VIEW', view: 'source' })}
        >
          <BranchIcon size={13} />
          {state.branch}
        </button>
      )}
      {state.branch && activeFile && textEditor && <BlameStatus filePath={activeFile.path} line={state.cursor.line} />}
      <div className="sb-right">
        {showStreak !== false && <StreakPill info={streakInfo} />}
        <div className="sunday-toast-stack">
          <ProgressNotice />
          <StreakReminder info={streakInfo} />
        </div>
        <LiveStatus />
        {activeFile && textEditor && (
          <button
            className="sb-item sb-btn"
            title="Go to Line…"
            onClick={() => ev('sunday:editor-goto-line')}
          >
            Ln {state.cursor.line}, Col {state.cursor.column}
          </button>
        )}
        {activeFile && textEditor && lspView && (
          <button
            className="sb-item sb-btn sb-lsp"
            data-state={lspStatus.state}
            title={lspView.title}
            onClick={() => {
              if (lspStatus.state !== 'missing') return;
              ev('sunday:terminal-show', {
                title: `Install ${lspStatus.name}`,
                notice: missingServerNotice(languageName, lspStatus.name, lspStatus.install),
              });
            }}
          >
            {lspView.label}
          </button>
        )}
        {activeFile && textEditor && eslintView && (
          <button
            className="sb-item sb-btn sb-eslint"
            data-state={eslintStatus.state}
            title={eslintView.title}
            onClick={() => void eslintStatusAction(monaco.Uri.file(activeFile.path).toString())}
          >
            {eslintView.label}
          </button>
        )}
        {projectCode && (
          <button
            className="sb-item sb-btn sb-projectcode"
            title={`This project uses ${projectCode.name}, whose IntelliSense runs the project's own code. Click to decide whether ${projectCode.folder} may run it.`}
            onClick={() => void allowProjectCode(projectCode.key)}
          >
            {`${projectCode.name}: allow?`}
          </button>
        )}
        {activeFile && textEditor && stylelintView && (
          <button
            className="sb-item sb-btn sb-stylelint"
            data-state={stylelintStatus.state}
            title={stylelintView.title}
            onClick={() => void stylelintStatusAction(monaco.Uri.file(activeFile.path).toString())}
          >
            {stylelintView.label}
          </button>
        )}
        {activeFile && textEditor && (
          <button
            className="sb-item sb-btn sb-lang"
            title="Change language mode"
            onClick={() => runAction('lang.change')}
          >
            {languageName}
          </button>
        )}
        {activeFile && (
          <span className="sb-item" title="File encoding">
            UTF-8
          </span>
        )}
      </div>
    </div>
  );
}
