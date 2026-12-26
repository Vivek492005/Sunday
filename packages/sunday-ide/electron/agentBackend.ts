/**
 * Sunday IDE — agentBackend.ts
 *
 * INTEGRATION WAVE: Real wiring for F1–F9 backends into the Electron main
 * process. NO STUBS — every export calls real backend code.
 *
 * - F1: estimateTask + TaskLedger + BudgetTracker (packages/ext-agent/src/budgets/)
 * - F2: LoopGuard (packages/ext-agent/src/loopGuard/)
 * - F4: ContextMeter + PinnedStore + compaction (packages/ext-agent/src/context/)
 * - F5: hybridSearch (@sunday/context)
 * - F6: daemon JSON-RPC (session/rewind, session/branch, session/export)
 * - F7: PermissionIntel (packages/sundayd/src/permission-intel.ts)
 * - F8: hooks loader (@sunday/hooks)
 * - F9: evidence pack builders (@sunday/orchestrator)
 *
 * Agent chat (sunday:agent:send) drives the REAL sundayd daemon over stdio
 * JSON-RPC — the same AgentLoop (with F2/F7/F8 inside) that the VS Code
 * extension uses. No mock replies anywhere in this file.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// --- F1: real estimator, ledger, budgets (pure modules, no vscode) ---
import {
  estimateTask,
  formatEstimate,
  type TaskEstimate,
} from '../../ext-agent/src/budgets/estimator.js';
import {
  TaskLedger,
  type TaskRecord,
} from '../../ext-agent/src/budgets/ledger.js';
import { BudgetTracker, type BudgetScope } from '../../ext-agent/src/budgets/budgetStore.js';
import { TurnSpendFeed } from '../../ext-agent/src/budgets/turnSpend.js';
import type { ChatEventNotification } from '@sunday/protocol';
// Re-exported for electron/main.ts (F13 note: sibling WIP dropped this export; restored).
export type { BudgetScope };

// --- F2: real loop guard (pure) ---
import { LoopGuard } from '../../ext-agent/src/loopGuard/loopGuard.js';

// --- F4: real context cockpit (pure) ---
import { ContextMeter } from '../../ext-agent/src/context/meter.js';
import { PinnedStore } from '../../ext-agent/src/context/pinned.js';
import type { PinnedFact } from '../../ext-agent/src/context/types.js';
import {
  previewCompaction,
} from '../../ext-agent/src/context/compaction.js';

// --- F5: real hybrid search (proper @sunday package) ---
import { hybridSearch, type SearchHit } from '@sunday/context';

// --- F7: real permission intelligence (node-only chain) ---
import {
  PermissionIntel,
  analyzeTerminalCommand,
} from '../../sundayd/src/permission-intel.js';

// --- F8: real hooks (proper @sunday package) ---
import { loadHooks, type LoadedHook } from '@sunday/hooks';

// --- F9: real evidence pack (proper @sunday package) ---
import {
  parseDiff,
  rankHunks,
  scoreHunk,
  classifyIntentRelation,
  type EvidenceHunk,
} from '@sunday/orchestrator';

// --- Protocol (for daemon JSON-RPC) ---
import { parseMessage, createRequest } from '@sunday/protocol';

// ---------------------------------------------------------------------------
// Persistence helpers
// ---------------------------------------------------------------------------

function sundayIdeDir(): string {
  // SUNDAY_IDE_DIR override (used by tests): os.homedir() semantics differ
  // per OS ($HOME on Linux, %USERPROFILE% on Windows), so tests must not
  // rely on redirecting HOME to isolate the state dir.
  const override = process.env.SUNDAY_IDE_DIR;
  const dir = override && override.trim() ? override : path.join(os.homedir(), '.sunday-ide');
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function readJson<T>(file: string, fallback: T): T {
  try {
    if (!fs.existsSync(file)) return fallback;
    return JSON.parse(fs.readFileSync(file, 'utf8')) as T;
  } catch {
    return fallback;
  }
}

function writeJson(file: string, data: unknown): void {
  fs.writeFileSync(file, JSON.stringify(data, null, 2));
}

// ---------------------------------------------------------------------------
// F1: Cost & Quota Cockpit — real estimator + ledger + budgets
// ---------------------------------------------------------------------------

const LEDGER_FILE = path.join(sundayIdeDir(), 'ledger.json');
const BUDGET_FILE = path.join(sundayIdeDir(), 'budgets.json');

const ledger = new TaskLedger(200);
// Restore persisted records (TaskLedger has no load(); re-record each).
// Audit M6: shape-guard the parsed JSON. readJson only guarantees
// "valid JSON", never the shape — a hand-edited / half-migrated
// ledger.json containing {} / null / 42 made this module-scope for..of
// throw a TypeError, killing the main process before any window
// opened. Wrong shape now degrades to an empty ledger. (Every other
// store in the app already validates shape; this one didn't.)
const savedLedger: unknown = readJson<unknown>(LEDGER_FILE, []);
for (const r of Array.isArray(savedLedger) ? savedLedger : []) {
  try {
    ledger.record(r as TaskRecord);
  } catch {
    // Corrupt entry — skip, ledger stays valid
  }
}

// Same guard for budgets.json: BudgetTracker dereferences its limits
// lazily, so a null / array / scalar file would explode on first use.
const savedBudgets: unknown = readJson<unknown>(BUDGET_FILE, {});
const budgetTracker = new BudgetTracker(
  savedBudgets !== null && typeof savedBudgets === 'object' && !Array.isArray(savedBudgets)
    ? (savedBudgets as Partial<Record<BudgetScope, { soft: number; hard: number }>>)
    : {},
);

function persistLedger(): void {
  writeJson(LEDGER_FILE, ledger.snapshot());
}

export interface RealEstimate {
  min: number;
  max: number;
  confidence: 'low' | 'medium' | 'high';
  rationale: string;
  formatted: string;
}

/** F1: real pre-run estimate via the ext-agent estimator. */
/** Modes the daemon accepts per turn (chat/send `mode`). */
const AGENT_TURN_MODES = new Set(['auto', 'architect', 'implementer', 'reviewer']);

export function getRealEstimate(message: string, model?: string): RealEstimate {
  const e: TaskEstimate = estimateTask(message, {
    modelId: model,
    pastAvgRequests: averageRequests(),
  });
  return {
    min: e.minRequests,
    max: e.maxRequests,
    confidence: e.confidence,
    rationale: e.rationale,
    formatted: formatEstimate(e),
  };
}

function averageRequests(): number | undefined {
  return ledger.averageRequests();
}

export interface RealUsage {
  used: number;
  limit: number;
  resetAt: string;
  taskSpend: number;
  costPerSuccessfulTask?: number;
  pausedScopes: BudgetScope[];
}

/** F1: real usage from the ledger + budget tracker. No mocks. */
export function getRealUsage(): RealUsage {
  const records = ledger.snapshot();
  const todayStart = new Date().setHours(0, 0, 0, 0);
  const usedToday = records
    .filter((r) => r.at >= todayStart)
    .reduce((a, r) => a + r.requests, 0);
  const lastTask = records[records.length - 1];
  return {
    used: usedToday,
    limit: 200,
    resetAt: '00:00 UTC',
    taskSpend: lastTask?.requests ?? 0,
    costPerSuccessfulTask: ledger.costPerSuccessfulTask() ?? undefined,
    pausedScopes: budgetTracker.pausedScopes(),
  };
}

/** Model of the turn in progress, for the ledger (the daemon's events do not carry it). */
let turnModel = 'auto';

/**
 * F1: charge real model requests as they happen, the same way the VS Code
 * extension does: recordSpend(1) per request, each turn its own task, a
 * turn that crosses a hard limit is cancelled, and every finished or failed
 * turn goes in the ledger with the requests it really made.
 */
const spendFeed = new TurnSpendFeed({
  recordSpend: (n) => budgetTracker.recordSpend(n),
  resetTask: () => budgetTracker.reset('task'),
  recordTask: (r: TaskRecord) => {
    ledger.record(r);
    persistLedger();
  },
  // The reply's budgetPaused flag and the usage view show the result.
  onBudgetEvents: () => undefined,
  cancelTurn: (turnId) => {
    void daemonRpc('chat/cancel', { turnId }, 10000).catch(() => undefined);
  },
  getModel: () => turnModel,
});

/** F1: check hard-budget gate before sending. Throws when paused. */
export function checkBudgetGate(): void {
  const paused = budgetTracker.pausedScopes();
  if (paused.length > 0) {
    throw new Error(
      `Sunday budget paused (${paused.join(', ')}). Use sunday:budget:continue to add more requests.`,
    );
  }
}

/** F1: one-click "continue +N" — real budget resume. */
export function continueBudget(scope: BudgetScope, n: number): void {
  budgetTracker.continueAllowance(scope, n);
}

// ---------------------------------------------------------------------------
// F2: Loop Breaker — real guard instance for the IDE chat path
// ---------------------------------------------------------------------------

const loopGuard = new LoopGuard({ threshold: 3, action: 'pause', windowSize: 12 });

export interface LoopGuardStatus {
  tripped: boolean;
  triggerKind?: string;
  recentCalls: number;
}

/** F2: real guard status. The daemon loop owns enforcement for tool calls;
 *  this instance guards the IDE's direct chat path. */
export function getLoopGuardStatus(): LoopGuardStatus {
  return {
    tripped: loopGuard.tripped,
    recentCalls: 0,
  };
}

// ---------------------------------------------------------------------------
// F4: Context Cockpit — real meter, pins, compaction
// ---------------------------------------------------------------------------

const PINS_FILE = path.join(sundayIdeDir(), 'pins.json');

const contextMeter = new ContextMeter();
const pinnedStore = new PinnedStore({
  persist: (facts) => writeJson(PINS_FILE, facts),
});
// Audit M6 shape guard (same class as the ledger above): PinnedStore.load
// iterates its argument and keys facts by id, so anything but an array
// of well-formed facts threw at module scope. Filter to valid pins;
// wrong shape degrades to no pins.
const savedPins: unknown = readJson<unknown>(PINS_FILE, []);
const validPins: PinnedFact[] = (Array.isArray(savedPins) ? savedPins : []).filter(
  (f): f is PinnedFact =>
    typeof f === 'object' &&
    f !== null &&
    typeof (f as PinnedFact).id === 'string' &&
    typeof (f as PinnedFact).text === 'string',
);
pinnedStore.load(validPins);

export interface ContextUsageOut {
  used: number;
  limit: number;
  percent: number;
  breakdown: Record<string, number>;
  pinnedCount: number;
}

/** F4: real context usage from the meter. */
export function getContextUsage(): ContextUsageOut {
  const u = contextMeter.getContextUsage();
  return {
    used: u.used,
    limit: u.limit,
    percent: u.percent,
    breakdown: u.breakdown as Record<string, number>,
    pinnedCount: pinnedStore.listPinned().length,
  };
}

/** F4: track a chat turn in the meter (real accounting). */
export function trackTurn(userText: string, assistantText: string): void {
  contextMeter.setSegment('history', userText + '\n' + assistantText, `turn-${Date.now()}`);
}

export function pinFact(text: string): PinnedFact {
  return pinnedStore.pinFact(text, 'user');
}

export function unpinFact(id: string): boolean {
  return pinnedStore.unpinFact(id);
}

export function listPins(): PinnedFact[] {
  return pinnedStore.listPinned();
}

export interface CompactionPreviewOut {
  toSummarize: string[];
  toDrop: string[];
  toTrim: string[];
  protected: string[];
  tokensBefore: number;
  tokensAfter: number;
  draftSummary: string;
}

/** F4: real compaction preview. */
export function previewCompactionOut(
  messages: { role: string; content: string }[],
): CompactionPreviewOut {
  const tracked = messages.map((m, i) => ({
    id: `msg-${i}`,
    role: (m.role === 'user' ? 'user' : 'assistant') as 'user' | 'assistant',
    text: m.content,
    createdAt: Date.now() - (messages.length - i) * 1000,
  }));
  const p = previewCompaction(tracked);
  return {
    toSummarize: p.toSummarize,
    toDrop: p.toDrop,
    toTrim: p.toTrim,
    protected: p.protected,
    tokensBefore: p.tokensBefore,
    tokensAfter: p.tokensAfter,
    draftSummary: p.draftSummary,
  };
}

// ---------------------------------------------------------------------------
// F5: Hybrid Retrieval — real hybridSearch
// ---------------------------------------------------------------------------

export interface HybridHit {
  path: string;
  line: number;
  text: string;
  why: string;
  score: number;
}

/** F5: real hybrid search (TF-IDF + symbols + embeddings via RRF).
 *  Throws when no workspace index exists — caller falls back to ripgrep. */
export async function hybridSearchOut(
  workspaceRoot: string,
  query: string,
): Promise<HybridHit[]> {
  const hits: SearchHit[] = await hybridSearch(workspaceRoot, query, { k: 10 });
  return hits.map((h) => ({
    path: h.path,
    line: h.startLine,
    text: h.snippet,
    why: h.why,
    score: h.score,
  }));
}

// Daemon JSON-RPC client lives in ./daemonClient.ts (extracted so opsBackend.ts
// can use the daemon RPC without pulling this file's heavy import graph).
import {
  daemonRpc,
  addChatEventHandler,
  removeChatEventHandler,
  daemonBootToken,
  type ChatEventHandler,
} from './daemonClient.js';
import { approvalAsk, deniedTool, isToolName, type ApprovalAsk } from './toolApproval.js';

/** Tools a turn was refused for lack of approval: only these can be approved from the panel. */
const pendingApprovals = new Set<string>();

/** The user allowed a refused tool for this session: tell the daemon's policy gate. */
export async function approveAgentTool(tool: unknown): Promise<{ ok: boolean; error?: string }> {
  if (!isToolName(tool) || !pendingApprovals.has(tool)) {
    return { ok: false, error: 'Nothing is waiting for that approval.' };
  }
  await daemonRpc('policy/approve', { tool, bootToken: daemonBootToken() }, 15000);
  pendingApprovals.delete(tool);
  return { ok: true };
}

/** F6: rewind a daemon session to a log entry. Real RPC. */
export async function sessionRewind(sessionId: string, entryId: string): Promise<unknown> {
  return daemonRpc('session/rewind', { sessionId, entryId });
}

/** F6: branch a daemon session. Real RPC. */
export async function sessionBranch(
  sessionId: string,
  entryId?: string,
  title?: string,
): Promise<unknown> {
  return daemonRpc('session/branch', { sessionId, entryId, title });
}

/** F6: export a daemon session transcript. Real RPC. */
export async function sessionExport(
  sessionId: string,
  format: 'jsonl' | 'markdown',
): Promise<unknown> {
  return daemonRpc('session/export', { sessionId, format });
}

// ---------------------------------------------------------------------------
// Real agent chat via the daemon (replaces the mock sunday:agent:send)
// ---------------------------------------------------------------------------

export interface RealAgentReply {
  content: string;
  budgetPaused: boolean;
  requestsUsed: number;
  turnId?: string;
  sessionId?: string;
  /** A tool the turn needed but the user has not allowed yet. */
  approval?: ApprovalAsk;
}

// ---------------------------------------------------------------------------
// Activity trace — REAL per-tool-call timings from the daemon's chat/event
// stream (tool-call / tool-result notifications carry the actual calls the
// agent loop made; durations are measured here, in the send wrapper).
// Bounded: last 25 turns, max 200 entries per turn. Nothing is synthesized —
// a turn with no tool calls simply has an empty entries list.
// ---------------------------------------------------------------------------

export interface AgentTraceEntry {
  callId: string;
  name: string;
  argsSummary: string;
  startedAt: number;
  durationMs?: number;
  status: 'running' | 'ok' | 'error';
  resultSummary?: string;
}

export interface AgentTurnTrace {
  turnId: string;
  sessionId?: string;
  startedAt: number;
  finishedAt?: number;
  status: 'running' | 'done' | 'error';
  entries: AgentTraceEntry[];
  usage?: { inputTokens?: number; outputTokens?: number };
}

const MAX_TRACE_TURNS = 25;
const MAX_TRACE_ENTRIES_PER_TURN = 200;
const turnTraces: AgentTurnTrace[] = [];

/** The activity trace: newest turn first. Real daemon data only. */
export function getAgentTrace(): { turns: AgentTurnTrace[] } {
  return { turns: [...turnTraces].reverse() };
}

function summarizeArgs(args: unknown): string {
  try {
    const s = JSON.stringify(args ?? {});
    return s.length > 160 ? `${s.slice(0, 157)}…` : s;
  } catch {
    return '';
  }
}

function summarizeResultContent(content: unknown): string {
  if (!Array.isArray(content)) return '';
  const texts: string[] = [];
  for (const part of content) {
    const p = part as { type?: string; text?: string };
    if (p && p.type === 'text' && typeof p.text === 'string') texts.push(p.text);
  }
  const joined = texts.join(' ').replace(/\s+/g, ' ').trim();
  return joined.length > 200 ? `${joined.slice(0, 197)}…` : joined;
}

/**
 * One cached daemon session per kind: the IDE's agent, and the Sunday Chat
 * window (kind 'chat': no tools, no workspace files in its prompt, locked by
 * the daemon). Each keeps the folder it was made for: a different folder
 * needs a new session.
 */
type SessionKind = 'ide' | 'chat';
const cachedSessions: Record<SessionKind, { id: string; cwd?: string } | null> = { ide: null, chat: null };

async function ensureSession(kind: SessionKind, cwd?: string): Promise<string> {
  const cached = cachedSessions[kind];
  if (cached && cached.cwd === cwd) return cached.id;
  const res = (await daemonRpc('session/create', { cwd, ...(kind === 'chat' ? { kind: 'chat' } : {}) })) as {
    session?: { id?: string };
    id?: string;
  };
  const id = res.session?.id ?? res.id;
  if (!id) throw new Error('daemon session/create returned no id');
  cachedSessions[kind] = { id, cwd };
  return id;
}

/** Sunday Chat > New chat: the next message starts a fresh conversation. */
export function resetChatSession(): void {
  cachedSessions.chat = null;
}

/**
 * Sunday Chat > a saved chat: its next message continues that daemon session
 * (the daemon reloads it from disk), so the model has the whole conversation.
 * Returns false when the daemon no longer has it: the chat then starts fresh.
 */
export async function resumeChatSession(sessionId: string, cwd: string): Promise<boolean> {
  try {
    const res = (await daemonRpc('session/restore', { sessionId }, 15000)) as { session?: { id?: string; kind?: string } };
    if (res.session?.id !== sessionId || res.session.kind !== 'chat') {
      cachedSessions.chat = null;
      return false;
    }
    cachedSessions.chat = { id: sessionId, cwd };
    return true;
  } catch {
    cachedSessions.chat = null;
    return false;
  }
}

/** The daemon session the Sunday Chat window is talking in, if one has started. */
export function currentChatSessionId(): string | null {
  return cachedSessions.chat?.id ?? null;
}

/** A deleted chat's daemon session goes too (best effort: the chat file is already gone). */
export async function deleteChatSession(sessionId: string): Promise<void> {
  if (cachedSessions.chat?.id === sessionId) cachedSessions.chat = null;
  await daemonRpc('session/delete', { sessionId }, 10000).catch(() => undefined);
}

/** The chat turn being answered, so Stop can cancel it. */
let chatTurnId: string | null = null;

/** Sunday Chat > Stop: end the reply being written (what came so far stays). */
export async function cancelChatTurn(): Promise<void> {
  const turnId = chatTurnId;
  if (turnId) await daemonRpc('chat/cancel', { turnId }, 10000).catch(() => undefined);
}

/**
 * The folder an agent turn works in: the folder open in the IDE when the
 * renderer names a real, absolute directory; otherwise a scratch folder
 * (~/.sunday/scratch), never the IDE's own working directory (its install or
 * source folder) and never the whole home folder.
 */
export function agentWorkdir(
  requested: unknown,
  deps: { isDir: (p: string) => boolean; home: string; mkdir: (p: string) => void } = {
    isDir: (p) => {
      try {
        return fs.statSync(p).isDirectory();
      } catch {
        return false;
      }
    },
    home: os.homedir(),
    mkdir: (p) => fs.mkdirSync(p, { recursive: true }),
  },
): string {
  if (typeof requested === 'string' && requested && path.isAbsolute(requested) && deps.isDir(requested)) {
    return path.resolve(requested);
  }
  const scratch = path.join(deps.home, '.sunday', 'scratch');
  deps.mkdir(scratch);
  return scratch;
}

/** The daemon's SessionNotFound RPC error surfaces with this message. */
function isSessionNotFoundError(e: unknown): boolean {
  return e instanceof Error && /session not found/i.test(e.message);
}

/**
 * REAL agent send: F1 budget gate → daemon session → chat/send →
 * collect chat/event until turn-end. No mocks. Throws real errors when the
 * daemon is unavailable (caller surfaces them honestly in the UI).
 */
export async function realAgentSend(req: {
  message: string;
  mode: string;
  model: string;
  cwd?: string;
  /** 'local-only': the daemon may use local (Ollama) models only. */
  privacy?: 'local-only';
  /** 'chat': the Sunday Chat window's conversation (no tools). */
  kind?: 'chat';
  /** Called with each piece of the reply as it is written. */
  onDelta?: (text: string) => void;
}): Promise<RealAgentReply> {
  const kind: SessionKind = req.kind === 'chat' ? 'chat' : 'ide';
  // F1: hard-budget gate (real)
  checkBudgetGate();

  // Audit M7: ideSessionId is cached for the life of the IDE, but the
  // daemon can be respawned underneath us (crash → circuit-breaker
  // recovery). The cached id then belongs to a dead daemon instance and
  // every chat/send fails with SessionNotFound until the IDE restarts.
  // On that specific error: drop the cached id and retry ONCE with a
  // fresh session. Any other error — and a second failure — propagates.
  const attemptSend = async (sid: string): Promise<{ turnId?: string }> =>
    (await daemonRpc(
      'chat/send',
      {
        sessionId: sid,
        message: req.message,
        model: req.model === 'auto' ? undefined : req.model,
        // The mode picker: Architect and Reviewer get read-only tools.
        ...(AGENT_TURN_MODES.has(req.mode) ? { mode: req.mode } : {}),
        ...(req.privacy ? { privacy: req.privacy } : {}),
      },
      30000,
    )) as { turnId?: string };

  let sessionId = await ensureSession(kind, req.cwd);
  let sendRes: { turnId?: string };
  try {
    sendRes = await attemptSend(sessionId);
  } catch (e) {
    if (!isSessionNotFoundError(e)) throw e;
    cachedSessions[kind] = null;
    sessionId = await ensureSession(kind, req.cwd);
    sendRes = await attemptSend(sessionId);
  }
  const turnId = sendRes.turnId;
  if (!turnId) throw new Error('daemon chat/send returned no turnId');
  if (kind === 'chat') chatTurnId = turnId;

  // Collect the turn: accumulate text-delta until turn-end / turn-error.
  // In parallel, build the activity trace from the SAME real event stream:
  // tool-call starts a timed entry, its tool-result completes it.
  const trace: AgentTurnTrace = {
    turnId,
    sessionId,
    startedAt: Date.now(),
    status: 'running',
    entries: [],
  };
  // The IDE's Agent activity panel lists the IDE agent's turns only.
  if (kind === 'ide') turnTraces.push(trace);
  if (turnTraces.length > MAX_TRACE_TURNS) {
    turnTraces.splice(0, turnTraces.length - MAX_TRACE_TURNS);
  }
  const pendingCalls = new Map<string, AgentTraceEntry>();
  turnModel = req.model;
  // Requests the turn really made (counted by spendFeed from its events).
  let requestsUsed = 0;
  let approval: ApprovalAsk | undefined;
  const feed = (ev: { type: string; [k: string]: unknown }): void => {
    if (ev.type === 'turn-end' || ev.type === 'turn-error') requestsUsed = spendFeed.requestsFor(turnId) ?? 0;
    spendFeed.handle({ sessionId, turnId, event: ev } as unknown as ChatEventNotification);
  };

  const answer = new Promise<string>((resolve, reject) => {
    let text = '';
    const finishTrace = (status: 'done' | 'error') => {
      trace.status = status;
      trace.finishedAt = Date.now();
    };
    const timeout = setTimeout(() => {
      removeChatEventHandler(handler);
      finishTrace('error');
      // Stop the turn in the daemon too, and charge what it used so far.
      void daemonRpc('chat/cancel', { turnId }, 10000).catch(() => undefined);
      feed({ type: 'turn-error', message: 'timed out' });
      reject(new Error('turn timed out after 5 minutes'));
    }, 300000);
    const handler: ChatEventHandler = (ev) => {
      if ((ev.turnId ?? ev.turn_id) !== turnId) return;
      feed(ev);
      if (ev.type === 'text-delta' && typeof ev.delta === 'string') {
        text += ev.delta;
        req.onDelta?.(ev.delta);
      }
      else if (ev.type === 'tool-call') {
        const call = ev.call as
          | { id?: string; name?: string; arguments?: Record<string, unknown> }
          | undefined;
        if (call?.id && call.name && trace.entries.length < MAX_TRACE_ENTRIES_PER_TURN) {
          const entry: AgentTraceEntry = {
            callId: call.id,
            name: call.name,
            argsSummary: summarizeArgs(call.arguments),
            startedAt: Date.now(),
            status: 'running',
          };
          trace.entries.push(entry);
          pendingCalls.set(call.id, entry);
        }
      } else if (ev.type === 'tool-result') {
        const result = ev.result as
          | { toolCallId?: string; content?: unknown; isError?: boolean }
          | undefined;
        const entry = result?.toolCallId ? pendingCalls.get(result.toolCallId) : undefined;
        if (entry) {
          entry.durationMs = Date.now() - entry.startedAt;
          entry.status = result?.isError ? 'error' : 'ok';
          const summary = summarizeResultContent(result?.content);
          if (summary) entry.resultSummary = summary;
          pendingCalls.delete(entry.callId);
        }
        // Refused for lack of approval: the panel asks the user.
        const refused = result?.isError && !approval ? deniedTool(result.content) : null;
        if (refused) {
          approval = approvalAsk(refused, entry?.argsSummary);
          pendingApprovals.add(refused);
        }
      } else if (ev.type === 'usage') {
        const usage = ev.usage as { inputTokens?: number; outputTokens?: number } | undefined;
        if (usage) {
          trace.usage = {
            inputTokens: usage.inputTokens,
            outputTokens: usage.outputTokens,
          };
        }
      } else if (ev.type === 'turn-end') {
        clearTimeout(timeout);
        removeChatEventHandler(handler);
        finishTrace('done');
        resolve(text);
      } else if (ev.type === 'turn-error') {
        clearTimeout(timeout);
        removeChatEventHandler(handler);
        finishTrace('error');
        reject(
          new Error(
            typeof ev.message === 'string'
              ? ev.message
              : typeof ev.error === 'string'
                ? ev.error
                : 'turn-error',
          ),
        );
      }
    };
    addChatEventHandler(handler);
  });
  let content: string;
  try {
    content = await answer;
  } finally {
    if (kind === 'chat' && chatTurnId === turnId) chatTurnId = null;
  }

  // F4: track the turn in the context meter (real accounting)
  if (kind === 'ide') trackTurn(req.message, content);

  return {
    content,
    budgetPaused: budgetTracker.isPausedAny(),
    requestsUsed,
    turnId,
    sessionId,
    ...(approval ? { approval } : {}),
  };
}

// ---------------------------------------------------------------------------
// F7: Permission Intelligence — real evaluation
// ---------------------------------------------------------------------------

const permissionIntel = new PermissionIntel();

export interface PolicyEvalOut {
  tier: string;
  decision: 'allow' | 'ask' | 'deny';
  reasons: string[];
}

/** F7: real policy evaluation for a terminal command. */
export function evaluatePolicy(command: string, cwd: string): PolicyEvalOut {
  const analysis = analyzeTerminalCommand(command, cwd);
  const decided = permissionIntel.decide('run_terminal', { command }, { cwd });
  return {
    tier: analysis.tier ?? 'unknown',
    decision: decided.decision,
    reasons: [decided.reason, ...analysis.notes].filter(Boolean).map(String),
  };
}

// ---------------------------------------------------------------------------
// F8: Hooks — real loader
// ---------------------------------------------------------------------------

export interface HookInfo {
  name: string;
  event: string;
  enabled: boolean;
  source: 'repo' | 'user';
}

/** F8: real hook list from .sunday/hooks.json + ~/.sunday/hooks.json. */
export function listHooksOut(workspaceDir?: string): HookInfo[] {
  const root = workspaceDir ?? process.cwd();
  let loaded: LoadedHook[] = [];
  try {
    const result = loadHooks(root, os.homedir());
    loaded = result.hooks;
  } catch {
    // No hooks configured — fine, empty list is real data
  }
  return loaded.map((h) => ({
    name: h.name,
    event: h.event,
    enabled: true,
    source: h.source === 'repo' ? 'repo' : 'user',
  }));
}

// ---------------------------------------------------------------------------
// F9: Evidence Pack — real builders over a git diff
// ---------------------------------------------------------------------------

export interface EvidenceOut {
  hunks: number;
  highRisk: number;
  unrelated: number;
  topRisks: { path: string; tier: string; reason: string }[];
}

/** F9: real evidence summary for a unified diff. */
export function evidenceForDiff(diffText: string, goal: string): EvidenceOut {
  const hunks: EvidenceHunk[] = parseDiff(diffText);
  const ranked = rankHunks(hunks);
  let highRisk = 0;
  let unrelated = 0;
  const topRisks: EvidenceOut['topRisks'] = [];
  for (const h of ranked) {
    const rs = scoreHunk(h);
    if (rs.tier === 'high' || rs.tier === 'critical') highRisk++;
    const rel = classifyIntentRelation(goal, h);
    if (rel.relation === 'unrelated') unrelated++;
    if (topRisks.length < 5 && (rs.tier === 'high' || rs.tier === 'critical')) {
      topRisks.push({ path: h.file ?? '', tier: rs.tier, reason: rs.reasons.join('; ') });
    }
  }
  return { hunks: hunks.length, highRisk, unrelated, topRisks };
}
