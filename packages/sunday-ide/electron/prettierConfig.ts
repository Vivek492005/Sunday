/**
 * Which Prettier configs only hold settings, and which make Prettier run
 * code from the project. Sunday's built-in Prettier reads static configs on
 * its own; a config that runs code (a script config, a shared config package,
 * plugins) waits until the user allows it for that folder, because Prettier
 * imports those modules and they run with the user's rights.
 *
 * Nothing here loads Prettier: these checks run before Prettier reads the
 * config, since reading it is what would import the code.
 */
import path from 'node:path';

export type ConfigVerdict = { runsCode: false } | { runsCode: true; reason: string };

/** .prettierrc.js/.cjs/.mjs/.ts/.cts/.mts and prettier.config.* of the same kinds. */
const SCRIPT_CONFIG = /^(?:\.prettierrc|prettier\.config)\.[cm]?[jt]s$/i;

/** Settings-only formats: Prettier parses these as data. */
const DATA_CONFIG = /^\.prettierrc(?:\.(?:json|json5|ya?ml|toml))?$/i;

/** Lines of a YAML or JSON document without blank lines, comments and document markers. */
function meaningfulLines(text: string): string[] {
  return text
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l !== '' && !l.startsWith('#') && !l.startsWith('//') && l !== '---' && l !== '...');
}

/**
 * True when the document is a mapping (settings). A document that is only a
 * string names a shared config package, which Prettier imports. Anything
 * this cannot recognise as a mapping counts as code, to be safe.
 */
export function looksLikeSettings(text: string): boolean {
  const lines = meaningfulLines(text);
  if (lines.length === 0) return true; // an empty config: Prettier's defaults
  const first = lines[0];
  if (first.startsWith('{')) return true; // JSON object or YAML flow mapping
  // A YAML mapping: `key: value` or `key:` (a quoted key too).
  return /^(?:"[^"]*"|'[^']*'|[^\s:#'"{[\-|>][^:#]*?)\s*:(?:\s|$)/.test(first);
}

/** The package a string config names, for the message. */
function sharedConfigName(text: string): string | null {
  const lines = meaningfulLines(text);
  if (lines.length !== 1) return null;
  const m = /^["']?([@\w./-]+)["']?$/.exec(lines[0]);
  return m ? m[1] : null;
}

function sharedConfigReason(name: string | null): string {
  return name ? `uses the shared config "${name}"` : 'uses a shared config package';
}

/**
 * Whether reading this config file makes Prettier run project code.
 * `fileName` is the config's name (a path is fine); `text` is its content.
 */
export function classifyPrettierConfig(fileName: string, text: string): ConfigVerdict {
  const base = path.basename(fileName.replace(/\\/g, '/'));
  if (SCRIPT_CONFIG.test(base)) return { runsCode: true, reason: `config ${base} is a script` };
  if (base === 'package.json') {
    let pkg: unknown;
    try {
      pkg = JSON.parse(text.replace(/^\uFEFF/, ''));
    } catch {
      // Prettier would fail to read it as well; let it report the error.
      return { runsCode: false };
    }
    const value = (pkg as { prettier?: unknown } | null)?.prettier;
    if (typeof value === 'string') return { runsCode: true, reason: sharedConfigReason(value) };
    return { runsCode: false };
  }
  if (base === 'package.yaml') {
    // A "prettier:" key with a value on the same line is a package name.
    const m = /^prettier:[ \t]*["']?([^"'\s#][^"'#]*?)["']?[ \t]*(?:#.*)?$/m.exec(text);
    return m ? { runsCode: true, reason: sharedConfigReason(m[1].trim()) } : { runsCode: false };
  }
  if (/\.toml$/i.test(base)) return { runsCode: false }; // a TOML document is always a table
  if (DATA_CONFIG.test(base)) {
    return looksLikeSettings(text) ? { runsCode: false } : { runsCode: true, reason: sharedConfigReason(sharedConfigName(text)) };
  }
  // A config name this list does not know (a newer Prettier): ask first.
  return { runsCode: true, reason: `config ${base} may run code` };
}

/** Plugin names or paths a resolved Prettier config lists. */
export function configPlugins(config: unknown): string[] {
  const plugins = (config as { plugins?: unknown } | null)?.plugins;
  if (!Array.isArray(plugins)) return [];
  return plugins.map((p) => (typeof p === 'string' ? p : 'a plugin object')).filter((p) => p.trim() !== '');
}

/** "loads the plugin x", "loads the plugins x and y", "loads the plugins x, y and 2 more". */
export function pluginsReason(plugins: string[]): string {
  const names = plugins.map((p) => `"${p}"`);
  if (names.length === 1) return `loads the plugin ${names[0]}`;
  if (names.length <= 3) return `loads the plugins ${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
  return `loads the plugins ${names.slice(0, 2).join(', ')} and ${names.length - 2} more`;
}
