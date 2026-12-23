/**
 * Sunday bottom panel — Terminal (tabs), Problems and Tasks.
 *
 * Renders standalone: `<Panel open onClose={...} />`
 * All tab sessions stay mounted (hidden) so shells survive tab switches;
 * closing a tab unmounts its Terminal, which kills that pty session.
 * The cwd for new terminals comes from the IDE store's rootFolder.
 */
import React, { useEffect, useMemo, useState } from 'react';
import { useIde } from '../../state/ideStore';
import { Terminal } from './Terminal';
import { ProblemsView, problemCounts, useProblems } from './ProblemsView';
import { TasksView } from './TasksView';
import { GitGraphView } from './GitGraphView';
import { HttpResponseView } from './HttpResponseView';
import { useHttpExchange } from '../../services/httpResponses';
import { takeTerminalRequests } from './terminalRequests';
import './panel.css';

export type PanelView = 'terminal' | 'problems' | 'tasks' | 'graph' | 'http';

export interface PanelProps {
  open: boolean;
  onClose: () => void;
  view?: PanelView;
  onView?: (view: PanelView) => void;
}

interface TermTab {
  id: string;
  label: string;
  initialCommand?: string;
  notice?: string;
  noticeAction?: { label: string; command: string };
  cwd?: string;
  previewOnServer?: boolean;
}

interface PanelState {
  tabs: TermTab[];
  activeId: string | null;
  /** ever-increasing so labels never repeat, even after closes */
  seq: number;
}

let termCounter = 0;

function makeTab(seq: number): TermTab {
  termCounter += 1;
  return { id: `sunday-term-${termCounter}`, label: `Terminal ${seq}` };
}

function initialPanelState(): PanelState {
  const tab = makeTab(1);
  return { tabs: [tab], activeId: tab.id, seq: 1 };
}

function PlusIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true">
      <path d="M7 2v10M2 7h10" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  );
}

function CloseIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
      <path d="M2.5 2.5l7 7M9.5 2.5l-7 7" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  );
}

export function Panel({ open, onClose, view = 'terminal', onView }: PanelProps) {
  const { state } = useIde();
  const problems = useProblems();
  const counts = problemCounts(problems);
  const [panel, setPanel] = useState<PanelState>(initialPanelState);

  // Renderer has no home-dir bridge (electron/ is owned elsewhere), so an
  // unset rootFolder passes '' and node-pty falls back to its default cwd.
  const cwd = useMemo(() => state.rootFolder ?? '', [state.rootFolder]);

  const newTab = (): void => {
    setPanel((p) => {
      const tab = makeTab(p.seq + 1);
      return { tabs: [...p.tabs, tab], activeId: tab.id, seq: p.seq + 1 };
    });
  };

  // Terminal > New Terminal (Ctrl+Shift+`).
  useEffect(() => {
    const onNew = () => newTab();
    window.addEventListener('sunday:terminal-new', onNew);
    return () => window.removeEventListener('sunday:terminal-new', onNew);
  }, []);

  // Run File: a new terminal tab that types the run command (or shows why not).
  // Requests made while the panel was still opening wait in terminalRequests.
  useEffect(
    () =>
      takeTerminalRequests((d) => {
        setPanel((p) => {
          const tab = { ...makeTab(p.seq + 1), label: d.title, initialCommand: d.command, notice: d.notice, noticeAction: d.noticeAction, cwd: d.cwd, previewOnServer: d.previewOnServer };
          return { tabs: [...p.tabs, tab], activeId: tab.id, seq: p.seq + 1 };
        });
      }),
    [],
  );

  const closeTab = (id: string): void => {
    setPanel((p) => {
      const tabs = p.tabs.filter((t) => t.id !== id);
      const activeId =
        p.activeId === id ? (tabs[tabs.length - 1]?.id ?? null) : p.activeId;
      return { ...p, tabs, activeId };
    });
  };

  const selectTab = (id: string): void => {
    setPanel((p) => (p.activeId === id ? p : { ...p, activeId: id }));
  };

  // The Response tab appears once a request from a .http file has been sent.
  const exchange = useHttpExchange();
  return (
    <div
      className={`sunday-panel${open ? '' : ' sunday-panel-closed'}`}
      role="region"
      aria-label="Bottom panel"
    >
      <div className="sunday-panel-header">
        <div className="sunday-panel-views" role="tablist" aria-label="Panel views">
          {([
            ['terminal', 'Terminal'],
            ['problems', 'Problems'],
            ['tasks', 'Tasks'],
            ['graph', 'Git Graph'],
            ...(exchange || view === 'http' ? [['http', 'Response'] as [PanelView, string]] : []),
          ] as [PanelView, string][]).map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={view === id}
              data-view={id}
              className={`sunday-panel-view${view === id ? ' active' : ''}`}
              onClick={() => onView?.(id)}
            >
              {label}
              {id === 'problems' && counts.errors + counts.warnings > 0 && (
                <span className={`sunday-panel-count${counts.errors ? ' err' : ''}`}>{counts.errors + counts.warnings}</span>
              )}
            </button>
          ))}
        </div>
        <div className="sunday-panel-actions">
          <button
            type="button"
            className="sunday-icon-btn"
            onClick={newTab}
            title="New terminal"
            aria-label="New terminal"
          >
            <PlusIcon />
          </button>
          <button
            type="button"
            className="sunday-icon-btn"
            onClick={onClose}
            title="Close panel (Ctrl+`)"
            aria-label="Close panel"
          >
            <CloseIcon />
          </button>
        </div>
      </div>

      {view === 'problems' && (
        <div className="sunday-panel-body">
          <ProblemsView />
        </div>
      )}
      {view === 'tasks' && (
        <div className="sunday-panel-body">
          <TasksView />
        </div>
      )}
      {view === 'graph' && (
        <div className="sunday-panel-body">
          <GitGraphView active={open} />
        </div>
      )}
      {view === 'http' && (
        <div className="sunday-panel-body">
          <HttpResponseView />
        </div>
      )}

      {/* Terminals stay mounted (hidden) so shells survive view switches. */}
      <div className="sunday-panel-terminal-view" style={{ display: view === 'terminal' ? 'contents' : 'none' }}>
      <div className="sunday-panel-tabs" role="tablist" aria-label="Terminal sessions">
        {panel.tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={t.id === panel.activeId}
            className={`sunday-panel-tab${t.id === panel.activeId ? ' active' : ''}`}
            onClick={() => selectTab(t.id)}
            title={t.label}
          >
            <span className="sunday-panel-tab-label">{t.label}</span>
            <span
              className="sunday-panel-tab-close"
              role="button"
              aria-label={`Close ${t.label}`}
              title={`Close ${t.label}`}
              onClick={(e: React.MouseEvent) => {
                e.stopPropagation();
                closeTab(t.id);
              }}
            >
              <CloseIcon />
            </span>
          </button>
        ))}
        <button
          type="button"
          className="sunday-panel-newtab"
          onClick={newTab}
          title="New terminal"
          aria-label="New terminal"
        >
          <PlusIcon />
        </button>
      </div>

      <div className="sunday-panel-body">
        {panel.tabs.length === 0 ? (
          <div className="sunday-panel-empty">
            <p>No terminal sessions open.</p>
            <button type="button" className="sunday-btn" onClick={newTab}>
              New terminal
            </button>
          </div>
        ) : (
          panel.tabs.map((t) => (
            <div
              key={t.id}
              className="sunday-panel-term"
              style={{ display: t.id === panel.activeId ? 'flex' : 'none' }}
            >
              <Terminal
                id={t.id}
                cwd={t.cwd ?? cwd}
                active={t.id === panel.activeId && open && view === 'terminal'}
                initialCommand={t.initialCommand}
                notice={t.notice}
                noticeAction={t.noticeAction}
                previewOnServer={t.previewOnServer}
              />
            </div>
          ))
        )}
      </div>
      </div>
    </div>
  );
}
