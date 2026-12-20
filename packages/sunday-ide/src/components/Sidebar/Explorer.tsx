/**
 * Sunday Explorer — custom file tree. Lazy-loaded directories, inline
 * create/rename, context menu, live refresh on fs changes.
 * Nothing here comes from VS Code.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useIde } from '../../state/ideStore';
import { TimelineSection } from './TimelineSection';
import { fileService, FsEntry } from '../../services/fileService';
import { currentSettings } from '../../services/settingsService';
import { binName, confirmAction } from '../../services/confirmDialog';
import { useSetting } from '../../services/useSetting';
import { isExcluded, parseExcludes } from '../../services/globExclude';
import { badgeForFile } from '../../services/languageMap';
import {
  ExplorerIcon,
  ChevronRight,
  ChevronDown,
  PlusIcon,
  FolderPlusIcon,
  RefreshIcon,
} from '../icons';

interface TreeNode {
  path: string;
  name: string;
  isDirectory: boolean;
  /** A workspace folder's own row (multi-root only). */
  root?: boolean;
}

function joinPath(dir: string, name: string): string {
  return dir.replace(/[/\\]$/, '') + '/' + name;
}

/** The workspace folder that holds a path (the longest that contains it). */
export function rootOf(roots: string[], p: string): string | null {
  const norm = (s: string) => s.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  const target = norm(p);
  let best: string | null = null;
  for (const r of roots) {
    const nr = norm(r);
    if ((target === nr || target.startsWith(`${nr}/`)) && (!best || nr.length > norm(best).length)) best = r;
  }
  return best;
}

function parentDir(p: string): string {
  const idx = Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\'));
  return idx === -1 ? p : p.slice(0, idx);
}

export function Explorer() {
  const { state, dispatch } = useIde();
  const [children, setChildren] = useState<Map<string, TreeNode[]>>(new Map());
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [selected, setSelected] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [creating, setCreating] = useState<{ dir: string; kind: 'file' | 'dir' } | null>(null);
  const [ctx, setCtx] = useState<{ x: number; y: number; node: TreeNode | null } | null>(null);
  // files.exclude: globs hidden from the tree (Settings > Files).
  const excludeText = useSetting('filesExclude');
  // Every workspace folder: the primary one first (multi-root when more).
  const roots = state.rootFolder ? [state.rootFolder, ...state.workspace.extraFolders] : [];
  const rootsKey = roots.join('\n');
  const multiRoot = roots.length > 1;
  const rootsRef = useRef(roots);
  rootsRef.current = roots;
  const excludeRef = useRef({ roots, globs: parseExcludes(excludeText) });
  excludeRef.current = { roots, globs: parseExcludes(excludeText) };
  const refreshTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const loadDir = useCallback(async (dirPath: string) => {
    try {
      const entries: FsEntry[] = await fileService.readDir(dirPath);
      setChildren((prev) => {
        const next = new Map(prev);
        next.set(
          dirPath,
          entries
            .filter((e) => !isExcluded(rootOf(excludeRef.current.roots, e.path) ?? '', e.path, excludeRef.current.globs))
            .map((e) => ({ path: e.path, name: e.name, isDirectory: e.isDirectory })),
        );
        return next;
      });
    } catch (err) {
      console.error('readDir failed', dirPath, err);
    }
  }, []);

  // A changed exclude list shows or hides entries at once.
  const expandedRef = useRef(expanded);
  expandedRef.current = expanded;
  useEffect(() => {
    rootsRef.current.forEach((r) => void loadDir(r));
    expandedRef.current.forEach((p) => void loadDir(p));
  }, [excludeText]);

  // (re)load root when folder changes
  useEffect(() => {
    setChildren(new Map());
    setExpanded(new Set());
    setSelected(null);
    if (state.rootFolder) void loadDir(state.rootFolder);
  }, [state.rootFolder, loadDir]);

  // Multi-root: every folder is loaded and starts open, as in VS Code.
  useEffect(() => {
    const list = rootsRef.current;
    if (list.length < 2) return;
    list.forEach((r) => void loadDir(r));
    setExpanded((prev) => {
      const next = new Set(prev);
      list.forEach((r) => next.add(r));
      return next;
    });
  }, [rootsKey, loadDir]);

  // live refresh on fs changes (debounced)
  useEffect(() => {
    if (!state.rootFolder) return;
    const off = (() => {
      try {
        return fileService.onFsChanged(() => {
          if (refreshTimer.current) clearTimeout(refreshTimer.current);
          refreshTimer.current = setTimeout(() => {
            rootsRef.current.forEach((r) => void loadDir(r));
            setExpanded((prev) => {
              prev.forEach((p) => void loadDir(p));
              return new Set(prev);
            });
          }, 400);
        });
      } catch {
        return () => undefined;
      }
    })();
    return () => {
      off();
      if (refreshTimer.current) clearTimeout(refreshTimer.current);
    };
  }, [state.rootFolder, loadDir]);

  // "New File" requested from the title bar
  useEffect(() => {
    const handler = () => {
      const dir = selected && children.get(selected)?.[0]?.isDirectory !== undefined && isDirPath(selected)
        ? selected
        : state.rootFolder;
      if (dir) {
        setExpanded((prev) => new Set(prev).add(dir));
        void loadDir(dir).then(() => setCreating({ dir, kind: 'file' }));
      }
    };
    window.addEventListener('sunday:new-file', handler);
    return () => window.removeEventListener('sunday:new-file', handler);
  }, [selected, children, state.rootFolder, loadDir]);

  const isDirPath = (p: string): boolean => {
    if (roots.includes(p)) return true;
    for (const nodes of children.values()) {
      const n = nodes.find((x) => x.path === p);
      if (n) return n.isDirectory;
    }
    return false;
  };

  const toggleDir = (node: TreeNode) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(node.path)) next.delete(node.path);
      else {
        next.add(node.path);
        if (!children.has(node.path)) void loadDir(node.path);
      }
      return next;
    });
  };

  const openNode = (node: TreeNode) => {
    setSelected(node.path);
    if (node.isDirectory) toggleDir(node);
    else dispatch({ type: 'OPEN_FILE', path: node.path });
  };

  const submitCreate = async (name: string) => {
    if (!creating) return;
    const trimmed = name.trim();
    setCreating(null);
    if (!trimmed) return;
    const target = joinPath(creating.dir, trimmed);
    try {
      if (creating.kind === 'file') {
        await fileService.createFile(target);
        await loadDir(creating.dir);
        dispatch({ type: 'OPEN_FILE', path: target });
      } else {
        await fileService.createDir(target);
        await loadDir(creating.dir);
        setExpanded((prev) => new Set(prev).add(target));
      }
    } catch (err) {
      console.error('create failed', err);
    }
  };

  const submitRename = async (node: TreeNode, name: string) => {
    setRenaming(null);
    const trimmed = name.trim();
    if (!trimmed || trimmed === node.name) return;
    const target = joinPath(parentDir(node.path), trimmed);
    try {
      await fileService.renamePath(node.path, target);
      if (node.isDirectory) {
        setExpanded((prev) => {
          const next = new Set<string>();
          prev.forEach((p) => next.add(p === node.path ? target : p));
          return next;
        });
      } else {
        dispatch({ type: 'RENAME_FILE', oldPath: node.path, newPath: target });
      }
      await loadDir(parentDir(node.path));
      setSelected(target);
    } catch (err) {
      console.error('rename failed', err);
    }
  };

  /** The tree node for a path, from the loaded rows. */
  const findNode = (path: string): TreeNode | undefined => {
    for (const list of children.values()) {
      const hit = list.find((n) => n.path === path);
      if (hit) return hit;
    }
    return undefined;
  };

  const deleteNode = async (node: TreeNode) => {
    setCtx(null);
    const bin = binName();
    if (
      currentSettings().explorerConfirmDelete &&
      !(await confirmAction({
        message: `Are you sure you want to delete '${node.name}'?`,
        detail: `You can restore it from the ${bin}.`,
        confirm: `Move to ${bin}`,
      }))
    )
      return;
    try {
      const r = await fileService.deletePath(node.path);
      if (!r.ok) {
        const why = r.error ? ` (${r.error})` : '';
        if (
          !(await confirmAction({
            message: `'${node.name}' could not be moved to the ${bin}${why}.`,
            detail: 'Delete it permanently? This cannot be undone.',
            confirm: 'Delete Permanently',
          }))
        )
          return;
        await fileService.deletePath(node.path, { permanent: true });
      }
      const inside = (p: string): boolean => {
        const a = p.replace(/\\/g, '/');
        const b = node.path.replace(/\\/g, '/');
        return a === b || a.startsWith(`${b}/`);
      };
      state.openFiles.forEach((f) => {
        if (inside(f.path)) {
          dispatch({ type: 'CLOSE_FILE', path: f.path });
        }
      });
      await loadDir(parentDir(node.path));
    } catch (err) {
      console.error('delete failed', err);
    }
  };

  const openFolder = async () => {
    try {
      const folder = await fileService.openFolder();
      if (folder) {
        dispatch({ type: 'SET_ROOT', folder });
        dispatch({ type: 'ADD_RECENT', folder });
        void fileService.watchStart(folder).catch(() => undefined);
        const branch = await fileService.gitBranch(folder).catch(() => null);
        dispatch({ type: 'SET_BRANCH', branch });
      }
    } catch (err) {
      console.error('open folder failed', err);
    }
  };

  if (!state.rootFolder) {
    return (
      <div className="sunday-explorer-body">
        <div className="sunday-empty-state">
          <div style={{ fontSize: 14, color: 'var(--sunday-fg-dim)' }}>No folder open</div>
          {/* The welcome page already offers Open Folder; repeat it here only
              when an editor tab hides that page. */}
          {state.openFiles.length > 0 && (
            <button className="sunday-btn" onClick={() => void openFolder()}>
              Open Folder
            </button>
          )}
        </div>
      </div>
    );
  }

  const rootNodes: TreeNode[] = multiRoot
    ? roots.map((r) => ({ path: r, name: state.workspace.names[r] ?? r.replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? r, isDirectory: true, root: true }))
    : (children.get(state.rootFolder) ?? []);
  // Where the header's New File / New Folder go.
  const newTarget = (): string => {
    const primary = state.rootFolder as string;
    if (!multiRoot) return primary;
    if (selected && isDirPath(selected)) return selected;
    return (selected && rootOf(roots, selected)) ?? primary;
  };

  return (
    <>
      <div className="sunday-sidebar-header">
        <span className="title">EXPLORER</span>
        <div className="sunday-icon-actions">
          <button
            className="sunday-icon-btn"
            title="New file"
            onClick={() => {
              const dir = newTarget();
              setExpanded((p) => new Set(p).add(dir));
              setCreating({ dir, kind: 'file' });
            }}
          >
            <PlusIcon />
          </button>
          <button
            className="sunday-icon-btn"
            title="New folder"
            onClick={() => {
              const dir = newTarget();
              setExpanded((p) => new Set(p).add(dir));
              setCreating({ dir, kind: 'dir' });
            }}
          >
            <FolderPlusIcon />
          </button>
          <button
            className="sunday-icon-btn"
            title="Refresh"
            onClick={() => {
              roots.forEach((r) => void loadDir(r));
              expanded.forEach((p) => void loadDir(p));
            }}
          >
            <RefreshIcon />
          </button>
          <button className="sunday-icon-btn" title="Open folder" onClick={() => void openFolder()}>
            <ExplorerIcon size={16} />
          </button>
        </div>
      </div>
      <div
        className="sunday-explorer-body"
        tabIndex={-1}
        onClick={() => setCtx(null)}
        onKeyDown={(e) => {
          // F2 renames and Delete deletes the selected row, as in VS Code.
          if (e.target instanceof HTMLInputElement || !selected) return;
          if (e.key !== 'F2' && e.key !== 'Delete') return;
          const node = findNode(selected);
          if (!node) return;
          e.preventDefault();
          if (e.key === 'F2') setRenaming(node.path);
          else void deleteNode(node);
        }}
      >
        {/* The root folder has no row of its own: a new file or folder at the
            top level gets its name box here. */}
        {!multiRoot && creating && creating.dir === state.rootFolder && (
          <div style={{ paddingLeft: 8, paddingRight: 8, paddingBottom: 4 }}>
            <InlineInput
              initial=""
              placeholder={creating.kind === 'file' ? 'File name…' : 'Folder name…'}
              onSubmit={submitCreate}
              onCancel={() => setCreating(null)}
            />
          </div>
        )}
        {rootNodes.map((n) => (
          <TreeRow
            key={n.path}
            node={n}
            depth={0}
            children={children}
            expanded={expanded}
            selected={selected}
            renaming={renaming}
            creating={creating}
            onOpen={openNode}
            onToggle={toggleDir}
            onContext={(e, node) => {
              e.preventDefault();
              e.stopPropagation();
              setSelected(node.path);
              setCtx({ x: e.clientX, y: e.clientY, node });
            }}
            onSubmitRename={submitRename}
            onSubmitCreate={submitCreate}
            onCancelInline={() => {
              setRenaming(null);
              setCreating(null);
            }}
          />
        ))}
      </div>
      {ctx && (
        <div
          className="sunday-ctx"
          style={{ left: Math.min(ctx.x, window.innerWidth - 230), top: Math.min(ctx.y, window.innerHeight - 220) }}
          onClick={(e) => e.stopPropagation()}
        >
          <button
            onClick={() => {
              const dir = ctx.node && ctx.node.isDirectory ? ctx.node.path : parentDir(ctx.node?.path ?? (state.rootFolder as string));
              setCtx(null);
              if (ctx.node?.isDirectory) setExpanded((p) => new Set(p).add(ctx.node!.path));
              setCreating({ dir, kind: 'file' });
            }}
          >
            New File
          </button>
          <button
            onClick={() => {
              const dir = ctx.node && ctx.node.isDirectory ? ctx.node.path : parentDir(ctx.node?.path ?? (state.rootFolder as string));
              setCtx(null);
              if (ctx.node?.isDirectory) setExpanded((p) => new Set(p).add(ctx.node!.path));
              setCreating({ dir, kind: 'dir' });
            }}
          >
            New Folder
          </button>
          {ctx.node?.root && (
            <>
              <hr />
              <button
                onClick={() => {
                  const folder = ctx.node!.path;
                  setCtx(null);
                  window.dispatchEvent(new CustomEvent('sunday:workspace-remove-folder', { detail: folder }));
                }}
              >
                Remove Folder from Workspace
              </button>
            </>
          )}
          {ctx.node && !ctx.node.root && (
            <>
              <hr />
              <button onClick={() => { setCtx(null); setRenaming(ctx.node!.path); }}>Rename</button>
              <button className="danger" onClick={() => void deleteNode(ctx.node!)}>
                Delete
              </button>
            </>
          )}
        </div>
      )}
      {/* Commits that changed the open file (saved files only). */}
      <TimelineSection filePath={state.activePath && /^([A-Za-z]:[\\/]|\/)/.test(state.activePath) ? state.activePath : null} />
    </>
  );
}

function InlineInput({
  initial,
  placeholder,
  onSubmit,
  onCancel,
}: {
  initial: string;
  placeholder: string;
  onSubmit: (v: string) => void;
  onCancel: () => void;
}) {
  const [value, setValue] = useState(initial);
  return (
    <input
      className="sunday-tree-rename"
      autoFocus
      placeholder={placeholder}
      value={value}
      onChange={(e) => setValue(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') onSubmit(value);
        else if (e.key === 'Escape') onCancel();
        e.stopPropagation();
      }}
      onBlur={() => onSubmit(value)}
      onClick={(e) => e.stopPropagation()}
    />
  );
}

function TreeRow({
  node,
  depth,
  children,
  expanded,
  selected,
  renaming,
  creating,
  onOpen,
  onToggle,
  onContext,
  onSubmitRename,
  onSubmitCreate,
  onCancelInline,
}: {
  node: TreeNode;
  depth: number;
  children: Map<string, TreeNode[]>;
  expanded: Set<string>;
  selected: string | null;
  renaming: string | null;
  creating: { dir: string; kind: 'file' | 'dir' } | null;
  onOpen: (n: TreeNode) => void;
  onToggle: (n: TreeNode) => void;
  onContext: (e: React.MouseEvent, n: TreeNode) => void;
  onSubmitRename: (n: TreeNode, v: string) => void;
  onSubmitCreate: (v: string) => void;
  onCancelInline: () => void;
}) {
  const isOpen = expanded.has(node.path);
  const kids = children.get(node.path) ?? [];
  const showCreateHere = creating?.dir === node.path && isOpen;

  return (
    <div>
      <div
        className={`sunday-tree-row${node.root ? ' root' : ''}${selected === node.path ? ' selected' : ''}`}
        style={{ paddingLeft: 8 + depth * 16 }}
        onClick={() => onOpen(node)}
        onContextMenu={(e) => onContext(e, node)}
        title={node.path}
      >
        <span
          className="chevron"
          onClick={(e) => {
            e.stopPropagation();
            if (node.isDirectory) onToggle(node);
          }}
        >
          {node.isDirectory ? (isOpen ? <ChevronDown /> : <ChevronRight />) : null}
        </span>
        {node.isDirectory ? (
          <ExplorerIcon size={15} color="var(--sunday-accent)" />
        ) : (
          <span className="file-badge">{badgeForFile(node.name)}</span>
        )}
        {renaming === node.path ? (
          <InlineInput
            initial={node.name}
            placeholder="Rename…"
            onSubmit={(v) => onSubmitRename(node, v)}
            onCancel={onCancelInline}
          />
        ) : (
          <span className="name">{node.name}</span>
        )}
      </div>
      {showCreateHere && (
        <div style={{ paddingLeft: 8 + (depth + 1) * 16, paddingRight: 8, paddingBottom: 4 }}>
          <InlineInput
            initial=""
            placeholder={creating.kind === 'file' ? 'File name…' : 'Folder name…'}
            onSubmit={onSubmitCreate}
            onCancel={onCancelInline}
          />
        </div>
      )}
      {node.isDirectory &&
        isOpen &&
        kids.map((k) => (
          <TreeRow
            key={k.path}
            node={k}
            depth={depth + 1}
            children={children}
            expanded={expanded}
            selected={selected}
            renaming={renaming}
            creating={creating}
            onOpen={onOpen}
            onToggle={onToggle}
            onContext={onContext}
            onSubmitRename={onSubmitRename}
            onSubmitCreate={onSubmitCreate}
            onCancelInline={onCancelInline}
          />
        ))}
    </div>
  );
}
