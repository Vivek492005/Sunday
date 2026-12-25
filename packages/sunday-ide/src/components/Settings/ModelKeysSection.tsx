/**
 * Settings > AI models: what the Sunday account gives, and the user's own
 * OpenRouter and Google AI Studio keys. A key is typed here, sent once to the
 * main process (which encrypts it with the OS key store) and never shown
 * again: the renderer only learns whether a key is set.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { agentService } from '../../services/agentService';
import type { AgentAccess } from '../../services/agentService';
import type { KeyProvider, KeyStatus } from '../../../electron/providerKeys';
import { KEY_ROWS, accountLine, keyRowModeFor, type KeyRowInfo, type KeyStatusView } from './modelKeysView';

const openLink = (url: string) => void window.sunday?.live.openExternal(url);

function KeyRow({ row, status, onChange }: { row: KeyRowInfo; status: KeyStatusView; onChange: (s: KeyStatus) => void }) {
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mode = keyRowModeFor(status, row.provider);

  const save = async () => {
    if (!value.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const r = await agentService.saveKey(row.provider, value);
      if (r.ok) {
        setValue('');
        onChange(r.status);
      } else setError(r.error);
    } catch {
      setError('The key could not be saved.');
    } finally {
      setBusy(false);
    }
  };
  const remove = async (provider: KeyProvider) => {
    setBusy(true);
    setError(null);
    try {
      onChange(await agentService.removeKey(provider));
    } catch {
      setError('The key could not be removed.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="sunday-setting-row sunday-key-row" data-key-provider={row.provider}>
      <div className="sunday-setting-meta">
        <div className="sunday-setting-label">{row.label}</div>
        <div className="sunday-setting-hint">
          {row.hint}{' '}
          <button type="button" className="sunday-link-btn" onClick={() => openLink(row.getKeyUrl)}>
            Get a key
          </button>
        </div>
        {error && <div className="sunday-setting-hint sunday-settings-error">{error}</div>}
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
        {mode === 'enter' && (
          <form
            className="sunday-key-form"
            onSubmit={(e) => {
              e.preventDefault();
              void save();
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
            <button type="submit" className="sunday-btn" disabled={busy || !value.trim()}>
              Save
            </button>
          </form>
        )}
      </div>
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
