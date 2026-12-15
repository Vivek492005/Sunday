/**
 * Pure conversions between Language Server Protocol payloads and the shapes
 * the editor needs. No Monaco import here, so every function is unit-tested
 * without a browser. Positions stay 0-based (LSP); the caller adds 1 where
 * Monaco wants 1-based lines and columns.
 */

export interface LspPosition {
  line: number;
  character: number;
}
export interface LspRange {
  start: LspPosition;
  end: LspPosition;
}
export interface LspTextEdit {
  range: LspRange;
  newText: string;
}
export interface LspDiagnostic {
  range: LspRange;
  message: string;
  severity?: number;
  code?: number | string;
  source?: string;
  data?: unknown;
}
export interface LspCommand {
  title: string;
  command: string;
  arguments?: unknown[];
}
export interface LspWorkspaceEdit {
  changes?: Record<string, LspTextEdit[]>;
  documentChanges?: (
    | { textDocument: { uri: string; version?: number | null }; edits: LspTextEdit[] }
    | { kind: 'create' | 'rename' | 'delete'; uri?: string; oldUri?: string; newUri?: string }
  )[];
}
export interface LspCodeAction {
  title: string;
  kind?: string;
  diagnostics?: LspDiagnostic[];
  isPreferred?: boolean;
  disabled?: { reason: string };
  edit?: LspWorkspaceEdit;
  command?: LspCommand;
  data?: unknown;
}

/** One file's text edits, ready to apply in a single undo step. */
export interface FileEdits {
  uri: string;
  edits: LspTextEdit[];
}

/**
 * Flatten a WorkspaceEdit into per-file text edits. Sunday only applies text
 * edits: if the edit also creates, renames or deletes files, `unsupported`
 * names those operations and the caller must refuse the whole edit, so a
 * refactoring is never half-applied.
 */
export function workspaceEditFiles(edit: LspWorkspaceEdit | null | undefined): {
  files: FileEdits[];
  unsupported: string[];
} {
  const byUri = new Map<string, LspTextEdit[]>();
  const unsupported: string[] = [];
  const add = (uri: string, edits: LspTextEdit[]) => {
    if (edits.length === 0) return;
    const list = byUri.get(uri) ?? [];
    list.push(...edits);
    byUri.set(uri, list);
  };
  if (edit?.documentChanges) {
    for (const change of edit.documentChanges) {
      if ('kind' in change) {
        unsupported.push(`${change.kind} ${change.uri ?? change.newUri ?? change.oldUri ?? 'file'}`);
      } else {
        add(change.textDocument.uri, change.edits);
      }
    }
  } else if (edit?.changes) {
    for (const [uri, edits] of Object.entries(edit.changes)) add(uri, edits);
  }
  return { files: [...byUri].map(([uri, edits]) => ({ uri, edits })), unsupported };
}

/** True when two ranges share at least one position (touching counts). */
export function rangesOverlap(a: LspRange, b: LspRange): boolean {
  return !(before(a.end, b.start) || before(b.end, a.start));
}

function before(p: LspPosition, q: LspPosition): boolean {
  return p.line < q.line || (p.line === q.line && p.character < q.character);
}

/**
 * The server's own diagnostics that touch `range`. Code actions need them
 * verbatim (code, data), not a copy rebuilt from editor markers: tsserver
 * picks its quick fixes by diagnostic code.
 */
export function diagnosticsInRange(diags: readonly LspDiagnostic[], range: LspRange): LspDiagnostic[] {
  return diags.filter((d) => rangesOverlap(d.range, range));
}

/** A server reply item is a bare Command when its `command` is a string. */
export function isBareCommand(item: LspCodeAction | LspCommand): item is LspCommand {
  return typeof (item as LspCommand).command === 'string';
}

export interface ShownSignatureHelp {
  signatures: {
    label: string;
    documentation?: string;
    parameters: { label: string | [number, number]; documentation?: string }[];
    activeParameter?: number;
  }[];
  activeSignature: number;
  activeParameter: number;
}

type Doc = string | { value?: string } | undefined;
const docText = (d: Doc): string | undefined => (typeof d === 'string' ? d : d?.value) || undefined;

/**
 * SignatureHelp from the server, clamped so the active indexes always point
 * at something that exists (servers may send -1 or an index past the end).
 */
export function toSignatureHelp(
  res:
    | {
        signatures?: {
          label: string;
          documentation?: Doc;
          parameters?: { label: string | [number, number]; documentation?: Doc }[];
          activeParameter?: number;
        }[];
        activeSignature?: number;
        activeParameter?: number;
      }
    | null
    | undefined,
): ShownSignatureHelp | null {
  const sigs = res?.signatures ?? [];
  if (sigs.length === 0) return null;
  const clamp = (n: number | undefined, len: number) =>
    typeof n === 'number' && n >= 0 && n < len ? n : 0;
  const activeSignature = clamp(res?.activeSignature, sigs.length);
  const signatures = sigs.map((s) => ({
    label: s.label,
    documentation: docText(s.documentation),
    parameters: (s.parameters ?? []).map((p) => ({ label: p.label, documentation: docText(p.documentation) })),
    activeParameter: s.activeParameter,
  }));
  const params = signatures[activeSignature].parameters.length;
  const activeParameter = clamp(
    signatures[activeSignature].activeParameter ?? res?.activeParameter,
    Math.max(params, 1),
  );
  return { signatures, activeSignature, activeParameter };
}

/**
 * Normalise a file URI so the same file compares equal however the server
 * spelled it (file:///C:/x vs file:///c%3A/x).
 */
export function sameFileUri(a: string, b: string): boolean {
  const norm = (u: string) =>
    decodeURIComponent(u).replace(/^file:\/\/\/([A-Za-z]):/, (_m, d: string) => `file:///${d.toLowerCase()}:`);
  return norm(a) === norm(b);
}

/**
 * Apply LSP text edits to a string, as a server expects: every range refers
 * to the original text, so edits are applied from the end backwards.
 * Overlapping edits are an error (the LSP spec forbids them).
 */
export function applyTextEdits(text: string, edits: readonly LspTextEdit[]): string {
  const lineStarts = [0];
  for (let i = 0; i < text.length; i++) if (text[i] === '\n') lineStarts.push(i + 1);
  const offset = (p: LspPosition): number => {
    const start = lineStarts[Math.min(p.line, lineStarts.length - 1)] ?? text.length;
    const lineEnd = p.line + 1 < lineStarts.length ? lineStarts[p.line + 1] - 1 : text.length;
    return p.line >= lineStarts.length ? text.length : Math.min(start + p.character, lineEnd);
  };
  const spans = edits
    .map((e) => ({ from: offset(e.range.start), to: offset(e.range.end), text: e.newText }))
    .sort((a, b) => b.from - a.from || b.to - a.to);
  let out = text;
  let limit = Infinity;
  for (const s of spans) {
    if (s.to > limit) throw new Error('overlapping text edits');
    out = out.slice(0, s.from) + s.text + out.slice(s.to);
    limit = s.from;
  }
  return out;
}
