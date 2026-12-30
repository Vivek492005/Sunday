/**
 * Settings > AI models: what the Sunday account gives, and the user's own
 * OpenRouter and Google AI Studio keys. A key is typed here, sent once to the
 * main process (which encrypts it with the OS key store) and never shown
 * again: the renderer only learns whether a key is set. Gemini has a guided
 * Connect step: open AI Studio, copy a key, then "Paste key and connect",
 * which reads the clipboard in the main process and checks the key with
 * Google before saving it.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { agentService } from '../../services/agentService';
import type { AgentAccess } from '../../services/agentService';
import type { KeyProvider, KeyStatus, SaveResult as KeySaveResult } from '../../../electron/providerKeys';
import { KEY_ROWS, accountLine, connectedLine, keyRowModeFor, type KeyRowInfo, type KeyStatusView } from './modelKeysView';

const openLink = (url: string) => void window.sunday?.live.openExternal(url);

function KeyRow({ row, status, onChange }: { row: KeyRowInfo; status: KeyStatusView; onChange: (s: KeyStatus) => void }) {
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [guideOpen, setGuideOpen] = useState(false);
  const [connected, setConnected] = useState<number | null>(null);
  const mode = keyRowModeFor(status, row.provider);
  const guideShown = !!row.guided && mode === 'enter' && guideOpen;

  /** Saves through the main process: the store's checks, then Google's for Gemini, then the encrypted save. */
  const run = async (action: () => Promise<KeySaveResult>) => {
    setBusy(true);
    setError(null);
    try {
      const r = await action();
      if (r.ok) {
        setValue('');
        setGuideOpen(false);
        setConnected(r.models ?? null);
        onChange(r.status);
      } else setError(r.error);
    } catch {
      setError('The key could not be saved.');
    } finally {
      setBusy(false);
    }
  };
  const save = () => {
    if (value.trim()) void run(() => agentService.saveKey(row.provider, value));
  };
  const paste = () => void run(() => agentService.saveKeyFromClipboard(row.provider));
  const closeGuide = () => {
    setGuideOpen(false);
    setError(null);
    setValue('');
  };
  const remove = async (provider: KeyProvider) => {
    setBusy(true);
    setError(null);
    setConnected(null);
    try {
      onChange(await agentService.removeKey(provider));
    } catch {
      setError('The key could not be removed.');
    } finally {
      setBusy(false);
    }
  };

  const keyForm = (submitLabel: string, submitClass: string) => (
    <form
      className="sunday-key-form"
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
    >
      <input
        className="sunday-input sunday-key-input"
        type="password"
        autoComplete="off"
        spellCheck={false}
        placeholder={row.placeholder}
        aria-label={row.label}
        value={value}
        onChange={(e) => setValue(e.target.value)}
      />
      <button type="submit" className={submitClass} disabled={busy || !value.trim()}>
        {submitLabel}
      </button>
    </form>
  );

  return (
    <div className="sunday-key-block" data-key-provider={row.provider}>
      <div className="sunday-setting-row sunday-key-row">
        <div className="sunday-setting-meta">
          <div className="sunday-setting-label">{row.label}</div>
          <div className="sunday-setting-hint">
            {row.hint}
            {!row.guided && (
              <>
                {' '}
                <button type="button" className="sunday-link-btn" onClick={() => openLink(row.getKeyUrl)}>
                  Get a key
                </button>
              </>
            )}
          </div>
          {mode === 'saved' && connected !== null && <div className="sunday-setting-hint sunday-key-ok">{connectedLine(connected)}</div>}
          {error && !guideShown && <div className="sunday-setting-hint sunday-settings-error">{error}</div>}
        </div>
        <div className="sunday-setting-control sunday-key-control">
          {mode === 'saved' && (
            <>
              <span className="sunday-key-state">Saved</span>
              <button type="button" className="sunday-btn ghost" disabled={busy} onClick={() => void remove(row.provider)}>
                Remove
              </button>
            </>
          )}
          {mode === 'checking' && <span className="sunday-key-state">Checking…</span>}
          {mode === 'unreadable' && <span className="sunday-key-state">Could not read saved keys</span>}
          {mode === 'environment' && <span className="sunday-key-state" title={`Set outside Sunday, in ${row.env}`}>From {row.env}</span>}
          {mode === 'unavailable' && <span className="sunday-key-state">Set {row.env} instead</span>}
          {mode === 'enter' && !row.guided && keyForm('Save', 'sunday-btn')}
          {mode === 'enter' && row.guided && !guideOpen && (
            <button type="button" className="sunday-btn sunday-key-connect" onClick={() => setGuideOpen(true)}>
              Connect Gemini
            </button>
          )}
        </div>
      </div>
      {guideShown && (
        <div className="sunday-key-guide" role="group" aria-label="Connect Gemini">
          <ol className="sunday-key-steps">
            <li>
              <div className="sunday-key-step">
                <span>Open Google AI Studio and sign in with your Google account.</span>
                <button type="button" className="sunday-btn ghost" onClick={() => openLink(row.getKeyUrl)}>
                  Open AI Studio
                </button>
              </div>
            </li>
            <li>
              <div className="sunday-key-step">
                <span>
                  Click <strong>Create API key</strong>, then <strong>Copy</strong>.
                </span>
              </div>
            </li>
            <li>
              <div className="sunday-key-step">
                <span>Come back here and connect.</span>
                <button type="button" className="sunday-btn sunday-key-paste" disabled={busy} onClick={paste}>
                  Paste key and connect
                </button>
              </div>
            </li>
          </ol>
          <div className="sunday-key-guide-foot">
            {keyForm('Connect', 'sunday-btn ghost')}
            <button type="button" className="sunday-link-btn" disabled={busy} onClick={closeGuide}>
              Cancel
            </button>
          </div>
          {busy && (
            <div className="sunday-setting-hint" aria-live="polite">
              Checking the key with Google…
            </div>
          )}
          {error && (
            <div className="sunday-setting-hint sunday-settings-error" role="alert">
              {error}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export function ModelKeysSection() {
  const [status, setStatus] = useState<KeyStatusView>(null);
  const [access, setAccess] = useState<AgentAccess | null>(null);
  const refresh = useCallback(() => {
    void agentService.keyStatus().then(setStatus).catch(() => setStatus('error'));
    void agentService.access().then(setAccess).catch(() => setAccess(null));
  }, []);
  useEffect(() => {
    refresh();
    window.addEventListener('sunday:account:changed', refresh);
    return () => window.removeEventListener('sunday:account:changed', refresh);
  }, [refresh]);

  return (
    <div className="sunday-settings-section" data-settings-section="ai-models">
      <div className="sunday-settings-section-title">AI MODELS</div>
      <div className="sunday-setting-row">
        <div className="sunday-setting-meta">
          <div className="sunday-setting-label">Sunday account</div>
          <div className="sunday-setting-hint">{accountLine(access)}</div>
        </div>
      </div>
      {KEY_ROWS.map((row) => (
        <KeyRow key={row.provider} row={row} status={status} onChange={setStatus} />
      ))}
      {status && status !== 'error' && !status.secureStorage && (
        <div className="sunday-settings-hint">
          This computer has no secure key store, so keys cannot be saved in Sunday. Set them as environment variables
          before starting Sunday instead.
        </div>
      )}
    </div>
  );
}
