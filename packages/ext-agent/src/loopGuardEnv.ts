/**
 * `sunday.loopGuard.*` settings as the environment the daemon reads
 * (sundayd's loopGuardPolicyFromEnv). Before, the settings were declared but
 * never passed on, so changing them did nothing. Applies when the agent
 * (sidecar) restarts, like the other daemon settings.
 */

export interface LoopGuardConfig {
  get<T>(key: string, defaultValue: T): T;
}

export const LOOP_GUARD_ENV = {
  enabled: 'SUNDAY_LOOPGUARD_ENABLED',
  threshold: 'SUNDAY_LOOPGUARD_THRESHOLD',
  action: 'SUNDAY_LOOPGUARD_ACTION',
  windowSize: 'SUNDAY_LOOPGUARD_WINDOW',
} as const;

export function loopGuardEnv(cfg: LoopGuardConfig): Record<string, string> {
  return {
    [LOOP_GUARD_ENV.enabled]: cfg.get<boolean>('enabled', true) ? '1' : '0',
    [LOOP_GUARD_ENV.threshold]: String(cfg.get<number>('threshold', 3)),
    [LOOP_GUARD_ENV.action]: cfg.get<string>('action', 'pause'),
    [LOOP_GUARD_ENV.windowSize]: String(cfg.get<number>('windowSize', 12)),
  };
}
