/**
 * The markdownlint worker: a child process on Electron's own Node
 * (ELECTRON_RUN_AS_NODE=1), started by markdownlintService.ts on the first
 * check and kept for the next ones. Requests and replies: workerLoop.ts.
 */
import { pathToFileURL } from 'node:url';
import { runMarkdownlint, type MarkdownlintLib, type MarkdownlintRequest } from './markdownlintRunner.js';
import { serveRequests } from './workerLoop.js';

const libs = new Map<string, Promise<MarkdownlintLib>>();

function load(lib: string): Promise<MarkdownlintLib> {
  let mod = libs.get(lib);
  if (!mod) {
    mod = import(pathToFileURL(lib).href) as Promise<MarkdownlintLib>;
    mod.catch(() => libs.delete(lib));
    libs.set(lib, mod);
  }
  return mod;
}

serveRequests<MarkdownlintRequest & { id: number }>((req) => runMarkdownlint(req, { load }));
