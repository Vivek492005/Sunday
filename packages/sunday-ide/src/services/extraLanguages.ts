/**
 * Highlighting for languages Monaco does not ship: Vue and Svelte (their
 * templates are HTML, so they reuse Monaco's HTML tokenizer), Astro (HTML
 * with a TypeScript --- fence), Prisma schemas, TOML,
 * Makefiles and .env files (small tokenizers here), and CSV/TSV (plain: Rainbow
 * CSV colours their columns). Errors and completion come from a language
 * server: Vue and Svelte ship built in, TOML uses taplo when found.
 */
import type * as Monaco from 'monaco-editor';

/** REST Client files: ### separators, method and URL, headers, {{variables}}, JSON bodies. */
const http: Monaco.languages.IMonarchLanguage = {
  tokenizer: {
    root: [
      [/^\s*###.*$/, 'comment.doc'],
      [/^\s*(?:#|\/\/).*$/, 'comment'],
      [/^(@[\w.-]+)(\s*=\s*)(.*)$/, ['variable', 'delimiter', 'string']],
      [/^(?:GET|POST|PUT|DELETE|PATCH|HEAD|OPTIONS|TRACE|CONNECT)\b/, 'keyword'],
      [/^https?:\/\/[^\s{]*/, 'string.link'],
      [/^([A-Za-z][\w-]*)(\s*:)/, ['attribute.name', 'delimiter']],
      [/\bHTTP\/\d(?:\.\d)?\b/, 'keyword'],
      [/https?:\/\/[^\s{}]*/, 'string.link'],
      [/\{\{[^}]*\}\}/, 'variable'],
      [/"(?:[^"\\]|\\.)*"/, 'string'],
      [/-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/, 'number'],
      [/\b(?:true|false|null)\b/, 'keyword'],
      [/[{}[\],:]/, 'delimiter'],
    ],
  },
};

const toml: Monaco.languages.IMonarchLanguage = {
  defaultToken: '',
  tokenizer: {
    root: [
      [/^\s*\[\[?[^\]]*\]\]?/, 'type'],
      [/#.*$/, 'comment'],
      [/[A-Za-z0-9_.-]+(?=\s*=)/, 'variable'],
      [/"""/, 'string', '@mlstring'],
      [/"([^"\\]|\\.)*"/, 'string'],
      [/'[^']*'/, 'string'],
      [/\b(true|false)\b/, 'keyword'],
      [/\d{4}-\d{2}-\d{2}([T ][\d:.]+)?(Z|[+-]\d{2}:\d{2})?/, 'number'],
      [/[+-]?(\d[\d_]*)(\.\d+)?([eE][+-]?\d+)?/, 'number'],
      [/[=,[\]{}]/, 'delimiter'],
    ],
    mlstring: [
      [/"""/, 'string', '@pop'],
      [/./, 'string'],
    ],
  },
};

const makefile: Monaco.languages.IMonarchLanguage = {
  defaultToken: '',
  tokenizer: {
    root: [
      [/#.*$/, 'comment'],
      [/^\s*(ifeq|ifneq|ifdef|ifndef|else|endif|include|-include|define|endef|export|override)\b/, 'keyword'],
      [/^\.?[A-Za-z0-9_./%-]+(?=\s*:(?!=))/, 'type'],
      [/^[A-Za-z0-9_.-]+(?=\s*(\?|:|\+)?=)/, 'variable'],
      [/\$[({][^)}]*[)}]/, 'variable.predefined'],
      [/\$[@<^?*%+]/, 'variable.predefined'],
      [/"([^"\\]|\\.)*"/, 'string'],
      [/'[^']*'/, 'string'],
    ],
  },
};

/**
 * .env files: KEY=value lines, # comments, ${VAR} references, quoted values.
 * A key is only a key at the start of its line (Monarch keeps a state across
 * lines, so the value is not a state of its own: "a=b" in a value stays text).
 */
const dotenv: Monaco.languages.IMonarchLanguage = {
  defaultToken: '',
  tokenizer: {
    root: [
      [/^\s*#.*$/, 'comment'],
      [/^(\s*)(export)(\s+)([A-Za-z_][\w.-]*)(\s*)(=)/, ['', 'keyword', '', 'variable', '', 'delimiter']],
      [/^(\s*)([A-Za-z_][\w.-]*)(\s*)(=)/, ['', 'variable', '', 'delimiter']],
      [/\s+#.*$/, 'comment'],
      [/"/, 'string', '@dq'],
      [/'[^']*'/, 'string'],
      [/\$\{[^}]*\}|\$[A-Za-z_]\w*/, 'variable.predefined'],
      [/[^\s#$"']+/, 'string'],
      [/\s+/, ''],
      [/./, 'string'],
    ],
    dq: [
      [/\$\{[^}]*\}|\$[A-Za-z_][A-Za-z0-9_]*/, 'variable.predefined'],
      [/\\./, 'string.escape'],
      [/"/, 'string', '@pop'],
      [/[^"\\$]+/, 'string'],
      [/./, 'string'],
    ],
  },
};

const prisma: Monaco.languages.IMonarchLanguage = {
  defaultToken: '',
  keywords: ['model', 'enum', 'datasource', 'generator', 'type', 'view'],
  typeKeywords: ['String', 'Int', 'BigInt', 'Float', 'Decimal', 'Boolean', 'DateTime', 'Json', 'Bytes', 'Unsupported'],
  tokenizer: {
    root: [
      [/\/\/\/.*$/, 'comment.doc'],
      [/\/\/.*$/, 'comment'],
      [/@@?[A-Za-z_][\w.]*/, 'annotation'],
      [/"([^"\\]|\\.)*"/, 'string'],
      [/\b(true|false)\b/, 'keyword'],
      [/-?\d+(\.\d+)?/, 'number'],
      [/[A-Za-z_]\w*(?=\s*\()/, 'predefined'],
      [/[A-Za-z_]\w*/, { cases: { '@keywords': 'keyword', '@typeKeywords': 'type', '@default': 'identifier' } }],
      [/[{}()[\]]/, '@brackets'],
      [/[?=,:]/, 'delimiter'],
    ],
  },
};

const prismaConf: Monaco.languages.LanguageConfiguration = {
  comments: { lineComment: '//' },
  brackets: [['{', '}'], ['[', ']'], ['(', ')']],
  autoClosingPairs: [{ open: '{', close: '}' }, { open: '[', close: ']' }, { open: '(', close: ')' }, { open: '"', close: '"' }],
};

/**
 * Astro: its template is HTML, and the --- fence at the top of the file holds
 * TypeScript. Built from Monaco's own HTML tokenizer, which is left unchanged.
 */
function astroLanguage(html: Monaco.languages.IMonarchLanguage): Monaco.languages.IMonarchLanguage {
  const tokenizer = { ...html.tokenizer };
  tokenizer.root = [[/^---\s*$/, { token: 'comment', next: '@astroFrontmatter', nextEmbedded: 'typescript' }], ...html.tokenizer.root];
  tokenizer.astroFrontmatter = [[/^---\s*$/, { token: 'comment', next: '@pop', nextEmbedded: '@pop' }], [/[^-]+|-/, '']];
  return { ...html, tokenizer };
}

let done = false;

export function registerExtraLanguages(monaco: typeof Monaco): void {
  if (done) return;
  done = true;
  const html = () => import('monaco-editor/languages/definitions/html/html');
  for (const id of ['vue', 'svelte'] as const) {
    monaco.languages.register({ id, extensions: [`.${id}`], aliases: [id === 'vue' ? 'Vue' : 'Svelte'] });
    monaco.languages.onLanguage(id, () => {
      void html().then((m) => {
        monaco.languages.setMonarchTokensProvider(id, m.language);
        monaco.languages.setLanguageConfiguration(id, m.conf);
      });
    });
  }
  monaco.languages.register({ id: 'astro', extensions: ['.astro'], aliases: ['Astro'] });
  monaco.languages.onLanguage('astro', () => {
    void html().then((m) => {
      monaco.languages.setMonarchTokensProvider('astro', astroLanguage(m.language));
      monaco.languages.setLanguageConfiguration('astro', m.conf);
    });
  });
  monaco.languages.register({ id: 'prisma', extensions: ['.prisma'], aliases: ['Prisma'] });
  monaco.languages.setMonarchTokensProvider('prisma', prisma);
  monaco.languages.setLanguageConfiguration('prisma', prismaConf);
  monaco.languages.register({ id: 'toml', extensions: ['.toml'], aliases: ['TOML'] });
  monaco.languages.setMonarchTokensProvider('toml', toml);
  monaco.languages.setLanguageConfiguration('toml', {
    comments: { lineComment: '#' },
    brackets: [['[', ']'], ['{', '}']],
    autoClosingPairs: [{ open: '[', close: ']' }, { open: '{', close: '}' }, { open: '"', close: '"' }, { open: "'", close: "'" }],
  });
  monaco.languages.register({ id: 'makefile', filenames: ['Makefile', 'makefile', 'GNUmakefile'], extensions: ['.mk'], aliases: ['Makefile'] });
  monaco.languages.setMonarchTokensProvider('makefile', makefile);
  monaco.languages.setLanguageConfiguration('makefile', { comments: { lineComment: '#' } });
  monaco.languages.register({ id: 'dotenv', filenames: ['.env'], aliases: ['Environment Variables', 'dotenv'] });
  monaco.languages.setMonarchTokensProvider('dotenv', dotenv);
  monaco.languages.setLanguageConfiguration('dotenv', { comments: { lineComment: '#' }, autoClosingPairs: [{ open: '"', close: '"' }, { open: "'", close: "'" }, { open: '{', close: '}' }] });
  monaco.languages.register({ id: 'csv', extensions: ['.csv'], aliases: ['CSV'] });
  monaco.languages.register({ id: 'tsv', extensions: ['.tsv'], aliases: ['TSV'] });
  monaco.languages.register({ id: 'http', extensions: ['.http', '.rest'], aliases: ['HTTP', 'REST Client'] });
  monaco.languages.setMonarchTokensProvider('http', http);
  monaco.languages.setLanguageConfiguration('http', {
    comments: { lineComment: '#' },
    brackets: [['{', '}'], ['[', ']']],
    autoClosingPairs: [{ open: '{', close: '}' }, { open: '[', close: ']' }, { open: '"', close: '"' }],
  });
}
