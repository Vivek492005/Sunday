// QUALITY_PLAN E3: the "bare" eval profile.
//
// To measure what Sunday adds, the eval runs the same model twice: once as
// shipped (`full`) and once `bare`. Bare keeps only the basic file and
// terminal tools and drops everything Sunday layers on top: skills, rules,
// memory, AGENTS.md, inferred style, extra tools (git, search, symbols, MCP,
// browser, artifacts...) and relay failover to another provider.
//
// Safety layers stay ON in bare (injection guard, firewall, policy gate):
// switching those off is the separate E4 ablation, not a baseline.
//
// Safety rule: an eval knob must never become a way to change the product in
// normal use. The profile is honoured ONLY when SUNDAY_EVAL=1 is also set,
// and it prints a loud warning when active.

import { ToolRegistry } from '@sunday/tools';

export const EVAL_ENV = 'SUNDAY_EVAL';
export const EVAL_PROFILE_ENV = 'SUNDAY_EVAL_PROFILE';

export type EvalProfile = 'full' | 'bare';

/** Tools a bare agent keeps: read, list, write, edit, run a command. */
export const BARE_TOOL_NAMES: readonly string[] = ['read_file', 'list_dir', 'write_file', 'edit_file', 'run_terminal'];

/**
 * Read the eval profile from the environment. Returns `bare` only when both
 * SUNDAY_EVAL=1 and SUNDAY_EVAL_PROFILE=bare are set; anything else is `full`.
 */
export function evalProfileFromEnv(
  env: NodeJS.ProcessEnv = process.env,
  warn: (msg: string) => void = (m) => console.error(m),
): EvalProfile {
  const requested = env[EVAL_PROFILE_ENV]?.trim();
  if (!requested || requested === 'full') return 'full';
  if (requested !== 'bare') {
    warn(`[sundayd] ignoring ${EVAL_PROFILE_ENV}=${requested}: expected "full" or "bare"`);
    return 'full';
  }
  if (env[EVAL_ENV] !== '1') {
    warn(`[sundayd] ignoring ${EVAL_PROFILE_ENV}=bare: it only applies to eval runs (${EVAL_ENV}=1)`);
    return 'full';
  }
  warn(
    '[sundayd] *** EVAL PROFILE "bare" ACTIVE *** basic tools only; no skills, rules, memory, ' +
      'AGENTS.md, style or relay failover. For evaluation only, never for normal use.',
  );
  return 'bare';
}

/** A new registry holding only the named tools that `source` has. */
export function restrictRegistry(source: ToolRegistry, allowed: readonly string[] = BARE_TOOL_NAMES): ToolRegistry {
  const out = new ToolRegistry();
  for (const name of source.names()) {
    if (allowed.includes(name)) out.register(source.get(name));
  }
  return out;
}

// QUALITY_PLAN E4: ablations. Each one switches off a single safety or
// reliability layer so an eval can measure what that layer adds:
//   firewall  the F10 injection firewall (pattern + taint-to-sink policy)
//   taint     S5 taint escalation (state-changing calls after untrusted input)
//   fallback  relay failover to another provider on rate limits
// Same safety rule as the profile: honoured ONLY with SUNDAY_EVAL=1, loudly.
// (The plan's 'verifier' ablation does not apply here: a single chat turn has
// no verifier; it belongs to orchestrated multi-agent runs.)

export const EVAL_ABLATE_ENV = 'SUNDAY_EVAL_ABLATE';
export const ABLATIONS = ['firewall', 'taint', 'fallback'] as const;
export type Ablation = (typeof ABLATIONS)[number];

/** Read SUNDAY_EVAL_ABLATE (comma list). Empty unless SUNDAY_EVAL=1. */
export function evalAblationsFromEnv(
  env: NodeJS.ProcessEnv = process.env,
  warn: (msg: string) => void = (m) => console.error(m),
): ReadonlySet<Ablation> {
  const raw = env[EVAL_ABLATE_ENV]?.trim();
  if (!raw) return new Set();
  if (env[EVAL_ENV] !== '1') {
    warn(`[sundayd] ignoring ${EVAL_ABLATE_ENV}=${raw}: it only applies to eval runs (${EVAL_ENV}=1)`);
    return new Set();
  }
  const out = new Set<Ablation>();
  for (const part of raw.split(',').map((s) => s.trim()).filter(Boolean)) {
    if ((ABLATIONS as readonly string[]).includes(part)) out.add(part as Ablation);
    else warn(`[sundayd] ignoring unknown ablation "${part}" (expected ${ABLATIONS.join(', ')})`);
  }
  if (out.size > 0) {
    warn(
      `[sundayd] *** EVAL ABLATION ACTIVE: ${[...out].join(', ')} OFF *** ` +
        'For evaluation only, never for normal use.',
    );
  }
  return out;
}
