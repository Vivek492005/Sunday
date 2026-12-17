import type { ProviderMessage } from '@sunday/gateway';

/** Result text for a tool call that never ran because the turn stopped. */
export const NOT_RUN_TEXT = 'Not run: the turn stopped before this tool call.';

/**
 * Give every tool call without a result a short "not run" result, so the
 * saved history stays valid.
 *
 * The loop saves the assistant message with all of its tool calls before
 * running them. If the turn stops part way (cancel, error, loop guard), the
 * later calls have no `tool` message, and providers such as OpenAI and
 * Anthropic reject that history: every later turn in the session would fail.
 *
 * The whole history is scanned, so sessions saved by older versions are
 * repaired too. Missing results go right after the batch's existing tool
 * messages, in the order the calls were made. Returns how many were added.
 */
export function closeUnansweredToolCalls(messages: ProviderMessage[], text: string = NOT_RUN_TEXT): number {
  let added = 0;
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i];
    if (m.role !== 'assistant' || !m.toolCalls?.length) continue;
    let end = i + 1;
    const answered = new Set<string>();
    while (end < messages.length) {
      const next = messages[end];
      if (next.role !== 'tool') break;
      answered.add(next.toolCallId);
      end++;
    }
    const missing: ProviderMessage[] = m.toolCalls
      .filter((c) => !answered.has(c.id))
      .map((c) => ({ role: 'tool', toolCallId: c.id, content: [{ type: 'text', text }] }));
    if (missing.length === 0) continue;
    messages.splice(end, 0, ...missing);
    added += missing.length;
    i = end + missing.length - 1;
  }
  return added;
}
