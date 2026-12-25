import { z } from 'zod';
import { bootTokenParam } from './policy.js';

/**
 * @sunday/protocol — per-user daemon configuration surface (Phase 8 Stage 3).
 *
 * A shared sundayd serves multiple windows/workspaces. Process-global env
 * config (`SUNDAY_WORKSPACE_TRUSTED`, `SUNDAY_MCP_SECRET_*`, …) cannot
 * express per-workspace settings, so each attached window configures its
 * own workspace via `daemon/configure` (or the narrower
 * `daemon/set-workspace-trust`) after the `sunday/hello` handshake.
 *
 * `mcp/secrets/provide` ships the window's MCP secrets to the daemon
 * scoped to its workspace — the daemon never reads another workspace's
 * secrets, and unconfigured workspaces fall back to the legacy
 * `SUNDAY_MCP_SECRET_*` env behavior only in single-workspace mode.
 */

/** Per-workspace configuration pushed by each attached client. */
export const daemonConfigureParamsSchema = z.object({
  /** Workspace root for the attaching window (canonicalized by the daemon). */
  workspaceRoot: z.string().min(1),
  /**
   * Workspace-trust verdict for this workspace. `false` always applies;
   * `true` applies only with the per-boot daemon token (`bootToken`), and
   * never to a drive root or the home folder. A `true` without the token is
   * ignored (the result says `trustApplied: false`).
   */
  trusted: z.boolean().optional(),
  /** Whether the browser agent is enabled for this workspace. */
  browserEnabled: z.boolean().optional(),
  /** Sandbox mode for `run_terminal` in this workspace. */
  sandboxMode: z.string().optional(),
  /**
   * Sunday hosted gateway token (GitHub OAuth token from the IDE sign-in).
   * Lets the daemon's gateway use the zero-config hosted provider without
   * the user copying API keys. Never logged. `null` removes it (sign-out).
   */
  sundayApiToken: z.string().min(1).nullable().optional(),
  /**
   * The user's own provider keys, saved in Sunday's Settings (encrypted on
   * their computer). Set as the daemon's provider environment so a running
   * daemon can use them without a restart. Never logged. `null` removes a
   * key. Needs the per-boot token: another process on the socket cannot
   * swap in its own key.
   */
  providerKeys: z
    .object({
      openrouter: z.string().min(1).max(512).nullable().optional(),
      gemini: z.string().min(1).max(512).nullable().optional(),
    })
    .strict()
    .optional(),
  /**
   * A1: the client's `sunday.cloudTasks.enabled` setting. Daemon-wide: the
   * last client to send it wins. Omitted = keep the current value.
   */
  cloudTasksEnabled: z.boolean().optional(),
  // Needed to raise trust (audit item 3).
  ...bootTokenParam,
});
export type DaemonConfigureParams = z.infer<typeof daemonConfigureParamsSchema>;
export const daemonConfigureResultSchema = z.object({
  ok: z.literal(true),
  /** Present when `trusted` was sent: whether the verdict was recorded. */
  trustApplied: z.boolean().optional(),
});

export const setWorkspaceTrustParamsSchema = z.object({
  workspaceRoot: z.string().min(1),
  trusted: z.boolean(),
  // S3: changing trust verdicts requires the per-boot daemon token.
  ...bootTokenParam,
});
export type SetWorkspaceTrustParams = z.infer<typeof setWorkspaceTrustParamsSchema>;

export const workspaceStatusSchema = z.object({
  root: z.string(),
  trusted: z.boolean(),
});
export type WorkspaceStatus = z.infer<typeof workspaceStatusSchema>;

export const provideSecretsParamsSchema = z.object({
  workspaceRoot: z.string().min(1),
  /** Secret key → value. Keys use the same normalization as
   *  `mcpSecretEnvName` (dots/dashes → underscores). */
  secrets: z.record(z.string(), z.string()),
  // S3: shipping secrets requires the per-boot daemon token.
  ...bootTokenParam,
});
export type ProvideSecretsParams = z.infer<typeof provideSecretsParamsSchema>;

/** Daemon method registry (Phase 8 Stage 3): per-workspace configuration. */
export const DAEMON_METHODS = {
  'daemon/configure': {
    params: daemonConfigureParamsSchema,
    result: daemonConfigureResultSchema,
  },
  'daemon/set-workspace-trust': {
    params: setWorkspaceTrustParamsSchema,
    result: z.object({ ok: z.literal(true), workspaceRoot: z.string() }),
  },
  'daemon/status': {
    params: z.object({}),
    result: z.object({
      /** Configured workspaces and their trust verdicts. */
      workspaces: z.array(workspaceStatusSchema),
      /** True once any workspace has been configured (multi-workspace mode). */
      multiWorkspace: z.boolean(),
    }),
  },
  'mcp/secrets/provide': {
    params: provideSecretsParamsSchema,
    result: z.object({ ok: z.literal(true), count: z.number().int().nonnegative() }),
  },
} as const;
export type DaemonMethodName = keyof typeof DAEMON_METHODS;
