import { describe, expect, it } from 'vitest';
import {
  diagnosticsInRange,
  isBareCommand,
  rangesOverlap,
  sameFileUri,
  toSignatureHelp,
  workspaceEditFiles,
  type LspDiagnostic,
  applyTextEdits,
} from './lspConvert';

const r = (sl: number, sc: number, el: number, ec: number) => ({
  start: { line: sl, character: sc },
  end: { line: el, character: ec },
});

describe('workspaceEditFiles', () => {
  it('reads the `changes` map', () => {
    const { files, unsupported } = workspaceEditFiles({
      changes: {
        'file:///a.ts': [{ range: r(0, 0, 0, 5), newText: 'hello' }],
        'file:///b.ts': [{ range: r(1, 2, 1, 7), newText: 'hello' }],
      },
    });
    expect(unsupported).toEqual([]);
    expect(files.map((f) => f.uri)).toEqual(['file:///a.ts', 'file:///b.ts']);
  });

  it('prefers documentChanges and merges edits to the same file', () => {
    const { files } = workspaceEditFiles({
      changes: { 'file:///ignored.ts': [{ range: r(0, 0, 0, 1), newText: 'x' }] },
      documentChanges: [
        { textDocument: { uri: 'file:///a.ts', version: 3 }, edits: [{ range: r(0, 0, 0, 1), newText: 'x' }] },
        { textDocument: { uri: 'file:///a.ts', version: 3 }, edits: [{ range: r(2, 0, 2, 1), newText: 'y' }] },
      ],
    });
    expect(files).toHaveLength(1);
    expect(files[0].edits.map((e) => e.newText)).toEqual(['x', 'y']);
  });

  it('names file operations so the caller can refuse the whole edit', () => {
    const { files, unsupported } = workspaceEditFiles({
      documentChanges: [
        { textDocument: { uri: 'file:///a.ts' }, edits: [{ range: r(0, 0, 0, 1), newText: 'x' }] },
        { kind: 'create', uri: 'file:///new.ts' },
        { kind: 'rename', oldUri: 'file:///a.ts', newUri: 'file:///c.ts' },
      ],
    });
    expect(files).toHaveLength(1);
    expect(unsupported).toEqual(['create file:///new.ts', 'rename file:///c.ts']);
  });

  it('drops files with no edits and tolerates null', () => {
    expect(workspaceEditFiles({ changes: { 'file:///a.ts': [] } }).files).toEqual([]);
    expect(workspaceEditFiles(null)).toEqual({ files: [], unsupported: [] });
  });
});

describe('ranges and diagnostics', () => {
  it('treats touching ranges as overlapping, separate ones as not', () => {
    expect(rangesOverlap(r(1, 0, 1, 5), r(1, 5, 1, 9))).toBe(true);
    expect(rangesOverlap(r(1, 0, 1, 4), r(1, 5, 1, 9))).toBe(false);
    expect(rangesOverlap(r(0, 0, 3, 0), r(1, 2, 1, 3))).toBe(true);
    expect(rangesOverlap(r(4, 0, 4, 1), r(1, 0, 2, 0))).toBe(false);
  });

  it('keeps only the server diagnostics under the cursor, verbatim', () => {
    const diags: LspDiagnostic[] = [
      { range: r(2, 4, 2, 10), message: 'Cannot find name', code: 2552, data: { fix: 1 } },
      { range: r(8, 0, 8, 3), message: 'elsewhere', code: 1 },
    ];
    const hit = diagnosticsInRange(diags, r(2, 6, 2, 6));
    expect(hit).toEqual([diags[0]]);
    expect(hit[0]).toBe(diags[0]);
  });
});

describe('isBareCommand', () => {
  it('tells a Command from a CodeAction that carries a command', () => {
    expect(isBareCommand({ title: 'Organize', command: '_typescript.organizeImports' })).toBe(true);
    expect(
      isBareCommand({ title: 'Fix', kind: 'quickfix', command: { title: 'x', command: 'y' } }),
    ).toBe(false);
    expect(isBareCommand({ title: 'Fix', kind: 'quickfix', edit: { changes: {} } })).toBe(false);
  });
});

describe('toSignatureHelp', () => {
  const sig = {
    label: 'greet(name: string, times: number): string',
    documentation: { kind: 'markdown', value: 'Says hi.' },
    parameters: [{ label: 'name: string' }, { label: [20, 33] as [number, number], documentation: 'How often' }],
  };

  it('keeps labels, offsets and markdown documentation', () => {
    const out = toSignatureHelp({ signatures: [sig], activeSignature: 0, activeParameter: 1 });
    expect(out?.activeParameter).toBe(1);
    expect(out?.signatures[0].documentation).toBe('Says hi.');
    expect(out?.signatures[0].parameters[1]).toEqual({ label: [20, 33], documentation: 'How often' });
  });

  it('clamps indexes the server got wrong', () => {
    const out = toSignatureHelp({ signatures: [sig], activeSignature: 5, activeParameter: -1 });
    expect(out?.activeSignature).toBe(0);
    expect(out?.activeParameter).toBe(0);
  });

  it('prefers the per-signature active parameter', () => {
    const out = toSignatureHelp({ signatures: [{ ...sig, activeParameter: 1 }], activeParameter: 0 });
    expect(out?.activeParameter).toBe(1);
  });

  it('returns null when there is nothing to show', () => {
    expect(toSignatureHelp(null)).toBeNull();
    expect(toSignatureHelp({ signatures: [] })).toBeNull();
  });
});

describe('sameFileUri', () => {
  it('matches the two spellings of one Windows path', () => {
    expect(sameFileUri('file:///C:/work/a.ts', 'file:///c%3A/work/a.ts')).toBe(true);
    expect(sameFileUri('file:///C:/work/a.ts', 'file:///C:/work/b.ts')).toBe(false);
  });
});

describe('applyTextEdits', () => {
  const r = (l1: number, c1: number, l2: number, c2: number) => ({
    start: { line: l1, character: c1 },
    end: { line: l2, character: c2 },
  });
  it('applies several edits against the original positions', () => {
    const text = 'import { greet } from "./u";\ngreet(1);\ngreet(2);\n';
    const out = applyTextEdits(text, [
      { range: r(1, 0, 1, 5), newText: 'welcome' },
      { range: r(0, 9, 0, 14), newText: 'welcome' },
      { range: r(2, 0, 2, 5), newText: 'welcome' },
    ]);
    expect(out).toBe('import { welcome } from "./u";\nwelcome(1);\nwelcome(2);\n');
  });
  it('handles insertions, multi-line replacements and positions past the line end', () => {
    expect(applyTextEdits('ab\ncd', [{ range: r(0, 1, 1, 1), newText: 'X' }])).toBe('aXd');
    expect(applyTextEdits('ab', [{ range: r(0, 2, 0, 2), newText: '!' }])).toBe('ab!');
    expect(applyTextEdits('ab', [{ range: r(0, 99, 0, 99), newText: '!' }])).toBe('ab!');
    expect(applyTextEdits('ab\n', [{ range: r(5, 0, 5, 0), newText: 'z' }])).toBe('ab\nz');
  });
  it('rejects overlapping edits', () => {
    expect(() =>
      applyTextEdits('abcdef', [
        { range: r(0, 0, 0, 3), newText: 'x' },
        { range: r(0, 2, 0, 4), newText: 'y' },
      ]),
    ).toThrow(/overlapping/);
  });
});
