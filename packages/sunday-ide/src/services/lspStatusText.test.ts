import { describe, expect, it } from 'vitest';
import { lspStatusView, missingServerNotice } from './lspStatusText';

describe('language server status text', () => {
  it('names the server that answers for the file', () => {
    expect(lspStatusView({ state: 'server', name: 'clangd' })?.label).toBe('{ } clangd');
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
    const n = missingServerNotice('cpp', 'clangd', 'winget install LLVM.LLVM');
    expect(n).toContain('Install it with:  winget install LLVM.LLVM');
    expect(n).toContain('Then restart Sunday');
  });
});
