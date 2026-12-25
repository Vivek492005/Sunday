/**
 * Sunday Extensions, laid out as VS Code's view: a search box, then
 * INSTALLED and POPULAR sections (or the search results), each row with the
 * extension's icon, name, description, publisher (verified mark), downloads
 * and rating, and a small Install button. Installed rows keep their on/off
 * switch, Uninstall, and what Sunday uses from them.
 *
 * What an enabled extension declares works without running its code:
 * colour themes, snippets, languages and TextMate syntax colours (see
 * extensionContributionsService). Code in an extension does not run; each
 * installed row says what Sunday uses from it.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { extensionsService, type OpenVsxExtension, type InstalledExtension } from '../../services/extensionsService';
import { ChevronDown, ChevronRight, DownloadsIcon, RefreshIcon, SearchIcon, StarIcon, VerifiedIcon } from '../icons';
import { confirmAction } from '../../services/confirmDialog';
import {
  contributionStatus,
  onContributionsChanged,
  reloadExtensionContributions,
  type ContributionStatus,
} from '../../services/extensionContributionsService';
import { describeUse } from '../../services/extensionLanguages';
import { formatDownloads, formatRating, iconInitial } from '../../services/extensionsFormat';
import './extensions.css';

/** The most downloaded list, read once a session (Refresh reads it again). */
let popularCache: OpenVsxExtension[] | null = null;

/** Open VSX icons already read this session (data: URLs), shared by every row. */
const iconCache = new Map<string, string | null>();

function useIcon(url: string | null, local?: string | null): string | null {
  const [src, setSrc] = useState<string | null>(() => local ?? (url ? iconCache.get(url) ?? null : null));
  useEffect(() => {
    if (local) {
      setSrc(local);
      return;
    }
    if (!url) {
      setSrc(null);
      return;
    }
    if (iconCache.has(url)) {
      setSrc(iconCache.get(url) ?? null);
      return;
    }
    let live = true;
    void extensionsService
      .icon(url)
      .then((data) => {
        // Only an icon is kept: after a failure the main process decides when to try again.
        if (data) iconCache.set(url, data);
        if (live) setSrc(data);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [url, local]);
  return src;
}

function ExtIcon({ ext }: { ext: OpenVsxExtension & { iconData?: string | null } }) {
  const src = useIcon(ext.iconUrl, ext.iconData);
  return src ? (
    <img className="sunday-ext-icon" src={src} alt="" draggable={false} />
  ) : (
    <div className="sunday-ext-icon sunday-ext-icon-letter" aria-hidden="true">
      {iconInitial(ext.displayName)}
    </div>
  );
}

function Stats({ ext }: { ext: OpenVsxExtension }) {
  const downloads = formatDownloads(ext.downloadCount);
  const rating = formatRating(ext.averageRating);
  if (!downloads && !rating) return null;
  return (
    <span className="sunday-ext-stats">
      {downloads && (
        <span className="sunday-ext-stat" title={`${(ext.downloadCount ?? 0).toLocaleString()} downloads`}>
          <DownloadsIcon size={12} />
          {downloads}
        </span>
      )}
      {rating && (
        <span
          className="sunday-ext-stat"
          title={`Rated ${rating} out of 5${ext.reviewCount ? ` by ${ext.reviewCount} ${ext.reviewCount === 1 ? 'user' : 'users'}` : ''}`}
        >
          <StarIcon size={11} />
          {rating}
        </span>
      )}
    </span>
  );
}

function Publisher({ ext }: { ext: OpenVsxExtension }) {
  return (
    <span className="sunday-ext-publisher" title={ext.verified ? `${ext.namespace} (verified publisher)` : ext.namespace}>
      <span className="sunday-ext-publisher-name">{ext.namespace}</span>
      {ext.verified && (
        <span className="sunday-ext-verified" aria-label="verified publisher">
          <VerifiedIcon size={12} />
        </span>
      )}
    </span>
  );
}

function Section({
  id,
  title,
  count,
  children,
}: {
  id: string;
  title: string;
  count?: number;
  children: React.ReactNode;
}) {
  const [open, setOpen] = useState(true);
  return (
    <section className="sunday-ext-section" data-ext-section={id}>
      <button type="button" className="sunday-ext-section-head" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <span className="chevron">{open ? <ChevronDown /> : <ChevronRight />}</span>
        <span className="sunday-ext-section-title">{title}</span>
        {count !== undefined && <span className="sunday-ext-count">{count}</span>}
      </button>
      {open && <div className="sunday-ext-section-body">{children}</div>}
    </section>
  );
}

function useContributionStatus(): ContributionStatus {
  const [s, setS] = useState<ContributionStatus>(contributionStatus);
  useEffect(() => onContributionsChanged(setS), []);
  return s;
}

export function Extensions() {
  const contributions = useContributionStatus();
  const [query, setQuery] = useState('');
  const [installed, setInstalled] = useState<InstalledExtension[]>([]);
  const [installedLoading, setInstalledLoading] = useState(true);
  const [results, setResults] = useState<OpenVsxExtension[]>([]);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const seq = useRef(0);
  const inputRef = useRef<HTMLInputElement>(null);

  const refreshInstalled = useCallback(async () => {
    try {
      setInstalled(await extensionsService.list());
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to list extensions');
    } finally {
      setInstalledLoading(false);
    }
  }, []);

  /** A search, or the most downloaded on Open VSX when the box is empty. */
  const runSearch = useCallback(async (q: string, fresh = false) => {
    const my = ++seq.current;
    if (!q && popularCache && !fresh) {
      setResults(popularCache);
      setSearching(false);
      return;
    }
    setSearching(true);
    setError(null);
    try {
      const res = await extensionsService.search(q);
      if (seq.current !== my) return;
      if (!q && res && res.length > 0) popularCache = res;
      setResults(res ?? []);
    } catch (err) {
      if (seq.current !== my) return;
      setError(err instanceof Error ? err.message : 'Search failed — check your connection');
      setResults([]);
    } finally {
      if (seq.current === my) setSearching(false);
    }
  }, []);

  useEffect(() => {
    inputRef.current?.focus();
    void refreshInstalled();
  }, [refreshInstalled]);

  useEffect(() => {
    const q = query.trim();
    const t = setTimeout(() => void runSearch(q), q ? 400 : 0);
    return () => clearTimeout(t);
  }, [query, runSearch]);

  const refreshAll = () => {
    void refreshInstalled();
    void runSearch(query.trim(), true);
  };

  const install = async (ext: OpenVsxExtension) => {
    setBusy(ext.id);
    setError(null);
    try {
      const r = await extensionsService.install(ext);
      if (!r.ok) setError(r.error ?? 'Install failed');
      else {
        await refreshInstalled();
        void reloadExtensionContributions();
      }
    } finally {
      setBusy(null);
    }
  };

  const toggle = async (ext: InstalledExtension) => {
    setBusy(ext.id);
    try {
      await extensionsService.setEnabled(ext.id, !ext.enabled);
      await refreshInstalled();
      await reloadExtensionContributions();
    } finally {
      setBusy(null);
    }
  };

  const uninstall = async (ext: InstalledExtension) => {
    if (!(await confirmAction({ message: `Uninstall '${ext.displayName}'?`, confirm: 'Uninstall' }))) return;
    setBusy(ext.id);
    setError(null);
    try {
      const r = await extensionsService.uninstall(ext.id);
      if (!r.ok) setError(r.error ?? 'Uninstall failed');
      await refreshInstalled();
      await reloadExtensionContributions();
    } finally {
      setBusy(null);
    }
  };

  const installedIds = new Set(installed.map((e) => e.id));
  const q = query.trim();

  const browseRow = (ext: OpenVsxExtension) => {
    const has = installedIds.has(ext.id);
    return (
      <div key={ext.id} className="sunday-ext-card" data-ext-id={ext.id}>
        <ExtIcon ext={ext} />
        <div className="sunday-ext-card-main">
          <div className="sunday-ext-titlerow">
            <span className="sunday-ext-name" title={ext.id}>
              {ext.displayName}
            </span>
            <Stats ext={ext} />
          </div>
          {ext.description && (
            <div className="sunday-ext-desc" title={ext.description}>
              {ext.description}
            </div>
          )}
          <div className="sunday-ext-footer">
            <Publisher ext={ext} />
            {ext.deprecated && <span className="sunday-ext-tag">Deprecated</span>}
            <span className="sunday-ext-actions">
              {has ? (
                <span className="sunday-ext-installed">Installed</span>
              ) : (
                <button type="button" className="sunday-ext-btn" disabled={busy === ext.id} onClick={() => void install(ext)}>
                  {busy === ext.id ? 'Installing…' : 'Install'}
                </button>
              )}
            </span>
          </div>
        </div>
      </div>
    );
  };

  const installedRow = (ext: InstalledExtension) => (
    <div key={ext.id} className={`sunday-ext-card${ext.enabled ? '' : ' disabled'}`} data-ext-id={ext.id}>
      <ExtIcon ext={ext} />
      <div className="sunday-ext-card-main">
        <div className="sunday-ext-titlerow">
          <span className="sunday-ext-name" title={ext.id}>
            {ext.displayName}
          </span>
          <span className="sunday-ext-version">v{ext.version}</span>
        </div>
        {ext.description && (
          <div className="sunday-ext-desc" title={ext.description}>
            {ext.description}
          </div>
        )}
        <ExtensionUse id={ext.id} enabled={ext.enabled} status={contributions} />
        <div className="sunday-ext-footer">
          <Publisher ext={ext} />
          {!ext.enabled && <span className="sunday-ext-tag">Disabled</span>}
          <span className="sunday-ext-actions">
            <button
              className={`sunday-toggle small${ext.enabled ? ' on' : ''}`}
              role="switch"
              aria-checked={ext.enabled}
              aria-label={ext.enabled ? 'Disable' : 'Enable'}
              title={ext.enabled ? 'Disable' : 'Enable'}
              disabled={busy === ext.id}
              onClick={() => void toggle(ext)}
            >
              <span className="knob" />
            </button>
            <button type="button" className="sunday-ext-uninstall" disabled={busy === ext.id} onClick={() => void uninstall(ext)}>
              {busy === ext.id ? '…' : 'Uninstall'}
            </button>
          </span>
        </div>
      </div>
    </div>
  );

  return (
    <div className="sunday-ext-root">
      <div className="sunday-sidebar-header">
        <span className="title">EXTENSIONS</span>
        <button className="sunday-icon-btn" onClick={refreshAll} title="Refresh" aria-label="Refresh">
          <RefreshIcon size={14} />
        </button>
      </div>
      <div className="sunday-ext-searchrow">
        <div className="sunday-ext-search">
          <SearchIcon size={14} />
          <input
            ref={inputRef}
            placeholder="Search Extensions in Open VSX"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            aria-label="Search extensions"
          />
        </div>
      </div>
      <div className="sunday-ext-scroll">
        {error && <div className="sunday-ext-error">{error}</div>}
        {q ? (
          <Section id="results" title="OPEN VSX" count={searching ? undefined : results.length}>
            {searching && <div className="sunday-ext-hint">Searching Open VSX…</div>}
            {!searching && !error && results.length === 0 && <div className="sunday-ext-hint">No extensions found for &lsquo;{q}&rsquo;</div>}
            {!searching && results.map(browseRow)}
          </Section>
        ) : (
          <>
            <Section id="installed" title="INSTALLED" count={installedLoading ? undefined : installed.length}>
              {installedLoading && <div className="sunday-ext-hint">Loading…</div>}
              {!installedLoading && installed.length === 0 && <div className="sunday-ext-hint">No extensions installed yet.</div>}
              {installed.map(installedRow)}
            </Section>
            <Section id="popular" title="POPULAR">
              {searching && <div className="sunday-ext-hint">Loading Open VSX…</div>}
              {!searching && !error && results.length === 0 && (
                <div className="sunday-ext-hint">Open VSX could not be reached. Check your connection, then Refresh.</div>
              )}
              {!searching && results.map(browseRow)}
            </Section>
          </>
        )}
      </div>
      <div className="sunday-ext-note">
        Colour themes, snippets, languages and syntax colours from extensions work in Sunday. Code inside an extension does not run.
      </div>
    </div>
  );
}

/** What Sunday uses from an installed extension, and any file it could not use. */
function ExtensionUse({ id, enabled, status }: { id: string; enabled: boolean; status: ContributionStatus }) {
  const used = status.used[id];
  if (!enabled || !used) return null;
  const { adds, note } = describeUse(used);
  const problems = status.problems.filter((p) => p.startsWith(`${id}:`)).map((p) => p.slice(id.length + 1).trim());
  return (
    <div className="sunday-ext-use" data-ext-use={id}>
      {adds && <div className="sunday-ext-adds">{adds}</div>}
      {note && <div className="sunday-ext-usenote">{note}</div>}
      {problems.length > 0 && (
        <div className="sunday-ext-problems" title={problems.join('\n')}>
          {problems.length === 1 ? '1 file could not be used' : `${problems.length} files could not be used`}
        </div>
      )}
    </div>
  );
}
