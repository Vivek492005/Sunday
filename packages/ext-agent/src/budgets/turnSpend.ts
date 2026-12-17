// sunday-agent — F1 Cost & Quota Cockpit: charge real chat turns to the budget.
//
// The budget tracker only knows what it is told. This feed watches the
// daemon's chat events and calls recordSpend(1) for every model request a
// turn makes, so soft warnings and hard pauses react to real use instead of
// staying at zero. vscode-free: the extension passes the side effects in.

import type { ChatEventNotification } from '@sunday/protocol';
import type { BudgetEvent, BudgetScope } from './budgetStore.js';
import type { TaskRecord } from './ledger.js';

/** The one sentence every send path shows when a hard budget is paused. */
export function budgetPausedMessage(paused: readonly BudgetScope[]): string {
  return (
    `Sunday budget paused (${paused.join(', ')}). ` +
    `Run "Sunday: Continue Budget" to add more requests, or raise the limit in "Sunday: Budget Settings".`
  );
}

export interface TurnSpendDeps {
  /** BudgetTracker.recordSpend. */
  recordSpend(n: number): BudgetEvent[];
  /** BudgetTracker.reset('task'): each turn is its own task, so its limit starts fresh and ends with it. */
  resetTask(): void;
  /** TaskLedger.record. */
  recordTask(r: TaskRecord): void;
  /** Show warnings / pauses. Called only when recordSpend returned events. */
  onBudgetEvents(events: BudgetEvent[], turnId: string): void;
  /** Stop a turn that crossed a hard limit. */
  cancelTurn(turnId: string): void;
  /** Model label for the ledger (the daemon's events do not carry it). */
  getModel?: () => string | undefined;
  now?: () => number;
}

type SpendBridge = { onChatEvent(listener: (n: ChatEventNotification) => void): () => void };

interface TurnState {
  requests: number;
  /** True while a model response is streaming (between its first output and its usage or tool results). */
  inRequest: boolean;
  cancelled: boolean;
}

/**
 * Counts model requests from chat events.
 *
 * A request starts with the first model output (text, a tool call or usage)
 * and ends with its usage report or the tool results that follow it; the
 * next model output after that is a new request. A request that fails before
 * producing any output is not counted, so the count can be one low on errors.
 */
export class TurnSpendFeed {
  private detach: (() => void) | undefined;
  private bridge: SpendBridge | undefined;
  private readonly turns = new Map<string, TurnState>();

  constructor(private readonly deps: TurnSpendDeps) {}

  /** Listen to a bridge. Attaching the same bridge again keeps the turns in progress. */
  attach(bridge: SpendBridge | undefined): void {
    if (bridge === this.bridge) return;
    this.bridge = bridge;
    this.detach?.();
    this.detach = undefined;
    this.turns.clear();
    if (!bridge) return;
    this.detach = bridge.onChatEvent((n) => this.handle(n));
  }

  /** Requests counted so far for a turn still in progress (for tests and status). */
  requestsFor(turnId: string): number | undefined {
    return this.turns.get(turnId)?.requests;
  }

  handle(n: ChatEventNotification): void {
    const { turnId, event } = n;
    let turn = this.turns.get(turnId);
    if (!turn) {
      turn = { requests: 0, inRequest: false, cancelled: false };
      this.turns.set(turnId, turn);
      this.deps.resetTask();
    }
    switch (event.type) {
      case 'text-delta':
      case 'tool-call':
      case 'usage':
        if (!turn.inRequest) {
          turn.inRequest = true;
          turn.requests += 1;
          this.charge(turnId, turn);
        }
        if (event.type === 'usage') turn.inRequest = false;
        return;
      case 'tool-result':
        turn.inRequest = false;
        return;
      case 'turn-end':
      case 'turn-error':
        this.turns.delete(turnId);
        this.deps.recordTask({
          id: turnId,
          model: this.deps.getModel?.() || 'auto',
          requests: turn.requests,
          // No verifier runs on a chat turn: "success" here means it finished normally.
          success: event.type === 'turn-end' && event.finishReason === 'stop',
          at: (this.deps.now ?? Date.now)(),
        });
        // The task is over: a task-limit pause must not block the next one.
        this.deps.resetTask();
        return;
      default:
        return;
    }
  }

  private charge(turnId: string, turn: TurnState): void {
    const events = this.deps.recordSpend(1);
    if (events.length === 0) return;
    this.deps.onBudgetEvents(events, turnId);
    if (!turn.cancelled && events.some((e) => e.type === 'hard-pause')) {
      turn.cancelled = true;
      this.deps.cancelTurn(turnId);
    }
  }
}
