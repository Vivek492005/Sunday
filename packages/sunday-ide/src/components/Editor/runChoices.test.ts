import { describe, expect, it } from 'vitest';
import { runChoices } from './runChoices';

const base = { web: false, runnable: false, debuggable: false, devServer: null, liveRunning: false };

describe('runChoices', () => {
  it('a React page or component in a Vite project: Run Dev Server first, the rest in the menu', () => {
    const page = runChoices({ ...base, web: true, devServer: { command: 'npm run dev' } });
    expect(page?.primary).toEqual({ label: 'Run Dev Server', action: 'run.devServer' });
    expect(page?.menu.map((m) => m.action)).toEqual(['run.devServer', 'live.preview', 'live.browser']);
    const tsx = runChoices({ ...base, runnable: true, debuggable: true, devServer: { command: 'npm run dev' } });
    expect(tsx?.kind).toBe('devServer');
    expect(tsx?.menu.map((m) => m.action)).toEqual(['run.devServer', 'run.file', 'run.debug']);
  });

  it('a plain HTML page: Go Live; Stop only while it runs', () => {
    expect(runChoices({ ...base, web: true })?.primary.action).toBe('live.preview');
    expect(runChoices({ ...base, web: true })?.menu.map((m) => m.label)).toEqual(['Preview in Sunday', 'Open in Browser']);
    expect(runChoices({ ...base, web: true, liveRunning: true })?.menu.at(-1)?.action).toBe('live.stop');
  });

  it('code: Run File, with Debug only where it works', () => {
    expect(runChoices({ ...base, runnable: true })).toEqual({ kind: 'code', primary: { label: 'Run', action: 'run.file' }, menu: [{ label: 'Run File', action: 'run.file' }] });
    expect(runChoices({ ...base, runnable: true, debuggable: true })?.menu.map((m) => m.action)).toEqual(['run.file', 'run.debug']);
  });

  it('nothing to run: no button (a Vue file outside a project, a README)', () => {
    expect(runChoices(base)).toBeNull();
  });

  it('a Vue or Svelte file in a project gets the button too', () => {
    expect(runChoices({ ...base, devServer: { command: 'pnpm run dev' } })?.menu).toEqual([{ label: 'Run Dev Server', action: 'run.devServer' }]);
  });
});
