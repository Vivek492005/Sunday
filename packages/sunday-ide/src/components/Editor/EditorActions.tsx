/**
 * The Run button at the right of the editor tabs. For code: Run File (and
 * Debug for JavaScript, TypeScript and Python). For an HTML page: Go Live in
 * Sunday Preview, or in the browser. For a page or component of a project
 * with a dev server (Vite, Next…): Run Dev Server. Shown only for files it
 * can run (runChoices decides).
 */
import { useEffect, useRef, useState } from 'react';
import { ChevronDown, PlayIcon, PreviewIcon } from '../icons';
import { runAction } from '../../services/workbench';
import { canDebug, canRun } from '../../services/runTargets';
import { runChoices } from './runChoices';
import { LIVE_CHANGED_EVENT, isWebPage } from '../../services/liveService';
import { needsDevServer, provisionalProject } from '../../services/webFiles';
import { keysFor } from '../../services/keybindings';

interface Props {
  file: { path: string; name: string; language: string } | null;
  /** The open folder: a file's project is looked for up to it. */
  root?: string | null;
}

/** The project a page or component belongs to, when it has a dev server. */
interface DevServer {
  /** The project's folder (where its package.json is). */
  dir: string;
  command: string;
  name: string;
  tool: string;
}

export function EditorActions({ file, root = null }: Props) {
  const [open, setOpen] = useState(false);
  const [live, setLive] = useState(false);
  // The last lookup: which file it was for, and the project found (null: none).
  const [lookup, setLookup] = useState<{ path: string; project: DevServer | null } | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const filePath = file?.path ?? null;

  // Pages and components (index.html, .tsx, .jsx, .vue, .svelte) of a project
  // with a dev tool run through its dev server.
  useEffect(() => {
    if (!filePath || !needsDevServer(filePath)) return;
    let current = true;
    void window.sunday?.run
      ?.webProject?.(filePath, root)
      .then((p) => {
        if (current) setLookup({ path: filePath, project: p ? { dir: p.dir, command: p.command, name: p.name, tool: p.tool } : null });
      })
      .catch(() => undefined);
    return () => {
      current = false;
    };
  }, [filePath, root]);

  useEffect(() => {
    void window.sunday?.live
      ?.status()
      .then((s) => setLive(!!s?.running))
      .catch(() => undefined);
    const onLive = (e: Event) => setLive(!!(e as CustomEvent<{ running: boolean }>).detail?.running);
    window.addEventListener(LIVE_CHANGED_EVENT, onLive);
    return () => window.removeEventListener(LIVE_CHANGED_EVENT, onLive);
  }, []);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  if (!file) return null;
  const web = isWebPage(file.language, file.path);
  // This file's own answer once it is in; until then, the last project when
  // the file is inside it (no flash of "Go Live" between a project's pages).
  const project = lookup && lookup.path === file.path ? lookup.project : provisionalProject(lookup?.project ?? null, file.path);
  const choices = runChoices({
    web,
    runnable: canRun(file.language),
    debuggable: canDebug(file.language),
    devServer: project,
    liveRunning: live,
  });
  if (!choices) return null;

  const withKeys = (text: string, action: string) => {
    const k = keysFor(action);
    return k ? `${text} (${k})` : text;
  };
  const primary = {
    ...choices.primary,
    title:
      choices.kind === 'devServer' && project
        ? `Run Dev Server: ${project.command} in ${project.name} (${project.tool}), then preview it in Sunday`
        : choices.kind === 'page'
          ? withKeys(`Go Live: preview ${file.name} in Sunday, reloading on save`, 'live.preview')
          : withKeys(`Run ${file.name} in a terminal`, 'run.file'),
    icon: choices.kind === 'code' ? <PlayIcon size={14} /> : <PreviewIcon size={15} />,
  };
  const items = choices.menu.map((m) => ({ ...m, keys: keysFor(m.action) }));

  return (
    <div className="sunday-editor-actions" ref={rootRef} data-run-target={choices.kind === 'devServer' ? 'dev-server' : choices.kind}>
      <button type="button" className="sunday-run-btn" title={primary.title} aria-label={primary.title} onClick={() => runAction(primary.action)}>
        {primary.icon}
        <span>{primary.label}</span>
      </button>
      <button
        type="button"
        className="sunday-run-more"
        title="More run options"
        aria-label="More run options"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        <ChevronDown size={14} />
      </button>
      {open && (
        <div className="sunday-run-menu" role="menu">
          {items.map((it) => (
            <button
              key={it.action}
              type="button"
              role="menuitem"
              onClick={() => {
                setOpen(false);
                runAction(it.action);
              }}
            >
              <span>{it.label}</span>
              {it.keys && <span className="kbd">{it.keys}</span>}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
