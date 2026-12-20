/**
 * Sunday IDE global UI state — plain React context + reducer.
 * Owns: open folder, open tabs, active file, sidebar visibility,
 * cursor position, git branch. Editor content lives in Monaco models.
 */
import React, { createContext, useContext, useMemo, useReducer } from 'react';
import { baseName, languageForFile } from '../services/languageMap';
import { samePath } from '../services/externalChange';

export interface OpenFile {
  path: string;
  name: string;
  language: string;
  dirty: boolean;
}

export type RailView = 'explorer' | 'search' | 'source' | 'agent' | 'missions' | 'extensions' | 'debug' | 'testing' | 'ops';

interface IdeState {
  /** The primary folder: features that work on one folder use this one. */
  rootFolder: string | null;
  /**
   * A multi-root workspace: more folders after the primary one, the
   * .code-workspace file they came from (or were saved to), display names.
   */
  workspace: { file: string | null; extraFolders: string[]; names: Record<string, string> };
  openFiles: OpenFile[];
  activePath: string | null;
  railView: RailView;
  sidebarVisible: boolean;
  branch: string | null;
  cursor: { line: number; column: number };
  recentFolders: string[];
  settingsOpen: boolean;
  importOpen: boolean;
}

type Action =
  | { type: 'SET_ROOT'; folder: string | null }
  /** Open a workspace: folders[0] becomes the primary folder. */
  | { type: 'SET_WORKSPACE'; file: string | null; folders: string[]; names?: Record<string, string> }
  | { type: 'ADD_FOLDER'; folder: string }
  | { type: 'REMOVE_FOLDER'; folder: string }
  | { type: 'SET_WORKSPACE_FILE'; file: string | null }
  /** background: add the tab without switching to it (an edit landed in that file). */
  | { type: 'OPEN_FILE'; path: string; background?: boolean }
  | { type: 'CLOSE_FILE'; path: string }
  | { type: 'SET_ACTIVE'; path: string | null }
  | { type: 'SET_DIRTY'; path: string; dirty: boolean }
  /** Change Language Mode: the tab keeps this language until it is closed. */
  | { type: 'SET_LANGUAGE'; path: string; language: string }
  | { type: 'RENAME_FILE'; oldPath: string; newPath: string }
  | { type: 'SET_RAIL_VIEW'; view: RailView }
  | { type: 'TOGGLE_SIDEBAR' }
  | { type: 'SET_BRANCH'; branch: string | null }
  | { type: 'SET_CURSOR'; line: number; column: number }
  | { type: 'ADD_RECENT'; folder: string }
  | { type: 'SET_SETTINGS_OPEN'; open: boolean }
  | { type: 'SET_IMPORT_OPEN'; open: boolean };

const NO_WORKSPACE: IdeState['workspace'] = { file: null, extraFolders: [], names: {} };

const initialState: IdeState = {
  rootFolder: null,
  workspace: NO_WORKSPACE,
  openFiles: [],
  activePath: null,
  railView: 'explorer',
  sidebarVisible: true,
  branch: null,
  cursor: { line: 1, column: 1 },
  recentFolders: loadRecent(),
  settingsOpen: false,
  importOpen: false,
};

function loadRecent(): string[] {
  try {
    const raw = localStorage.getItem('sunday.recentFolders');
    if (raw) return JSON.parse(raw) as string[];
  } catch {
    // corrupted storage — start fresh
  }
  return [];
}

function persistRecent(folders: string[]): void {
  try {
    localStorage.setItem('sunday.recentFolders', JSON.stringify(folders.slice(0, 8)));
  } catch {
    // storage full/blocked — non-fatal
  }
}

function reducer(state: IdeState, action: Action): IdeState {
  switch (action.type) {
    case 'SET_ROOT':
      return { ...state, rootFolder: action.folder, workspace: NO_WORKSPACE, branch: null };
    case 'SET_WORKSPACE': {
      const folders = action.folders.filter((f, i) => action.folders.findIndex((g) => samePath(g, f)) === i);
      return {
        ...state,
        rootFolder: folders[0] ?? null,
        workspace: { file: action.file, extraFolders: folders.slice(1), names: action.names ?? {} },
        branch: samePath(folders[0] ?? '', state.rootFolder ?? '') ? state.branch : null,
      };
    }
    case 'ADD_FOLDER': {
      if (!state.rootFolder) return { ...state, rootFolder: action.folder, workspace: NO_WORKSPACE, branch: null };
      if ([state.rootFolder, ...state.workspace.extraFolders].some((f) => samePath(f, action.folder))) return state;
      return { ...state, workspace: { ...state.workspace, extraFolders: [...state.workspace.extraFolders, action.folder] } };
    }
    case 'REMOVE_FOLDER': {
      const extra = state.workspace.extraFolders;
      if (state.rootFolder && samePath(state.rootFolder, action.folder)) {
        // The next folder becomes the primary one.
        return { ...state, rootFolder: extra[0] ?? null, workspace: { ...state.workspace, extraFolders: extra.slice(1) }, branch: null };
      }
      return { ...state, workspace: { ...state.workspace, extraFolders: extra.filter((f) => !samePath(f, action.folder)) } };
    }
    case 'SET_WORKSPACE_FILE':
      return { ...state, workspace: { ...state.workspace, file: action.file } };
    case 'OPEN_FILE': {
      // One tab per file: `C:\p\a.ts`, `c:/p/a.ts` and `C:\p/a.ts` (the
      // Explorer, the debugger and the language server spell paths
      // differently) are the same file. Two tabs would share one text model,
      // and closing either would break the other.
      const existing = state.openFiles.find((f) => samePath(f.path, action.path));
      const path = existing?.path ?? action.path;
      const files = existing
        ? state.openFiles
        : [
            ...state.openFiles,
            {
              path,
              name: baseName(path),
              language: languageForFile(path),
              dirty: false,
            },
          ];
      const activePath = action.background && state.activePath ? state.activePath : path;
      return { ...state, openFiles: files, activePath };
    }
    case 'CLOSE_FILE': {
      const files = state.openFiles.filter((f) => !samePath(f.path, action.path));
      const activePath =
        state.activePath && samePath(state.activePath, action.path)
          ? (files[files.length - 1]?.path ?? null)
          : state.activePath;
      return { ...state, openFiles: files, activePath };
    }
    case 'SET_ACTIVE': {
      const open = action.path ? state.openFiles.find((f) => samePath(f.path, action.path!)) : undefined;
      return { ...state, activePath: open?.path ?? action.path };
    }
    case 'SET_LANGUAGE':
      return {
        ...state,
        openFiles: state.openFiles.map((f) => (f.path === action.path ? { ...f, language: action.language } : f)),
      };
    case 'SET_DIRTY':
      return {
        ...state,
        openFiles: state.openFiles.map((f) =>
          f.path === action.path ? { ...f, dirty: action.dirty } : f,
        ),
      };
    case 'RENAME_FILE':
      return {
        ...state,
        openFiles: state.openFiles.map((f) =>
          f.path === action.oldPath
            ? {
                ...f,
                path: action.newPath,
                name: baseName(action.newPath),
                language: languageForFile(action.newPath),
              }
            : f,
        ),
        activePath: state.activePath === action.oldPath ? action.newPath : state.activePath,
      };
    case 'SET_RAIL_VIEW':
      return { ...state, railView: action.view, sidebarVisible: true };
    case 'TOGGLE_SIDEBAR':
      return { ...state, sidebarVisible: !state.sidebarVisible };
    case 'SET_BRANCH':
      return { ...state, branch: action.branch };
    case 'SET_CURSOR':
      return { ...state, cursor: { line: action.line, column: action.column } };
    case 'SET_SETTINGS_OPEN':
      return { ...state, settingsOpen: action.open };
    case 'SET_IMPORT_OPEN':
      return { ...state, importOpen: action.open };
    case 'ADD_RECENT': {
      const folders = [action.folder, ...state.recentFolders.filter((f) => f !== action.folder)].slice(0, 8);
      persistRecent(folders);
      return { ...state, recentFolders: folders };
    }
    default:
      return state;
  }
}

const IdeContext = createContext<{ state: IdeState; dispatch: React.Dispatch<Action> } | null>(null);

export function IdeProvider({ children }: { children: React.ReactNode }) {
  const [state, dispatch] = useReducer(reducer, initialState);
  const value = useMemo(() => ({ state, dispatch }), [state]);
  return <IdeContext.Provider value={value}>{children}</IdeContext.Provider>;
}

export function useIde(): { state: IdeState; dispatch: React.Dispatch<Action> } {
  const ctx = useContext(IdeContext);
  if (!ctx) throw new Error('useIde must be used inside IdeProvider');
  return ctx;
}

/** For tests. */
export { reducer as ideReducer, initialState as initialIdeState };
