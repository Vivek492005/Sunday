import { readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  BROWSER_CHANNELS,
  axeScriptPath,
  launchInstalledBrowser,
  noBrowserMessage,
  playwrightSpecifier,
} from './browser-runtime.js';

describe('playwrightSpecifier', () => {
  it('imports the shipped copy when SUNDAY_PLAYWRIGHT_CORE names a folder', () => {
    const dir = path.resolve('some', 'browser-runtime', 'playwright-core');
    expect(playwrightSpecifier({ SUNDAY_PLAYWRIGHT_CORE: dir })).toBe(pathToFileURL(path.join(dir, 'index.mjs')).href);
  });

  it('falls back to the playwright-core package (never the full playwright, which downloads browsers)', () => {
    expect(playwrightSpecifier({})).toBe('playwright-core');
    expect(playwrightSpecifier({ SUNDAY_PLAYWRIGHT_CORE: '  ' })).toBe('playwright-core');
  });
});

describe('axeScriptPath', () => {
  it('uses axe.min.js in the folder SUNDAY_AXE_CORE names, without asking the resolver', () => {
    const dir = path.resolve('shipped', 'axe-core');
    const asked: string[] = [];
    expect(axeScriptPath({ SUNDAY_AXE_CORE: dir }, (id) => (asked.push(id), 'x'))).toBe(path.join(dir, 'axe.min.js'));
    expect(asked).toEqual([]);
  });

  it('asks the resolver for axe-core otherwise', () => {
    expect(axeScriptPath({}, (id) => `resolved:${id}`)).toBe('resolved:axe-core/axe.min.js');
  });
});

describe('launchInstalledBrowser', () => {
  it('tries Chrome, then Edge, and nothing else', () => {
    expect([...BROWSER_CHANNELS]).toEqual(['chrome', 'msedge']);
  });

  it('stops at the first browser that starts', async () => {
    const tried: string[] = [];
    const r = await launchInstalledBrowser(async (c) => (tried.push(c), `ctx-${c}`));
    expect(r).toEqual({ ok: true, value: 'ctx-chrome', channel: 'chrome' });
    expect(tried).toEqual(['chrome']);
  });

  it('uses Edge when Chrome is not installed', async () => {
    const tried: string[] = [];
    const r = await launchInstalledBrowser(async (c) => {
      tried.push(c);
      if (c === 'chrome') throw new Error('Chromium distribution \'chrome\' is not found');
      return 'edge-ctx';
    });
    expect(r).toEqual({ ok: true, value: 'edge-ctx', channel: 'msedge' });
    expect(tried).toEqual(['chrome', 'msedge']);
  });

  it('says what to install when neither starts, with only the first line of each error', async () => {
    const r = await launchInstalledBrowser(async (c) => {
      throw new Error(`${c} is not found at /opt/x\nCall log:\n  - very long playwright log`);
    });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.message).toContain('Google Chrome or Microsoft Edge on this computer');
    expect(r.message).toContain('Sunday downloads no browser');
    expect(r.message).toContain('Google Chrome: chrome is not found at /opt/x');
    expect(r.message).toContain('Microsoft Edge: msedge is not found at /opt/x');
    expect(r.message).not.toContain('Call log');
  });
});

describe('noBrowserMessage', () => {
  it('still reads as a sentence when nothing was tried', () => {
    expect(noBrowserMessage([])).toBe(
      'The agent browser uses Google Chrome or Microsoft Edge on this computer, and neither could be started ' +
        '(Sunday downloads no browser). Install one of them, then try again.',
    );
  });
});

describe('the Playwright driver (code-level)', () => {
  const src = readFileSync(new URL('./playwright-driver.ts', import.meta.url), 'utf8');

  it('never imports the full playwright package, statically or lazily', () => {
    expect(src).not.toMatch(/from\s+['"]playwright['"]/);
    expect(src).not.toMatch(/import\(\s*['"]playwright['"]\s*\)/);
  });

  it('launches only through launchInstalledBrowser (no bundled-browser fallback)', () => {
    expect(src.match(/launchPersistentContext\(/g)?.length).toBe(1);
    expect(src).toMatch(/launchInstalledBrowser\(\(channel\) =>\s*\n?\s*chromium\.launchPersistentContext\(userDataDir, \{ \.\.\.baseOpts, channel \}\)/);
  });
});
