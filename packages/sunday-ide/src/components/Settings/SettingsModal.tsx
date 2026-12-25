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
import { useAllThemes } from '../../theme/useThemes';
import { SECTIONS, SETTINGS_DEFS, isModified, searchSettings } from './settingDefs';
import { ModelKeysSection } from './ModelKeysSection';

/** AI models shows for an empty search, or one that names it. */
const AI_MODELS_WORDS = ['ai models', 'model', 'key', 'api key', 'openrouter', 'gemini', 'google ai studio', 'account', 'paid'];
const matchesAiModels = (q: string): boolean => {
  const t = q.trim().toLowerCase();
  return t === '' || AI_MODELS_WORDS.some((w) => w.includes(t) || t.includes(w));
};
import './settings.css';


export function SettingsModal() {
  const { state, dispatch } = useIde();
  const themes = useAllThemes();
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

  const filtered = useMemo(() => searchSettings(SETTINGS_DEFS, query), [query]);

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
          {loaded && filtered.length === 0 && !matchesAiModels(query) && (
            <div className="sunday-settings-hint">No settings match &lsquo;{query}&rsquo;</div>
          )}
          {SECTIONS.map((section) => {
            const defs = filtered.filter((d) => d.section === section);
            if (defs.length === 0) return null;
            return (
              <div key={section} className="sunday-settings-section">
                <div className="sunday-settings-section-title">{section.toUpperCase()}</div>
                {defs.map((def) => (
                  <div key={def.key} className="sunday-setting-row" data-setting={def.key}>
                    <div className="sunday-setting-meta">
                      <div className="sunday-setting-label">
                        {def.label}
                        {def.control !== 'theme' && isModified(settings[def.key], DEFAULT_SETTINGS[def.key]) && (
                          <button
                            type="button"
                            className="sunday-setting-reset"
                            title="Back to the default"
                            onClick={() => update(def.key, DEFAULT_SETTINGS[def.key] as string | number | boolean)}
                          >
                            Reset
                          </button>
                        )}
                      </div>
                      <div className="sunday-setting-hint">{def.hint}</div>
                    </div>
                    <div className="sunday-setting-control">
                      {def.control === 'select' && (
                        <select
                          className="sunday-input sunday-select"
                          value={String(settings[def.key])}
                          aria-label={def.label}
                          onChange={(e) => update(def.key, e.target.value)}
                        >
                          {def.options?.map((o) => (
                            <option key={o.value} value={o.value}>
                              {o.label}
                            </option>
                          ))}
                        </select>
                      )}
                      {def.control === 'theme' && (
                        <div className="sunday-theme-pick">
                          {themes.map((t) => (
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
                          aria-label={def.label}
                          onChange={(e) => update(def.key, Number(e.target.value))}
                        />
                      )}
                      {def.control === 'text' && (
                        <input
                          type="text"
                          className="sunday-input"
                          value={String(settings[def.key])}
                          aria-label={def.label}
                          onChange={(e) => update(def.key, e.target.value)}
                          spellCheck={false}
                        />
                      )}
                      {def.control === 'toggle' && (
                        <button
                          role="switch"
                          aria-label={def.label}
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
          {loaded && matchesAiModels(query) && <ModelKeysSection />}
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
