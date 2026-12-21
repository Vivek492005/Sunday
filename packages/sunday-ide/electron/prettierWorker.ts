/**
 * The Prettier worker: a child process on Electron's own Node
 * (ELECTRON_RUN_AS_NODE=1), started by prettierFormat.ts on the first format
 * and kept for the next ones. One JSON request per stdin line, one JSON reply
 * per stdout line, matched by id. A slow or stuck format is stopped by killing
 * this process, so the IDE's main process never waits on Prettier.
 */
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { runPrettier, type PrettierApi, type PrettierRequest } from './prettierRunner.js';
import { serveRequests } from './workerLoop.js';

const modules = new Map<string, Promise<PrettierApi>>();

function load(modulePath: string): Promise<PrettierApi> {
  let mod = modules.get(modulePath);
  if (!mod) {
    mod = (import(pathToFileURL(modulePath).href) as Promise<{ default?: PrettierApi } & Partial<PrettierApi>>).then(
      (m) => (typeof m.format === 'function' ? (m as PrettierApi) : (m.default as PrettierApi)),
    );
    // A failed load is retried on the next request (the file may appear later).
    mod.catch(() => modules.delete(modulePath));
    modules.set(modulePath, mod);
  }
  return mod;
}

const deps = {
  load,
  readFile: (file: string) => fs.readFileSync(file, 'utf8'),
  exists: (file: string) => {
    try {
      return fs.statSync(file).isFile();
    } catch {
      return false;
    }
  },
};

serveRequests<PrettierRequest & { id: number }>((req) => runPrettier(req, deps));
