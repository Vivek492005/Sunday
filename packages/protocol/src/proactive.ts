import { z } from 'zod';

// Proactive Mode (F4): the audit log of things Sunday did or offered without
// being asked. Observe + report only: these methods record and read entries,
// they never act on the workspace.

export const proactiveActionKindSchema = z.enum(['lint', 'typecheck', 'test-investigate', 'suggestion']);

export const proactiveActionSchema = z.object({
  id: z.string().min(1),
  at: z.string(),
  kind: proactiveActionKindSchema,
  target: z.string().max(1000),
  summary: z.string().max(2000),
  undone: z.boolean().optional(),
});
export type ProactiveActionRecord = z.infer<typeof proactiveActionSchema>;

export const PROACTIVE_METHODS = {
  'proactive/log': {
    params: z.object({
      kind: proactiveActionKindSchema,
      target: z.string().max(1000),
      summary: z.string().min(1).max(2000),
    }),
    result: z.object({ action: proactiveActionSchema }),
  },
  'proactive/history': {
    params: z.object({ limit: z.number().int().min(1).max(500).optional() }),
    result: z.object({ actions: z.array(proactiveActionSchema) }),
  },
} as const;
export type ProactiveMethodName = keyof typeof PROACTIVE_METHODS;
