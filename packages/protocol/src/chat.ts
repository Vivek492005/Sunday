import { z } from 'zod';
import { contentPartSchema } from './content.js';
import { toolCallSchema, toolResultSchema } from './tools.js';

/** Chat turns (§9). `chat/send` is async: it returns a turnId immediately and
 *  progress streams back as `chat/event` notifications until `turn-end`. */

export const chatMessageSchema = z.object({
  role: z.enum(['user', 'assistant']),
  content: z.array(contentPartSchema).min(1),
});
export type ChatMessage = z.infer<typeof chatMessageSchema>;

export const usageSchema = z.object({
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  costUsd: z.number().nonnegative().optional(),
});
export type Usage = z.infer<typeof usageSchema>;

const textDeltaEvent = z.object({ type: z.literal('text-delta'), delta: z.string() });
const toolCallEvent = z.object({ type: z.literal('tool-call'), call: toolCallSchema });
const toolResultEvent = z.object({ type: z.literal('tool-result'), result: toolResultSchema });
const usageEvent = z.object({ type: z.literal('usage'), usage: usageSchema });
const turnEndEvent = z.object({
  type: z.literal('turn-end'),
  finishReason: z.enum(['stop', 'cancelled', 'error', 'max-steps']),
});
const turnErrorEvent = z.object({
  type: z.literal('turn-error'),
  code: z.number().int(),
  message: z.string(),
});
// F2 Loop Breaker: structured pause event the UI renders with the
// "change strategy / stronger model / ask me" options. Additive — old
// clients ignore it via their default branch.
const loopGuardPausedEvent = z.object({
  type: z.literal('loop-guard-paused'),
  kind: z.enum([
    'repeated-tool-args',
    'repeated-failure',
    'apply-revert-pingpong',
    'spend-no-progress',
  ]),
  count: z.number().int().nonnegative(),
  message: z.string().min(1),
  action: z.enum(['pause', 'escalate', 'abort']),
  suggestedActions: z.array(z.string()),
});

export const chatEventSchema = z.discriminatedUnion('type', [
  textDeltaEvent,
  toolCallEvent,
  toolResultEvent,
  usageEvent,
  turnEndEvent,
  turnErrorEvent,
  loopGuardPausedEvent,
]);
export type ChatEvent = z.infer<typeof chatEventSchema>;

export const chatEventNotificationSchema = z.object({
  turnId: z.string().min(1),
  sessionId: z.string().min(1),
  event: chatEventSchema,
  // Relay visibility (§10.6, Phase 3): when the router fails over to another
  // provider mid-turn, notifications carry `via: 'relay'` plus which provider
  // was swapped and why. Optional so every existing message still validates.
  via: z.enum(['direct', 'relay']).optional(),
  relay: z
    .object({
      from: z.string().min(1),
      to: z.string().min(1),
      reason: z.string().min(1),
    })
    .optional(),
});
export type ChatEventNotification = z.infer<typeof chatEventNotificationSchema>;
export type ChatEventRelay = NonNullable<ChatEventNotification['relay']>;

export const CHAT_METHODS = {
  'chat/send': {
    params: z.object({
      sessionId: z.string().min(1),
      message: z.union([z.string().min(1), z.array(contentPartSchema).min(1)]),
      model: z.string().optional(),
      effort: z.enum(['low', 'medium', 'high']).optional(), // orchestration depth (Phase 5)
      // Agent mode for this turn (IDE mode picker); omitted = the daemon's own.
      mode: z.enum(['auto', 'architect', 'implementer', 'reviewer', 'chat']).optional(),
      // 'local-only': the turn may use local (Ollama) models only, never the cloud.
      privacy: z.enum(['local-only', 'any']).optional(),
    }),
    result: z.object({ turnId: z.string().min(1) }),
  },
  'chat/cancel': {
    params: z.object({ turnId: z.string().min(1) }),
    result: z.object({ ok: z.literal(true) }),
  },
} as const;

export const CHAT_NOTIFICATIONS = {
  'chat/event': { params: chatEventNotificationSchema },
} as const;
