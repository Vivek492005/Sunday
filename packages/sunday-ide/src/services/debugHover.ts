/**
 * While the debugger is paused, hovering a variable in the paused file shows
 * its current value (VS Code's debug hover). The expression is the hovered
 * name with the member chain before it: hovering `b` in `a.b.c` evaluates
 * `a.b`. Evaluation uses the DAP 'hover' context, which debuggers keep free
 * of side effects.
 */
import type * as Monaco from 'monaco-editor';
import { debugService, getDebugSession, sameDebugPath } from './debugService';

const CHAIN = /[A-Za-z_$][\w$]*(?:\s*\.\s*[A-Za-z_$][\w$]*)*/g;
const WORD = /[A-Za-z_$][\w$]*/g;
const KEYWORDS = new Set([
  'const', 'let', 'var', 'function', 'return', 'if', 'else', 'for', 'while', 'do', 'new', 'class', 'import', 'export',
  'from', 'def', 'in', 'of', 'and', 'or', 'not', 'is', 'True', 'False', 'None', 'null', 'undefined', 'true', 'false',
  'async', 'await', 'typeof', 'instanceof', 'lambda', 'pass', 'print', 'console',
]);

export interface HoverExpression {
  expression: string;
  /** 1-based columns of the hovered name, for the hover's range. */
  startColumn: number;
  endColumn: number;
}

/** The expression to evaluate for a hover at a 1-based column, or null. */
export function hoverExpression(line: string, column: number): HoverExpression | null {
  const at = column - 1;
  for (const chain of line.matchAll(CHAIN)) {
    const start = chain.index ?? 0;
    const text = chain[0];
    if (at < start || at > start + text.length) continue;
    for (const word of text.matchAll(WORD)) {
      const ws = start + (word.index ?? 0);
      const we = ws + word[0].length;
      if (at < ws || at > we) continue;
      if (KEYWORDS.has(word[0])) return null;
      const expression = line.slice(start, we).replace(/\s+/g, '');
      if (KEYWORDS.has(expression.split('.')[0]) && expression.includes('.')) return null;
      return { expression, startColumn: ws + 1, endColumn: we + 1 };
    }
  }
  return null;
}

/** One-line value for the hover: long values are cut. */
export function hoverValueText(expression: string, result: string): string {
  const v = result.length > 400 ? `${result.slice(0, 399)}…` : result;
  return `${expression} = ${v}`;
}

let registered = false;

export function registerDebugHover(monaco: typeof Monaco): void {
  if (registered) return;
  registered = true;
  monaco.languages.registerHoverProvider('*', {
    async provideHover(model, position) {
      const s = getDebugSession();
      if (s.status !== 'paused') return null;
      const frame = s.frames[s.selectedFrame];
      if (!frame?.path || !sameDebugPath(model.uri.fsPath, frame.path)) return null;
      const hit = hoverExpression(model.getLineContent(position.lineNumber), position.column);
      if (!hit) return null;
      const r = await debugService.evaluate(hit.expression, 'hover');
      if (!r.ok) return null;
      return {
        range: new monaco.Range(position.lineNumber, hit.startColumn, position.lineNumber, hit.endColumn),
        contents: [{ value: '```text\n' + hoverValueText(hit.expression, r.result) + '\n```' }],
      };
    },
  });
}
