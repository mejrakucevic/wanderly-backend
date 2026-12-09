import { z } from 'zod';

/** POST /api/trips/:id/ai/plan */
export const aiPlanRequest = z.strictObject({
  // What the travellers want, e.g. "museums, cheap food, one day trip to the coast".
  wishes: z.string().trim().max(1000).optional(),
});

/** POST /api/trips/:id/ai/chat: the conversation so far (the app keeps it), last message the user's. */
export const aiChatRequest = z.strictObject({
  messages: z.array(z.strictObject({
    role: z.enum(['user', 'assistant']),
    content: z.string().trim().min(1).max(2000),
  })).min(1).max(20).refine((messages) => messages.at(-1)?.role === 'user', 'The last message must be from the user.'),
});

export type AiPlanRequest = z.infer<typeof aiPlanRequest>;
export type AiChatRequest = z.infer<typeof aiChatRequest>;
