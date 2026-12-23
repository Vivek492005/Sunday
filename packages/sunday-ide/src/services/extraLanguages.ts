/**
 * Highlighting for languages Monaco does not ship: Vue and Svelte (their
 * templates are HTML, so they reuse Monaco's HTML tokenizer), TOML,
 * Makefiles and .env files (small tokenizers here), and CSV/TSV (plain: Rainbow
 * CSV colours their columns). Errors and completion come from a language
 * server: Vue and Svelte ship built in, TOML uses taplo when found.
 */
import type * as Monaco from 'monaco-editor';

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
}
