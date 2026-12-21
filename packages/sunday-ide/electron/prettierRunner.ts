/**
 * One Prettier format request, as the Prettier worker (prettierWorker.ts)
 * runs it. Kept apart from the worker's stdin loop so tests can drive it with
 * the real, vendored Prettier.
 *
 * Without the user's permission for the folder (`allowCode`), this never lets
 * Prettier import project code: getFileInfo runs with resolveConfig off (with
 * it on, Prettier imports the config's plugins), the config file is classified
 * before Prettier reads it, and plugins found in a settings-only config stop
 * the request. With permission, the project's own Prettier is used when it
 * has one, as VS Code's Prettier extension does.
 */
import { createRequire } from 'node:module';
import path from 'node:path';
import { classifyPrettierConfig, configPlugins, pluginsReason } from './prettierConfig.js';

export type PrettierVia = 'bundled' | 'project';

export type PrettierFormatResult =
  | { kind: 'formatted'; text: string; via: PrettierVia }
  /** A .prettierignore lists the file: Prettier leaves it alone. */
  | { kind: 'ignored' }
  /** Prettier has no parser for this file: another formatter may take it. */
  | { kind: 'unsupported' }
  /** The project's Prettier setup runs code, and the folder is not allowed yet. */
  | { kind: 'needs-code'; folder: string; reason: string }
  | { kind: 'error'; error: string };

export interface PrettierRequest {
  filePath: string;
  text: string;
  /** The bundled Prettier's entry (resources/lang-servers/node_modules/prettier/index.mjs). */
  bundled: string;
  /** The user allowed this folder's Prettier setup to run code. */
  allowCode: boolean;
}

/** The part of Prettier's API Sunday uses (Prettier 2 and 3 both have it). */
export interface PrettierApi {
  format(text: string, options: Record<string, unknown>): Promise<string> | string;
  getFileInfo(
    file: string,
    options: { ignorePath?: string; resolveConfig?: boolean; withNodeModules?: boolean },
  ): Promise<{ ignored: boolean; inferredParser: string | null }>;
  resolveConfigFile(file: string): Promise<string | null>;
  resolveConfig(file: string, options: { editorconfig: boolean }): Promise<Record<string, unknown> | null>;
  clearConfigCache?(): unknown;
}

export interface PrettierRunDeps {
  load(modulePath: string): Promise<PrettierApi>;
  readFile(file: string): string;
  exists(file: string): boolean;
  /** Finds the project's own Prettier from a file (Node resolution); null when it has none. */
  resolveProjectPrettier?(fromFile: string): string | null;
}

/** The nearest .prettierignore in the file's folder or above it. */
export function findIgnoreFile(filePath: string, exists: (file: string) => boolean): string | null {
  let dir = path.dirname(filePath);
  for (;;) {
    const candidate = path.join(dir, '.prettierignore');
    if (exists(candidate)) return candidate;
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

/** Node's own resolution of "prettier" from the file's folder. */
export function resolveProjectPrettier(fromFile: string): string | null {
  try {
    return createRequire(fromFile).resolve('prettier');
  } catch {
    return null;
  }
}

/** The first line of an error, which is what Prettier puts the cause in. */
export function firstLine(err: unknown): string {
  const text = String((err as Error)?.message ?? err);
  return text.split(/\r?\n/).find((l) => l.trim())?.trim() || 'Prettier failed';
}

/** Formats one file. Never rejects: every failure is a result. */
export async function runPrettier(req: PrettierRequest, deps: PrettierRunDeps): Promise<PrettierFormatResult> {
  try {
    const own = req.allowCode ? (deps.resolveProjectPrettier ?? resolveProjectPrettier)(req.filePath) : null;
    const via: PrettierVia = own ? 'project' : 'bundled';
    const prettier = await deps.load(own ?? req.bundled);
    // A config edited since the last format must apply now.
    prettier.clearConfigCache?.();

    const ignorePath = findIgnoreFile(req.filePath, deps.exists) ?? undefined;
    let info = await prettier.getFileInfo(req.filePath, { ignorePath, resolveConfig: false, withNodeModules: false });
    if (info.ignored) return { kind: 'ignored' };
    // Not a Prettier file type: another formatter may have it. (Only an
    // allowed project's plugins could add a parser for it.)
    if (!info.inferredParser && !req.allowCode) return { kind: 'unsupported' };

    const configFile = await prettier.resolveConfigFile(req.filePath);
    const folder = path.dirname(configFile ?? req.filePath);
    if (configFile && !req.allowCode) {
      const verdict = classifyPrettierConfig(configFile, deps.readFile(configFile));
      if (verdict.runsCode) return { kind: 'needs-code', folder, reason: verdict.reason };
    }
    if (!info.inferredParser) {
      // Allowed: plugins can add parsers (for .svelte, for example).
      info = await prettier.getFileInfo(req.filePath, { ignorePath, resolveConfig: true, withNodeModules: false });
    }
    if (!info.inferredParser) return { kind: 'unsupported' };

    const config = (await prettier.resolveConfig(req.filePath, { editorconfig: true })) ?? {};
    const plugins = configPlugins(config);
    if (plugins.length > 0 && !req.allowCode) {
      // Prettier makes relative plugin paths absolute; show them as the config wrote them.
      const shown = plugins.map((p) => {
        if (!path.isAbsolute(p)) return p;
        const rel = path.relative(folder, p).replace(/\\/g, '/');
        return rel.startsWith('..') || path.isAbsolute(rel) ? p : `./${rel}`;
      });
      return { kind: 'needs-code', folder, reason: pluginsReason(shown) };
    }

    const text = await prettier.format(req.text, { ...config, filepath: req.filePath });
    return { kind: 'formatted', text, via };
  } catch (err) {
    return { kind: 'error', error: firstLine(err) };
  }
}
