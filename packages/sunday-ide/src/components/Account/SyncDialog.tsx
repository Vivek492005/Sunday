/**
 * "Sync with your account" dialog, opened from the account menu.
 *
 * One button syncs both ways (electron/syncService.ts): the account's copy
 * is merged into this computer, then this computer's state is uploaded.
 * Everything is encrypted here with the passphrase typed below; it is never
 * stored, so the field starts empty every time. On the first sync (no copy
 * on the account yet) the passphrase is typed twice, since a typo would lock
 * every other computer out.
 */
import React, { useEffect, useRef, useState } from 'react';
import { CloseIcon } from '../icons';
import {
  SETTINGS_APPLIED_EVENT,
  currentSettings,
  settingsService,
  type SundaySettings,
} from '../../services/settingsService';
import '../Settings/settings.css';
import './account.css';

type Status =
  | { state: 'loading' }
  | { state: 'signed-out' }
  | { state: 'no-copy' }
  | { state: 'copy'; updatedAt: string }
  | { state: 'unavailable'; error: string };

// Mirrors SYNC_MIN_PASSPHRASE in @sunday/context (session-sync), which the
// main process enforces; the renderer cannot load that Node module.
const MIN = 8;

/** The preload bridge for sync; missing outside the Electron shell. */
function syncApi() {
  const api = window.sunday?.sync;
  if (!api) throw new Error('Sync is not available in this window.');
  return api;
}

/** The "Include chat sessions" setting, kept current as settings change. */
function useIncludeSessions(): boolean {
  const [on, setOn] = useState(currentSettings().syncIncludeSessions === true);
  useEffect(() => {
    let live = true;
    void settingsService.get().then((s) => live && setOn(s.syncIncludeSessions === true));
    const onApplied = (e: Event) => setOn((e as CustomEvent<SundaySettings>).detail.syncIncludeSessions === true);
    window.addEventListener(SETTINGS_APPLIED_EVENT, onApplied);
    return () => {
      live = false;
      window.removeEventListener(SETTINGS_APPLIED_EVENT, onApplied);
    };
  }, []);
  return on;
}

function when(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString();
}

export function SyncDialog({ onClose }: { onClose: () => void }) {
  const [status, setStatus] = useState<Status>({ state: 'loading' });
  const [pass, setPass] = useState('');
  const [again, setAgain] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const includeSessions = useIncludeSessions();
  const passRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let live = true;
    void Promise.resolve()
      .then(() => syncApi().status())
      .then((s) => live && setStatus(s))
      .catch(() => live && setStatus({ state: 'unavailable', error: 'Sync is not available in this window.' }));
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [busy, onClose]);

  useEffect(() => {
    if (status.state === 'copy' || status.state === 'no-copy') passRef.current?.focus();
  }, [status.state]);

  const first = status.state === 'no-copy';
  const ready = (status.state === 'copy' || first) && !busy;
  const problem =
    pass.length > 0 && pass.length < MIN
      ? `At least ${MIN} characters.`
      : first && again.length > 0 && again !== pass
        ? 'The two passphrases differ.'
        : '';
  const canSync = ready && pass.length >= MIN && (!first || again === pass);

  const onSync = async () => {
    if (!canSync) return;
    setBusy(true);
    setResult(null);
    try {
      const r = await syncApi().run({ passphrase: pass, includeSessions });
      if (r.ok) {
        setResult({ ok: true, text: r.summary });
        setStatus({ state: 'copy', updatedAt: r.updatedAt });
        setAgain('');
      } else {
        setResult({ ok: false, text: r.error });
        if (r.signedOut) window.dispatchEvent(new CustomEvent('sunday:account:changed'));
      }
    } catch (e) {
      setResult({ ok: false, text: e instanceof Error ? e.message : 'Sync failed.' });
    } finally {
      setPass('');
      setBusy(false);
    }
  };

  return (
    <div className="sunday-modal-backdrop" onClick={() => !busy && onClose()} role="presentation">
      <div
        className="sunday-modal sunday-sync-dialog"
        role="dialog"
        aria-label="Sync with your account"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="sunday-modal-header">
          <span className="title">SYNC WITH YOUR ACCOUNT</span>
          <button className="sunday-icon-btn" onClick={onClose} disabled={busy} aria-label="Close">
            <CloseIcon size={14} />
          </button>
        </div>
        <div className="sunday-sync-body">
          <p className="sunday-sync-text">
            Your memories and learned rules{includeSessions ? ', and your chat sessions,' : ''} are
            encrypted on this computer before they are uploaded. Sunday's server stores them but cannot
            read them. Nothing here is deleted: what your other computers have is added.
          </p>
          <div className="sunday-sync-state" data-sync-state={status.state}>
            {status.state === 'loading' && 'Checking your account…'}
            {status.state === 'signed-out' && 'Sign in first (top right), then sync.'}
            {status.state === 'no-copy' && 'First sync: choose a passphrase. Use the same one on every computer.'}
            {status.state === 'copy' && `Copy on your account from ${when(status.updatedAt)}.`}
            {status.state === 'unavailable' && status.error}
          </div>
          {(status.state === 'copy' || first) && (
            <>
              <label className="sunday-sync-field">
                <span>Passphrase</span>
                <input
                  ref={passRef}
                  type="password"
                  autoComplete="off"
                  value={pass}
                  disabled={busy}
                  onChange={(e) => setPass(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void onSync();
                  }}
                />
              </label>
              {first && (
                <label className="sunday-sync-field">
                  <span>Passphrase again</span>
                  <input
                    type="password"
                    autoComplete="off"
                    value={again}
                    disabled={busy}
                    onChange={(e) => setAgain(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') void onSync();
                    }}
                  />
                </label>
              )}
              <label className="sunday-sync-check">
                <input
                  type="checkbox"
                  checked={includeSessions}
                  disabled={busy}
                  onChange={(e) => void settingsService.set({ syncIncludeSessions: e.target.checked })}
                />
                <span>Include chat sessions (newest first, up to 5 MiB)</span>
              </label>
              <p className="sunday-sync-note">
                Sunday never stores this passphrase. Without it, the copy on your account cannot be opened.
              </p>
              {problem && <div className="sunday-sync-problem">{problem}</div>}
            </>
          )}
          {result && (
            <div className={`sunday-sync-result ${result.ok ? 'ok' : 'bad'}`} role="status">
              {result.text}
            </div>
          )}
        </div>
        <div className="sunday-sync-actions">
          <button className="sunday-sync-cancel" onClick={onClose} disabled={busy}>
            {result?.ok ? 'Done' : 'Cancel'}
          </button>
          {(status.state === 'copy' || first) && (
            <button className="sunday-sync-go" disabled={!canSync} onClick={() => void onSync()}>
              {busy ? 'Syncing…' : 'Sync now'}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
