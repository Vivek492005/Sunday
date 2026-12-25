/**
 * What the agent panel says when a turn fails. The daemon and gateway speak
 * to developers ("set SUNDAY_API_TOKEN", "pnpm build"); a user of the
 * installed app needs one plain next step instead, and never an environment
 * variable: Sunday's AI is built in and works after Sign in.
 */
export type AgentErrorKind = 'sign-in' | 'quota' | 'model' | 'offline' | 'budget' | 'timeout' | 'local' | 'daemon' | 'other';

export interface AgentErrorView {
  kind: AgentErrorKind;
  /** Markdown shown as the assistant's reply. */
  text: string;
}

const SIGN_IN = /sign-?in required|SUNDAY_API_TOKEN|\b401\b|not signed in|unauthori[sz]ed/i;
const QUOTA = /quota exhausted|daily free ai quota|\b429\b.*quota/i;
const OFFLINE = /unreachable|ENOTFOUND|EAI_AGAIN|ECONNRESET|ETIMEDOUT|network|fetch failed/i;
const BUDGET = /budget paused/i;
/** The chosen model is not served: Sunday's service serves free models only, and OpenRouter's free set changes. */
const MODEL = /model_not_allowed|not enabled on this gateway|no endpoints found|is not a valid model id/i;
const TIMEOUT = /timed out after/i;
const DAEMON = /daemon|sundayd|ECONNREFUSED|EPIPE|spawn/i;
/** A local-only turn whose Ollama is not running (the router never falls back to the cloud). */
const LOCAL = /local-only request cannot be served|ollama|:11434\b/i;

/** Connection failures: for a local model these mean Ollama is not running, not that the internet is down. */
const CONNECTION = /unreachable|ECONNREFUSED|ECONNRESET|ETIMEDOUT|fetch failed|network|socket hang up/i;
const DAEMON_GONE = /daemon|sundayd|EPIPE|spawn/i;

export function agentErrorView(raw: string, opts: { packaged: boolean; local?: boolean }): AgentErrorView {
  const msg = raw.trim();
  if (SIGN_IN.test(msg)) {
    return {
      kind: 'sign-in',
      text: "**Sign in to use Sunday's AI.** It is free and needs no API key or setup: click **Sign in** at the top right of Sunday.",
    };
  }
  if (QUOTA.test(msg)) {
    return { kind: 'quota', text: "You've used today's free AI requests. They reset tomorrow." };
  }
  if (MODEL.test(msg)) {
    return {
      kind: 'model',
      text: "**This model isn't available right now.** Free models change often. Pick **Recommended model** in the model list: it uses whichever free model is available.",
    };
  }
  if (BUDGET.test(msg)) return { kind: 'budget', text: `⏸ ${msg}` };
  if (TIMEOUT.test(msg)) {
    return { kind: 'timeout', text: 'The agent took longer than 5 minutes and was stopped. Try a smaller request.' };
  }
  if (LOCAL.test(msg) || (opts.local && CONNECTION.test(msg) && !DAEMON_GONE.test(msg))) {
    return {
      kind: 'local',
      text: "Your local model isn't running, and a local-only chat never falls back to the cloud. Start Ollama (`ollama serve`) and send again, or turn off Local-only to use Sunday's cloud models.",
    };
  }
  if (OFFLINE.test(msg) && !DAEMON.test(msg)) {
    return { kind: 'offline', text: "Sunday's AI service can't be reached. Check your internet connection and try again." };
  }
  if (DAEMON.test(msg)) {
    return {
      kind: 'daemon',
      text: opts.packaged
        ? `Sunday's agent service did not respond (${msg}). Restart Sunday; if it happens again, please report it.`
        : `The agent service (sundayd) did not respond: ${msg}\n\nIn a source checkout, build it with \`pnpm --filter @sunday/sundayd build\`.`,
    };
  }
  return { kind: 'other', text: `The agent stopped: ${msg}` };
}
