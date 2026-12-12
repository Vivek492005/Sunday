/**
 * taint.ts — SEC-09: Taint tracking for untrusted content.
 *
 * Marks context that originated from untrusted sources (web fetch, files the
 * agent didn't write, MCP tool results). When tainted content was ingested in
 * the current turn, state-changing tool calls are escalated to manual approval
 * even if autonomy settings would otherwise auto-run them.
 */

/** Sources considered untrusted for taint purposes. */
export const UNTRUSTED_SOURCES = new Set([
  'web_fetch',
  'web_search',
  'mcp_tool_result',
  'file_read_untrusted', // files not written by the agent itself
  'browser_content',
]);

/** Tool calls that change state and therefore need escalation when tainted. */
export const STATE_CHANGING_TOOLS = new Set([
  // S5: use the REAL tool names (WRITE_TOOLS in @sunday/tools) — the old
  // names (shell_exec/file_write/file_delete) never matched anything.
  'run_terminal',
  'write_file',
  'edit_file',
  'git_commit',
  'git_push',
  'browser_navigate', // legacy name
  'browser_open', // navigates to attacker-controlled URLs (real tool name)
]);

/** Tools whose results expose workspace *content* (file bodies, names,
 *  diffs, commit messages). Untrusted only when the workspace is untrusted. */
export const WORKSPACE_READ_TOOLS = new Set([
  'read_file',
  'search',
  'list_dir',
  'git_diff',
  'git_log',
]);

export interface TaintState {
  /**
   * Whether the user has trusted this workspace (VS Code-style workspace
   * trust). Reading a trusted workspace's own files does not taint the turn;
   * external content (MCP, browser/web, hook output) always does.
   */
  workspaceTrusted: boolean;
  /** Whether untrusted content was ingested in the current turn. */
  taintedThisTurn: boolean;
  /** Which sources contributed taint this turn (for logging). */
  taintSources: string[];
}

/** Create a fresh taint state for a new turn. */
export function newTaintState(workspaceTrusted = false): TaintState {
  return { workspaceTrusted, taintedThisTurn: false, taintSources: [] };
}

/**
 * Which taint source (if any) a completed tool call contributes.
 *
 * Why not taint every file read: that made "read a file, then edit it" — the
 * agent's core workflow — impossible, because the escalation had no approval
 * path. Workspace content is untrusted only when the user hasn't trusted the
 * workspace; content from outside the workspace is always untrusted. Writes
 * to files that could execute code (.git, task/MCP/hook configs) are refused
 * outright by @sunday/tools, independent of taint.
 */
export function taintSourceForToolResult(toolName: string, workspaceTrusted: boolean): string | null {
  if (toolName.startsWith('mcp__')) return 'mcp_tool_result';
  if (toolName.startsWith('browser_')) return 'browser_content';
  if (toolName === 'web_fetch' || toolName === 'web_search') return toolName;
  if (WORKSPACE_READ_TOOLS.has(toolName) && !workspaceTrusted) return 'file_read_untrusted';
  return null;
}

/** Mark the current turn as tainted by the given source. */
export function markTainted(state: TaintState, source: string): void {
  state.taintedThisTurn = true;
  if (!state.taintSources.includes(source)) {
    state.taintSources.push(source);
  }
}

/**
 * Decide whether a tool call needs manual approval due to taint.
 * Returns a reason string if escalation is needed, null otherwise.
 */
export function taintEscalationReason(
  state: TaintState,
  toolName: string
): string | null {
  if (!state.taintedThisTurn) return null;
  if (!STATE_CHANGING_TOOLS.has(toolName)) return null;
  return (
    `Taint escalation (SEC-09): '${toolName}' is state-changing and untrusted ` +
    `content was ingested this turn from: ${state.taintSources.join(', ')}. ` +
    `Manual approval required: do not retry. Stop and ask the user to confirm this exact change (say what you will change and ` +
    `why); the user's reply starts a new turn in which the change is allowed.`
  );
}

/** Reset taint at the start of a new turn. */
export function resetTaint(state: TaintState): void {
  state.taintedThisTurn = false;
  state.taintSources = [];
}
