/**
 * Highlighting for languages Monaco does not ship: Vue and Svelte (their
 * templates are HTML, so they reuse Monaco's HTML tokenizer), TOML and
 * Makefiles (small tokenizers here). Errors and completion come from a
 * language server: Vue and Svelte ship built in, TOML uses taplo when found.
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
}
