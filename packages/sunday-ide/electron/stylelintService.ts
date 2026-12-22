/**
 * Stylelint in the editor (problems as you type, Fix all, fix on save), as
 * VS Code's Stylelint extension gives: the project's own Stylelint, run in a
 * worker process (stylelintWorker.ts) only once the user allows the folder.
 * The shared part, for every project linter, is linterService.ts.
 */
import { LinterService, type LinterServiceOptions } from './linterService.js';

/** How long one lint may take (a first lint loads the config, shared configs and plugins). */
export const STYLELINT_TIMEOUT_MS = 20_000;
/** A worker with nothing to do for this long is stopped (it starts again on demand). */
export const STYLELINT_IDLE_MS = 10 * 60_000;

export class StylelintService extends LinterService {
  constructor(o: LinterServiceOptions) {
    super(o, { name: 'Stylelint', timeoutMs: STYLELINT_TIMEOUT_MS, idleMs: STYLELINT_IDLE_MS });
  }
}
