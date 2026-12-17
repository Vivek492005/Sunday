// sunday-agent — Sunday Account status bar UI shell (Phase 9.a, minimal).
//
// Owns the "Sunday Account" status bar item and its menu:
//   - Signed OUT → `$(sign-in) Sign in to Sunday` → Google or GitHub OAuth
//     through the `sunday-google-auth` (`google`) or built-in (`github`)
//     authentication providers.
//   - Signed IN  → `$(account) <email> · <plan>` → quick-pick menu showing the
//     email, the plan badge (from the auth extension's exported Sunday session
//     info when available, otherwise "Basic"), plus "Sign out" / "Close".
//
// Deliberately no upgrade buttons, no billing links — those arrive in a later
// phase. Google sign-out goes through the auth extension's `sunday.google.signOut`
// command because `vscode.authentication` has no public session-removal API.
// GitHub sign-out directs to the Accounts menu (same limitation).
//
// Test boundary: everything that formats or derives UI state from session
// data lives in the pure functions below (unit-tested in accountView.test.ts).
// Only `registerAccountStatusBar` touches the real `vscode` API.
import * as vscode from 'vscode';
import { registerLoginModal, showLoginModal } from './loginModal.js';

/** Authentication provider id registered by the sunday-google-auth extension. */
export const GOOGLE_PROVIDER_ID = 'google';
/** Minimal identity scopes (openid/email/profile only — no Drive, Gmail, Calendar). */
export const GOOGLE_SCOPES: readonly string[] = ['openid', 'email', 'profile'];
/** Command contributed by sunday-google-auth that removes its session(s). */
export const GOOGLE_SIGN_OUT_COMMAND = 'sunday.google.signOut';
/** Extension id of the bundled Google auth provider (may be absent in dev hosts). */
export const GOOGLE_AUTH_EXTENSION_ID = 'sunday.sunday-google-auth';
/** Auth provider id of the built-in VS Code GitHub authentication extension. */
export const GITHUB_PROVIDER_ID = 'github';
/** GitHub scopes: identity + email + repo (repo enables cloning private repos). */
export const GITHUB_SCOPES: readonly string[] = ['read:user', 'user:email', 'repo'];
/** Supported sign-in providers, in display order. */
export type AuthProviderKind = 'google' | 'github';
export const AUTH_PROVIDERS: readonly AuthProviderKind[] = ['google', 'github'];
/** Command id shown on the status bar item / command palette for the account menu. */
export const ACCOUNT_MENU_COMMAND = 'sunday.account.showMenu';
/** Status bar priority — matches the sidecar health item (~100), right side. */
export const ACCOUNT_STATUS_BAR_PRIORITY = 100;
/** Plan shown when no Sunday session info (entitlements) is available yet. */
export const DEFAULT_PLAN = 'Basic';

/**
 * Sunday-side session info, exposed by the sunday-google-auth extension via
 * its exported `getSundaySession()` API. Not exposed today — every read is
 * defensive and falls back to the standard auth API (plan defaults to Basic).
 */
export interface SundaySessionInfo {
  email?: string;
  plan?: string;
  entitlements?: Record<string, unknown>;
}

/** UI state derived from the VS Code auth session (+ optional Sunday session). */
export interface AccountState {
  signedIn: boolean;
  provider?: AuthProviderKind;
  email?: string;
  plan: string;
}

/**
 * Normalize a raw plan string ("basic" | "Basic" | "SMART" | undefined, …)
 * to the badge text. Unknown values are title-cased; empty → "Basic".
 */
export function normalizePlan(raw: string | undefined): string {
  const p = (raw ?? '').trim().toLowerCase();
  if (!p) return DEFAULT_PLAN;
  return p.charAt(0).toUpperCase() + p.slice(1);
}

/** Derive account UI state from the auth session and the optional Sunday session. */
export function deriveAccountState(
  session: vscode.AuthenticationSession | undefined,
  sundaySession?: SundaySessionInfo | undefined,
  provider?: AuthProviderKind,
): AccountState {
  const email = session?.account?.label || sundaySession?.email;
  return {
    signedIn: Boolean(session),
    ...(provider ? { provider } : {}),
    ...(email ? { email } : {}),
    plan: normalizePlan(sundaySession?.plan),
  };
}

/** Status bar text for the account state. */
export function accountStatusBarLabel(state: AccountState): string {
  if (!state.signedIn) return '$(sign-in) Sign in to Sunday';
  const via = state.provider === 'github' ? ' · GitHub' : '';
  return `$(account) ${state.email ?? 'Sunday account'} · ${state.plan}${via}`;
}

/** Status bar hover tooltip for the account state. */
export function accountStatusBarTooltip(state: AccountState): string {
  if (!state.signedIn) return 'Sign in to your Sunday account (Google or GitHub)';
  const via = state.provider ? ` via ${state.provider === 'github' ? 'GitHub' : 'Google'}` : '';
  return `Sunday account — ${state.email ?? 'signed in'}${via} · Plan: ${state.plan}`;
}

/** Discriminant for identifying account quick-pick items (pure + testable). */
export type AccountPickAction =
  | 'sign-in-google'
  | 'sign-in-github'
  | 'email-info'
  | 'sign-out'
  | 'close';

/** A quick-pick row in the account menu, tagged by kind. */
export interface AccountPickItem extends vscode.QuickPickItem {
  action: AccountPickAction;
}

/** Signed-out menu: "Sign in with Google" and "Sign in with GitHub" rows. */
export function buildSignedOutPickItems(): AccountPickItem[] {
  return [
    {
      action: 'sign-in-google',
      label: '$(sign-in) Sign in with Google',
      description: '200 free AI requests/day via the Sunday hosted gateway',
    },
    {
      action: 'sign-in-github',
      label: '$(github) Sign in with GitHub',
      description: 'Also enables one-click repo import',
    },
  ];
}

/**
 * Signed-in menu: email row with the plan badge, then "Sign out" and "Close".
 */
export function buildSignedInPickItems(state: AccountState): AccountPickItem[] {
  return [
    {
      action: 'email-info',
      label: `$(account) ${state.email ?? 'Sunday account'}`,
      description: `Plan: ${state.plan}`,
    },
    {
      action: 'sign-out',
      label: '$(sign-out) Sign out',
      description: "Sign out of your Sunday account on this device",
    },
    {
      action: 'close',
      label: '$(close) Close',
    },
  ];
}

/** Action the signed-out menu pick resolves to. */
export function signedOutPickAction(
  pick: AccountPickItem | undefined,
): 'signInGoogle' | 'signInGitHub' | 'none' {
  switch (pick?.action) {
    case 'sign-in-google':
      return 'signInGoogle';
    case 'sign-in-github':
      return 'signInGitHub';
    default:
      return 'none';
  }
}

/** Action the signed-in menu pick resolves to. */
export function signedInPickAction(pick: AccountPickItem | undefined): 'signOut' | 'close' | 'none' {
  switch (pick?.action) {
    case 'sign-out':
      return 'signOut';
    case 'close':
    case 'email-info':
      return 'close';
    default:
      return 'none';
  }
}

// -- vscode wiring (not unit-tested; keep it a thin shell) ----------------------

export interface AccountViewDeps {
  log?: (msg: string) => void;
  /** Called after a successful sign-in (e.g. to refresh cached entitlements). */
  onSignedIn?: () => void;
  /** Called after a successful sign-out (e.g. to clear cached entitlements). */
  onSignedOut?: () => void;
}

async function getAuthSession(
  provider: AuthProviderKind,
  createIfNone: boolean,
): Promise<vscode.AuthenticationSession | undefined> {
  const providerId = provider === 'github' ? GITHUB_PROVIDER_ID : GOOGLE_PROVIDER_ID;
  const scopes = provider === 'github' ? [...GITHUB_SCOPES] : [...GOOGLE_SCOPES];
  try {
    return await vscode.authentication.getSession(providerId, scopes, { createIfNone });
  } catch {
    // Provider not installed/available (e.g. plain upstream VS Code without
    // the bundled auth extensions) — treat as signed out.
    return undefined;
  }
}

/** Return the first active session across providers (Google preferred). */
async function getAnySession(): Promise<
  { session: vscode.AuthenticationSession; provider: AuthProviderKind } | undefined
> {
  for (const provider of AUTH_PROVIDERS) {
    const session = await getAuthSession(provider, false);
    if (session) return { session, provider };
  }
  return undefined;
}

/**
 * Defensive read of the auth extension's exported Sunday session API.
 * Returns `undefined` (→ plan falls back to "Basic") when the extension is
 * absent, inactive, or the API is not exposed yet.
 */
async function getSundaySessionInfo(): Promise<SundaySessionInfo | undefined> {
  try {
    const ext = vscode.extensions.getExtension<{
      getSundaySession?: () => Promise<SundaySessionInfo | undefined>;
    }>(GOOGLE_AUTH_EXTENSION_ID);
    const fn = ext?.exports?.getSundaySession;
    if (typeof fn === 'function') {
      return (await fn()) ?? undefined;
    }
  } catch {
    // Not available — fall through to the Basic default.
  }
  return undefined;
}

/**
 * Register the Sunday Account status bar item + menu command.
 * Refreshes on activation and whenever the auth provider's sessions change.
 */
export function registerAccountStatusBar(
  context: vscode.ExtensionContext,
  deps: AccountViewDeps = {},
): vscode.Disposable {
  const log = deps.log ?? (() => undefined);
  const item = vscode.window.createStatusBarItem(
    vscode.StatusBarAlignment.Right,
    ACCOUNT_STATUS_BAR_PRIORITY,
  );
  item.name = 'Sunday Account';
  item.command = ACCOUNT_MENU_COMMAND;

  let state: AccountState = { signedIn: false, plan: DEFAULT_PLAN };

  const render = (): void => {
    item.text = accountStatusBarLabel(state);
    item.tooltip = accountStatusBarTooltip(state);
    item.show();
  };

  const refresh = async (): Promise<void> => {
    try {
      const found = await getAnySession();
      // Sunday session info (plan badge) is only available via the Google
      // auth extension today; GitHub sessions fall back to the Basic default.
      const sunday =
        found?.provider === 'google' ? await getSundaySessionInfo() : undefined;
      state = deriveAccountState(found?.session, sunday, found?.provider);
    } catch (err) {
      // Never break activation on auth failures; stay in the signed-out UI.
      log(`account: refresh failed: ${(err as Error).message}`);
      state = { signedIn: false, plan: DEFAULT_PLAN };
    }
    render();
  };

  const signIn = async (provider: AuthProviderKind): Promise<void> => {
    const providerName = provider === 'github' ? 'GitHub' : 'Google';
    try {
      await getAuthSession(provider, true);
      // onDidChangeSessions normally refreshes the UI; refresh here too in
      // case the provider does not fire the event.
      await refresh();
      deps.onSignedIn?.();
    } catch (err) {
      void vscode.window.showErrorMessage(
        `Sunday sign-in failed: ${(err as Error).message}. ` +
          `Make sure the ${providerName} authentication provider is installed.`,
      );
    }
  };

  const signOut = async (): Promise<void> => {
    try {
      if (state.provider === 'google') {
        // `vscode.authentication` has no public session-removal API, so Google
        // sign-out is delegated to the auth extension's own command when present.
        const commands = await vscode.commands.getCommands(true);
        if (!commands.includes(GOOGLE_SIGN_OUT_COMMAND)) {
          void vscode.window.showInformationMessage(
            'Sign-out is not available in this build. ' +
              'Use the Accounts menu (bottom-left) to sign out of Google.',
          );
          return;
        }
        await vscode.commands.executeCommand(GOOGLE_SIGN_OUT_COMMAND);
      } else {
        // GitHub (built-in provider): no programmatic sign-out API either.
        void vscode.window.showInformationMessage(
          'Use the Accounts menu (bottom-left) to sign out of GitHub.',
        );
        return;
      }
      await refresh();
      deps.onSignedOut?.();
    } catch (err) {
      void vscode.window.showErrorMessage(`Sunday sign-out failed: ${(err as Error).message}`);
    }
  };

  const showMenu = async (): Promise<void> => {
    if (!state.signedIn) {
      // Use the centered Sunday login modal with logo (user request 2026-10-11)
      const provider = await showLoginModal();
      if (provider === 'google') await signIn('google');
      else if (provider === 'github') await signIn('github');
      return;
    }
    const pick = await vscode.window.showQuickPick<AccountPickItem>(
      buildSignedInPickItems(state),
      { title: 'Sunday Account', placeHolder: state.email },
    );
    if (signedInPickAction(pick) === 'signOut') await signOut();
  };

  const menuSub = vscode.commands.registerCommand(ACCOUNT_MENU_COMMAND, () => {
    void showMenu();
  });
  // "Sunday: Show Sign-In" is declared in package.json; before, nothing
  // registered it, so running it from the Command Palette failed.
  const modalSub = registerLoginModal(context, signIn);
  const sessionSub = vscode.authentication.onDidChangeSessions((e) => {
    if (e.provider.id === GOOGLE_PROVIDER_ID || e.provider.id === GITHUB_PROVIDER_ID) {
      void refresh();
    }
  });

  render();
  void refresh();

  return {
    dispose: () => {
      menuSub.dispose();
      modalSub.dispose();
      sessionSub.dispose();
      item.dispose();
    },
  };
}
