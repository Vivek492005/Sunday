// sunday-agent — Proactive Mode (F4).
//
// V1 is observe + report only (no auto-edits, no auto-runs — safety first).
//
// When `sunday.proactive.enabled` is true, this module:
//  - tracks last user activity via `onDidChangeTextDocument`,
//  - on save of a .ts/.tsx/.js file, waits 1s (debounced), then collects
//    `vscode.languages.getDiagnostics(doc.uri)` and surfaces the problem
//    count in a status-bar item: `$(sparkle) Proactive: checking <file>`.
// The user can switch the mode off at any time via the config flag.
//
//  - records each check that finds problems in the audit log
//    (~/.sunday/proactive.log, via the daemon's proactive/log),
//  - after you have been idle for `sunday.proactive.idleMinutes` with
//    errors in the Problems panel, offers once to have Sunday look at them.
//    Nothing is sent to the agent unless you click "Ask Sunday".
// "Sunday: Show Proactive Log" lists what was recorded.

import * as vscode from 'vscode';
import type { ProactiveActionRecord } from '@sunday/protocol';
import { AgentSender } from './agentSend.js';
import type { HostBridge } from './hostBridge.js';

// -- pure helpers ----------------------------------------------------------------

/** Config keys (read defensively — schema may not exist yet in package.json). */
const CONFIG_SECTION = 'sunday';
const CONFIG_KEY = 'proactive.enabled';

/**
 * Resolve whether proactive mode is enabled from a raw config value.
 * Any non-true value (undefined, false, junk) means disabled.
 */
export function isProactiveEnabled(raw: unknown): boolean {
  return raw === true;
}

/** Read the enabled flag from the workspace configuration, defaulting to false. */
export function readProactiveEnabled(): boolean {
  const cfg = vscode.workspace.getConfiguration(CONFIG_SECTION);
  const raw = cfg.get<unknown>(CONFIG_KEY);
  return isProactiveEnabled(raw);
}

/** File extensions that trigger a proactive diagnostic check on save. */
const WATCHED_EXTENSIONS = new Set(['.ts', '.tsx', '.js']);

/**
 * True when the saved document should trigger a proactive check:
 * watched extension (.ts/.tsx/.js) and a real file scheme.
 */
export function shouldCheckOnSave(fileName: string, scheme: string): boolean {
  if (scheme !== 'file') return false;
  const dot = fileName.lastIndexOf('.');
  if (dot < 0) return false;
  return WATCHED_EXTENSIONS.has(fileName.slice(dot).toLowerCase());
}

/**
 * Summarize a diagnostics array into error/warning counts for status display.
 * Pure so it can be unit tested without the vscode API.
 */
export function summarizeDiagnostics(
  diagnostics: ReadonlyArray<{ severity?: number | undefined }>,
): { errors: number; warnings: number } {
  let errors = 0;
  let warnings = 0;
  for (const d of diagnostics) {
    if (d.severity === 0) errors += 1; // DiagnosticSeverity.Error
    else if (d.severity === 1) warnings += 1; // DiagnosticSeverity.Warning
  }
  return { errors, warnings };
}

/** Status-bar text shown while a file is being checked. */
export function checkingText(fileName: string): string {
  const base = fileName.split(/[\\/]/).pop() ?? fileName;
  return `$(sparkle) Proactive: checking ${base}`;
}

/** Status-bar text shown after diagnostics are collected. */
export function resultText(fileName: string, errors: number, warnings: number): string {
  const base = fileName.split(/[\\/]/).pop() ?? fileName;
  if (errors === 0 && warnings === 0) return `$(check) Proactive: ${base} clean`;
  const parts: string[] = [];
  if (errors > 0) parts.push(`${errors} error${errors === 1 ? '' : 's'}`);
  if (warnings > 0) parts.push(`${warnings} warning${warnings === 1 ? '' : 's'}`);
  return `$(sparkle) Proactive: ${base} — ${parts.join(', ')}`;
}

// -- idle offer (pure) -------------------------------------------------------

export const DEFAULT_IDLE_MINUTES = 5;

/** Idle threshold from the raw setting: 1 to 240 minutes, default 5. */
export function readIdleMinutes(raw: unknown): number {
  return typeof raw === 'number' && Number.isFinite(raw) ? Math.min(240, Math.max(1, Math.round(raw))) : DEFAULT_IDLE_MINUTES;
}

export interface WorkspaceProblems {
  errors: number;
  /** Files with at least one error, most errors first. */
  files: Array<{ file: string; errors: number }>;
}

/** Count error diagnostics per file (warnings are left out of the idle offer). */
export function collectProblems(
  entries: ReadonlyArray<readonly [string, ReadonlyArray<{ severity?: number | undefined }>]>,
): WorkspaceProblems {
  const files: Array<{ file: string; errors: number }> = [];
  for (const [file, diags] of entries) {
    const { errors } = summarizeDiagnostics(diags);
    if (errors > 0) files.push({ file, errors });
  }
  files.sort((a, b) => b.errors - a.errors || a.file.localeCompare(b.file));
  return { errors: files.reduce((n, f) => n + f.errors, 0), files };
}

/** Offer help once per idle stretch, only when there are errors to look at. */
export function shouldOfferHelp(o: {
  now: number;
  lastActivityAt: number;
  idleMinutes: number;
  problems: WorkspaceProblems;
  offeredThisIdle: boolean;
}): boolean {
  return !o.offeredThisIdle && o.problems.errors > 0 && o.now - o.lastActivityAt >= o.idleMinutes * 60_000;
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

export function idleOfferMessage(p: WorkspaceProblems): string {
  return `While you were away, VS Code reported ${plural(p.errors, 'error')} in ${plural(p.files.length, 'file')}. Ask Sunday to look into them?`;
}

/** The prompt sent only after the user clicks "Ask Sunday". */
export function buildProblemsPrompt(p: WorkspaceProblems, maxFiles = 10): string {
  const shown = p.files.slice(0, maxFiles).map((f) => `- ${f.file} (${plural(f.errors, 'error')})`);
  const more = p.files.length > maxFiles ? [`- …and ${p.files.length - maxFiles} more`] : [];
  return [
    `The Problems panel shows ${plural(p.errors, 'error')} in these files:`,
    ...shown,
    ...more,
    '',
    'Read the errors, explain the likely cause of each, and propose fixes. Ask before changing files.',
  ].join('\n');
}

/** Markdown view of the audit log, newest first. */
export function formatAuditLog(actions: ReadonlyArray<ProactiveActionRecord>): string {
  if (actions.length === 0) return '# Sunday proactive log\n\nNothing recorded yet.\n';
  const rows = actions.map(
    (a) => `| ${a.at.replace('T', ' ').slice(0, 19)} | ${a.kind} | ${a.target.replace(/\|/g, '\\|')} | ${a.summary.replace(/\|/g, '\\|')}${a.undone ? ' (undone)' : ''} |`,
  );
  return ['# Sunday proactive log', '', '| When | Kind | Target | What happened |', '| --- | --- | --- | --- |', ...rows, ''].join('\n');
}

// -- registration ----------------------------------------------------------------

export interface ProactiveModeState {
  /** Timestamp (ms) of the last observed user activity. */
  lastActivityAt: number;
  /** True once the idle offer was shown; reset by the next user activity. */
  offeredThisIdle: boolean;
}

export interface ProactiveModeDeps {
  ensureBridge: () => Promise<HostBridge>;
  getCwd: () => string | undefined;
  log: (msg: string) => void;
}

/**
 * Register proactive mode. Listeners stay registered and read the setting on
 * every event, so turning it on or off takes effect without a reload.
 */
export function registerProactiveMode(context: vscode.ExtensionContext, deps: ProactiveModeDeps): vscode.Disposable {
  const state: ProactiveModeState = { lastActivityAt: Date.now(), offeredThisIdle: false };
  const disposables: vscode.Disposable[] = [];
  const sender = new AgentSender(deps);
  const record = (kind: ProactiveActionRecord['kind'], target: string, summary: string) =>
    deps
      .ensureBridge()
      .then((b) => b.proactiveLog({ kind, target, summary }))
      .catch((err: Error) => deps.log(`proactive: audit log write failed: ${err.message}`));

  const statusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 96);
  statusBar.name = 'Sunday Proactive Mode';
  disposables.push(statusBar);

  const touch = () => {
    state.lastActivityAt = Date.now();
    state.offeredThisIdle = false;
  };
  disposables.push(vscode.workspace.onDidChangeTextDocument(touch));
  disposables.push(vscode.window.onDidChangeTextEditorSelection(touch));

  let debounceTimer: ReturnType<typeof setTimeout> | undefined;
  disposables.push({
    dispose: () => {
      if (debounceTimer !== undefined) clearTimeout(debounceTimer);
    },
  });

  disposables.push(
    vscode.workspace.onDidSaveTextDocument((doc) => {
      touch();
      if (!readProactiveEnabled()) {
        statusBar.hide();
        return;
      }
      if (!shouldCheckOnSave(doc.fileName, doc.uri.scheme)) return;

      statusBar.text = checkingText(doc.fileName);
      statusBar.show();

      // Debounce: let the language service settle before reading diagnostics.
      if (debounceTimer !== undefined) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        const diagnostics = vscode.languages.getDiagnostics(doc.uri);
        const { errors, warnings } = summarizeDiagnostics(diagnostics);
        statusBar.text = resultText(doc.fileName, errors, warnings);
        statusBar.tooltip = 'Sunday proactive check — diagnostics only, no changes made';
        statusBar.show();
        if (errors + warnings > 0) {
          const kind = /\.tsx?$/i.test(doc.fileName) ? 'typecheck' : 'lint';
          void record(kind, vscode.workspace.asRelativePath(doc.uri), resultText(doc.fileName, errors, warnings).replace(/^\$\([a-z]+\) /, ''));
        }
      }, 1000);
    }),
  );

  // Idle offer: checked once a minute; asks once per idle stretch.
  const idleTimer = setInterval(() => {
    if (!readProactiveEnabled()) return;
    const cfg = vscode.workspace.getConfiguration(CONFIG_SECTION);
    const problems = collectProblems(
      vscode.languages
        .getDiagnostics()
        .filter(([uri]) => uri.scheme === 'file')
        .map(([uri, diags]) => [vscode.workspace.asRelativePath(uri), diags] as const),
    );
    const idleMinutes = readIdleMinutes(cfg.get<unknown>('proactive.idleMinutes'));
    if (!shouldOfferHelp({ now: Date.now(), lastActivityAt: state.lastActivityAt, idleMinutes, problems, offeredThisIdle: state.offeredThisIdle })) {
      return;
    }
    state.offeredThisIdle = true;
    void record('suggestion', `${problems.files.length} files`, `Offered to look into ${plural(problems.errors, 'error')} after ${idleMinutes} idle minutes`);
    void vscode.window.showInformationMessage(idleOfferMessage(problems), 'Ask Sunday', 'Not now').then(async (choice) => {
      if (choice !== 'Ask Sunday') return;
      try {
        await sender.send(buildProblemsPrompt(problems));
        void record('test-investigate', `${problems.files.length} files`, 'You asked Sunday to look into the reported errors');
      } catch (err) {
        vscode.window.showErrorMessage(`Sunday could not start: ${(err as Error).message}`);
      }
    });
  }, 60_000);
  disposables.push({ dispose: () => clearInterval(idleTimer) });

  disposables.push(
    vscode.commands.registerCommand('sunday.proactive.showLog', async () => {
      try {
        const b = await deps.ensureBridge();
        const { actions } = await b.proactiveHistory({ limit: 200 });
        const doc = await vscode.workspace.openTextDocument({ language: 'markdown', content: formatAuditLog(actions) });
        await vscode.window.showTextDocument(doc, { preview: true });
      } catch (err) {
        vscode.window.showErrorMessage(`Could not read the proactive log: ${(err as Error).message}`);
      }
    }),
  );

  context.subscriptions.push(...disposables);
  return vscode.Disposable.from(...disposables);
}
