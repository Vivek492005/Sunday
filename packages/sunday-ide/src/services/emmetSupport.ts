/**
 * Emmet, built in (emmet-monaco-es, MIT, on Emmet by Sergey Chikuyonok, MIT):
 * abbreviations such as `ul>li*3` or `.card>h2+p` are offered as a
 * suggestion in HTML, CSS, SCSS and Less, and in JSX/TSX files only (plain
 * .js and .ts files get none). Vue, Svelte and Astro files get Emmet from
 * their own language servers.
 *
 * The suggestion is offered outside comments and strings, as Monaco's public
 * tokenizer API tells them apart (`tokenizer: 'standard'`), so it does not
 * depend on Monaco's internals and works over TextMate colours too.
 */
import type * as Monaco from 'monaco-editor';
import { emmetCSS, emmetHTML, emmetJSX } from 'emmet-monaco-es';
import { currentSettings } from './settingsService';

export const EMMET_HTML_LANGUAGES = ['html'];
export const EMMET_CSS_LANGUAGES = ['css', 'scss', 'less'];
export const EMMET_JSX_LANGUAGES = ['javascript', 'typescript'];

/** JSX and TSX files: Emmet's JSX profile is for them only. */
export function isJsxFile(path: string): boolean {
  return /\.(jsx|tsx)$/i.test(path);
}

/** Whether Emmet answers in this model at all (the setting, and JSX files for JavaScript/TypeScript). */
export function emmetApplies(languageId: string, path: string, enabled: boolean): boolean {
  if (!enabled) return false;
  if (EMMET_JSX_LANGUAGES.includes(languageId)) return isJsxFile(path);
  return EMMET_HTML_LANGUAGES.includes(languageId) || EMMET_CSS_LANGUAGES.includes(languageId);
}

/**
 * A view of `monaco` whose completion providers answer only where
 * emmetApplies() says so; everything else is Monaco's own.
 */
function gated(monaco: typeof Monaco): typeof Monaco {
  const languages = {
    ...monaco.languages,
    registerCompletionItemProvider(languageId: string, provider: Monaco.languages.CompletionItemProvider): Monaco.IDisposable {
      return monaco.languages.registerCompletionItemProvider(languageId, {
        ...provider,
        provideCompletionItems: (model, position, context, token) =>
          emmetApplies(model.getLanguageId(), model.uri.path, currentSettings().emmet !== false)
            ? provider.provideCompletionItems(model, position, context, token)
            : undefined,
      });
    },
  };
  return { ...monaco, languages } as typeof Monaco;
}

let registered = false;

export function registerEmmet(monaco: typeof Monaco): void {
  if (registered) return;
  registered = true;
  const m = gated(monaco);
  const options = { tokenizer: 'standard' as const };
  emmetHTML(m, EMMET_HTML_LANGUAGES, options);
  emmetCSS(m, EMMET_CSS_LANGUAGES, options);
  emmetJSX(m, EMMET_JSX_LANGUAGES, options);
}
