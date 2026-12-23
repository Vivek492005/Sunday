/**
 * Spell check, as the Code Spell Checker extension gives: cspell-lib in a
 * worker process (spellWorker.ts), so a long file never blocks the IDE. It
 * runs no project code and needs no permission: Sunday's own copy of
 * cspell-lib and its dictionaries, the user's words, and the words a project
 * lists in its cspell.json (read as JSON; a script config is never run).
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { stripJsonc } from '../src/services/launchConfig.js';
import type { SpellResult } from './spellRunner.js';
import { WorkerClient, type SpawnWorker } from './toolWorker.js';

export type { SpellResult } from './spellRunner.js';

/** How long one check may take (the first loads the dictionaries). */
export const SPELL_TIMEOUT_MS = 15_000;
/** A worker with nothing to do for this long is stopped (it starts again on demand). */
export const SPELL_IDLE_MS = 10 * 60_000;

/** A project's word lists, in cspell's own JSON config files. */
export const PROJECT_SPELL_FILES = ['cspell.json', '.cspell.json', 'cspell.config.json', '.cspellrc.json', '.cspellrc'];

export interface ProjectWords {
  words: string[];
  ignoreWords: string[];
}

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.length > 0) : []);

/** The words a project lists (cspell.json and the like, JSON with comments), or none. */
export function readProjectWords(folder: string, readText: (file: string) => string | null): ProjectWords {
  for (const name of PROJECT_SPELL_FILES) {
    const text = readText(path.join(folder, name));
    if (text === null) continue;
    try {
      const cfg = JSON.parse(stripJsonc(text)) as { words?: unknown; ignoreWords?: unknown };
      return { words: strings(cfg.words), ignoreWords: strings(cfg.ignoreWords) };
    } catch {
      return { words: [], ignoreWords: [] };
    }
  }
  return { words: [], ignoreWords: [] };
}

export interface SpellServiceOptions {
  /** dist-electron/spell-worker.cjs. */
  workerPath: string;
  /** cspell-lib's entry in the lang-servers folder. */
  libPath: string;
  execPath?: string;
  spawn?: SpawnWorker;
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
  idleMs?: number;
  readText?: (file: string) => string | null;
}

export interface SpellCheck {
  filePath: string;
  text: string;
  /** cspell's language id. */
  languageId: string;
  /** The user's words (Settings). */
  words: string[];
  /** The workspace folder, whose cspell.json adds words. */
  folder?: string;
}

export class SpellService {
  private readonly worker: WorkerClient<SpellResult>;
  private readonly readText: (file: string) => string | null;

  constructor(private readonly o: SpellServiceOptions) {
    this.readText =
      o.readText ??
      ((file) => {
        try {
          return fs.readFileSync(file, 'utf8');
        } catch {
          return null;
        }
      });
    this.worker = new WorkerClient<SpellResult>({
      name: 'Spell check',
      workerPath: o.workerPath,
      errorResult: (error) => ({ kind: 'error', error }),
      timeoutMessage: 'Spell check took too long on this file',
      timeoutMs: o.timeoutMs ?? SPELL_TIMEOUT_MS,
      idleMs: o.idleMs ?? SPELL_IDLE_MS,
      execPath: o.execPath,
      spawn: o.spawn,
      env: o.env,
    });
  }

  /** Always resolves. */
  check(c: SpellCheck): Promise<SpellResult> {
    const project = c.folder ? readProjectWords(c.folder, this.readText) : { words: [], ignoreWords: [] };
    return this.worker.request({
      lib: this.o.libPath,
      uri: pathToFileURL(c.filePath).href,
      languageId: c.languageId,
      text: c.text,
      words: [...c.words, ...project.words],
      ignoreWords: project.ignoreWords,
    });
  }

  dispose(): void {
    this.worker.dispose();
  }
}
