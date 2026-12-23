import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { copyBrowserRuntime, sources } from './copy-browser-runtime.mjs';

const made: string[] = [];
afterEach(() => {
  for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true });
});

function fakeSources(pwVersion = '1.66.0', pin = '1.66.0') {
  const root = mkdtempSync(path.join(tmpdir(), 'browser-runtime-'));
  made.push(root);
  const pw = path.join(root, 'playwright-core');
  const axe = path.join(root, 'axe-core');
  mkdirSync(path.join(pw, 'lib'), { recursive: true });
  mkdirSync(axe, { recursive: true });
  writeFileSync(path.join(pw, 'package.json'), JSON.stringify({ name: 'playwright-core', version: pwVersion }));
  writeFileSync(path.join(pw, 'index.mjs'), 'export const chromium = {};');
  writeFileSync(path.join(pw, 'lib', 'server.js'), '// lib');
  writeFileSync(path.join(axe, 'package.json'), JSON.stringify({ name: 'axe-core', version: '4.14.0' }));
  writeFileSync(path.join(axe, 'axe.min.js'), '/*! axe */');
  writeFileSync(path.join(axe, 'LICENSE'), 'MPL-2.0');
  writeFileSync(path.join(axe, 'LICENSE-3RD-PARTY.txt'), 'bundled libraries');
  writeFileSync(path.join(axe, 'huge-locale-file.json'), '{}');
  return {
    from: { playwright: { dir: pw, version: pin }, axe: { dir: axe, version: '^4.14.0' } },
    to: path.join(root, 'out', 'browser-runtime'),
  };
}

describe('copyBrowserRuntime', () => {
  it('copies the whole playwright-core package and only axe.min.js, its licences and version from axe-core', () => {
    const { from, to } = fakeSources();
    expect(copyBrowserRuntime({ from, to })).toEqual({ copied: true, playwright: '1.66.0', axe: '4.14.0' });
    expect(readFileSync(path.join(to, 'playwright-core', 'index.mjs'), 'utf8')).toContain('chromium');
    expect(existsSync(path.join(to, 'playwright-core', 'lib', 'server.js'))).toBe(true);
    expect(existsSync(path.join(to, 'axe-core', 'axe.min.js'))).toBe(true);
    expect(existsSync(path.join(to, 'axe-core', 'LICENSE'))).toBe(true);
    expect(existsSync(path.join(to, 'axe-core', 'LICENSE-3RD-PARTY.txt'))).toBe(true);
    expect(existsSync(path.join(to, 'axe-core', 'huge-locale-file.json'))).toBe(false);
    expect(readFileSync(path.join(to, 'README.txt'), 'utf8')).toContain('MPL-2.0');
    expect(existsSync(`${to}.partial`)).toBe(false);
  });

  it('does nothing when the same versions are already there', () => {
    const { from, to } = fakeSources();
    copyBrowserRuntime({ from, to });
    expect(copyBrowserRuntime({ from, to }).copied).toBe(false);
  });

  it('refuses a playwright-core that is not the version browserd pins', () => {
    const { from, to } = fakeSources('1.67.0', '1.66.0');
    expect(() => copyBrowserRuntime({ from, to })).toThrow(/is 1\.67\.0, but @sunday\/browserd pins 1\.66\.0/);
    expect(existsSync(to)).toBe(false);
  });

  it('refuses a version range: the shipped library must be the exact one tested', () => {
    const { from, to } = fakeSources('1.66.0', '^1.66.0');
    expect(() => copyBrowserRuntime({ from, to })).toThrow(/exact version/);
  });
});

describe('the workspace', () => {
  it('browserd pins playwright-core exactly, and that is the version installed', () => {
    const s = sources();
    expect(s.playwright.version).toMatch(/^\d+\.\d+\.\d+$/);
    const installed = JSON.parse(readFileSync(path.join(s.playwright.dir, 'package.json'), 'utf8')) as { version: string; dependencies?: object };
    expect(installed.version).toBe(s.playwright.version);
    // playwright-core has no dependencies, so the copied folder runs on its own.
    expect(installed.dependencies ?? {}).toEqual({});
    expect(existsSync(path.join(s.axe.dir, 'axe.min.js'))).toBe(true);
  });
});
