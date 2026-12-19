/**
 * When the agent's turn hits a tool that needs the user's OK (the daemon's
 * policy gate denies `run_terminal`, MCP tools and `remember` until they are
 * approved), the IDE asks in the agent panel instead of leaving the agent
 * stuck. These helpers read the denial and say what is being asked in words.
 */
const DENIED = /Policy denied tool call '([^']+)'[\s\S]*?requires explicit user approval/;

/** Text of a tool result's content (a string, or MCP-style text parts). */
export function resultText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((p) => (p && typeof p === 'object' && (p as { type?: unknown }).type === 'text' ? String((p as { text?: unknown }).text ?? '') : ''))
    .join(' ');
}

/** The tool the policy gate refused for lack of approval, or null. */
export function deniedTool(content: unknown): string | null {
  const m = DENIED.exec(resultText(content));
  return m ? m[1] : null;
}

export interface ApprovalAsk {
  /** The tool's name, as the daemon knows it. */
  tool: string;
  /** What allowing it lets the agent do, in plain words. */
  what: string;
  /** The call that was refused, shortened (e.g. the command). */
  detail?: string;
}

const PLAIN: Record<string, string> = {
  run_terminal: 'run commands in the terminal',
  remember: 'save notes to memory',
};

export function approvalAsk(tool: string, detail?: string): ApprovalAsk {
  const what = PLAIN[tool] ?? `use the tool "${tool}"`;
  const d = detail?.trim();
  return d ? { tool, what, detail: d.length > 160 ? `${d.slice(0, 157)}…` : d } : { tool, what };
}

/** A tool name the IDE will pass on: short, no spaces or quotes. */
export function isToolName(s: unknown): s is string {
  return typeof s === 'string' && /^[\w.:/-]{1,100}$/.test(s);
}
