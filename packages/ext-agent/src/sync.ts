// sunday-agent — end-to-end encrypted session sync (D3), VS Code side.
//
// The work is shared with the desktop IDE: packages/context/src/session-sync.ts
// encrypts with a key from the user's passphrase (PBKDF2-SHA256, AES-256-GCM),
// and merges a download into ~/.sunday instead of replacing anything. The
// passphrase is asked through an input box each time, never stored, never
// logged and never sent: only the ciphertext leaves the machine, and the
// gateway stores it verbatim (packages/hosted-gateway/src/sync.ts).
//
// Opt-in: `sunday.sync.enabled` (default false). Chat sessions are included
// only with `sunday.sync.includeSessions`. When sync is disabled, the
// commands explain how to enable it instead of doing anything.

import * as os from 'node:os';
import * as vscode from 'vscode';
import {
  SYNC_BLOB_MAX_BYTES,
  SYNC_MIN_PASSPHRASE,
  SyncCryptoError,
  SyncHttpError,
  SyncTooLargeError,
  WrongPassphraseError,
  httpSyncTransport,
  syncNow,
  syncPaths,
  type SyncNowReport,
  type SyncTransport,
} from '@sunday/context/dist/session-sync.js';
import { getSessionToken, resolveGatewayUrl, DEFAULT_GATEWAY_URL } from './usage/gatewayClient.js';

export { SYNC_BLOB_MAX_BYTES };

/** Command ids. */
export const SYNC_UPLOAD_COMMAND = 'sunday.sync.upload';
export const SYNC_DOWNLOAD_COMMAND = 'sunday.sync.download';
/** Shown when the commands run while sync is disabled. */
export const SYNC_DISABLED_MESSAGE =
  'Session sync is disabled. Enable it in Settings → Sunday → Sync: Enabled ' +
  '(sunday.sync.enabled), then run this command again.';

export type SyncOutcome = 'synced' | 'cancelled' | 'disabled' | 'failed';

/** Everything the commands need, injectable for tests (no vscode inside). */
export interface SyncCommandDeps {
  isEnabled(): boolean;
  includeSessions(): boolean;
  promptPassphrase(mode: 'upload' | 'download'): Promise<string | undefined>;
  getToken(): Promise<string | undefined>;
  transportFor(token: string): SyncTransport;
  home: string;
  showInfo(msg: string): void | Promise<void>;
  showError(msg: string): void | Promise<void>;
  log(msg: string): void;
  /** PBKDF2 rounds for uploads (tests use fewer). */
  iterations?: number;
}

function summary(r: SyncNowReport, mode: 'upload' | 'download'): string {
  const d = r.downloaded;
  const got = d
    ? `${d.memoriesAdded} memories, ${d.rulesAdded} rules and ${d.sessionsAdded} sessions added here`
    : 'no copy on your account yet';
  if (mode === 'download') return `Sunday sync: ${got}. Nothing was uploaded.`;
  const left = r.uploaded.sessionsLeftOut ? ` (${r.uploaded.sessionsLeftOut} older sessions did not fit)` : '';
  return (
    `Sunday sync: ${got}; uploaded ${r.uploaded.memories} memories` +
    `${r.uploaded.rules ? ', your rules' : ''} and ${r.uploaded.sessions} sessions${left}, end-to-end encrypted.`
  );
}

/**
 * upload: download and merge, then upload this computer's state.
 * download: download and merge only.
 * Either way nothing local is replaced; changed files are backed up first.
 */
export async function runSyncCommand(mode: 'upload' | 'download', deps: SyncCommandDeps): Promise<SyncOutcome> {
  if (!deps.isEnabled()) {
    await deps.showInfo(SYNC_DISABLED_MESSAGE);
    return 'disabled';
  }
  const token = await deps.getToken();
  if (!token) {
    await deps.showError('Sign in to Sunday (status bar → Sunday Account) before syncing.');
    return 'failed';
  }
  const passphrase = await deps.promptPassphrase(mode);
  if (!passphrase) return 'cancelled';
  try {
    const r = await syncNow({
      paths: syncPaths(deps.home),
      passphrase,
      transport: deps.transportFor(token),
      includeSessions: deps.includeSessions(),
      downloadOnly: mode === 'download',
      ...(deps.iterations ? { iterations: deps.iterations } : {}),
    });
    await deps.showInfo(summary(r, mode));
    return 'synced';
  } catch (err) {
    if (err instanceof WrongPassphraseError) {
      await deps.showError('Wrong passphrase: the synced data could not be decrypted. Nothing was changed.');
    } else if (err instanceof SyncHttpError || err instanceof SyncTooLargeError || err instanceof SyncCryptoError) {
      await deps.showError(err.message);
    } else {
      deps.log(`sync failed: ${(err as Error).message}`);
      await deps.showError(`Sync failed: ${(err as Error).message}`);
    }
    return 'failed';
  }
}

// -- vscode wiring --------------------------------------------------------------

export interface RegisterSyncDeps {
  context: vscode.ExtensionContext;
  log?: (msg: string) => void;
}

/** Register `sunday.sync.upload` / `sunday.sync.download`. */
export function registerSyncCommands(deps: RegisterSyncDeps): vscode.Disposable[] {
  const { context } = deps;
  const log = deps.log ?? (() => undefined);
  const config = () => vscode.workspace.getConfiguration('sunday');
  const base = (): SyncCommandDeps => ({
    isEnabled: () => config().get<boolean>('sync.enabled', false),
    includeSessions: () => config().get<boolean>('sync.includeSessions', false),
    promptPassphrase: async (mode) =>
      vscode.window.showInputBox({
        password: true,
        prompt:
          mode === 'upload'
            ? 'Sync passphrase (the same on every computer; never stored or sent)'
            : 'Sync passphrase to open the copy on your account',
        placeHolder: 'Sync passphrase',
        validateInput: (v) =>
          v.length === 0 || v.length >= SYNC_MIN_PASSPHRASE ? undefined : `At least ${SYNC_MIN_PASSPHRASE} characters.`,
      }),
    getToken: () =>
      getSessionToken({
        getExtensionExports: (id) => vscode.extensions.getExtension(id)?.exports,
        secretGet: async (key) => (await context.secrets.get(key)) ?? undefined,
      }),
    transportFor: (token) => {
      let url: string;
      try {
        url = resolveGatewayUrl(config());
      } catch {
        url = DEFAULT_GATEWAY_URL;
      }
      return httpSyncTransport(url, token);
    },
    home: os.homedir(),
    showInfo: (msg) => {
      void vscode.window.showInformationMessage(msg);
    },
    showError: (msg) => {
      void vscode.window.showErrorMessage(msg);
    },
    log,
  });

  return [
    vscode.commands.registerCommand(SYNC_UPLOAD_COMMAND, () => {
      void runSyncCommand('upload', base());
    }),
    vscode.commands.registerCommand(SYNC_DOWNLOAD_COMMAND, () => {
      void runSyncCommand('download', base());
    }),
  ];
}
