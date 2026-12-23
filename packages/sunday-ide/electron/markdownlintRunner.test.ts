import { fileURLToPath, pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { runMarkdownlint, type MarkdownlintLib } from './markdownlintRunner.js';
import { DEFAULT_MARKDOWNLINT_CONFIG } from './markdownlintService.js';

// The copy Sunday ships (scripts/fetch-lang-servers.mjs installs it; npm test runs that first).
const LIB = fileURLToPath(new URL('../vendor/lang-servers/node_modules/markdownlint/lib/markdownlint.mjs', import.meta.url));
const load = (lib: string) => import(pathToFileURL(lib).href) as Promise<MarkdownlintLib>;
const TEXT = '#Title\n\nSome text   \n\n* a\n+ b\n';

describe('runMarkdownlint (the real markdownlint)', () => {
  it('reports problems with their rule, detail, range and fix', async () => {
    const r = await runMarkdownlint({ lib: LIB, text: TEXT, config: { ...DEFAULT_MARKDOWNLINT_CONFIG }, fix: false }, { load });
    expect(r.kind).toBe('linted');
    if (r.kind !== 'linted') return;
    const byRule = (name: string) => r.errors.find((e) => e.ruleNames[0] === name);
    expect(byRule('MD018')).toMatchObject({ lineNumber: 1, errorRange: [1, 2], fixInfo: { editColumn: 2, insertText: ' ' } });
    expect(byRule('MD009')).toMatchObject({ lineNumber: 3, errorDetail: 'Expected: 0 or 2; Actual: 3', errorRange: [10, 3] });
    expect(byRule('MD004')?.ruleNames).toContain('ul-style');
    expect(byRule('MD041')).toMatchObject({ lineNumber: 1, fixInfo: null, errorRange: null });
    expect(byRule('MD009')?.ruleInformation).toMatch(/^https:\/\//);
    // Line length is off by default in Sunday (as in VS Code's extension).
    expect(byRule('MD013')).toBeUndefined();
  });

  it('applies every fix it can', async () => {
    const r = await runMarkdownlint({ lib: LIB, text: TEXT, config: { ...DEFAULT_MARKDOWNLINT_CONFIG }, fix: true }, { load });
    expect(r).toEqual({ kind: 'fixed', text: '# Title\n\nSome text\n\n* a\n* b\n' });
  });

  it("follows the project's config", async () => {
    const r = await runMarkdownlint({ lib: LIB, text: TEXT, config: { default: true, MD013: false, MD009: false, MD004: false }, fix: false }, { load });
    expect(r.kind === 'linted' && r.errors.map((e) => e.ruleNames[0]).sort()).toEqual(['MD018', 'MD032', 'MD032', 'MD041']);
  });

  it('turns a failure into one line', async () => {
    const r = await runMarkdownlint({ lib: '/missing.mjs', text: TEXT, config: {}, fix: false }, { load: () => Promise.reject(new Error('cannot load\nstack…')) });
    expect(r).toEqual({ kind: 'error', error: 'cannot load' });
  });
});
