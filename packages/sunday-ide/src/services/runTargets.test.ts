import { describe, expect, it } from 'vitest';
import { runnableLanguages } from '../../electron/runFile';
import { RUNNABLE_LANGUAGES, canDebug, canRun } from './runTargets';
import { isWebPage } from './liveService';

describe('Run button targets', () => {
  it('offers Run for exactly the languages Run File knows', () => {
    expect([...RUNNABLE_LANGUAGES].sort()).toEqual([...runnableLanguages()].sort());
  });

  it('offers Debug for JavaScript, TypeScript and Python only', () => {
    expect(['javascript', 'typescript', 'python'].every(canDebug)).toBe(true);
    expect(canDebug('c')).toBe(false);
    expect(canRun('markdown')).toBe(false);
  });

  it('treats HTML files as pages for Go Live', () => {
    expect(isWebPage('html', 'C:\\site\\index.html')).toBe(true);
    expect(isWebPage(undefined, '/site/about.HTM')).toBe(true);
    expect(isWebPage('css', '/site/a.css')).toBe(false);
  });
});
