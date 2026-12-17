// sundayd — per-workspace MCP hubs (Phase 8 Stage 3).
//
// A shared daemon serves multiple workspaces; each workspace gets its own
// McpHub so that:
//   - the workspace-scope mcp.json is read from THAT workspace's
//     `.sunday/mcp.json` (not the daemon's launch cwd),
//   - the workspace-scope config loads only when THAT workspace is trusted
//     (SEC-04, per-workspace),
//   - `secret:<key>` references resolve from THAT workspace's secret
//     namespace (workspace-secrets.ts), never leaking across workspaces.
//
// Hubs are created lazily on first use and their tool sync into the daemon's
// global ToolRegistry is execution-gated per workspace (see agent-tools.ts
// `adaptMcpTool`): a tool registered from workspace A's hub refuses to run
// for a session whose cwd is not under A.

import { homedir } from 'node:os';
import {
  defaultWorkspaceConfigPath,
  McpHub,
  type McpHubOptions,
  type Tool as McpTool,
} from '@sunday/mcp';
import type { Tool, ToolContext, ToolResult } from '@sunday/tools';
import { canonicalizeWorkspaceRoot, isPathWithin, isWorkspaceTrusted, workspaceTrust } from './trust.js';
import { WorkspaceSecretResolver, workspaceSecrets } from './workspace-secrets.js';

export interface WorkspaceHub {
  /** Canonicalized workspace root this hub serves. */
  root: string;
  hub: McpHub;
  /** Resolved workspace mcp.json path. */
  workspaceConfigPath: string;
  /** Trust verdict the hub was constructed with. */
  workspaceTrusted: boolean;
  /** Resolves once the MCP config is loaded and initial tools are synced. */
  ready: Promise<void>;
}

/**
 * Lazily creates and caches one McpHub per workspace root.
 *
 * NOTE: a hub captures its workspace's trust verdict at construction (the
 * McpHub API is constructor-configured). If `daemon/set-workspace-trust`
 * changes a verdict after the hub exists, the manager rebuilds the hub so
 * the new verdict takes effect.
 */
export class WorkspaceMcpManager {
  private readonly hubs = new Map<string, WorkspaceHub>();

  constructor(
    private readonly opts: {
      userConfigPath?: string;
      maxTools?: number;
      userDir?: string;
    } = {},
  ) {}

  /**
   * Get (creating if needed) the hub for a workspace root. The hub reads
   * `<root>/.sunday/mcp.json`, applies `<root>`'s trust verdict, and
   * resolves secrets from `<root>`'s namespace.
   */
  get(root: string): WorkspaceHub {
    const canonical = canonicalizeWorkspaceRoot(root);
    const existing = this.hubs.get(canonical);
    if (existing) return existing;

    const workspaceTrusted = isWorkspaceTrusted(canonical);
    const workspaceConfigPath = defaultWorkspaceConfigPath(canonical);
    const hubOpts: McpHubOptions = {
      workspaceTrusted,
      workspaceConfigPath,
      secretResolver: new WorkspaceSecretResolver(canonical, workspaceSecrets),
    };
    if (this.opts.userConfigPath !== undefined) {
      hubOpts.userConfigPath = this.opts.userConfigPath;
    }
    const hub = new McpHub(hubOpts);
    const entry: WorkspaceHub = {
      root: canonical,
      hub,
      workspaceConfigPath,
      workspaceTrusted,
      ready: hub.loadConfig().then(
        () => undefined,
        (e: Error) => {
          // MCP is additive: a broken mcp.json must not take the daemon down.
          console.error(`[sundayd] MCP config load failed for ${canonical}: ${e.message}`);
        },
      ),
    };
    this.hubs.set(canonical, entry);
    return entry;
  }

  /**
   * Rebuild the hub for a workspace (e.g. after a trust-verdict change).
   * The old hub's servers are stopped once its config has loaded (before,
   * they kept running after the trust change). Callers drop the old hub's
   * tools and re-sync (WorkspaceMcpToolSync).
   */
  rebuild(root: string): WorkspaceHub {
    const canonical = canonicalizeWorkspaceRoot(root);
    const old = this.hubs.get(canonical);
    this.hubs.delete(canonical);
    if (old) {
      void old.ready
        .then(() => old.hub.stopAll())
        .catch((e: Error) => {
          console.error(`[sundayd] stopping the old MCP servers for ${canonical} failed: ${e.message}`);
        });
    }
    return this.get(root);
  }

  /** All hubs created so far. */
  all(): WorkspaceHub[] {
    return [...this.hubs.values()];
  }

  /** Resolve to the hub for `workspaceRoot`, or the default hub when absent. */
  resolve(workspaceRoot: string | undefined, defaultHub: WorkspaceHub): WorkspaceHub {
    if (!workspaceRoot) return defaultHub;
    return this.get(workspaceRoot);
  }
}

/**
 * Adapt an @sunday/mcp Tool into the real registry Tool, execution-gated
 * to one workspace: the tool refuses to run for sessions whose cwd is not
 * under `workspaceRoot`. This keeps workspace A's MCP tools (and their
 * secrets, resolved through A's hub) unreachable from workspace B's agents
 * even though all tools share the daemon's global ToolRegistry.
 *
 * When `workspaceRoot` is undefined the tool is ungated (legacy
 * single-workspace behavior).
 */
export function adaptMcpToolForWorkspace(
  t: McpTool,
  adapt: (t: McpTool) => Tool,
  workspaceRoot?: string,
): Tool {
  const adapted = adapt(t);
  if (!workspaceRoot) return adapted;
  const canonical = canonicalizeWorkspaceRoot(workspaceRoot);
  const gatedExecute = async (
    args: Record<string, unknown>,
    ctx: ToolContext,
  ): Promise<ToolResult> => {
    // The session cwd should live under the tool's workspace. In
    // single-workspace mode (no workspace ever configured) the gate is
    // permissive — legacy sessions may use any cwd. In multi-workspace
    // mode a cross-workspace invocation is refused (fail closed), keeping
    // one workspace's MCP servers/secrets unreachable from another's agents.
    if (!isPathWithin(ctx.cwd, canonical)) {
      if (!workspaceTrust.isMultiWorkspace && !workspaceSecrets.isMultiWorkspace) {
        return adapted.execute(args, ctx);
      }
      return {
        output: `MCP tool "${adapted.definition.name}" belongs to workspace ${canonical} and cannot run in this session's workspace (${ctx.cwd})`,
        isError: true,
      };
    }
    return adapted.execute(args, ctx);
  };
  return { definition: adapted.definition, execute: gatedExecute };
}

/** The parts of the daemon's ToolRegistry the sync needs. */
export interface McpToolRegistry {
  names(): string[];
  register(t: Tool): void;
  unregister(name: string): boolean;
}

/**
 * Registers each workspace hub's MCP tools in the daemon's global registry
 * (execution-gated to that workspace) and keeps track of which names came
 * from which workspace, so a trust change can take them back.
 *
 * Wiring gap f: before, a trust change built a new hub but the registry
 * kept the old hub's tools (names already present were skipped) and the
 * tools-changed listener stayed on the old hub. Revoking trust therefore
 * left the workspace's MCP tools callable, with their servers running.
 */
export class WorkspaceMcpToolSync {
  private readonly owned = new Map<string, Set<string>>();
  private readonly listeners = new Map<string, { hub: McpHub; onChange: () => void }>();

  constructor(
    private readonly deps: {
      registry: McpToolRegistry;
      adapt: (t: McpTool) => Tool;
      markDangerous: (name: string) => void;
    },
  ) {}

  /**
   * Register the hub's tools now and whenever its servers change. Every map
   * here is keyed by the canonical root, so sync(), drop() and toolsOf()
   * agree even when a caller passes an unresolved path (macOS /var is
   * /private/var; a folder opened through a symlink resolves too).
   */
  sync(entry: Pick<WorkspaceHub, 'root' | 'hub'>): void {
    const key = canonicalizeWorkspaceRoot(entry.root);
    this.registerFrom(entry, key);
    const current = this.listeners.get(key);
    if (current?.hub === entry.hub) return;
    if (current) current.hub.events.off('tools-changed', current.onChange);
    const onChange = (): void => {
      try {
        this.registerFrom(entry, key);
      } catch (e) {
        console.error(`[sundayd] MCP tool sync failed for ${entry.root}: ${(e as Error).message}`);
      }
    };
    entry.hub.events.on('tools-changed', onChange);
    this.listeners.set(key, { hub: entry.hub, onChange });
  }

  /** Stop listening to the workspace's hub and remove the tools it added. */
  drop(root: string): void {
    const canonical = canonicalizeWorkspaceRoot(root);
    const listener = this.listeners.get(canonical);
    if (listener) {
      listener.hub.events.off('tools-changed', listener.onChange);
      this.listeners.delete(canonical);
    }
    for (const name of this.owned.get(canonical) ?? []) this.deps.registry.unregister(name);
    this.owned.delete(canonical);
  }

  /** Tool names currently registered from a workspace. */
  toolsOf(root: string): string[] {
    return [...(this.owned.get(canonicalizeWorkspaceRoot(root)) ?? [])];
  }

  private registerFrom(entry: Pick<WorkspaceHub, 'root' | 'hub'>, key: string): void {
    const present = new Set(this.deps.registry.names());
    let mine = this.owned.get(key);
    if (!mine) {
      mine = new Set();
      this.owned.set(key, mine);
    }
    for (const t of entry.hub.toTools()) {
      const name = t.definition.name;
      if (present.has(name)) continue;
      this.deps.registry.register(adaptMcpToolForWorkspace(t, this.deps.adapt, entry.root));
      this.deps.markDangerous(name);
      mine.add(name);
      present.add(name);
    }
  }
}
