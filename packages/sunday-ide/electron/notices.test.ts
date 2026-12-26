import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { CREDITS_LINE, LICENSE_FILE, NOTICES_FILE, noticesPath } from './notices.js';

const IDE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

describe('noticesPath', () => {
  it('is in the resources folder of a packaged app', () => {
    const p = noticesPath({ packaged: true, resourcesPath: path.join('C:', 'Sunday', 'resources'), appPath: path.join('C:', 'Sunday', 'resources', 'app.asar') });
    expect(p).toBe(path.join('C:', 'Sunday', 'resources', NOTICES_FILE));
  });

  it('is the repo root file in development, and that file exists and names the bundled parts', () => {
    const p = noticesPath({ packaged: false, resourcesPath: '/unused', appPath: IDE });
    expect(p).toBe(path.resolve(IDE, '..', '..', NOTICES_FILE));
    expect(existsSync(p)).toBe(true);
    const text = readFileSync(p, 'utf8');
    for (const part of ['monaco-editor', 'Electron', 'react', 'xterm', 'Ruff', 'js-debug']) expect(text).toContain(part);
  });
});

describe('installer resources', () => {
  it('electron-builder copies the licence and the notices next to the app, under the names Sunday looks for', () => {
    // Windows checkouts may have CRLF line endings (core.autocrlf).
    const yml = readFileSync(path.join(IDE, 'electron-builder.yml'), 'utf8').replace(/\r\n/g, '\n');
    expect(yml).toMatch(new RegExp(`- from: \\.\\./\\.\\./LICENSE\\n\\s+to: ${LICENSE_FILE.replace('.', '\\.')}`));
    expect(yml).toMatch(new RegExp(`- from: \\.\\./\\.\\./${NOTICES_FILE.replace(/[.-]/g, '\\$&')}\\n\\s+to: ${NOTICES_FILE.replace(/[.-]/g, '\\$&')}`));
  });

  it('About credits Monaco and points at the notices', () => {
    expect(CREDITS_LINE).toContain('Monaco');
    expect(CREDITS_LINE).toContain('Help > Third-Party Notices');
  });
});
