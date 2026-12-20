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
import { LSP_STATUS_EVENT, lspStatusFor } from '../services/lspService';
import { languageLabel, lspStatusView, missingServerNotice } from '../services/lspStatusText';
import { monaco } from '../services/monacoSetup';
import { LiveStatus } from './LiveStatus';
import { BlameStatus } from './BlameStatus';

/** Re-reads the language-server status whenever it may have changed. */
function useLspStatus(language: string | undefined) {
  const [, bump] = React.useReducer((n: number) => n + 1, 0);
  React.useEffect(() => {
    window.addEventListener(LSP_STATUS_EVENT, bump);
    return () => window.removeEventListener(LSP_STATUS_EVENT, bump);
  }, []);
  return language ? lspStatusFor(language) : ({ state: 'none' } as const);
}

export function StatusBar() {
  const { state, dispatch } = useIde();
  const activeFile = state.openFiles.find((f) => f.path === state.activePath);
  const streakInfo = useStreakInfo();
  const showStreak = useSetting('showStreak');
  const lspStatus = useLspStatus(activeFile?.language);
  const lspView = lspStatusView(lspStatus);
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
      {state.branch && activeFile && <BlameStatus filePath={activeFile.path} line={state.cursor.line} />}
      <div className="sb-right">
        {showStreak !== false && <StreakPill info={streakInfo} />}
        <div className="sunday-toast-stack">
          <ProgressNotice />
          <StreakReminder info={streakInfo} />
        </div>
        <LiveStatus />
        {activeFile && (
          <button
            className="sb-item sb-btn"
            title="Go to Line…"
            onClick={() => ev('sunday:editor-goto-line')}
          >
            Ln {state.cursor.line}, Col {state.cursor.column}
          </button>
        )}
        {activeFile && lspView && (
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
        {activeFile && (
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
