// Wiring gap b: `sunday.account.showLoginModal` is declared in package.json
// but nothing registered it, so the Command Palette entry failed. The
// account status bar now registers it, and disposes it with the status bar.
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';

const registered = new Map<string, { disposed: boolean }>();

vi.mock('vscode', () => ({
  StatusBarAlignment: { Left: 1, Right: 2 },
  window: {
    createStatusBarItem: () => ({ show: () => undefined, dispose: () => undefined }),
    showQuickPick: async () => undefined,
    showErrorMessage: async () => undefined,
    showInformationMessage: async () => undefined,
  },
  commands: {
    registerCommand: (id: string) => {
      const entry = { disposed: false };
      registered.set(id, entry);
      return { dispose: () => (entry.disposed = true) };
    },
    executeCommand: async () => undefined,
    getCommands: async () => [],
  },
  authentication: {
    getSession: async () => undefined,
    onDidChangeSessions: () => ({ dispose: () => undefined }),
  },
}));

import { registerAccountStatusBar } from './accountView.js';
import { SHOW_LOGIN_MODAL_COMMAND } from './loginModal.js';

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
// sunday.account.refreshEntitlements is registered in extension.ts.
const OWNED = ['sunday.account.showMenu', SHOW_LOGIN_MODAL_COMMAND];

describe('registerAccountStatusBar', () => {
  it('registers the account menu and sign-in commands and disposes them', () => {
    registered.clear();
    const sub = registerAccountStatusBar({ subscriptions: [] } as never);
    const declared = (pkg.contributes.commands as Array<{ command: string }>).map((c) => c.command);
    for (const id of OWNED) {
      expect(declared, id).toContain(id);
      expect(registered.has(id), id).toBe(true);
    }
    sub.dispose();
    for (const id of OWNED) expect(registered.get(id)?.disposed, id).toBe(true);
  });
});
