/**
 * Sunday Settings — custom modal, searchable, grouped sections.
 * Persists to ~/.sunday-ide/settings.json via IPC and applies live
 * (Monaco options + CSS theme variables).
 */
import React, { useEffect, useMemo, useState } from 'react';
import { useIde } from '../../state/ideStore';
import { settingsService, DEFAULT_SETTINGS, type SundaySettings } from '../../services/settingsService';
import { agentService, type OrgPolicySummary } from '../../services/agentService';
import { CloseIcon, SearchIcon } from '../icons';
import { THEMES } from '../../theme/themes';
import './settings.css';

interface SettingDef {
  key: keyof SundaySettings;
  label: string;
  hint: string;
  section: 'Appearance' | 'Editor' | 'Files' | 'Language' | 'Terminal' | 'Personal' | 'Privacy';
  control: 'theme' | 'number' | 'text' | 'toggle';
  min?: number;
  max?: number;
  step?: number;
}

const SETTINGS_DEFS: SettingDef[] = [
  {
    key: 'theme', label: 'Color theme', hint: 'Seven built-in themes. Ctrl+K Ctrl+T opens the picker with live preview.',
    section: 'Appearance', control: 'theme',
  },
  {
    key: 'editorFontSize', label: 'Editor font size', hint: 'In pixels',
    section: 'Editor', control: 'number', min: 8, max: 32, step: 0.5,
  },
  {
    key: 'editorFontFamily', label: 'Editor font family', hint: 'CSS font stack',
    section: 'Editor', control: 'text',
  },
  {
    key: 'editorTabSize', label: 'Tab size', hint: 'Spaces per indent level',
    section: 'Editor', control: 'number', min: 1, max: 8, step: 1,
  },
  {
    key: 'editorWordWrap', label: 'Word wrap', hint: 'Wrap long lines in the editor',
    section: 'Editor', control: 'toggle',
  },
  {
    key: 'editorMinimap', label: 'Minimap', hint: 'Code overview strip on the right of the editor',
    section: 'Editor', control: 'toggle',
  },
  {
    key: 'autoSave', label: 'Auto save', hint: 'Save files a second after you stop typing',
    section: 'Files', control: 'toggle',
  },
  {
    key: 'builtinLanguageServers', label: 'Built-in language servers',
    hint: 'TypeScript/JavaScript (tsserver) and Python (Pyright) that ship with Sunday. Takes effect after a restart.',
    section: 'Language', control: 'toggle',
  },
  {
    key: 'detectLanguageServers', label: 'Language servers on PATH',
    hint: 'Start rust-analyzer, gopls, clangd, jdtls and other known servers when they are installed. Takes effect for the next file you open.',
    section: 'Language', control: 'toggle',
  },
  {
    key: 'terminalFontSize', label: 'Terminal font size', hint: 'In pixels',
    section: 'Terminal', control: 'number', min: 8, max: 28, step: 0.5,
  },
  {
    key: 'showStreak', label: 'Show streak', hint: 'The streak flame in the status bar. Your activity is still counted when hidden.',
    section: 'Personal', control: 'toggle',
  },
  {
    key: 'streakReminders', label: 'Streak reminders', hint: 'At most one reminder a day, only when today would break your streak.',
    section: 'Personal', control: 'toggle',
  },
  {
    key: 'progressNotices', label: 'Quest and badge notices',
    hint: 'A short notice when you finish a daily quest or earn a badge. Only after you have used the agent this session, so plain editing is never interrupted.',
    section: 'Personal', control: 'toggle',
  },
  {
    key: 'checkForUpdatesOnStartup', label: 'Check for updates on startup',
    hint: 'Once, 30 seconds after launch. Sends only your platform and version. Off means no automatic network request.',
    section: 'Privacy', control: 'toggle',
  },
];

const SECTIONS = ['Appearance', 'Editor', 'Files', 'Language', 'Terminal', 'Personal', 'Privacy'] as const;

export function SettingsModal() {
  const { state, dispatch } = useIde();
  const [settings, setSettings] = useState<SundaySettings>({ ...DEFAULT_SETTINGS });
  const [query, setQuery] = useState('');
  const [loaded, setLoaded] = useState(false);
  /* F15: org policy summary for the Organization section. */
  const [org, setOrg] = useState<OrgPolicySummary | null>(null);

  useEffect(() => {
    if (!state.settingsOpen) return;
    setLoaded(false);
    setQuery('');
    setOrg(null);
    void settingsService.get().then((s) => {
      setSettings(s);
      setLoaded(true);
    });
    // F15: real org bundle load (null = unmanaged IDE, not an error).
    void agentService
      .orgLoad()
      .then((summary) => setOrg(summary))
      .catch(() => setOrg(null));
  }, [state.settingsOpen]);

  // close on Escape
  useEffect(() => {
    if (!state.settingsOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') dispatch({ type: 'SET_SETTINGS_OPEN', open: false });
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [state.settingsOpen, dispatch]);

  const update = (key: keyof SundaySettings, value: string | number | boolean) => {
    setSettings((prev) => {
      const next = { ...prev, [key]: value };
      void settingsService.set({ [key]: value } as Partial<SundaySettings>);
      return next;
    });
  };

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return SETTINGS_DEFS;
    return SETTINGS_DEFS.filter(
      (d) => d.label.toLowerCase().includes(q) || d.hint.toLowerCase().includes(q) || d.section.toLowerCase().includes(q),
    );
  }, [query]);

  if (!state.settingsOpen) return null;

  const close = () => dispatch({ type: 'SET_SETTINGS_OPEN', open: false });

  return (
    <div className="sunday-modal-backdrop" onClick={close} role="presentation">
      <div
        className="sunday-modal sunday-settings"
        role="dialog"
        aria-label="Sunday settings"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="sunday-modal-header">
          <span className="title">SETTINGS</span>
          <button className="sunday-icon-btn" onClick={close} aria-label="Close settings">
            <CloseIcon size={14} />
          </button>
        </div>

        <div className="sunday-settings-search">
          <SearchIcon size={15} />
          <input
            placeholder="Search settings…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            aria-label="Search settings"
          />
        </div>

        <div className="sunday-settings-body">
          {!loaded && <div className="sunday-settings-hint">Loading…</div>}
          {loaded && filtered.length === 0 && (
            <div className="sunday-settings-hint">No settings match &lsquo;{query}&rsquo;</div>
          )}
          {SECTIONS.map((section) => {
            const defs = filtered.filter((d) => d.section === section);
            if (defs.length === 0) return null;
            return (
              <div key={section} className="sunday-settings-section">
                <div className="sunday-settings-section-title">{section.toUpperCase()}</div>
                {defs.map((def) => (
                  <div key={def.key} className="sunday-setting-row">
                    <div className="sunday-setting-meta">
                      <div className="sunday-setting-label">{def.label}</div>
                      <div className="sunday-setting-hint">{def.hint}</div>
                    </div>
                    <div className="sunday-setting-control">
                      {def.control === 'theme' && (
                        <div className="sunday-theme-pick">
                          {THEMES.map((t) => (
                            <button
                              key={t.id}
                              className={`sunday-theme-card${settings.theme === t.id ? ' active' : ''}`}
                              data-theme-card={t.id}
                              title={t.description}
                              aria-pressed={settings.theme === t.id}
                              onClick={() => update('theme', t.id)}
                            >
                              <span
                                className="swatch"
                                style={{ background: `linear-gradient(135deg, ${t.palette.bg} 55%, ${t.palette.accent} 55%)` }}
                              />
                              {t.label.replace(/^Sunday /, '')}
                            </button>
                          ))}
                        </div>
                      )}
                      {def.control === 'number' && (
                        <input
                          type="number"
                          className="sunday-input sunday-input-num"
                          min={def.min}
                          max={def.max}
                          step={def.step}
                          value={Number(settings[def.key])}
                          onChange={(e) => update(def.key, Number(e.target.value))}
                        />
                      )}
                      {def.control === 'text' && (
                        <input
                          type="text"
                          className="sunday-input"
                          value={String(settings[def.key])}
                          onChange={(e) => update(def.key, e.target.value)}
                          spellCheck={false}
                        />
                      )}
                      {def.control === 'toggle' && (
                        <button
                          role="switch"
                          aria-checked={Boolean(settings[def.key])}
                          className={`sunday-toggle${settings[def.key] ? ' on' : ''}`}
                          onClick={() => update(def.key, !settings[def.key])}
                        >
                          <span className="knob" />
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            );
          })}
          {/* F15: Organization — org-locked policies are read-only, with lock indicators. */}
          {loaded && (query.trim() === '' || 'organization'.includes(query.trim().toLowerCase())) && (
            <div className="sunday-settings-section">
              <div className="sunday-settings-section-title">ORGANIZATION</div>
              {org == null && (
                <div className="sunday-settings-hint">Checking for an organization policy…</div>
              )}
              {org != null && !org.found && (
                <div className="sunday-settings-hint">
                  This IDE is not managed by an organization. Place a signed{' '}
                  <code>sunday-org.json</code> in your workspace or <code>~/.sunday/</code> to
                  enable team governance.
                </div>
              )}
              {org != null && org.found && org.error && (
                <div className="sunday-settings-hint sunday-settings-error">
                  Organization bundle found but invalid: {org.error}
                </div>
              )}
              {org != null && org.found && !org.error && (
                <>
                  <div className="sunday-setting-row">
                    <div className="sunday-setting-meta">
                      <div className="sunday-setting-label">
                        {org.orgName ?? org.orgId ?? 'Organization'}
                      </div>
                      <div className="sunday-setting-hint">
                        {org.verifiedKeyId
                          ? `Signature verified (key ${org.verifiedKeyId})`
                          : 'Unsigned bundle (dev mode)'}
                      </div>
                    </div>
                  </div>
                  {org.locked.length === 0 && (
                    <div className="sunday-settings-hint">No settings are locked by your org.</div>
                  )}
                  {org.locked.map((key) => (
                    <div key={key} className="sunday-setting-row sunday-setting-locked">
                      <div className="sunday-setting-meta">
                        <div className="sunday-setting-label">
                          <span aria-hidden="true">🔒</span> {key}
                        </div>
                        <div className="sunday-setting-hint">Managed by your org — read-only</div>
                      </div>
                      <div className="sunday-setting-control">
                        <span className="sunday-org-lock-badge">org-locked</span>
                      </div>
                    </div>
                  ))}
                  <div className="sunday-setting-row">
                    <div className="sunday-setting-meta">
                      <div className="sunday-setting-label">Policy profile</div>
                      <div className="sunday-setting-hint">F7 permission profile in effect</div>
                    </div>
                    <div className="sunday-setting-control">
                      <span className="sunday-org-value">{org.policyProfile}</span>
                    </div>
                  </div>
                  {org.allowedModels != null && (
                    <div className="sunday-setting-row">
                      <div className="sunday-setting-meta">
                        <div className="sunday-setting-label">Allowed models</div>
                        <div className="sunday-setting-hint">Agent model picker is restricted to these</div>
                      </div>
                      <div className="sunday-setting-control">
                        <span className="sunday-org-value">{org.allowedModels.join(', ')}</span>
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
