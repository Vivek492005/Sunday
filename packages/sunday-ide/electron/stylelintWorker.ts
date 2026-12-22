/**
 * The Stylelint worker: a child process on Electron's own Node
 * (ELECTRON_RUN_AS_NODE=1), started by stylelintService.ts on the first lint
 * and kept for the next ones. Requests and replies: workerLoop.ts.
 */
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import type { LintRequest } from './lintTypes.js';
import { runStylelint, type StylelintApi } from './stylelintRunner.js';
import { serveRequests } from './workerLoop.js';

const modules = new Map<string, Promise<StylelintApi>>();

function load(modulePath: string): Promise<StylelintApi> {
  let mod = modules.get(modulePath);
  if (!mod) {
    // Stylelint 16+ is an ES module with a default export; 15 is CommonJS.
    mod = (import(pathToFileURL(modulePath).href) as Promise<StylelintApi & { default?: StylelintApi }>).then((m) =>
      typeof m.lint === 'function' ? m : (m.default ?? m),
    );
    // A failed load is retried on the next request (the project may install Stylelint later).
    mod.catch(() => modules.delete(modulePath));
    modules.set(modulePath, mod);
  }
  return mod;
}

serveRequests<LintRequest & { id: number }>((req) =>
  runStylelint(req, {
    load,
    exists: (file) => {
      try {
        return fs.statSync(file).isFile();
      } catch {
        return false;
      }
    },
    readText: (file) => {
      try {
        return fs.readFileSync(file, 'utf8');
      } catch {
        return null;
      }
    },
  }),
);
