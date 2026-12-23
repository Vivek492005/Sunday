/**
 * Finds a program by name in PATH's absolute folders, as an absolute path.
 *
 * Node, asked to start a bare name such as "git", looks in the current
 * folder first on Windows (unless NoDefaultCurrentDirectoryInExePath is set
 * in the environment of the process that starts it), and Sunday runs git
 * with the repository as the current folder: a git.exe the repository
 * contains would run in place of the real one as soon as Source Control,
 * blame, the timeline or Git Graph asked git anything. Starting the absolute
 * path found here leaves nothing to search. A relative PATH entry ("." or
 * "bin") is skipped for the same reason, on every system.
 */
import { statSync } from 'node:fs';
import path from 'node:path';

import { absolutePathValue } from './ruffFormat.js';

function isFile(file: string): boolean {
  try {
    return statSync(file).isFile();
  } catch {
    return false;
  }
}

/**
 * The file names to try in each folder. On Windows: the name as given when
 * it has an extension, then with .com and .exe, as Node tries them (it
 * starts no .cmd or .bat without a shell). Elsewhere: the name as given.
 */
export function programNames(name: string, platform: NodeJS.Platform): string[] {
  if (platform !== 'win32') return [name];
  const hasExtension = /\.[^.\\/]+$/.test(name);
  return [...(hasExtension ? [name] : []), `${name}.com`, `${name}.exe`];
}

function pathValue(env: NodeJS.ProcessEnv): string {
  const key = Object.keys(env).find((k) => /^path$/i.test(k));
  return key ? env[key] ?? '' : '';
}

/** The first file named `name` in PATH's absolute folders, or null. */
export function findProgram(
  name: string,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  exists: (file: string) => boolean = isFile,
): string | null {
  const win = platform === 'win32';
  const join = win ? path.win32.join : path.posix.join;
  const dirs = absolutePathValue(pathValue(env), platform)
    .split(win ? ';' : ':')
    .map((dir) => dir.trim().replace(/^"(.*)"$/, '$1'))
    .filter((dir) => dir.length > 0);
  for (const dir of dirs) {
    for (const file of programNames(name, platform)) {
      const full = join(dir, file);
      if (exists(full)) return full;
    }
  }
  return null;
}

const remembered = new Map<string, string>();

/**
 * findProgram, remembered while PATH stays the same and the file is still
 * there (git runs on every Source Control refresh). A program not found is
 * looked for again next time, so one installed later is picked up.
 */
export function programPath(
  name: string,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  exists: (file: string) => boolean = isFile,
): string | null {
  const key = `${platform}\0${name}\0${pathValue(env)}`;
  const hit = remembered.get(key);
  if (hit !== undefined && exists(hit)) return hit;
  const found = findProgram(name, env, platform, exists);
  if (found) remembered.set(key, found);
  else remembered.delete(key);
  return found;
}
