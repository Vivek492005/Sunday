/**
 * The spell worker: a child process on Electron's own Node
 * (ELECTRON_RUN_AS_NODE=1), started by spellService.ts on the first check and
 * kept for the next ones (cspell's dictionaries load once). Requests and
 * replies: workerLoop.ts.
 */
import { pathToFileURL } from 'node:url';
import { runSpell, type CspellLib, type SpellRequest } from './spellRunner.js';
import { serveRequests } from './workerLoop.js';

const libs = new Map<string, Promise<CspellLib>>();

function load(lib: string): Promise<CspellLib> {
  let mod = libs.get(lib);
  if (!mod) {
    mod = import(pathToFileURL(lib).href) as Promise<CspellLib>;
    mod.catch(() => libs.delete(lib));
    libs.set(lib, mod);
  }
  return mod;
}

serveRequests<SpellRequest & { id: number }>((req) => runSpell(req, { load }));
