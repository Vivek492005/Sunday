/**
 * ESLint in the editor (problems as you type, quick fixes, Fix all), as VS
 * Code's ESLint extension gives: the project's own ESLint, run in a worker
 * process (eslintWorker.ts) only once the user allows the folder. The shared
 * part, for every project linter, is linterService.ts.
 */
import { LinterService, type LinterServiceOptions } from './linterService.js';

export type { EslintResult } from './eslintRunner.js';

/** How long one lint may take (a first lint loads the config and its plugins). */
export const ESLINT_TIMEOUT_MS = 20_000;
/** A worker with nothing to do for this long is stopped (it starts again on demand). */
export const ESLINT_IDLE_MS = 10 * 60_000;

export type EslintServiceOptions = LinterServiceOptions;

export class EslintService extends LinterService {
  constructor(o: EslintServiceOptions) {
    super(o, { name: 'ESLint', timeoutMs: ESLINT_TIMEOUT_MS, idleMs: ESLINT_IDLE_MS });
  }
}
