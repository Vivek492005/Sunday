/**
 * Extension → Monaco language id + short badge label for the file tree.
 * Pure function, unit-tested.
 */
import { languageFromTables, type FileLanguageTables } from './extensionLanguages.js';

const EXTENSION_LANGUAGE: Record<string, string> = {
  ts: 'typescript',
  tsx: 'typescript',
  mts: 'typescript',
  cts: 'typescript',
  js: 'javascript',
  jsx: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  json: 'json',
  jsonc: 'json',
  ipynb: 'json',
  css: 'css',
  scss: 'scss',
  less: 'less',
  html: 'html',
  htm: 'html',
  xml: 'xml',
  md: 'markdown',
  markdown: 'markdown',
  py: 'python',
  rs: 'rust',
  go: 'go',
  java: 'java',
  kt: 'kotlin',
  c: 'c',
  h: 'c',
  cpp: 'cpp',
  cc: 'cpp',
  cxx: 'cpp',
  hpp: 'cpp',
  cs: 'csharp',
  rb: 'ruby',
  php: 'php',
  swift: 'swift',
  sh: 'shell',
  bash: 'shell',
  zsh: 'shell',
  yml: 'yaml',
  yaml: 'yaml',
  toml: 'toml',
  csv: 'csv',
  env: 'dotenv',
  http: 'http',
  rest: 'http',
  tsv: 'tsv',
  sql: 'sql',
  graphql: 'graphql',
  gql: 'graphql',
  vue: 'vue',
  svelte: 'svelte',
  astro: 'astro',
  prisma: 'prisma',
  dockerfile: 'dockerfile',
  // More languages Monaco highlights (each needs its own server for smarts).
  hh: 'cpp',
  hxx: 'cpp',
  'c++': 'cpp',
  ino: 'cpp',
  m: 'objective-c',
  mm: 'objective-c',
  kts: 'kotlin',
  scala: 'scala',
  sc: 'scala',
  dart: 'dart',
  lua: 'lua',
  r: 'r',
  pl: 'perl',
  pm: 'perl',
  ex: 'elixir',
  exs: 'elixir',
  fs: 'fsharp',
  fsx: 'fsharp',
  clj: 'clojure',
  cljs: 'clojure',
  jl: 'julia',
  ps1: 'powershell',
  psm1: 'powershell',
  bat: 'bat',
  cmd: 'bat',
  ini: 'ini',
  cfg: 'ini',
  conf: 'ini',
  properties: 'ini',
  proto: 'proto',
  sol: 'sol',
  tf: 'hcl',
  hcl: 'hcl',
  hbs: 'handlebars',
  pug: 'pug',
  twig: 'twig',
  coffee: 'coffeescript',
  cshtml: 'razor',
  vb: 'vb',
  pas: 'pascal',
  mdx: 'mdx',
  rst: 'restructuredtext',
  wgsl: 'wgsl',
  svg: 'xml',
  xaml: 'xml',
  csproj: 'xml',
  plist: 'xml',
  mk: 'makefile',
};

const FILENAME_LANGUAGE: Record<string, string> = {
  dockerfile: 'dockerfile',
  makefile: 'makefile',
  gemfile: 'ruby',
  gnumakefile: 'makefile',
  rakefile: 'ruby',
  '.bashrc': 'shell',
  '.zshrc': 'shell',
  '.env': 'dotenv',
};

let extensionFiles: FileLanguageTables | null = null;

/**
 * File names and suffixes that enabled extensions give their languages.
 * Sunday's own tables are asked first, so an extension never changes how a
 * file it shares with a built-in language opens.
 */
export function setExtensionFileLanguages(tables: FileLanguageTables | null): void {
  extensionFiles = tables;
}

/** Every language id this map can return (for tests and highlighting setup). */
export function knownLanguageIds(): string[] {
  return [...new Set([...Object.values(EXTENSION_LANGUAGE), ...Object.values(FILENAME_LANGUAGE)])];
}

/**
 * The editor language for a file. Callers pass a full path (the editor, the
 * open-files store, the diff view); only the last part decides, so a dot in
 * a folder name or the folders themselves never change the answer.
 */
export function languageForFile(filePath: string): string {
  const lower = baseName(filePath).toLowerCase();
  const byName = FILENAME_LANGUAGE[lower];
  if (byName) return byName;
  if (lower.startsWith('.env.')) return 'dotenv';
  if (lower.startsWith('dockerfile.')) return 'dockerfile';
  const dot = lower.lastIndexOf('.');
  const own = dot === -1 ? undefined : EXTENSION_LANGUAGE[lower.slice(dot + 1)];
  if (own) return own;
  return (extensionFiles && languageFromTables(extensionFiles, lower)) || 'plaintext';
}

/** Short badge shown in the explorer tree, e.g. "TS", "{}", "PY". */
export function badgeForFile(fileName: string): string {
  const lang = languageForFile(fileName);
  const map: Record<string, string> = {
    typescript: 'TS',
    javascript: 'JS',
    json: '{}',
    css: 'CSS',
    scss: 'CSS',
    less: 'CSS',
    html: '<>',
    xml: '<>',
    markdown: 'MD',
    python: 'PY',
    rust: 'RS',
    go: 'GO',
    java: 'JV',
    kotlin: 'KT',
    c: 'C',
    cpp: 'C+',
    csharp: 'C#',
    ruby: 'RB',
    php: 'PHP',
    swift: 'SW',
    shell: 'SH',
    yaml: 'YML',
    toml: 'TML',
    sql: 'SQL',
    dockerfile: 'DK',
    'objective-c': 'OC',
    scala: 'SC',
    dart: 'DT',
    lua: 'LUA',
    r: 'R',
    perl: 'PL',
    elixir: 'EX',
    fsharp: 'F#',
    powershell: 'PS',
    bat: 'BAT',
    vue: 'VUE',
    svelte: 'SV',
    makefile: 'MK',
    dotenv: 'ENV',
    csv: 'CSV',
    tsv: 'TSV',
    graphql: 'GQL',
    astro: 'AST',
    mdx: 'MDX',
    prisma: 'PRI',
    http: 'HTTP',
  };
  return map[lang] ?? '···';
}

export function baseName(filePath: string): string {
  const parts = filePath.split(/[/\\]/);
  return parts[parts.length - 1] || filePath;
}
