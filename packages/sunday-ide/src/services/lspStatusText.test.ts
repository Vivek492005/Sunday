import { describe, expect, it } from 'vitest';
import { languageLabel, lspStatusView, missingServerNotice } from './lspStatusText';

describe('language server status text', () => {
  it('marks a running server without repeating the language; the tooltip names it', () => {
    const v = lspStatusView({ state: 'server', name: 'clangd' });
    expect(v?.label).toBe('{ }');
    expect(v?.title).toContain('Language server: clangd');
  });

  it('shows languages by their display name', () => {
    const langs = [{ id: 'typescript', aliases: ['TypeScript', 'ts'] }, { id: 'plaintext', aliases: ['Plain Text', 'text'] }, { id: 'x' }];
    expect(languageLabel('typescript', langs)).toBe('TypeScript');
    expect(languageLabel('plaintext', langs)).toBe('Plain Text');
    expect(languageLabel('x', langs)).toBe('x');
    expect(languageLabel('unknown', langs)).toBe('unknown');
  });

  it('warns when a known server is missing, and explains on hover', () => {
    const v = lspStatusView({ state: 'missing', name: 'clangd', install: 'winget install LLVM.LLVM' });
    expect(v?.label).toBe('⚠ No clangd');
    expect(v?.title).toContain('not installed');
  });

  it('shows nothing for languages with no known server (plain text, Markdown)', () => {
    expect(lspStatusView({ state: 'none' })).toBeNull();
  });

  it('gives the exact install command in the notice', () => {
    const n = missingServerNotice('C++', 'clangd', 'winget install LLVM.LLVM');
    expect(n).toContain('so C++ files only get syntax colours');
    expect(n).toContain('Install it with:  winget install LLVM.LLVM');
    expect(n).toContain('Then restart Sunday');
  });
});
