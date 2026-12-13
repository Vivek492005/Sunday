// sundayd — Second Brain automation.
//
// Two halves:
//   - rememberFromMessage: after the user sends a chat message, run the
//     regex extractor over THAT message only and save new decisions,
//     preferences and bug-fix notes to ~/.sunday/memory/memories.jsonl.
//     Assistant replies, file contents and tool output are never mined:
//     text an attacker planted in a README must not become a memory that is
//     replayed into every later session.
//   - loadPromptMemories: the newest memories for this project (plus global
//     ones) for the system prompt of a new session.
//
// Off during eval runs (SUNDAY_EVAL=1) and when SUNDAY_AUTO_MEMORY=0.

import { projectIdFor } from '@sunday/context';
import { extractMemories, type LongTermMemory, type MemoryStore } from '@sunday/skills';

export const AUTO_MEMORY_ENV = 'SUNDAY_AUTO_MEMORY';
const GLOBAL_PROJECT = 'global';
/** How many memories a new session's prompt carries at most. */
export const PROMPT_MEMORY_LIMIT = 8;

export interface RememberOptions {
  /** Workspace root of the session; memories are tagged with its project id. */
  workspaceRoot?: string;
  env?: NodeJS.ProcessEnv;
}

const key = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

export function autoMemoryEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env[AUTO_MEMORY_ENV] !== '0' && env.SUNDAY_EVAL !== '1';
}

/** Save memory candidates found in one user message. Returns what was saved. */
export async function rememberFromMessage(
  store: Pick<MemoryStore, 'list' | 'save'>,
  message: string,
  opts: RememberOptions = {},
): Promise<LongTermMemory[]> {
  if (!autoMemoryEnabled(opts.env ?? process.env)) return [];
  const project = opts.workspaceRoot ? projectIdFor(opts.workspaceRoot) : GLOBAL_PROJECT;
  const candidates = extractMemories([{ role: 'user', content: message }], project);
  if (candidates.length === 0) return [];
  const known = new Set((await store.list({ limit: 1000 })).map((m) => key(m.text)));
  const saved: LongTermMemory[] = [];
  for (const c of candidates) {
    if (known.has(key(c.text))) continue;
    try {
      saved.push(await store.save(c));
      known.add(key(c.text));
    } catch {
      // SecretRefusedError: the store refuses anything that looks like a secret.
    }
  }
  return saved;
}

/** Newest memories for this workspace's project plus global ones. */
export async function loadPromptMemories(
  store: Pick<MemoryStore, 'list'>,
  workspaceRoot: string,
  limit = PROMPT_MEMORY_LIMIT,
): Promise<LongTermMemory[]> {
  const project = projectIdFor(workspaceRoot);
  const all = await store.list({ limit: 1000 });
  return all.filter((m) => m.project === project || m.project === GLOBAL_PROJECT).slice(0, limit);
}
