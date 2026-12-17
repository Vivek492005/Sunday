// Wiring gap d: sunday.loopGuard.* settings never reached the daemon.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { LOOP_GUARD_ENV, loopGuardEnv } from './loopGuardEnv.js';

const cfg = (values: Record<string, unknown>) => ({
  get: <T>(key: string, def: T): T => (key in values ? (values[key] as T) : def),
});

describe('loopGuardEnv', () => {
  it('passes the defaults when nothing is set', () => {
    expect(loopGuardEnv(cfg({}))).toEqual({
      SUNDAY_LOOPGUARD_ENABLED: '1',
      SUNDAY_LOOPGUARD_THRESHOLD: '3',
      SUNDAY_LOOPGUARD_ACTION: 'pause',
      SUNDAY_LOOPGUARD_WINDOW: '12',
    });
  });

  it('passes the user settings', () => {
    expect(loopGuardEnv(cfg({ enabled: false, threshold: 5, action: 'abort', windowSize: 20 }))).toEqual({
      SUNDAY_LOOPGUARD_ENABLED: '0',
      SUNDAY_LOOPGUARD_THRESHOLD: '5',
      SUNDAY_LOOPGUARD_ACTION: 'abort',
      SUNDAY_LOOPGUARD_WINDOW: '20',
    });
  });

  it('uses the names and defaults the daemon and package.json use', () => {
    const daemon = readFileSync(new URL('../../sundayd/src/loop.ts', import.meta.url), 'utf8');
    for (const name of Object.values(LOOP_GUARD_ENV)) expect(daemon).toContain(`process.env.${name}`);
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
    const props = pkg.contributes.configuration.properties ?? {};
    const all = Array.isArray(pkg.contributes.configuration)
      ? Object.assign({}, ...pkg.contributes.configuration.map((c: { properties: object }) => c.properties))
      : props;
    expect(all['sunday.loopGuard.enabled'].default).toBe(true);
    expect(all['sunday.loopGuard.threshold'].default).toBe(3);
    expect(all['sunday.loopGuard.action'].default).toBe('pause');
    expect(all['sunday.loopGuard.windowSize'].default).toBe(12);
  });

  it('is part of the environment the extension starts the daemon with', () => {
    const ext = readFileSync(new URL('./extension.ts', import.meta.url), 'utf8');
    expect(ext).toContain("...loopGuardEnv(vscode.workspace.getConfiguration('sunday.loopGuard')),");
  });
});
