// Tests for proactive mode: pure helpers plus registration behavior with a
// mocked `vscode` (same vi.mock pattern as chatView.test.ts / codeActions.test.ts).
import { beforeEach, describe, expect, it, vi } from 'vitest';

type SaveDoc = { fileName: string; uri: { scheme: string } };
type Diag = { severity?: number };

const mocks = vi.hoisted(() => ({
  config: {} as Record<string, unknown>,
  getConfiguration: vi.fn(),
  onDidSaveTextDocument: vi.fn(
    (_fn: (doc: SaveDoc) => void): { dispose: () => void } => ({ dispose: () => undefined }),
  ),
  onDidChangeTextDocument: vi.fn((_fn: () => void) => ({ dispose: () => undefined })),
  onDidChangeTextEditorSelection: vi.fn((_fn: () => void) => ({ dispose: () => undefined })),
  createStatusBarItem: vi.fn(() => ({
    dispose: () => undefined,
    show: vi.fn(),
    hide: vi.fn(),
    text: '',
    tooltip: '',
  })),
  perFile: [] as Diag[],
  all: [] as Array<[{ scheme: string; path: string }, Diag[]]>,
  showInformationMessage: vi.fn(async (..._args: unknown[]) => undefined as string | undefined),
  showErrorMessage: vi.fn(),
  registerCommand: vi.fn((_id: string, _fn: () => unknown) => ({ dispose: () => undefined })),
  executeCommand: vi.fn(async () => undefined),
  openTextDocument: vi.fn(async (o: { content: string }) => o),
  showTextDocument: vi.fn(async () => undefined),
}));

vi.mock('vscode', () => ({
  StatusBarAlignment: { Left: 1, Right: 2 },
  Disposable: { from: (...ds: { dispose(): void }[]) => ({ dispose: () => ds.forEach((d) => d.dispose()) }) },
  workspace: {
    getConfiguration: mocks.getConfiguration,
    onDidSaveTextDocument: mocks.onDidSaveTextDocument,
    onDidChangeTextDocument: mocks.onDidChangeTextDocument,
    asRelativePath: (u: { path?: string } | string) => (typeof u === 'string' ? u : (u.path ?? 'x')),
    openTextDocument: mocks.openTextDocument,
  },
  window: {
    createStatusBarItem: mocks.createStatusBarItem,
    onDidChangeTextEditorSelection: mocks.onDidChangeTextEditorSelection,
    showInformationMessage: mocks.showInformationMessage,
    showErrorMessage: mocks.showErrorMessage,
    showTextDocument: mocks.showTextDocument,
  },
  commands: { registerCommand: mocks.registerCommand, executeCommand: mocks.executeCommand },
  languages: {
    getDiagnostics: vi.fn((uri?: unknown) => (uri ? mocks.perFile : mocks.all)),
  },
}));

import {
  buildProblemsPrompt,
  checkingText,
  collectProblems,
  formatAuditLog,
  isProactiveEnabled,
  readIdleMinutes,
  readProactiveEnabled,
  registerProactiveMode,
  resultText,
  shouldCheckOnSave,
  shouldOfferHelp,
  summarizeDiagnostics,
} from './proactiveMode.js';

const context = { subscriptions: [] as { dispose(): void }[] } as never;

function setConfig(enabled: unknown, idleMinutes?: unknown) {
  mocks.config = { 'proactive.enabled': enabled, 'proactive.idleMinutes': idleMinutes };
  mocks.getConfiguration.mockReturnValue({ get: (key: string) => mocks.config[key] });
}

function fakeBridge() {
  return {
    proactiveLog: vi.fn(async (p: { kind: string; target: string; summary: string }) => ({
      action: { id: '1', at: '2026-12-13T10:00:00Z', ...p },
    })),
    proactiveHistory: vi.fn(async () => ({
      actions: [{ id: '1', at: '2026-12-13T10:00:00.000Z', kind: 'typecheck', target: 'src/a.ts', summary: 'a.ts — 1 error' }],
    })),
    sessionCreate: vi.fn(async () => ({ session: { id: 's1' } })),
    chatSend: vi.fn(async () => ({ turnId: 't1' })),
  };
}

function register(bridge = fakeBridge()) {
  const d = registerProactiveMode(context, { ensureBridge: async () => bridge as never, getCwd: () => '/ws', log: () => undefined });
  return { d, bridge };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.perFile = [];
  mocks.all = [];
  mocks.showInformationMessage.mockResolvedValue(undefined);
});

describe('isProactiveEnabled', () => {
  it('true only for literal true', () => {
    expect(isProactiveEnabled(true)).toBe(true);
    expect(isProactiveEnabled(false)).toBe(false);
    expect(isProactiveEnabled(undefined)).toBe(false);
    expect(isProactiveEnabled('true')).toBe(false);
    expect(isProactiveEnabled(1)).toBe(false);
  });
});

describe('readProactiveEnabled', () => {
  it('reads sunday config defensively, defaults to false', () => {
    setConfig(undefined);
    expect(readProactiveEnabled()).toBe(false);
    expect(mocks.getConfiguration).toHaveBeenCalledWith('sunday');
    setConfig(true);
    expect(readProactiveEnabled()).toBe(true);
  });
});

describe('shouldCheckOnSave', () => {
  it('watches .ts/.tsx/.js on file scheme', () => {
    expect(shouldCheckOnSave('/a/b.ts', 'file')).toBe(true);
    expect(shouldCheckOnSave('/a/b.tsx', 'file')).toBe(true);
    expect(shouldCheckOnSave('/a/b.js', 'file')).toBe(true);
    expect(shouldCheckOnSave('/a/B.TS', 'file')).toBe(true);
  });

  it('ignores other extensions and non-file schemes', () => {
    expect(shouldCheckOnSave('/a/b.css', 'file')).toBe(false);
    expect(shouldCheckOnSave('/a/b.jsx', 'file')).toBe(false);
    expect(shouldCheckOnSave('/a/Makefile', 'file')).toBe(false);
    expect(shouldCheckOnSave('/a/b.ts', 'untitled')).toBe(false);
    expect(shouldCheckOnSave('/a/b.ts', 'vscode-remote')).toBe(false);
  });
});

describe('summarizeDiagnostics and status text', () => {
  it('counts errors and warnings, ignores other severities', () => {
    expect(summarizeDiagnostics([{ severity: 0 }, { severity: 0 }, { severity: 1 }, { severity: 2 }, {}])).toEqual({ errors: 2, warnings: 1 });
    expect(summarizeDiagnostics([])).toEqual({ errors: 0, warnings: 0 });
  });

  it('formats checking and result text', () => {
    expect(checkingText('/x/y/z.ts')).toBe('$(sparkle) Proactive: checking z.ts');
    expect(resultText('/x/a.ts', 0, 0)).toBe('$(check) Proactive: a.ts clean');
    expect(resultText('/x/a.ts', 1, 2)).toBe('$(sparkle) Proactive: a.ts — 1 error, 2 warnings');
  });
});

describe('idle offer helpers', () => {
  const problems = collectProblems([
    ['src/a.ts', [{ severity: 0 }, { severity: 1 }]],
    ['src/b.ts', [{ severity: 0 }, { severity: 0 }]],
    ['src/c.ts', [{ severity: 1 }]],
  ]);

  it('counts errors per file, most first, and leaves out warning-only files', () => {
    expect(problems).toEqual({ errors: 3, files: [{ file: 'src/b.ts', errors: 2 }, { file: 'src/a.ts', errors: 1 }] });
  });

  it('offers only after the idle time, only with errors, and once per idle stretch', () => {
    const base = { now: 10 * 60_000, lastActivityAt: 0, idleMinutes: 5, problems, offeredThisIdle: false };
    expect(shouldOfferHelp(base)).toBe(true);
    expect(shouldOfferHelp({ ...base, lastActivityAt: 6 * 60_000 })).toBe(false);
    expect(shouldOfferHelp({ ...base, offeredThisIdle: true })).toBe(false);
    expect(shouldOfferHelp({ ...base, problems: { errors: 0, files: [] } })).toBe(false);
  });

  it('clamps the idle setting', () => {
    expect(readIdleMinutes(undefined)).toBe(5);
    expect(readIdleMinutes(0)).toBe(1);
    expect(readIdleMinutes(1000)).toBe(240);
    expect(readIdleMinutes('7')).toBe(5);
  });

  it('builds a prompt that names the files and asks before changing them', () => {
    const p = buildProblemsPrompt(problems);
    expect(p).toContain('- src/b.ts (2 errors)');
    expect(p).toContain('Ask before changing files');
  });

  it('formats the audit log as a table', () => {
    expect(formatAuditLog([])).toContain('Nothing recorded yet');
    const md = formatAuditLog([{ id: '1', at: '2026-12-13T10:00:00.000Z', kind: 'lint', target: 'a|b.js', summary: 'x', undone: true }]);
    expect(md).toContain('| 2026-12-13 10:00:00 | lint | a\\|b.js | x (undone) |');
  });
});

describe('registerProactiveMode', () => {
  it('does nothing on save while the setting is off, and starts when it is turned on', () => {
    vi.useFakeTimers();
    try {
      const item = { dispose: () => undefined, show: vi.fn(), hide: vi.fn(), text: '', tooltip: '' };
      mocks.createStatusBarItem.mockReturnValue(item);
      setConfig(false);
      register();
      const save = mocks.onDidSaveTextDocument.mock.calls[0]![0];
      save({ fileName: '/x/a.ts', uri: { scheme: 'file' } });
      expect(item.text).toBe('');
      setConfig(true);
      save({ fileName: '/x/a.ts', uri: { scheme: 'file' } });
      expect(item.text).toBe('$(sparkle) Proactive: checking a.ts');
    } finally {
      vi.useRealTimers();
    }
  });

  it('on save with problems: shows the result and records it in the audit log', async () => {
    vi.useFakeTimers();
    try {
      setConfig(true);
      const item = { dispose: () => undefined, show: vi.fn(), hide: vi.fn(), text: '', tooltip: '' };
      mocks.createStatusBarItem.mockReturnValue(item);
      const { bridge } = register();
      const save = mocks.onDidSaveTextDocument.mock.calls[0]![0];
      mocks.perFile = [{ severity: 0 }, { severity: 1 }];
      save({ fileName: '/x/a.ts', uri: { scheme: 'file', path: 'src/a.ts' } as never });
      await vi.advanceTimersByTimeAsync(1000);
      expect(item.text).toBe('$(sparkle) Proactive: a.ts — 1 error, 1 warning');
      expect(bridge.proactiveLog).toHaveBeenCalledWith({ kind: 'typecheck', target: 'src/a.ts', summary: 'Proactive: a.ts — 1 error, 1 warning' });
    } finally {
      vi.useRealTimers();
    }
  });

  it('after the idle time, offers once; nothing is sent unless the user clicks "Ask Sunday"', async () => {
    vi.useFakeTimers();
    try {
      setConfig(true, 5);
      mocks.all = [[{ scheme: 'file', path: 'src/a.ts' }, [{ severity: 0 }]]];
      const { bridge } = register();
      await vi.advanceTimersByTimeAsync(4 * 60_000);
      expect(mocks.showInformationMessage).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(2 * 60_000);
      expect(mocks.showInformationMessage).toHaveBeenCalledTimes(1);
      expect(mocks.showInformationMessage.mock.calls[0]![0]).toMatch(/1 error in 1 file/);
      expect(bridge.chatSend).not.toHaveBeenCalled();
      expect(bridge.proactiveLog).toHaveBeenCalledWith(expect.objectContaining({ kind: 'suggestion' }));
      await vi.advanceTimersByTimeAsync(10 * 60_000);
      expect(mocks.showInformationMessage).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('sends the problems prompt when the user accepts, and offers again after new activity', async () => {
    vi.useFakeTimers();
    try {
      setConfig(true, 1);
      mocks.all = [[{ scheme: 'file', path: 'src/a.ts' }, [{ severity: 0 }]]];
      mocks.showInformationMessage.mockResolvedValue('Ask Sunday');
      const { bridge } = register();
      await vi.advanceTimersByTimeAsync(2 * 60_000);
      expect(bridge.chatSend).toHaveBeenCalledTimes(1);
      expect((bridge.chatSend.mock.calls[0] as unknown as [{ message: string }])[0].message).toContain('src/a.ts');
      const typed = mocks.onDidChangeTextDocument.mock.calls[0]![0];
      typed();
      await vi.advanceTimersByTimeAsync(2 * 60_000);
      expect(mocks.showInformationMessage).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('never offers while the setting is off', async () => {
    vi.useFakeTimers();
    try {
      setConfig(false, 1);
      mocks.all = [[{ scheme: 'file', path: 'src/a.ts' }, [{ severity: 0 }]]];
      register();
      await vi.advanceTimersByTimeAsync(10 * 60_000);
      expect(mocks.showInformationMessage).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('"Show Proactive Log" opens the recorded actions', async () => {
    setConfig(true);
    const { bridge } = register();
    const call = mocks.registerCommand.mock.calls.find((c) => c[0] === 'sunday.proactive.showLog');
    await call![1]();
    expect(bridge.proactiveHistory).toHaveBeenCalledWith({ limit: 200 });
    const opened = mocks.openTextDocument.mock.calls[0]![0] as { content: string };
    expect(opened.content).toContain('| typecheck | src/a.ts |');
  });
});
