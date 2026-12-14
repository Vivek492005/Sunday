import { describe, expect, it, vi } from 'vitest';

vi.mock('../../services/monacoSetup', () => ({ monaco: {} }));
vi.mock('../../state/ideStore', () => ({ useIde: () => ({}) }));

const { mergeProblems } = await import('./ProblemsView');

const p = (file: string, line: number, message: string) => ({ file, line, column: 7, severity: 'error' as const, message, source: 's' });

describe('mergeProblems', () => {
  it('keeps task problems and drops the identical editor copy', () => {
    const task = [p('C:\\w\\src\\main.ts', 2, "Type 'string' is not assignable to type 'number'.")];
    const editor = [p('c:\\w\\src\\main.ts', 2, "Type 'string' is not assignable to type 'number'."), p('C:\\w\\src\\main.ts', 5, 'other')];
    const merged = mergeProblems(task, editor);
    expect(merged.map((m) => [m.origin, m.line])).toEqual([
      ['task', 2],
      ['editor', 5],
    ]);
  });
});
