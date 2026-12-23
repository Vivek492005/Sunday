/**
 * SQL in the editor, with no database connection:
 * - Format Document (and format on save) with sql-formatter (MIT), in the
 *   dialect Settings > Formatting > SQL dialect names.
 * - Completion for SQL keywords and for the tables, aliases and columns the
 *   file itself declares or uses (sqlSupport.ts).
 */
import type * as Monaco from 'monaco-editor';
import { format, supportedDialects } from 'sql-formatter';
import { showEditorMessage } from './editorMessage';
import { addDocumentFormatter, FORMATTER_PRIORITY } from './formatterRegistry';
import { minimalEdit } from './lintProblems';
import { currentSettings } from './settingsService';
import { sqlCompletions, sqlDialect, sqlErrorMessage, type SqlCompletion } from './sqlSupport';

export const SQL_LANGUAGES = ['sql'];

/** The formatted text, or the reason it could not be formatted. */
export function formatSqlText(
  text: string,
  o: { dialect: unknown; tabSize: number; insertSpaces: boolean },
): { ok: true; text: string } | { ok: false; error: string } {
  try {
    const out = format(text, {
      language: sqlDialect(o.dialect, supportedDialects) as never,
      tabWidth: o.tabSize,
      useTabs: !o.insertSpaces,
      keywordCase: 'preserve',
    });
    // Keep the file's last newline as it was.
    const tail = /\r?\n$/.exec(text)?.[0] ?? '';
    return { ok: true, text: out.replace(/\s+$/, '') + tail };
  } catch (e) {
    return { ok: false, error: sqlErrorMessage(e) };
  }
}

function completionKind(monaco: typeof Monaco, c: SqlCompletion): Monaco.languages.CompletionItemKind {
  const k = monaco.languages.CompletionItemKind;
  return c.kind === 'keyword' ? k.Keyword : c.kind === 'table' ? k.Struct : k.Field;
}

let registered = false;

export function registerSqlSupport(monaco: typeof Monaco): void {
  if (registered) return;
  registered = true;
  for (const language of SQL_LANGUAGES) {
    addDocumentFormatter(monaco, language, {
      label: 'SQL Formatter',
      priority: FORMATTER_PRIORITY.sqlFormatter,
      format: (model, options) => {
        const text = model.getValue();
        const r = formatSqlText(text, {
          dialect: currentSettings().sqlDialect,
          tabSize: options?.tabSize ?? model.getOptions().tabSize,
          insertSpaces: options?.insertSpaces ?? model.getOptions().insertSpaces,
        });
        if (!r.ok) {
          showEditorMessage(monaco, model, `SQL: not formatted: ${r.error}`);
          return [];
        }
        const edit = minimalEdit(text, r.text);
        if (!edit) return [];
        const from = model.getPositionAt(edit.start);
        const to = model.getPositionAt(edit.end);
        return [{ range: new monaco.Range(from.lineNumber, from.column, to.lineNumber, to.column), text: edit.text }];
      },
    });
    monaco.languages.registerCompletionItemProvider(language, {
      triggerCharacters: ['.'],
      provideCompletionItems(model, position) {
        const offset = model.getOffsetAt(position);
        const word = model.getWordUntilPosition(position);
        const range = new monaco.Range(position.lineNumber, word.startColumn, position.lineNumber, word.endColumn);
        const items = sqlCompletions(model.getValue(), offset);
        return {
          suggestions: items.map((c, i) => ({
            label: c.label,
            kind: completionKind(monaco, c),
            detail: c.kind === 'column' ? `column of ${c.detail ?? ''}` : c.kind === 'table' ? 'table' : undefined,
            insertText: c.label,
            range,
            // Columns and tables of this file first after a dot or FROM; keywords keep SQL's order.
            sortText: String(i).padStart(4, '0'),
          })),
        };
      },
    });
  }
}
