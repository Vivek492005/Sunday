import { createRequire } from 'node:module';
import {
  ErrorCode,
  METHODS,
  PROTOCOL_VERSION,
  createRequest,
  parseParams,
  type ChatEvent,
  type JsonRpcRequest,
  type MethodName,
  type Session,
} from '@sunday/protocol';
import {
  ProviderRegistry,
  AUTO_MODEL_REF,
  Router,
  catalogLabel,
  createDefaultRegistry as createDefaultProviders,
  defaultOpenRouterCatalog,
  parseModelStrategy,
  planAutoRoute,
  type OpenRouterCatalog,
  parseModelRef,
  type FimProvider,
  type FimRequest,
  type RouterPolicyConfig,
} from '@sunday/gateway';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { randomUUID, timingSafeEqual } from 'node:crypto';
import { DAEMON_BOOT_TOKEN_ENV } from '@sunday/protocol';
import { ToolRegistry, createDefaultRegistry as createDefaultTools, type SandboxConfig } from '@sunday/tools';
import { RpcError, StdioTransport, type ServerTransport } from './transport.js';
import { sandboxConfigFromEnv } from './sandbox.js';
import { SessionStore, defaultSessionsDir, type StoredSession } from './sessions.js';
import {
  listSettingsSnapshots,
  maybeSnapshotOnUpgrade,
  restoreSettingsSnapshot,
  snapshotSettings,
} from './settingsSnapshots.js';
import { PolicyGate, syncDangerousFlags, type PolicyOptions } from './policy.js';
import {
  canonicalizeWorkspaceRoot,
  isTooBroadTrustRoot,
  isWorkspaceTrusted,
  setWorkspaceTrust,
  workspaceTrust,
} from './trust.js';
import { workspaceSecrets } from './workspace-secrets.js';
import { AgentLoop, DEFAULT_MODEL, loopGuardPolicyFromEnv, newTurnId } from './loop.js';
import { AGENT_MODE_ENV, CHAT_MODE, canUseTool, modeDenialMessage, modeSystemPromptSuffix, parseAgentMode, type AgentMode } from '@sunday/tools';
import { BrowserdManager } from './browserd.js';
import { registerBrowserTools } from './browser-tools.js';
import { CloudTaskRunner } from './task-runner.js';
import { buildSessionSystemPrompt, buildSystemPrompt } from './system-prompt.js';
import { learnFromMessage, RuleStore } from './rule-extractor.js';
import { rememberFromMessage } from './auto-memory.js';
import { MemoryStore } from '@sunday/skills';
import { evalAblationsFromEnv, evalProfileFromEnv, restrictRegistry, type Ablation, type EvalProfile } from './eval-profile.js';
import { CompletionOrchestrator } from './completion.js';

/** Part B: default inline-completion model (fast/cheap). */
/** Provider key → the environment variable its gateway provider reads. */
export const PROVIDER_KEY_ENV = { openrouter: 'OPENROUTER_API_KEY', gemini: 'GEMINI_API_KEY' } as const;

/** Set (string) or remove (null) the user's own provider keys; omitted ones stay as they are. */
export function applyProviderKeys(
  keys: Partial<Record<keyof typeof PROVIDER_KEY_ENV, string | null>>,
  env: NodeJS.ProcessEnv = process.env,
): void {
  for (const [provider, name] of Object.entries(PROVIDER_KEY_ENV) as Array<[keyof typeof PROVIDER_KEY_ENV, string]>) {
    const value = keys[provider];
    if (value === null) delete env[name];
    else if (typeof value === 'string' && value.trim()) env[name] = value.trim();
  }
}

export const DEFAULT_COMPLETION_MODEL = 'groq:llama-3.1-8b-instant';

const require = createRequire(import.meta.url);
const pkg = require('../package.json') as { version?: string };
export const SUNDAYD_VERSION: string = pkg.version ?? '0.0.1';

// Phase 2: context — handler table shape returned by createContextHandlers()
// in @sunday/context. Declared here structurally (not imported) so that
// @sunday/sundayd has no dependency on @sunday/context; the host injects a
// bound table via DaemonOptions.contextHandlers.
export interface DaemonContextHandlers {
  'context/map': (params: unknown) => Promise<unknown>;
  'context/index': (params: unknown) => Promise<unknown>;
  'context/search': (params: unknown) => Promise<unknown>;
}

/**
 * Phase 5: everything the orchestrator needs from the daemon, declared
 * structurally (see DaemonContextHandlers). Field-for-field compatible with
 * the orchestrator's `OrchestratorHost` — the bridge in cli.ts relies on
 * structural typing, never on importing the orchestrator package here.
 *
 * Note the inversion: the orchestrator never constructs an AgentLoop or a
 * session itself. It asks the daemon to run one sub-agent turn via
 * `runSubAgent`; the mechanics stay here. That keeps the package edge
 * one-directional (orchestrator → sundayd would be a cycle, since the
 * daemon's cli wires the orchestrator in).
 */
export interface DaemonOrchestratorHost {
  /** Model router (with Relay failover); the planner calls it directly. */
  router: Router;
  /** Full tool catalogue — handed ONLY to Feature Agents (role=coder). */
  tools: ToolRegistry;
  /** Default model ref when the plan doesn't name one. */
  defaultModel: string;
  /** Dispatch into the daemon's own method table (worktree/*, checkpoint/*). */
  dispatch(method: string, params: unknown): Promise<unknown>;
  /** Emit `orchestrate/event` notifications to connected clients. */
  notify(event: unknown): void;
  /** Emit `background/event` notifications to connected clients (Phase 8). */
  notifyBackground(event: unknown): void;
  /** Run one sub-agent turn — session lifecycle + AgentLoop live here. */
  runSubAgent(opts: DaemonSubAgentOptions): Promise<void>;
  /** Run one command for the orchestrator (the project's tests) through the
   *  same policy gate and sandbox as the agent's run_terminal. */
  runCommand(req: DaemonCommandRequest): Promise<DaemonCommandResult>;
}

/** Structural mirror of the orchestrator's `HostCommandRequest`. */
export interface DaemonCommandRequest {
  cwd: string;
  command: string;
  timeoutMs: number;
  signal?: AbortSignal;
}

/** Structural mirror of the orchestrator's `HostCommandResult`. */
export type DaemonCommandResult =
  | { ran: false; reason: string }
  | { ran: true; exitCode: number | null; timedOut: boolean; output: string };

/**
 * Phase 5: one orchestrator sub-agent turn. Structural mirror of the
 * orchestrator's `SubAgentRunOptions`.
 */
export interface DaemonSubAgentOptions {
  title: string;
  cwd: string;
  model?: string;
  systemPrompt: string;
  prompt: string;
  tools: ToolRegistry;
  maxIterations: number;
  signal?: AbortSignal;
  /** A2: per-attempt sampling temperature (best-of-N variants). */
  temperature?: number;
  onEvent: (event: ChatEvent) => void;
}

export interface DaemonOptions {
  sessionsDir?: string;
  /** Where shadow-git checkpoints live. Defaults to ~/.sunday/workspaces. */
  checkpointsDir?: string;
  defaultModel?: string;
  /**
   * Part B: model ref used for ghost-text inline completions when the
   * `completion/complete` RPC omits `model`. Default
   * `groq:llama-3.1-8b-instant` (fast/cheap; Groq has no FIM endpoint so the
   * gateway serves these via the prefix-only chat fallback).
   */
  completionModel?: string;
  /**
   * Local Model slice (autocomplete only): when true, the completion
   * orchestrator tries the `ollama` provider first (3s timeout) and falls
   * back to the API provider chain silently on any failure. Default false —
   * stamped by the extension from `sunday.localModel.enabled` via
   * SUNDAY_LOCAL_MODEL_ENABLED=1. An explicit option takes precedence over
   * the env var (useful for tests).
   */
  localModelEnabled?: boolean;
  policy?: PolicyOptions;
  /**
   * Part A: a pre-built PolicyGate (from `createSundaydTools()`), sharing
   * the dangerous-tool markings with the tool registry. Takes precedence
   * over `policy` when both are given.
   */
  policyGate?: PolicyGate;
  /** Home dir for user skills/rules/memory in the system prompt. Defaults to os.homedir(). */
  userDir?: string;
  maxIterations?: number;
  /**
   * S3: per-boot token for sensitive RPCs. Defaults to the
   * SUNDAY_DAEMON_BOOT_TOKEN env var (stamped by the spawning extension),
   * else a fresh randomUUID per boot. Tests may inject a fixed value.
   */
  bootToken?: string;
  /** Dependency injection (tests / embedding). */
  tools?: ToolRegistry;
  providers?: ProviderRegistry;
  onShutdown?: () => void;
  onStdinClose?: () => void;
  /**
   * Phase 3: router policy for provider selection + Relay failover. Defaults
   * to registry order (openrouter → groq) with failover on rate-limit — this
   * is what makes the visible Relay reachable in production. Tests inject
   * their own (e.g. mock providers with forced 429s).
   */
  routerPolicy?: RouterPolicyConfig;
  /** Phase 2: context — bound `context/*` handlers from @sunday/context
   *  (e.g. `createContextHandlers(workspaceRoot)`), injected so sundayd
   *  doesn't depend on @sunday/context. When absent, `context/*` calls fail
   *  with MethodNotFound. */
  contextHandlers?: DaemonContextHandlers;
  /** Phase 6: browser — managed browserd child. When present, the daemon
   *  registers the `browser_*` agent tools (opt-in, dangerous) and stops the
   *  child on graceful exit. Injected by the composition root (cli.ts). */
  browserd?: BrowserdManager;
  /**
   * Hardening: sandbox execution for agent shell commands (`run_terminal`).
   * Defaults to the environment (`SUNDAY_SANDBOX_MODE`, stamped by the
   * extension from `sunday.sandbox.*`); mode 'off' = host execution.
   */
  sandbox?: SandboxConfig;
  /**
   * Phase 8 Stage 1: inject a pre-built server transport (e.g. a socket
   * fan-out in `--socket` mode). Defaults to NDJSON-over-stdio.
   */
  transport?: ServerTransport;
  /**
   * Phase 8 Stage 3: called after a workspace's trust verdict changes via
   * `daemon/configure` or `daemon/set-workspace-trust`, so the composition
   * root can rebuild that workspace's MCP hub (the hub captures its
   * workspace's trust verdict at construction). Defaults to no-op.
   */
  onWorkspaceTrustChanged?: (workspaceRoot: string) => void;
  /**
   * A1: cloud async tasks. When enabled, the daemon polls the hosted
   * gateway for queued agent tasks and executes them in the background.
   * Default: env `SUNDAY_CLOUD_TASKS_ENABLED=1` enables; the gateway URL
   * defaults to `SUNDAY_API_URL` (stamped by the extension).
   */
  cloudTasks?: { enabled?: boolean; gatewayUrl?: string };
}

/** Text of the last assistant message in a session ('' when none). */
/** Automatic checkpoints: on by default; off in eval runs and with SUNDAY_AUTO_CHECKPOINT=0. */
export function autoCheckpointEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.SUNDAY_AUTO_CHECKPOINT !== '0' && env.SUNDAY_EVAL !== '1';
}

function lastAssistantText(s: StoredSession): string {
  for (let i = s.messages.length - 1; i >= 0; i--) {
    const m = s.messages[i]!;
    if (m.role === 'assistant') return m.content.map((c) => (c.type === 'text' ? c.text : '')).join('');
  }
  return '';
}

function publicSession(s: StoredSession): Session {
  const { messages: _messages, ...rest } = s;
  return rest;
}

/** Read this package's version for the F6 upgrade-snapshot marker. */
async function readPackageVersion(): Promise<string> {
  try {
    const require = createRequire(import.meta.url);
    const pkg = require('../package.json') as { version?: string };
    if (typeof pkg.version === 'string' && pkg.version) return pkg.version;
  } catch {
    // fall through
  }
  return '0.0.0-unknown';
}

/**
 * sundayd — the Sunday sidecar daemon (§6.3). Speaks JSON-RPC over stdio,
 * owns sessions + the agent loop, and streams `chat/event` notifications.
 * Constructed with defaults it wires the real tool registry and the
 * OpenRouter/Groq provider registry; tests inject mocks.
 */
export class SundayDaemon {
  private readonly transport: ServerTransport;
  private readonly sessions: SessionStore;
  private readonly tools: ToolRegistry;
  private readonly providers: ProviderRegistry;
  /** Phase 3: model router (kept as a field so Phase 5 orchestration can
   *  hand it to sub-agent loops as ordinary clients). */
  private readonly router: Router;
  /** Phase 5: default model ref, handed to the orchestrator host. */
  private readonly defaultModel: string;
  /** Resolves once the "Sunday Auto" chain is installed (or skipped). */
  private readonly autoRouteReady: Promise<void>;
  /** Label for the Sunday Auto picker entry, e.g. "→ Nemotron Ultra · free · …". */
  private autoRouteSummary: { label: string; contextWindow: number; free: boolean } | undefined;
  /** Part B: model ref for inline completions (overridable per RPC). */
  private readonly completionModel: string;
  /** Local Model slice: try Ollama first for completions (default off). */
  private readonly localModelEnabled: boolean;
  /** Part B: lazy completion orchestrator (debounce/cache/coalescing). */
  private completionOrchestrator: CompletionOrchestrator | undefined;
  private readonly loop: AgentLoop;
  /** Shared approval gate: the main agent loop AND every orchestrator
   *  sub-agent loop evaluate through this instance, so a dangerous tool can
   *  never run in a sub-agent without the session approval the main loop
   *  would require (SEC-01). */
  private readonly policyGate: PolicyGate;
  private readonly turns = new Map<string, AbortController>();
  private readonly onShutdown: () => void;
  /** Phase 6: managed browserd child (if the composition root opted in). */
  private readonly browserdManager: BrowserdManager | undefined;
  /** Phase 8 Stage 3: workspace trust-change hook (MCP hub rebuild). */
  private readonly onWorkspaceTrustChanged: ((workspaceRoot: string) => void) | undefined;
  /** Home dir for user skills/rules/memory (system prompt injection). */
  private readonly userDir: string;
  /** Hardening: sandbox config for agent shell commands (from opts or env). */
  private readonly sandbox: SandboxConfig;
  /** Phase 2: context — injected `context/*` handlers (see DaemonOptions). */
  private readonly contextHandlers: DaemonContextHandlers | undefined;
  /** A1: background poller for cloud async tasks (no-op unless enabled). */
  private readonly cloudTaskRunner: CloudTaskRunner;
  /** Learned rules from user corrections (shared file with the Rules view). */
  private readonly ruleStore = new RuleStore();
  private readonly memoryStore = new MemoryStore();
  /** A1: `sunday.cloudTasks.enabled` as last sent by a client via daemon/configure. */
  private cloudTasksEnabledByClient: boolean | undefined;
  /**
   * Group B4: agent mode for this daemon's loops (auto/architect/
   * implementer/reviewer). Stamped by the extension via SUNDAY_AGENT_MODE
   * at spawn; standalone/CLI boots read the env directly. Defaults to auto.
   */
  private readonly agentMode: AgentMode;
  /** QUALITY_PLAN E3: `bare` only in eval runs (SUNDAY_EVAL=1); see eval-profile.ts. */
  private readonly evalProfile: EvalProfile;
  /** QUALITY_PLAN E4: eval-only ablations (empty unless SUNDAY_EVAL=1). */
  private readonly ablations: ReadonlySet<Ablation>;
  /** Phase 4: dynamically registered method handlers (manager methods).
   *  Wired via `registerManagerMethods(daemon)` in manager.ts. */
  private readonly extraHandlers = new Map<string, (params: unknown) => Promise<unknown>>();
  /**
   * S3: per-boot token guarding sensitive RPCs (`policy/approve`,
   * `daemon/set-workspace-trust`, `mcp/secrets/provide`, `mcp/server/start`).
   * Any local process on the socket without this token is rejected.
   */
  readonly bootToken: string;
  /** Persists currently being written — drained before exit so a shutdown can
   *  never truncate a session file. */
  private readonly pendingPersists = new Set<Promise<void>>();
  private shuttingDown = false;

  constructor(
    opts: DaemonOptions = {},
    input?: NodeJS.ReadableStream,
    output?: NodeJS.WritableStream,
  ) {
    this.sessions = new SessionStore(opts.sessionsDir ?? defaultSessionsDir(), opts.checkpointsDir);
    this.evalProfile = evalProfileFromEnv();
    this.ablations = evalAblationsFromEnv();
    const tools = opts.tools ?? createDefaultTools();
    this.tools = this.evalProfile === 'bare' ? restrictRegistry(tools) : tools;
    this.providers = opts.providers ?? createDefaultProviders();
    // Group B4: agent mode from the environment (the extension stamps
    // SUNDAY_AGENT_MODE at spawn). Invalid values fall back to auto.
    this.agentMode = parseAgentMode(process.env[AGENT_MODE_ENV]);
    // Phase 3: without a policy the router never fails over, so the visible
    // Relay would be dead code in production. Default: registry order with
    // failover on rate-limit (429s), Relay surfaced on chat/event via the
    // sink above.
    const routerPolicy: RouterPolicyConfig = opts.routerPolicy ?? {
      order: this.providers.ids(),
      perProvider: {},
      // P1-4: SUNDAY_RELAY_FAILOVER_OPTOUT="groq,ollama" skips those providers
      // for automatic relay (explicit provider: pins still work).
      failover: {
        // A bare eval baseline gets no relay to another provider.
        enabled: this.evalProfile !== 'bare' && !this.ablations.has('fallback'),
        on: ['rate-limit'] as const,
        // Gemini runs only when picked (the user's own Google key): a relay
        // would send it another provider's model id.
        optOut: [
          'gemini',
          ...(process.env.SUNDAY_RELAY_FAILOVER_OPTOUT ?? '')
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean),
        ],
      },
    };
    this.router = new Router(this.providers, opts.defaultModel, routerPolicy);
    // Live catalog: with an OpenRouter key (free models need one too) and no
    // explicit default, new chats use "Sunday Auto" — best free model first.
    const catalog = defaultOpenRouterCatalog();
    const autoEligible =
      !opts.defaultModel &&
      !!catalog &&
      !!process.env.OPENROUTER_API_KEY?.trim() &&
      this.providers.ids().includes('openrouter');
    this.defaultModel = opts.defaultModel ?? (autoEligible ? AUTO_MODEL_REF : DEFAULT_MODEL);
    this.autoRouteReady = autoEligible && catalog ? this.installAutoRoute(catalog) : Promise.resolve();
    this.completionModel = opts.completionModel ?? DEFAULT_COMPLETION_MODEL;
    // Local Model slice: explicit option wins; otherwise the extension
    // stamps SUNDAY_LOCAL_MODEL_ENABLED=1 from sunday.localModel.enabled.
    this.localModelEnabled =
      opts.localModelEnabled ?? process.env.SUNDAY_LOCAL_MODEL_ENABLED === '1';
    const policy = opts.policyGate ?? new PolicyGate(opts.policy);
    this.policyGate = policy;
    this.userDir = opts.userDir ?? homedir();
    // Hardening: sandbox mode for agent shell commands. Env-sourced by
    // default (SUNDAY_SANDBOX_MODE, stamped by the extension); an invalid
    // value throws here — fail closed, never silently unsandboxed.
    this.sandbox = opts.sandbox ?? sandboxConfigFromEnv();
    this.onShutdown = opts.onShutdown ?? (() => process.exit(0));
    this.contextHandlers = opts.contextHandlers;
    // Phase 6: opt-in browser tools. browserd stays a lazy child — it only
    // spawns on first tool use — and is stopped with the daemon.
    this.browserdManager = opts.browserd;
    this.onWorkspaceTrustChanged = opts.onWorkspaceTrustChanged;
    if (opts.browserd) {
      registerBrowserTools(this.tools, opts.browserd);
    }
    // Part A: keep the gate's dangerous set in sync with every registered
    // tool carrying `dangerous: true` (browser tools land here).
    syncDangerousFlags(policy, this.tools);
    this.loop = new AgentLoop(
      { tools: this.tools, providers: this.providers },
      {
        // Phase 3: visible Relay — when the loop relays mid-turn, the
        // notification carries via:'relay' + from/to/reason (never silent).
        event: (sessionId, turnId, event, relay) =>
          this.transport.notify(
            'chat/event',
            relay
              ? {
                  turnId,
                  sessionId,
                  event,
                  via: 'relay' as const,
                  relay: { from: relay.from, to: relay.to, reason: relay.reason },
                }
              : { turnId, sessionId, event },
          ),
      },
      {
        router: this.router, policy, defaultModel: this.defaultModel, maxIterations: opts.maxIterations, sandbox: this.sandbox, agentMode: this.agentMode, loopGuard: loopGuardPolicyFromEnv(), ablate: this.ablations,
        // F6: tool calls/results feed the session event log (best-effort).
        onSessionEvent: (sessionId, type, payload) => {
          void this.sessions.logEvent(sessionId, type, payload).catch(() => undefined);
        },
        // Automatic checkpoint before the agent's first change in a turn,
        // so every agent edit can be undone from the manager view.
        beforeFirstWrite: async (sessionId, turnId) => {
          if (!autoCheckpointEnabled()) return;
          const { checkpointId } = await this.sessions.createCheckpoint(
            sessionId,
            `Before agent changes (turn ${turnId.slice(0, 8)})`,
          );
          console.error(`[sundayd] auto checkpoint ${checkpointId}`);
        },
      },
    );
    this.transport = opts.transport ?? new StdioTransport((req) => this.dispatch(req), input, output, {
      onStdinClose: opts.onStdinClose ?? (() => void this.gracefulExit()),
    });
    // S3: per-boot token. The spawning extension stamps SUNDAY_DAEMON_BOOT_TOKEN;
    // standalone/CLI boots get a fresh random token (fail-closed: unknown to callers).
    this.bootToken = opts.bootToken ?? process.env[DAEMON_BOOT_TOKEN_ENV] ?? randomUUID();
    // Read once; nothing the daemon starts later (commands, servers) inherits it.
    delete process.env[DAEMON_BOOT_TOKEN_ENV];

    // A1: cloud async tasks — background poll loop. Disabled by default
    // (`sunday.cloudTasks.enabled`); the poller is a pure no-op until then.
    this.cloudTaskRunner = new CloudTaskRunner({
      gatewayUrl:
        opts.cloudTasks?.gatewayUrl ??
        (process.env.SUNDAY_API_URL?.trim() || 'https://sunday-final-ide.onrender.com'),
      // Sunday hosted credential (IDE sign-in token), stamped by the
      // extension into SUNDAY_API_TOKEN via daemon/configure. Never logged.
      authToken: () => process.env.SUNDAY_API_TOKEN?.trim() || undefined,
      enabled: () => this.isCloudTasksEnabled(opts.cloudTasks?.enabled),
      execute: (prompt) => this.runBackgroundPrompt(prompt),
      onTaskFinished: (t) =>
        this.transport.notify('cloudtask/event', { taskId: t.id, status: t.status }),
      log: (m) => console.error(`[sundayd] ${m}`),
    });
    this.cloudTaskRunner.start();
  }

  /**
   * A1: whether the cloud task poller may run. A constructor option wins
   * (tests, embedders), then the client's setting, then the env flag.
   */
  isCloudTasksEnabled(fromOptions?: boolean): boolean {
    return fromOptions ?? this.cloudTasksEnabledByClient ?? process.env.SUNDAY_CLOUD_TASKS_ENABLED === '1';
  }

  async start(): Promise<void> {
    await this.sessions.init();
    // F6: upgrade hook — snapshot settings before a new daemon version runs.
    try {
      const version = await readPackageVersion();
      const snap = await maybeSnapshotOnUpgrade(version);
      if (snap) console.error(`[sundayd] settings snapshotted before upgrade: ${snap.id}`);
    } catch (e) {
      console.error(`[sundayd] upgrade snapshot check failed: ${(e as Error).message}`);
    }
    this.transport.start();
  }

  /**
   * Register a JSON-RPC method handler after construction (Phase 4: manager
   * methods via `registerManagerMethods`). The method must exist in the
   * protocol METHODS registry; dispatch consults this table before the
   * built-in switch.
   */
  registerMethod(method: string, handler: (params: unknown) => Promise<unknown>): void {
    this.extraHandlers.set(method, handler);
  }

  /**
   * Phase 5: orchestration host surface. Declared structurally (like
   * DaemonContextHandlers above) so that @sunday/sundayd has no dependency
   * on @sunday/orchestrator — not even at the type level. The orchestrator
   * package drives sundayd's AgentLoop, so the edge must stay
   * one-directional; cli.ts bridges the two via registerOrchestrationMethods.
   */
  getOrchestratorHost(): DaemonOrchestratorHost {
    return {
      router: this.router,
      tools: this.tools,
      defaultModel: this.defaultModel,
      dispatch: (method, params) => this.dispatchLocal(method, params),
      notify: (event) => this.notifyOrchestration(event),
      notifyBackground: (event) => this.notifyBackground(event),
      runSubAgent: (opts) => this.runSubAgent(opts),
      runCommand: (req) => this.runGatedCommand(req),
    };
  }

  /**
   * Run a command the orchestrator asks for (not one a model wrote) exactly
   * as the agent's `run_terminal` would run: the shared PolicyGate decides
   * first (run_terminal is dangerous, so it runs only once the user approved
   * it), restricted agent modes refuse it, and the tool itself applies the
   * sandbox, the secret-free environment, the time limit and the output cap.
   */
  private async runGatedCommand(req: DaemonCommandRequest): Promise<DaemonCommandResult> {
    syncDangerousFlags(this.policyGate, this.tools);
    const args = { command: req.command, timeoutMs: req.timeoutMs };
    const decision = this.policyGate.evaluateCall('run_terminal', args, req.cwd);
    if (!decision.allow) return { ran: false, reason: decision.reason };
    if (!canUseTool(this.agentMode, 'run_terminal')) {
      return { ran: false, reason: modeDenialMessage(this.agentMode, 'run_terminal') };
    }
    const r = await this.tools.call('run_terminal', args, { cwd: req.cwd, signal: req.signal, sandbox: this.sandbox });
    const meta = r.metadata as { exitCode?: number | null; timedOut?: boolean } | undefined;
    // No exit code: the shell or the sandbox never started (e.g. Docker missing).
    if (!meta || !('exitCode' in meta)) return { ran: false, reason: r.output || 'the command did not start' };
    return { ran: true, exitCode: meta.exitCode ?? null, timedOut: meta.timedOut === true, output: r.output };
  }

  /**
   * Phase 5: execute one orchestrator sub-agent turn. The orchestrator owns
   * the coordination (plan → delegate → verify → merge); the mechanics —
   * ephemeral session, AgentLoop, turn id — stay in the daemon.
   */
  private async runSubAgent(opts: DaemonSubAgentOptions): Promise<void> {
    const session = this.sessions.create({ title: opts.title, cwd: opts.cwd, model: opts.model });
    session.messages.push({ role: 'system', content: opts.systemPrompt });
    // SEC-01: sub-agent loops share the daemon's PolicyGate (with the
    // sub-agent's own tool registry synced for dangerous flags) — a fresh
    // default gate would have an empty dangerous set and silently approve
    // dangerous tools.
    syncDangerousFlags(this.policyGate, opts.tools);
    const loop = new AgentLoop(
      { tools: opts.tools, providers: this.providers },
      { event: (_sessionId, _turnId, event) => opts.onEvent(event) },
      {
        router: this.router, policy: this.policyGate, defaultModel: this.defaultModel, maxIterations: opts.maxIterations, sandbox: this.sandbox, agentMode: this.agentMode, loopGuard: loopGuardPolicyFromEnv(), ablate: this.ablations,
        // F6: tool calls/results feed the session event log (best-effort).
        onSessionEvent: (sessionId, type, payload) => {
          void this.sessions.logEvent(sessionId, type, payload).catch(() => undefined);
        },
      },
    );
    await loop.runTurn(newTurnId(), session, opts.prompt, { model: opts.model, signal: opts.signal, temperature: opts.temperature });
  }

  /** Phase 5: dispatch into the daemon's own method table (used by the
   *  orchestrator for the `worktree/*` and `checkpoint/*` primitives). */
  async dispatchLocal(method: string, params: unknown): Promise<unknown> {
    return this.dispatch(createRequest(`local-${Date.now()}`, method, params));
  }

  /**
   * Phase 8 Stage 1: per-connection JSON-RPC dispatch for `--socket` mode.
   * The socket server binds one `SocketServerTransport` per accepted
   * connection to this method, so many connections can share one daemon
   * while request ids and responses stay correctly correlated per peer.
   */
  handleRequest(req: JsonRpcRequest): Promise<unknown> {
    return this.dispatch(req);
  }

  /** Phase 5: emit an `orchestrate/event` notification to connected clients. */
  notifyOrchestration(event: unknown): void {
    this.transport.notify('orchestrate/event', event);
  }

  /** Phase 8: emit a `background/event` notification to connected clients. */
  notifyBackground(event: unknown): void {
    this.transport.notify('background/event', event);
  }

  /** A5: emit a `scheduler/event` notification to connected clients. */
  notifyScheduler(event: unknown): void {
    this.transport.notify('scheduler/event', event);
  }

  /** A5: schedules dir for the task scheduler (under the daemon's userDir). */
  getSchedulerDir(): string {
    return join(this.userDir, '.sunday', 'schedules');
  }

  /**
   * Part A: prepend the skills/rules/memory system prompt to a fresh
   * session. Always injected — at minimum the INJECTION_GUARD (§15.4), so
   * the untrusted-content rule is standing even in skill-less workspaces.
   * Failures are logged, never fatal to session creation.
   */
  private async injectSystemPrompt(s: StoredSession): Promise<void> {
    try {
      // Sunday Chat: a plain conversation. No project rules, memory or skills,
      // and the chat working agreement (no tools).
      if (s.kind === 'chat') {
        s.messages.push({
          role: 'system',
          content: `${buildSystemPrompt({ skills: [], rules: [], memory: {} })}\n\n${modeSystemPromptSuffix(CHAT_MODE)}`,
        });
        return;
      }
      // Bare eval profile: the injection guard only, none of Sunday's context.
      if (this.evalProfile === 'bare') {
        s.messages.push({ role: 'system', content: buildSystemPrompt({ skills: [], rules: [], memory: {} }) });
        return;
      }
      const workspaceDir = s.cwd ?? process.cwd();
      const prompt = await buildSessionSystemPrompt({
        workspaceDir,
        userDir: this.userDir,
        agentMode: this.agentMode,
        workspaceTrusted: isWorkspaceTrusted(workspaceDir),
      });
      s.messages.push({ role: 'system', content: prompt });
    } catch (e) {
      console.error(`[sundayd] system prompt build failed: ${(e as Error).message}`);
    }
  }

  /** Tracked persist: registers the in-flight write so gracefulExit can drain it. */
  private async persistSession(s: StoredSession): Promise<void> {
    const p = this.sessions.persist(s);
    this.pendingPersists.add(p);
    try {
      await p;
    } finally {
      this.pendingPersists.delete(p);
    }
  }

  /**
   * S3: reject sensitive RPCs without the per-boot token. Timing-safe
   * compare; throws RpcError(PolicyDenied) on missing/mismatched token.
   */
  /** True when `params.bootToken` matches this boot's token (constant-time). */
  hasBootToken(params: unknown): boolean {
    const token = (params as { bootToken?: unknown } | null)?.bootToken;
    if (typeof token !== 'string' || token.length === 0) return false;
    try {
      return timingSafeEqual(Buffer.from(token), Buffer.from(this.bootToken));
    } catch {
      return false;
    }
  }

  requireBootToken(params: unknown): void {
    if (!this.hasBootToken(params)) {
      throw new RpcError(ErrorCode.PolicyDenied, 'missing or invalid daemon boot token');
    }
  }

  /** Drain in-flight session writes, then hand off to onShutdown (process.exit
   *  by default). Idempotent — a second call while draining is a no-op. */
  private async gracefulExit(): Promise<void> {
    if (this.shuttingDown) return;
    this.shuttingDown = true;
    try {
      await Promise.allSettled([...this.pendingPersists]);
      // F6: fsync any buffered session-log entries before exit.
      await this.sessions.flushLogs().catch(() => undefined);
      await this.sessions.closeLogs().catch(() => undefined);
      // Phase 6: stop the browser child (no-op when never started).
      await this.browserdManager?.stop().catch(() => undefined);
      // A1: stop the cloud-task poll loop.
      this.cloudTaskRunner.stop();
    } finally {
      this.onShutdown();
    }
  }

  /**
   * A1/A5: execute one background prompt through the agent pipeline (used
   * by the cloud task runner and the task scheduler). Runs an ephemeral
   * sub-agent turn and returns the streamed assistant text. Tool approvals
   * flow through the shared PolicyGate like any sub-agent turn.
   */
  async runBackgroundPrompt(prompt: string): Promise<string> {
    let out = '';
    await this.runSubAgent({
      title: 'background task',
      cwd: process.cwd(),
      systemPrompt:
        'You are Sunday, an autonomous coding assistant executing a background task. ' +
        'Complete the task using the available tools and finish with a concise summary of what was done.',
      prompt,
      tools: this.tools,
      maxIterations: 25,
      onEvent: (event) => {
        if (event.type === 'text-delta') out += event.delta;
      },
    });
    return out.trim() || '(task completed with no text output)';
  }

  private async dispatch(req: JsonRpcRequest): Promise<unknown> {
    // Phase 2: context — dispatched ahead of the switch. CONTEXT_METHODS is
    // part of the central METHODS registry, but these calls are served by
    // the injected @sunday/context handler table (each validates params
    // against the CONTEXT_METHODS zod schemas itself), not by the switch
    // below.
    const maybeContext = req.method as 'context/map' | 'context/index' | 'context/search';
    if (
      maybeContext === 'context/map' ||
      maybeContext === 'context/index' ||
      maybeContext === 'context/search'
    ) {
      const handler = this.contextHandlers?.[maybeContext];
      if (!handler) {
        throw new RpcError(ErrorCode.MethodNotFound, `context not configured: ${req.method}`);
      }
      return handler(req.params);
    }
    const method = req.method as MethodName;
    if (!(method in METHODS)) {
      throw new RpcError(ErrorCode.MethodNotFound, `unknown method: ${req.method}`);
    }
    // Phase 4: dynamically registered handlers (manager methods) win over
    // the built-in switch.
    const extra = this.extraHandlers.get(req.method);
    if (extra) {
      return extra(req.params);
    }
    switch (method) {
      case 'sunday/hello':
        return this.hello(req);
      case 'sunday/ping':
        return { ok: true as const, time: new Date().toISOString() };
      case 'sunday/shutdown':
        setImmediate(() => void this.gracefulExit());
        return { ok: true as const };
      case 'daemon/configure': {
        const p = parseParams('daemon/configure', req.params);
        const root = canonicalizeWorkspaceRoot(p.workspaceRoot);
        // Audit item 3: any process that reaches the daemon's socket could
        // otherwise trust a folder, which loads its .sunday/mcp.json, hooks
        // and skill scripts. Lowering trust is always allowed; raising it
        // needs the per-boot token and a folder narrower than a drive or the
        // home folder. A claim that fails is ignored rather than rejected, so
        // an older client keeps working, untrusted.
        let trustApplied: boolean | undefined;
        if (p.trusted !== undefined) {
          trustApplied = !p.trusted || (this.hasBootToken(req.params) && !isTooBroadTrustRoot(root));
          if (trustApplied) {
            setWorkspaceTrust(root, p.trusted);
            this.onWorkspaceTrustChanged?.(root);
          } else {
            const why = isTooBroadTrustRoot(root) ? 'a drive root or the home folder' : 'no valid boot token';
            console.error(`[sundayd] daemon/configure: trust for ${root} not applied (${why})`);
          }
        }
        // Sunday hosted gateway token (GitHub OAuth from the IDE sign-in).
        // Set as env so @sunday/gateway's SundayHostedProvider picks it up.
        // Never logged — treated like any other credential. null = signed
        // out: the token is read on every request, so removing it here stops
        // hosted calls at once instead of after a daemon restart.
        if (p.sundayApiToken === null) {
          delete process.env.SUNDAY_API_TOKEN;
        } else if (p.sundayApiToken) {
          process.env.SUNDAY_API_TOKEN = p.sundayApiToken;
        }
        // The user's own provider keys (Settings > AI models). Read on every
        // request by the providers, so they apply at once. Never logged.
        if (p.providerKeys !== undefined) {
          if (this.hasBootToken(req.params)) {
            applyProviderKeys(p.providerKeys);
          } else {
            console.error('[sundayd] daemon/configure: provider keys not applied (no valid boot token)');
          }
        }
        // A1: the user's cloud-tasks setting. Before this the extension never
        // sent it, so tasks stayed queued unless SUNDAY_CLOUD_TASKS_ENABLED=1.
        if (p.cloudTasksEnabled !== undefined) {
          this.cloudTasksEnabledByClient = p.cloudTasksEnabled;
        }
        // The agent browser's master switch (the IDE's "Agent browser"
        // setting), daemon-wide. Turning it off is always allowed and closes a
        // running browser; turning it on needs the per-boot token, as raising
        // trust does, so another process on the socket cannot switch it on.
        if (p.browserEnabled !== undefined && this.browserdManager) {
          if (!p.browserEnabled) {
            this.browserdManager.setBrowserEnabled(false);
            void this.browserdManager.stop().catch(() => undefined);
          } else if (this.hasBootToken(req.params)) {
            this.browserdManager.setBrowserEnabled(true);
          } else {
            console.error('[sundayd] daemon/configure: agent browser not turned on (no valid boot token)');
          }
        }
        // sandboxMode is accepted for forward-compat (daemon-global behavior unchanged).
        return trustApplied === undefined ? { ok: true as const } : { ok: true as const, trustApplied };
      }
      case 'daemon/set-workspace-trust': {
        this.requireBootToken(req.params); // S3
        const p = parseParams('daemon/set-workspace-trust', req.params);
        const root = canonicalizeWorkspaceRoot(p.workspaceRoot);
        if (p.trusted && isTooBroadTrustRoot(root)) {
          throw new RpcError(ErrorCode.PolicyDenied, 'refusing to trust a drive root or the home folder');
        }
        setWorkspaceTrust(root, p.trusted);
        this.onWorkspaceTrustChanged?.(root);
        return { ok: true as const, workspaceRoot: root };
      }
      case 'daemon/status': {
        parseParams('daemon/status', req.params);
        return {
          workspaces: workspaceTrust
            .roots()
            .map((root) => ({ root, trusted: isWorkspaceTrusted(root) })),
          multiWorkspace: workspaceTrust.isMultiWorkspace,
        };
      }
      case 'mcp/secrets/provide': {
        this.requireBootToken(req.params); // S3
        const p = parseParams('mcp/secrets/provide', req.params);
        const count = workspaceSecrets.provide(p.workspaceRoot, p.secrets);
        return { ok: true as const, count };
      }
      case 'session/create': {
        const p = parseParams(method, req.params);
        const s = this.sessions.create(p);
        // F6: the session_created entry opens the event-sourced log.
        await this.sessions.logEvent(s.id, 'session_created', {
          title: s.title,
          ...(s.cwd ? { cwd: s.cwd } : {}),
          ...(s.model ? { model: s.model } : {}),
          ...(s.kind ? { kind: s.kind } : {}),
        });
        // Part A: skills/rules/memory system prompt (no-op when empty).
        await this.injectSystemPrompt(s);
        await this.persistSession(s);
        return { session: publicSession(s) };
      }
      case 'session/list':
        return { sessions: this.sessions.list() };
      case 'session/restore': {
        const p = parseParams(method, req.params);
        return { session: publicSession(await this.sessions.restore(p.sessionId)) };
      }
      case 'session/close': {
        const p = parseParams(method, req.params);
        this.sessions.close(p.sessionId);
        return { ok: true as const };
      }
      case 'session/delete': {
        const p = parseParams(method, req.params);
        const deleted = await this.sessions.delete(p.sessionId);
        return { ok: true as const, deleted };
      }
      // F6 Durable Sessions: rewind / branch / export / checkpoints / log.
      case 'session/rewind': {
        const p = parseParams(method, req.params);
        const r = await this.sessions.rewind(p.sessionId, p.entryId);
        const s = this.sessions.require(p.sessionId);
        return {
          session: publicSession(s),
          rewoundTo: r.rewoundTo,
          droppedEntries: r.droppedEntries,
          codeRestored: r.codeRestored,
        };
      }
      case 'session/branch': {
        const p = parseParams(method, req.params);
        const { session, parentSessionId } = await this.sessions.branch(
          p.sessionId,
          p.entryId,
          p.title,
        );
        return { session: publicSession(session), parentSessionId };
      }
      case 'session/export': {
        const p = parseParams(method, req.params);
        const content = await this.sessions.exportTranscript(p.sessionId, p.format);
        return { sessionId: p.sessionId, format: p.format, content };
      }
      case 'session/checkpoint': {
        const p = parseParams(method, req.params);
        const { checkpointId, entryId } = await this.sessions.createCheckpoint(
          p.sessionId,
          p.label,
        );
        return { checkpointId, entryId };
      }
      case 'session/log': {
        const p = parseParams(method, req.params);
        const entries = await this.sessions.getLogEntries(p.sessionId);
        return {
          sessionId: p.sessionId,
          entries: entries.map((e) => ({
            seq: e.seq,
            id: e.id,
            ts: e.ts,
            type: e.type,
            payload: e.payload,
          })),
        };
      }
      // F6: settings snapshots & rollback.
      case 'settings/snapshot': {
        const p = parseParams(method, req.params);
        const snap = await snapshotSettings(p.reason ?? 'manual');
        return {
          snapshot: snap
            ? { id: snap.id, createdAt: snap.createdAt, reason: snap.reason, bytes: snap.bytes }
            : null,
        };
      }
      case 'settings/snapshots': {
        const snaps = await listSettingsSnapshots();
        return {
          snapshots: snaps.map((s) => ({
            id: s.id,
            createdAt: s.createdAt,
            reason: s.reason,
            bytes: s.bytes,
          })),
        };
      }
      case 'settings/restore': {
        const p = parseParams(method, req.params);
        const backup = await restoreSettingsSnapshot(p.id);
        await this.sessions.logEvent('__settings__', 'settings_snapshot', {
          restoredSnapshot: p.id,
          backupId: backup.id,
        }).catch(() => undefined);
        return { ok: true as const, backupId: backup.id };
      }
      case 'tools/list':
        return { tools: this.tools.definitions() };
      case 'models/list':
        return this.modelsList();
      case 'completion/complete':
        return this.completionComplete(req);
      case 'completion/stats':
        return this.getCompletionOrchestrator().stats();
      case 'chat/send':
        return this.chatSend(req);
      case 'chat/cancel': {
        const p = parseParams(method, req.params);
        this.turns.get(p.turnId)?.abort();
        return { ok: true as const };
      }
      default:
        throw new RpcError(ErrorCode.MethodNotFound, `unknown method: ${req.method}`);
    }
  }

  private hello(req: JsonRpcRequest): unknown {
    const p = parseParams('sunday/hello', req.params);
    return {
      protocolVersion: PROTOCOL_VERSION,
      negotiated: p.protocolVersion === PROTOCOL_VERSION,
      server: { name: 'sundayd' as const, version: SUNDAYD_VERSION },
    };
  }

  /**
   * Load the live catalog and install the Sunday Auto chain on the router.
   * Never throws: offline with no cache, the auto ref degrades to the
   * router's default model.
   */
  private async installAutoRoute(catalog: OpenRouterCatalog): Promise<void> {
    try {
      const { models } = await catalog.load();
      const plan = planAutoRoute(models, {
        strategy: parseModelStrategy(process.env.SUNDAY_MODEL_STRATEGY),
        allowPaidFallback: process.env.SUNDAY_ALLOW_PAID_FALLBACK === '1',
        maxPaidPricePerM: Number(process.env.SUNDAY_MAX_PAID_PRICE_PER_M) || undefined,
      });
      if (!plan) return;
      this.router.setAutoRoute(AUTO_MODEL_REF, plan.policy);
      this.autoRouteSummary = {
        label: `Sunday Auto → ${catalogLabel(plan.chain[0])} (+${plan.chain.length - 1} fallbacks)`,
        contextWindow: plan.chain[0].contextWindow,
        free: plan.chain.every((m) => m.free),
      };
    } catch {
      /* stay on the default model */
    }
  }

  private async modelsList(): Promise<unknown> {
    try {
      await this.autoRouteReady;
      const models = await this.providers.listModels();
      if (this.autoRouteSummary) {
        models.unshift({
          id: AUTO_MODEL_REF,
          provider: 'auto',
          label: this.autoRouteSummary.label,
          contextWindow: this.autoRouteSummary.contextWindow,
          supportsTools: true,
          free: this.autoRouteSummary.free,
        });
      }
      return { models };
    } catch {
      // Keys missing / provider down — the daemon stays up; chat/send will
      // surface a per-turn error when a model is actually used.
      return { models: [] };
    }
  }

  /**
   * Part B: lazy singleton. The FIM call resolves the provider per request
   * so `completionModel` (or the RPC's `model`) picks the adapter; providers
   * without `complete` fail this RPC loudly instead of hanging a keystroke.
   *
   * Local Model slice: when `localModelEnabled`, the `ollama` provider is
   * tried first with a 3s timeout. ANY Ollama failure (not installed, no
   * model pulled, timeout) falls through SILENTLY to the API provider chain
   * — no user-visible error. A `sunday.completion.provider` metric line is
   * emitted on every attempt so the fallback rate is observable (same
   * JSON-on-stderr convention as the orchestrator's latency metric).
   */
  private getCompletionOrchestrator(): CompletionOrchestrator {
    if (!this.completionOrchestrator) {
      let ollama: Partial<FimProvider> | undefined;
      try {
        ollama = this.providers.get('ollama') as Partial<FimProvider>;
      } catch {
        ollama = undefined; // custom registries (tests) may not register it
      }
      this.completionOrchestrator = new CompletionOrchestrator({
        complete: async (req: FimRequest) => {
          if (
            this.localModelEnabled &&
            ollama &&
            typeof ollama.complete === 'function'
          ) {
            // 3s budget for the local model; abort the in-flight request on
            // timeout so a hung Ollama can't pile up sockets behind keystrokes.
            const ctrl = new AbortController();
            const onOuterAbort = () => ctrl.abort();
            req.signal?.addEventListener('abort', onOuterAbort, { once: true });
            const timer = setTimeout(() => ctrl.abort(), 3000);
            timer.unref?.();
            try {
              const result = await ollama.complete({
                ...req,
                model: 'ollama:qwen2.5-coder:1.5b',
                signal: ctrl.signal,
              });
              this.emitMetric('sunday.completion.provider', {
                provider: 'ollama',
              });
              return result;
            } catch (err) {
              // The caller's abort is never papered over with a retry.
              if (req.signal?.aborted) throw err;
              // Ollama down/slow/model-missing — silent fallthrough.
            } finally {
              clearTimeout(timer);
              req.signal?.removeEventListener('abort', onOuterAbort);
            }
          }
          this.emitMetric('sunday.completion.provider', { provider: 'api' });
          const ref = req.model || this.completionModel;
          const { providerId } = parseModelRef(ref, this.completionModel);
          const provider = this.providers.get(providerId) as Partial<FimProvider>;
          if (typeof provider.complete !== 'function') {
            throw new RpcError(
              ErrorCode.InternalError,
              `provider "${providerId}" does not support inline completions`,
            );
          }
          return provider.complete({ ...req, model: ref });
        },
      });
    }
    return this.completionOrchestrator;
  }

  /**
   * Structured metric on the daemon's diagnostics channel (stderr) — the same
   * JSON-line convention as CompletionOrchestrator's log sink; never parsed
   * as RPC.
   */
  private emitMetric(metric: string, fields: Record<string, unknown>): void {
    process.stderr.write(
      JSON.stringify({ metric, ts: new Date().toISOString(), ...fields }) + '\n',
    );
  }

  private async completionComplete(req: JsonRpcRequest): Promise<unknown> {
    const p = parseParams('completion/complete', req.params);
    return this.getCompletionOrchestrator().complete({
      ...p,
      model: p.model ?? this.completionModel,
    });
  }

  private async chatSend(req: JsonRpcRequest): Promise<unknown> {
    // The first chat may race the catalog load (bounded by its fetch timeout).
    await this.autoRouteReady;
    const p = parseParams('chat/send', req.params);
    const session = await this.sessions.restore(p.sessionId);
    // Self-improving agent: a message that corrects the previous reply is
    // saved as a learned rule (~/.sunday/rules.md) for later sessions.
    const messageText =
      typeof p.message === 'string'
        ? p.message
        : p.message.map((c) => (c.type === 'text' ? c.text : '')).join(' ');
    // A Sunday Chat session is locked to chat mode (no tools), whatever the
    // request asks for, and does not feed the coding agent's rules or memory.
    const isChat = session.kind === 'chat';
    if (!isChat) void learnFromMessage(this.ruleStore, messageText, {
      previousAgentAction: lastAssistantText(session),
      project: session.cwd ?? '',
    })
      .then((r) => {
        if (r) console.error(`[sundayd] learned rule: ${r.rule}`);
      })
      .catch(() => undefined);
    // Second Brain: decisions and preferences in the user's own message.
    if (!isChat) void rememberFromMessage(this.memoryStore, messageText, { workspaceRoot: session.cwd })
      .then((saved) => {
        for (const m of saved) console.error(`[sundayd] remembered: ${m.text}`);
      })
      .catch(() => undefined);
    const turnId = newTurnId();
    const ctrl = new AbortController();
    this.turns.set(turnId, ctrl);
    void this.loop
      .runTurn(turnId, session, p.message, {
        model: p.model,
        signal: ctrl.signal,
        agentMode: isChat ? CHAT_MODE : p.mode,
        // A local model is a promise that nothing leaves the machine: no cloud fallback.
        privacy: p.privacy ?? (p.model?.startsWith('ollama:') ? 'local-only' : undefined),
      })
      .catch(() => undefined) // runTurn reports failures as turn-error events
      .finally(() => {
        this.turns.delete(turnId);
        void this.persistSession(session).catch(() => undefined);
      });
    return { turnId };
  }
}
