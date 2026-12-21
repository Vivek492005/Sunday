/**
 * The ESLint worker: a child process on Electron's own Node
 * (ELECTRON_RUN_AS_NODE=1), started by eslintService.ts on the first lint and
 * kept for the next ones, with each folder's ESLint kept until its config
 * files change. Requests and replies: workerLoop.ts.
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { ESLINT_CONFIG_FILES, runEslint, type EslintInstance, type EslintModule, type EslintRequest } from './eslintRunner.js';
import { serveRequests } from './workerLoop.js';

const modules = new Map<string, Promise<EslintModule>>();

function load(modulePath: string): Promise<EslintModule> {
  let mod = modules.get(modulePath);
  if (!mod) {
    mod = (import(pathToFileURL(modulePath).href) as Promise<EslintModule & { default?: EslintModule }>).then((m) =>
      m.ESLint || m.loadESLint ? m : (m.default ?? m),
    );
    // A failed load is retried on the next request (the project may install ESLint later).
    mod.catch(() => modules.delete(modulePath));
    modules.set(modulePath, mod);
  }
  return mod;
}

function mtime(file: string): string {
  try {
    return String(fs.statSync(file).mtimeMs);
  } catch {
    return '-';
  }
}

const cache = new Map<string, { stamp: string; eslint: EslintInstance }>();

serveRequests<EslintRequest & { id: number }>((req) =>
  runEslint(req, {
    load,
    exists: (file) => {
      try {
        return fs.statSync(file).isFile();
      } catch {
        return false;
      }
    },
    cache,
    stamp: (folder) => [...ESLINT_CONFIG_FILES, 'package.json'].map((name) => mtime(path.join(folder, name))).join('|'),
  }),
);
