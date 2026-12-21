/**
 * Sunday Search: text search across the open folder (every folder of a
 * workspace), with Match Case,
 * Match Whole Word, Use Regular Expression, files to include / exclude,
 * and Replace. Files open in the editor are replaced there (Ctrl+Z undoes
 * it); the others on disk. Nothing here comes from VS Code.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useIde } from '../../state/ideStore';
import {
  engineLabel,
  onSearchReplaceRequest,
  searchService,
  takeSearchReplaceRequest,
  type SearchResult,
} from '../../services/searchService';
import {
  expandReplacement,
  hasSearchOptions,
  queryError,
  searchRegExp,
  type SearchOptions,
} from '../../services/searchQuery';
import { openModelsHost } from '../../services/openModels';
import { samePath } from '../../services/externalChange';
import { displayPath, mergeLists, mergeReplaceResults, outermostFolders, rootOf, workspaceFolders } from '../../services/workspaceRoots';
import { ChevronDown, ChevronRight, CloseIcon, MoreIcon, ReplaceIcon } from '../icons';
import { linePieces, lineWindow } from './searchView';
import './search.css';

/** The main process returns at most this many results, 20 per file. */
const MAX_RESULTS = 200;
const MAX_PER_FILE = 20;

interface FileGroup {
  path: string;
  name: string;
  dir: string;
  matches: SearchResult[];
}

type Toggle = 'caseSensitive' | 'wholeWord' | 'regex';
const TOGGLES: { key: Toggle; title: string; keyName: string; glyph: React.ReactNode }[] = [
  { key: 'caseSensitive', title: 'Match Case', keyName: 'c', glyph: 'Aa' },
  { key: 'wholeWord', title: 'Match Whole Word', keyName: 'w', glyph: <span className="sunday-search-word-glyph">ab</span> },
  { key: 'regex', title: 'Use Regular Expression', keyName: 'r', glyph: '.*' },
];

function splitName(relPath: string): { name: string; dir: string } {
  const idx = Math.max(relPath.lastIndexOf('/'), relPath.lastIndexOf('\\'));
  if (idx === -1) return { name: relPath, dir: '' };
  return { name: relPath.slice(idx + 1), dir: relPath.slice(0, idx) };
}

function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** The matches in one result line, with what each becomes when replacing. */
function lineMatches(text: string, query: string, o: SearchOptions, replacement: string | null) {
  let re: RegExp;
  try {
    re = searchRegExp(query, o);
  } catch {
    return [];
  }
  const out: { start: number; end: number; replacement?: string }[] = [];
  for (const m of text.matchAll(re)) {
    if (!m[0].length) continue;
    const start = m.index ?? 0;
    out.push({
      start,
      end: start + m[0].length,
      replacement: replacement === null ? undefined : expandReplacement(m, text, replacement, o),
    });
    if (out.length >= 100) break;
  }
  return out;
}

function ResultLine({ text, matches }: { text: string; matches: ReturnType<typeof lineMatches> }) {
  const win = lineWindow(text, matches.length ? matches[0].start : null);
  return (
    <>
      {win.cut && <span className="sunday-search-cut">…</span>}
      {linePieces(win, matches).map((p, i) =>
        p.match ? (
          p.replacement === undefined ? (
            <span key={i} className="sunday-search-hit">
              {p.text}
            </span>
          ) : (
            <React.Fragment key={i}>
              <del className="sunday-search-old">{p.text}</del>
              {p.replacement && <ins className="sunday-search-new">{p.replacement.replace(/\n/g, '⏎')}</ins>}
            </React.Fragment>
          )
        ) : (
          <React.Fragment key={i}>{p.text}</React.Fragment>
        ),
      )}
    </>
  );
}

export function Search() {
  const { state, dispatch } = useIde();
  // Every folder of the window; search runs in each (a folder inside another once).
  const roots = useMemo(() => workspaceFolders(state.rootFolder, state.workspace.extraFolders), [state.rootFolder, state.workspace.extraFolders]);
  const rootsKey = roots.join('\n');
  const [query, setQuery] = useState('');
  const [replacement, setReplacement] = useState('');
  const [replaceOpen, setReplaceOpen] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [toggles, setToggles] = useState<Record<Toggle, boolean>>({ caseSensitive: false, wholeWord: false, regex: false });
  const [include, setInclude] = useState('');
  const [exclude, setExclude] = useState('');
  const [results, setResults] = useState<SearchResult[]>([]);
  const [searching, setSearching] = useState(false);
  const [replacing, setReplacing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  /** The query and options the results on screen were found with. */
  const [searched, setSearched] = useState<{ query: string; options: SearchOptions } | null>(null);
  const [engine, setEngine] = useState<'index' | 'bundled' | 'path' | 'node' | null>(null);
  const [hybridMode, setHybridMode] = useState(true);
  const [rerun, setRerun] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const seq = useRef(0);

  const options: SearchOptions = useMemo(
    () => ({ ...toggles, include: include.trim() || undefined, exclude: exclude.trim() || undefined }),
    [toggles, include, exclude],
  );
  // Smart search ranks by meaning, so it only runs for a plain query; the
  // options and Replace need the exact text matches.
  const smartApplies = !replaceOpen && !hasSearchOptions(options);
  const smart = hybridMode && smartApplies;

  useEffect(() => {
    inputRef.current?.focus();
    // Replace in Files (Ctrl+Shift+H): show Replace, now or when it is asked for.
    const take = () => {
      if (!takeSearchReplaceRequest()) return;
      setReplaceOpen(true);
      inputRef.current?.focus();
    };
    take();
    return onSearchReplaceRequest(take);
  }, []);

  // reset when the folder changes
  useEffect(() => {
    seq.current += 1;
    setResults([]);
    setError(null);
    setNotice(null);
    setSearched(null);
    setSearching(false);
  }, [rootsKey]);

  const runSearch = useCallback(async (q: string, dirs: string[], o: SearchOptions, useSmart: boolean) => {
    const my = ++seq.current;
    setSearching(true);
    setError(null);
    try {
      // Each folder: Smart search where it has an index, else the text search.
      let usedIndex = false;
      const perFolder = await Promise.all(
        outermostFolders(dirs).map(async (dir): Promise<SearchResult[]> => {
          if (useSmart) {
            try {
              const hres = await searchService.hybrid(q, dir);
              usedIndex = true;
              return hres.map((h) => ({ path: h.path, line: h.line, column: 1, text: h.text }));
            } catch {
              // No workspace index: plain text search below.
            }
          }
          return (await searchService.text(q, dir, o)) ?? [];
        }),
      );
      const used = usedIndex ? null : await searchService.engine().catch(() => null);
      if (seq.current !== my) return;
      // Ranked (index) results are not exact matches: Replace stays off for them.
      setEngine(usedIndex ? 'index' : (used?.last ?? null));
      setResults(mergeLists(perFolder, MAX_RESULTS));
      setSearched({ query: q, options: usedIndex ? {} : o });
    } catch (err) {
      if (seq.current !== my) return;
      setError(err instanceof Error ? err.message : 'Search failed');
      setResults([]);
      setSearched(null);
    } finally {
      if (seq.current === my) setSearching(false);
    }
  }, []);

  // Search as you type (300 ms after the last change).
  useEffect(() => {
    const bad = query.trim() ? queryError(query, options) : null;
    if (!query.trim() || !roots.length || bad) {
      seq.current += 1;
      setSearching(false);
      setResults([]);
      setSearched(null);
      setError(bad);
      return;
    }
    const t = setTimeout(() => void runSearch(query, roots, options, smart), 300);
    return () => clearTimeout(t);
  }, [query, options, smart, roots, runSearch, rerun]);

  // A new query or new options: the last replace's report no longer applies.
  useEffect(() => setNotice(null), [query, options]);

  const clear = useCallback(() => {
    seq.current += 1;
    setQuery('');
    setResults([]);
    setError(null);
    setNotice(null);
    setSearched(null);
    setSearching(false);
    inputRef.current?.focus();
  }, []);

  const flip = useCallback((key: Toggle) => setToggles((t) => ({ ...t, [key]: !t[key] })), []);

  const groups: FileGroup[] = useMemo(() => {
    const map = new Map<string, FileGroup>();
    for (const r of results) {
      let g = map.get(r.path);
      if (!g) {
        // With several folders, the folder's name leads the path.
        const { name, dir } = splitName(displayPath(roots, state.workspace.names, r.path));
        g = { path: r.path, name, dir, matches: [] };
        map.set(r.path, g);
      }
      g.matches.push(r);
    }
    return [...map.values()];
  }, [results, roots, state.workspace.names]);

  /** Exact text matches (not Smart search results), so Replace can act on them. */
  const replaceable = !!searched && engine !== 'index' && results.length > 0;
  const preview = replaceOpen && replaceable ? replacement : null;

  const openResult = (m: SearchResult, first?: { start: number; end: number }) => {
    dispatch({ type: 'OPEN_FILE', path: m.path });
    window.dispatchEvent(
      new CustomEvent('sunday:reveal-line', {
        detail: {
          filePath: m.path,
          line: m.line,
          column: first ? first.start + 1 : m.column,
          endColumn: first ? first.end + 1 : undefined,
        },
      }),
    );
  };

  /** Replace All, or Replace in one file. Asks first, then reports what changed. */
  const replace = async (only?: FileGroup) => {
    if (!roots.length || !searched || !replaceable || replacing) return;
    const { query: q, options: o } = searched;
    const files = only ? [only] : groups;
    const count = files.reduce((n, g) => n + g.matches.length, 0);
    // The list is capped (200 results, 20 a file): then there are more.
    const more = files.some((g) => g.matches.length >= MAX_PER_FILE) || (!only && results.length >= MAX_RESULTS);
    const what = more ? `more than ${count} occurrences` : plural(count, 'occurrence');
    const where = only ? only.name : more ? 'every matching file' : plural(files.length, 'file');
    const host = openModelsHost();
    const open = host?.openPaths() ?? [];
    const asked = await window.sunday?.dialog
      .ask({
        message: replacement ? `Replace ${what} in ${where} with "${replacement}"?` : `Remove ${what} in ${where}?`,
        detail: open.length
          ? 'Files open in the editor are changed there, where Ctrl+Z undoes it. Other files are changed on disk.'
          : 'The files are changed on disk.',
        buttons: [replacement ? 'Replace' : 'Remove', 'Cancel'],
        cancelId: 1,
      })
      .catch(() => 1);
    if (asked !== 0) return;
    setReplacing(true);
    try {
      const onlyOpen = !!only && open.some((p) => samePath(p, only.path));
      const result = onlyOpen
        ? { files: [], total: 0, failed: [], open: [only.path] }
        : mergeReplaceResults(
            await Promise.all(
              // Replace in one file: only its folder. Replace All: each folder once.
              (only ? [rootOf(roots, only.path) ?? roots[0]!] : outermostFolders(roots)).map((root) =>
                searchService.replace(root, q, o, replacement, only ? { only: [only.path], skip: open } : { skip: open }),
              ),
            ),
          );
      let total = result.total;
      let changed = result.files.length;
      const toSave: string[] = [];
      for (const p of result.open) {
        const wasDirty = host?.isDirty(p) ?? true;
        const n = host?.replaceIn(p, q, o, replacement) ?? 0;
        if (!n) continue;
        total += n;
        changed += 1;
        // A file with no unsaved edits is saved again, like the files on disk.
        if (!wasDirty) toSave.push(p);
      }
      host?.forget(result.files.map((f) => f.path));
      if (toSave.length) await host?.save(toSave);
      const failed = result.failed.length
        ? ` ${plural(result.failed.length, 'file was', 'files were')} not changed: ${result.failed
            .map((f) => `${splitName(f.path).name} (${f.error})`)
            .join(', ')}.`
        : '';
      setNotice(
        (total
          ? `${replacement ? 'Replaced' : 'Removed'} ${plural(total, 'occurrence')} in ${plural(changed, 'file')}.`
          : 'Nothing was replaced.') + failed,
      );
      setRerun((n) => n + 1);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Replace failed');
    } finally {
      setReplacing(false);
    }
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    // Alt+C / Alt+W / Alt+R flip the options, as in VS Code.
    if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
      const t = TOGGLES.find((x) => x.keyName === e.key.toLowerCase());
      if (t) {
        e.preventDefault();
        flip(t.key);
      }
    }
  };

  if (!state.rootFolder) {
    return (
      <div className="sunday-search-root">
        <div className="sunday-sidebar-header">
          <span className="title">SEARCH</span>
        </div>
        <div className="sunday-empty-state">
          <div style={{ fontSize: 14, color: 'var(--sunday-fg-dim)' }}>Open a folder to search</div>
        </div>
      </div>
    );
  }

  const busy = searching || replacing;
  const showHint = !query.trim() && !error && !notice;
  const showNoResults = !!searched && !busy && !error && results.length === 0;

  return (
    <div className="sunday-search-root" onKeyDown={onKeyDown}>
      <div className="sunday-sidebar-header">
        <span className="title">SEARCH</span>
        <div className="sunday-icon-actions">
          {busy ? (
            <span className="sunday-search-spinner" title={replacing ? 'Replacing…' : 'Searching…'} />
          ) : (
            (query || notice) && (
              <button className="sunday-icon-btn sunday-search-clear" title="Clear search" aria-label="Clear search" onClick={clear}>
                <CloseIcon size={14} />
              </button>
            )
          )}
        </div>
      </div>

      <div className="sunday-search-form">
        <button
          className="sunday-search-chevron"
          title={replaceOpen ? 'Hide Replace' : 'Show Replace'}
          aria-label={replaceOpen ? 'Hide Replace' : 'Show Replace'}
          aria-expanded={replaceOpen}
          onClick={() => setReplaceOpen((v) => !v)}
        >
          {replaceOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
        </button>
        <div className="sunday-search-fields">
          <div className="sunday-search-box">
            <input
              ref={inputRef}
              className="sunday-search-input"
              placeholder="Search"
              aria-label="Search"
              spellCheck={false}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') clear();
                else if (e.key === 'Enter' && query.trim() && roots.length && !queryError(query, options)) {
                  void runSearch(query, roots, options, smart);
                }
              }}
            />
            <div className="sunday-search-toggles">
              {TOGGLES.map((t) => (
                <button
                  key={t.key}
                  className={`sunday-search-toggle${toggles[t.key] ? ' on' : ''}`}
                  data-toggle={t.key}
                  title={`${t.title} (Alt+${t.keyName.toUpperCase()})`}
                  aria-label={t.title}
                  aria-pressed={toggles[t.key]}
                  onClick={() => flip(t.key)}
                >
                  {t.glyph}
                </button>
              ))}
            </div>
          </div>
          {replaceOpen && (
            <div className="sunday-search-replace-row">
              <input
                className="sunday-search-input sunday-search-replace-input"
                placeholder="Replace"
                aria-label="Replace"
                spellCheck={false}
                value={replacement}
                onChange={(e) => setReplacement(e.target.value)}
                onKeyDown={(e) => {
                  // Ctrl+Alt+Enter: Replace All, as in VS Code.
                  if (e.key === 'Enter' && e.ctrlKey && e.altKey) void replace();
                }}
              />
              <button
                className="sunday-icon-btn sunday-search-replace-all"
                title="Replace All (Ctrl+Alt+Enter)"
                aria-label="Replace All"
                disabled={!replaceable || busy}
                onClick={() => void replace()}
              >
                <ReplaceIcon size={16} />
              </button>
            </div>
          )}
          <div className="sunday-search-filters-bar">
            <button
              className={`sunday-icon-btn sunday-search-more${filtersOpen ? ' on' : ''}`}
              title={filtersOpen ? 'Hide files to include and exclude' : 'Files to include and exclude'}
              aria-label="Files to include and exclude"
              aria-expanded={filtersOpen}
              onClick={() => setFiltersOpen((v) => !v)}
            >
              <MoreIcon size={16} />
            </button>
          </div>
          {filtersOpen && (
            <div className="sunday-search-filters">
              <label>
                <span>files to include</span>
                <input
                  className="sunday-search-input sunday-search-include"
                  placeholder="e.g. src/**, *.ts"
                  spellCheck={false}
                  value={include}
                  onChange={(e) => setInclude(e.target.value)}
                />
              </label>
              <label>
                <span>files to exclude</span>
                <input
                  className="sunday-search-input sunday-search-exclude"
                  placeholder="e.g. **/test/**"
                  spellCheck={false}
                  value={exclude}
                  onChange={(e) => setExclude(e.target.value)}
                />
              </label>
            </div>
          )}
        </div>
      </div>

      <div className="sunday-search-body">
        {error && <div className="sunday-search-error">{error}</div>}
        {notice && <div className="sunday-search-notice">{notice}</div>}

        {smartApplies && (
          <label
            className="sunday-search-hybrid-toggle"
            title="Ranks results by meaning using the workspace index. Without an index, plain text search is used."
          >
            <input type="checkbox" checked={hybridMode} onChange={(e) => setHybridMode(e.target.checked)} />
            Smart search
          </label>
        )}

        {showHint && (
          <div className="sunday-search-hint">
            Type to search across every file in the open {roots.length > 1 ? 'folders' : 'folder'}.
          </div>
        )}

        {showNoResults && <div className="sunday-search-hint">No results for &lsquo;{searched?.query}&rsquo;</div>}

        {!busy && !error && results.length > 0 && (
          <div
            className="sunday-search-summary"
            data-engine={engine ?? undefined}
            title={engine ? `Searched with ${engineLabel(engine)}` : undefined}
          >
            {plural(results.length, 'result')} in {plural(groups.length, 'file')}
            {/* The engine is news only when search fell back to the slow one. */}
            {engine === 'node' && <span className="sunday-search-engine"> · {engineLabel(engine)}</span>}
          </div>
        )}

        {groups.map((g) => (
          <div key={g.path} className="sunday-search-file">
            <div className="sunday-search-file-header" title={g.path}>
              <span className="sunday-search-file-name">{g.name}</span>
              <span className="sunday-search-file-dir">{g.dir}</span>
              {preview !== null && (
                <button
                  className="sunday-icon-btn sunday-search-replace-file"
                  title={`Replace in ${g.name}`}
                  aria-label={`Replace in ${g.name}`}
                  disabled={busy}
                  onClick={() => void replace(g)}
                >
                  <ReplaceIcon size={14} />
                </button>
              )}
              <span className="sunday-search-file-count">{g.matches.length}</span>
            </div>
            {g.matches.map((m, i) => {
              const ms = searched ? lineMatches(m.text, searched.query, searched.options, preview) : [];
              return (
                <button
                  key={`${m.line}:${m.column}:${i}`}
                  className="sunday-search-row"
                  title={`${g.path}:${m.line}`}
                  onClick={() => openResult(m, ms[0])}
                >
                  <span className="sunday-search-line">{m.line}</span>
                  <span className="sunday-search-text">
                    <ResultLine text={m.text} matches={ms} />
                  </span>
                </button>
              );
            })}
          </div>
        ))}
      </div>
    </div>
  );
}
