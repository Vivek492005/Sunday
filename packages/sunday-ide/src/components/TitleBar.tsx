/**
 * Sunday's own title bar — frameless window chrome.
 * Sun logo + wordmark, custom dropdown menus, custom window controls.
 */
import React, { useEffect, useRef, useState } from 'react';
import { useIde } from '../state/ideStore';
import { windowControls } from '../services/fileService';
import { workspaceTitle } from '../services/workspaceFile';
import { SunLogo, MinIcon, MaxIcon, RestoreIcon, XIcon, ChatIcon } from './icons';
import { AccountChip } from './Account/AccountChip';
import { UpdateButton } from './Update/UpdateDialog';
import { keysFor } from '../services/keybindings';
import { runAction } from '../services/workbench';
import { currentSettings } from '../services/settingsService';

interface MenuEntry {
  label: string;
  kbd?: string;
  action?: () => void;
  separator?: boolean;
  /** Shows a check mark (toggles like Auto Save, Minimap). */
  checked?: boolean;
}

export function TitleBar() {
  const { state } = useIde();
  const [openMenu, setOpenMenu] = useState<string | null>(null);
  const [maximized, setMaximized] = useState(false);
  const barRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (barRef.current && !barRef.current.contains(e.target as Node)) setOpenMenu(null);
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, []);

  useEffect(() => {
    void windowControls.isMaximized().then(setMaximized).catch(() => undefined);
  }, []);

  // Every item runs a workbench action (App.tsx), and its shortcut comes
  // from the same table the key handler uses, so menu and key always agree.
  const act = (label: string, action: string, extra: Partial<MenuEntry> = {}): MenuEntry => ({
    label,
    kbd: keysFor(action),
    action: () => runAction(action),
    ...extra,
  });
  const sep: MenuEntry = { separator: true, label: '' };
  const autoSave = currentSettings().autoSave;
  const menus: Record<string, MenuEntry[]> = {
    File: [
      act('New File', 'file.newFile'),
      sep,
      act('Open File…', 'file.openFile'),
      act('Open Folder…', 'file.openFolder'),
      act('Open Workspace from File…', 'file.openWorkspace'),
      sep,
      act('Add Folder to Workspace…', 'file.addFolder'),
      act('Save Workspace As…', 'file.saveWorkspaceAs'),
      sep,
      act('Save', 'file.save'),
      act('Save As…', 'file.saveAs'),
      act('Save All', 'file.saveAll'),
      act('Auto Save', 'file.toggleAutoSave', { checked: autoSave }),
      sep,
      act('Import from Claude / Cursor / VS Code…', 'file.import'),
      act('Settings', 'view.settings'),
      act('Color Theme', 'view.theme'),
      sep,
      act('Close Editor', 'file.closeEditor'),
      act('Close Window', 'file.closeWindow'),
    ],
    Edit: [
      act('Undo', 'edit.undo'),
      act('Redo', 'edit.redo'),
      sep,
      act('Find', 'edit.find'),
      act('Replace', 'edit.replace'),
      act('Find in Files', 'view.search'),
      act('Replace in Files', 'view.searchReplace'),
      sep,
      act('Toggle Line Comment', 'edit.toggleComment'),
      act('Format Document', 'edit.format'),
      act('Rename Symbol', 'edit.rename'),
      act('Quick Fix…', 'edit.quickFix'),
    ],
    Selection: [
      act('Select All', 'sel.selectAll'),
      act('Expand Selection', 'sel.expand'),
      act('Add Cursor Below', 'sel.addCursorBelow'),
      act('Copy Line Down', 'sel.copyLineDown'),
    ],
    View: [
      act('Command Palette…', 'view.palette'),
      sep,
      act('Explorer', 'view.explorer'),
      act('Search', 'view.search'),
      act('Source Control', 'view.source'),
      act('Run and Debug', 'view.debug'),
      act('Extensions', 'view.extensions'),
      act('Agent', 'view.agent'),
      act('Sunday Chat', 'chat.open'),
      act('Mission Control', 'view.missions'),
      act('Sunday Ops', 'view.ops'),
      sep,
      act('Problems', 'view.problems'),
      act('Git Graph', 'view.gitGraph'),
      act('Terminal', 'view.terminal'),
      act('Toggle Sidebar', 'view.sidebar'),
      sep,
      act('Zoom In', 'view.zoomIn'),
      act('Zoom Out', 'view.zoomOut'),
      act('Reset Zoom', 'view.zoomReset'),
      sep,
      act('Minimap', 'view.minimap', { checked: currentSettings().editorMinimap !== false }),
      act('Word Wrap', 'view.wordWrap', { checked: currentSettings().editorWordWrap }),
    ],
    Go: [
      act('Go to File…', 'go.file'),
      act('Go to Line…', 'go.line'),
      act('Go to Symbol in File…', 'go.symbol'),
      sep,
      act('Go to Definition', 'go.definition'),
      act('Go to References', 'go.references'),
    ],
    Run: [
      act('Start Debugging', 'run.debug'),
      act('Run Without Debugging', 'run.noDebug'),
      act('Run File', 'run.file'),
      act('Run Dev Server', 'run.devServer'),
      act('Go Live (Preview Page)', 'live.preview'),
      act('Open Page in Browser', 'live.browser'),
      act('Open URL in Preview…', 'preview.url'),
      sep,
      act('Run Build Task', 'run.buildTask'),
      act('Run Task…', 'run.task'),
    ],
    Terminal: [act('New Terminal', 'terminal.new'), act('Toggle Terminal', 'view.terminal')],
    Help: [
      act('Keyboard Shortcuts', 'help.shortcuts'),
      act('Change Language Mode', 'lang.change'),
      sep,
      act('Toggle Developer Tools', 'help.devtools'),
      act('Sunday on GitHub', 'help.github'),
      act('Third-Party Notices', 'help.notices'),
      act('About Sunday', 'help.about'),
    ],
  };

  const toggleMax = async () => {
    await windowControls.maximize();
    const m = await windowControls.isMaximized().catch(() => false);
    setMaximized(m);
  };

  return (
    <div className="sunday-titlebar" ref={barRef}>
      <div className="brand">
        <SunLogo size={22} />
        <div className="wordmark">
          Sun<span>day</span>
        </div>
      </div>
      {state.rootFolder && (
        <div className="folder-name">
          {workspaceTitle(state.workspace.file, [state.rootFolder, ...state.workspace.extraFolders])}
        </div>
      )}

      <div className="sunday-menus">
        {Object.keys(menus).map((name) => (
          <div key={name} className={`sunday-menu-item${openMenu === name ? ' open' : ''}`}>
            <button
              onClick={() => setOpenMenu(openMenu === name ? null : name)}
              onMouseEnter={() => openMenu && setOpenMenu(name)}
            >
              {name}
            </button>
            {openMenu === name && (
              <div className="sunday-menu-dropdown">
                {menus[name].map((entry, i) =>
                  entry.separator ? (
                    <hr key={i} />
                  ) : (
                    <button
                      key={i}
                      role={entry.checked === undefined ? 'menuitem' : 'menuitemcheckbox'}
                      aria-checked={entry.checked}
                      data-menu-label={entry.label}
                      onClick={() => {
                        setOpenMenu(null);
                        entry.action?.();
                      }}
                    >
                      <span>
                        <span className="sunday-menu-check" aria-hidden="true">
                          {entry.checked ? '✓' : ''}
                        </span>
                        {entry.label}
                      </span>
                      {entry.kbd && <span className="kbd">{entry.kbd}</span>}
                    </button>
                  ),
                )}
              </div>
            )}
          </div>
        ))}
      </div>

      <div className="sunday-titlebar-actions">
        <button
          type="button"
          className="sunday-chat-open"
          title={`Sunday Chat${keysFor('chat.open') ? ` (${keysFor('chat.open')})` : ''}: a separate window for questions and writing`}
          aria-label="Open Sunday Chat"
          onClick={() => runAction('chat.open')}
        >
          <ChatIcon size={15} />
          <span>Chat</span>
        </button>
        <UpdateButton />
        <AccountChip />
      </div>

      <div className="sunday-window-controls">
        <button aria-label="Minimize" onClick={() => void windowControls.minimize()}>
          <MinIcon />
        </button>
        <button aria-label={maximized ? 'Restore' : 'Maximize'} onClick={() => void toggleMax()}>
          {maximized ? <RestoreIcon /> : <MaxIcon />}
        </button>
        <button aria-label="Close" className="close" onClick={() => void windowControls.close()}>
          <XIcon />
        </button>
      </div>
    </div>
  );
}
