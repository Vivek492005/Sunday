/**
 * What installed extensions add without running code — VS Code's
 * "declarative" contributions: colour themes, snippets, languages (file
 * extensions plus language-configuration.json) and TextMate grammars.
 *
 * The main process reads them; the renderer turns them into Monaco themes,
 * snippet completions, language settings and syntax colours. Extension code
 * (`main` / `browser`) is never loaded here.
 *
 * Safety: an extension is untrusted input. Every file it names must resolve,
 * after following links, inside the extension's own folder; files are
 * size-capped and counted; a broken file only drops that contribution and is
 * reported, never thrown.
 */
import nodeFs from 'node:fs';
import path from 'node:path';
// Sunday's own JSONC reader (comments, trailing commas), shared with
// .code-workspace files. jsonc-parser's UMD build cannot be bundled into
// main.cjs: its inner require('./impl/...') calls stay unresolved.
import { stripJsonc } from '../src/services/launchConfig.js';

/** Largest contributed file read (grammars of big languages reach ~1 MB). */
export const MAX_CONTRIBUTION_FILE = 8 * 1024 * 1024;
/** Files read per extension, counting theme includes. */
export const MAX_FILES_PER_EXTENSION = 300;
/** Theme `include` chains longer than this are cut (and reported). */
const MAX_INCLUDE_DEPTH = 6;

export type UiTheme = 'vs' | 'vs-dark' | 'hc-black' | 'hc-light';

export interface TokenColorRule {
  scope?: string | string[];
  settings: { foreground?: string; background?: string; fontStyle?: string };
}

export interface ContributedTheme {
  extensionId: string;
  /** Unique across Sunday: `ext:<extension id>/<theme id or label>`. */
  id: string;
  label: string;
  uiTheme: UiTheme;
  colors: Record<string, string>;
  tokenColors: TokenColorRule[];
}

export interface ContributedSnippet {
  extensionId: string;
  /** Monaco language ids; '*' means every language. */
  languages: string[];
  name: string;
  prefixes: string[];
  body: string;
  description: string;
}

export interface ContributedLanguage {
  extensionId: string;
  id: string;
  extensions: string[];
  filenames: string[];
  aliases: string[];
  firstLine: string | null;
  configuration: Record<string, unknown> | null;
}

export interface ContributedGrammar {
  extensionId: string;
  language: string | null;
  scopeName: string;
  /** The grammar file's name: its extension says JSON or plist. */
  fileName: string;
  content: string;
  embeddedLanguages: Record<string, string>;
  injectTo: string[];
}

export interface ExtensionSummary {
  id: string;
  themes: number;
  snippets: number;
  languages: number;
  grammars: number;
  /** The extension has its own code (`main` or `browser`), which Sunday does not run. */
  runsCode: boolean;
}

export interface ExtensionContributions {
  themes: ContributedTheme[];
  snippets: ContributedSnippet[];
  languages: ContributedLanguage[];
  grammars: ContributedGrammar[];
  extensions: ExtensionSummary[];
  /** One line per file or entry that was skipped, naming the extension. */
  problems: string[];
}

/** One extension to read: `dir` holds its package.json. */
export interface ExtensionSource {
  id: string;
  dir: string;
}

export interface ContributionFs {
  readFile(file: string): string;
  realpath(file: string): string;
  size(file: string): number;
  exists(file: string): boolean;
}

export const nodeContributionFs: ContributionFs = {
  readFile: (f) => nodeFs.readFileSync(f, 'utf8'),
  realpath: (f) => nodeFs.realpathSync.native(f),
  size: (f) => nodeFs.statSync(f).size,
  exists: (f) => nodeFs.existsSync(f),
};

class SkipError extends Error {}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function strings(v: unknown): string[] {
  if (typeof v === 'string') return [v];
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
}

function sameOrInside(root: string, file: string, win: boolean): boolean {
  const norm = (p: string) => (win ? p.toLowerCase() : p);
  const r = norm(root.replace(/[\\/]+$/, ''));
  const f = norm(file);
  return f === r || f.startsWith(r + path.sep) || f.startsWith(r + '/');
}

/** Reads one extension's files, confined to its folder and its budget. */
class ExtensionReader {
  private files = 0;
  private readonly realRoot: string;

  constructor(
    private readonly src: ExtensionSource,
    private readonly fs: ContributionFs,
    private readonly win: boolean,
  ) {
    this.realRoot = fs.realpath(src.dir);
  }

  /** The real path of a file the manifest names, or a SkipError. */
  resolve(rel: string, from = this.src.dir): string {
    if (typeof rel !== 'string' || !rel) throw new SkipError('no path');
    const abs = path.resolve(from, rel);
    if (!this.fs.exists(abs)) throw new SkipError(`${rel} is missing`);
    const real = this.fs.realpath(abs);
    if (!sameOrInside(this.realRoot, real, this.win)) throw new SkipError(`${rel} is outside the extension's folder`);
    return real;
  }

  read(file: string): string {
    if (++this.files > MAX_FILES_PER_EXTENSION) throw new SkipError('too many files');
    if (this.fs.size(file) > MAX_CONTRIBUTION_FILE) throw new SkipError(`${path.basename(file)} is larger than 8 MB`);
    return this.fs.readFile(file);
  }

  readJson(file: string): unknown {
    // Some editors save JSON with a byte order mark, which JSON.parse refuses.
    const text = this.read(file).replace(/^\uFEFF/, '');
    try {
      return JSON.parse(stripJsonc(text)) as unknown;
    } catch {
      throw new SkipError(`${path.basename(file)} is not valid JSON`);
    }
  }
}

function asUiTheme(v: unknown): UiTheme {
  return v === 'vs' || v === 'hc-black' || v === 'hc-light' ? v : 'vs-dark';
}

function tokenRules(v: unknown): TokenColorRule[] {
  if (!Array.isArray(v)) return [];
  const out: TokenColorRule[] = [];
  for (const r of v) {
    if (!isRecord(r) || !isRecord(r.settings)) continue;
    const s = r.settings;
    const settings: TokenColorRule['settings'] = {};
    if (typeof s.foreground === 'string') settings.foreground = s.foreground;
    if (typeof s.background === 'string') settings.background = s.background;
    if (typeof s.fontStyle === 'string') settings.fontStyle = s.fontStyle;
    const scope = typeof r.scope === 'string' ? r.scope : Array.isArray(r.scope) ? strings(r.scope) : undefined;
    out.push(scope === undefined ? { settings } : { scope, settings });
  }
  return out;
}

/** A theme file with its `include` chain merged (the included file first). */
function readThemeFile(reader: ExtensionReader, file: string, depth: number): { colors: Record<string, string>; tokenColors: TokenColorRule[] } {
  if (/\.tmTheme$/i.test(file)) throw new SkipError(`${path.basename(file)} is a .tmTheme file, which Sunday does not read`);
  const json = reader.readJson(file);
  if (!isRecord(json)) throw new SkipError(`${path.basename(file)} is not a theme`);
  let colors: Record<string, string> = {};
  let tokenColors: TokenColorRule[] = [];
  if (typeof json.include === 'string') {
    if (depth >= MAX_INCLUDE_DEPTH) throw new SkipError('theme includes go too deep');
    const base = readThemeFile(reader, reader.resolve(json.include, path.dirname(file)), depth + 1);
    colors = base.colors;
    tokenColors = base.tokenColors;
  }
  if (isRecord(json.colors)) {
    for (const [k, v] of Object.entries(json.colors)) if (typeof v === 'string') colors = { ...colors, [k]: v };
  }
  if (typeof json.tokenColors === 'string') {
    const tc = reader.resolve(json.tokenColors, path.dirname(file));
    if (/\.tmTheme$/i.test(tc)) throw new SkipError(`${path.basename(tc)} is a .tmTheme file, which Sunday does not read`);
    const tj = reader.readJson(tc);
    tokenColors = [...tokenColors, ...tokenRules(isRecord(tj) ? (tj.tokenColors ?? tj.settings) : tj)];
  } else {
    tokenColors = [...tokenColors, ...tokenRules(json.tokenColors)];
  }
  return { colors, tokenColors };
}

function readSnippets(reader: ExtensionReader, file: string, language: string | null, extensionId: string): ContributedSnippet[] {
  const json = reader.readJson(file);
  if (!isRecord(json)) throw new SkipError(`${path.basename(file)} is not a snippets file`);
  const out: ContributedSnippet[] = [];
  for (const [name, s] of Object.entries(json)) {
    if (!isRecord(s)) continue;
    const prefixes = strings(s.prefix).filter(Boolean);
    const body = Array.isArray(s.body) ? strings(s.body).join('\n') : typeof s.body === 'string' ? s.body : null;
    if (!prefixes.length || body === null) continue;
    // A snippets file with no language (global) names its languages per snippet.
    const scoped = typeof s.scope === 'string' ? s.scope.split(',').map((x) => x.trim()).filter(Boolean) : [];
    const languages = language ? [language] : scoped.length ? scoped : ['*'];
    const description = typeof s.description === 'string' ? s.description : Array.isArray(s.description) ? strings(s.description).join('\n') : '';
    out.push({ extensionId, languages, name, prefixes, body, description });
  }
  return out;
}

/**
 * Everything the given extensions contribute. Extensions are read in order;
 * one that cannot be read at all is reported in `problems` and skipped.
 */
export function readContributions(
  sources: readonly ExtensionSource[],
  fs: ContributionFs = nodeContributionFs,
  platform: NodeJS.Platform = process.platform,
): ExtensionContributions {
  const result: ExtensionContributions = { themes: [], snippets: [], languages: [], grammars: [], extensions: [], problems: [] };
  const win = platform === 'win32';
  for (const src of sources) {
    let reader: ExtensionReader;
    let manifest: Record<string, unknown>;
    try {
      reader = new ExtensionReader(src, fs, win);
      const m = reader.readJson(reader.resolve('package.json'));
      if (!isRecord(m)) throw new SkipError('package.json is not an object');
      manifest = m;
    } catch (err) {
      result.problems.push(`${src.id}: ${err instanceof Error ? err.message : String(err)}`);
      continue;
    }
    const summary: ExtensionSummary = {
      id: src.id,
      themes: 0,
      snippets: 0,
      languages: 0,
      grammars: 0,
      runsCode: typeof manifest.main === 'string' || typeof manifest.browser === 'string',
    };
    const contributes = isRecord(manifest.contributes) ? manifest.contributes : {};
    const each = (key: string, fn: (entry: Record<string, unknown>) => void) => {
      const list = contributes[key];
      if (!Array.isArray(list)) return;
      for (const entry of list) {
        if (!isRecord(entry)) continue;
        try {
          fn(entry);
        } catch (err) {
          if (!(err instanceof SkipError)) throw err;
          result.problems.push(`${src.id}: ${key}: ${err.message}`);
        }
      }
    };

    each('themes', (t) => {
      const label = typeof t.label === 'string' && t.label ? t.label : typeof t.id === 'string' ? t.id : '';
      if (!label || typeof t.path !== 'string') throw new SkipError('a theme without a label or path');
      const { colors, tokenColors } = readThemeFile(reader, reader.resolve(t.path), 0);
      const key = typeof t.id === 'string' && t.id ? t.id : label;
      result.themes.push({ extensionId: src.id, id: `ext:${src.id}/${key}`, label, uiTheme: asUiTheme(t.uiTheme), colors, tokenColors });
      summary.themes++;
    });

    each('snippets', (s) => {
      if (typeof s.path !== 'string') throw new SkipError('snippets without a path');
      const list = readSnippets(reader, reader.resolve(s.path), typeof s.language === 'string' && s.language ? s.language : null, src.id);
      result.snippets.push(...list);
      summary.snippets += list.length;
    });

    each('languages', (l) => {
      if (typeof l.id !== 'string' || !l.id) throw new SkipError('a language without an id');
      let configuration: Record<string, unknown> | null = null;
      if (typeof l.configuration === 'string') {
        const c = reader.readJson(reader.resolve(l.configuration));
        if (isRecord(c)) configuration = c;
      }
      result.languages.push({
        extensionId: src.id,
        id: l.id,
        extensions: strings(l.extensions),
        filenames: strings(l.filenames),
        aliases: strings(l.aliases),
        firstLine: typeof l.firstLine === 'string' ? l.firstLine : null,
        configuration,
      });
      summary.languages++;
    });

    each('grammars', (g) => {
      if (typeof g.scopeName !== 'string' || !g.scopeName || typeof g.path !== 'string') throw new SkipError('a grammar without a scopeName or path');
      const file = reader.resolve(g.path);
      const embedded: Record<string, string> = {};
      if (isRecord(g.embeddedLanguages)) for (const [k, v] of Object.entries(g.embeddedLanguages)) if (typeof v === 'string') embedded[k] = v;
      result.grammars.push({
        extensionId: src.id,
        language: typeof g.language === 'string' && g.language ? g.language : null,
        scopeName: g.scopeName,
        fileName: path.basename(file),
        content: reader.read(file),
        embeddedLanguages: embedded,
        injectTo: strings(g.injectTo),
      });
      summary.grammars++;
    });

    result.extensions.push(summary);
  }
  return result;
}

/**
 * The folder holding an installed extension's package.json: a VSIX unpacks
 * to `<id>/extension/`, an unpacked folder may hold it at the top.
 */
export function extensionPackageDir(installDir: string, fs: Pick<ContributionFs, 'exists'> = nodeContributionFs): string | null {
  const nested = path.join(installDir, 'extension');
  if (fs.exists(path.join(nested, 'package.json'))) return nested;
  if (fs.exists(path.join(installDir, 'package.json'))) return installDir;
  return null;
}
