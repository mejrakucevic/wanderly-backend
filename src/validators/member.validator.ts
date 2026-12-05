import { z } from 'zod';
import { SECRET_TOKEN_PATTERN } from '../utils/secret-token.js';

const memberRole = z.enum(['editor', 'viewer']);

export const updateMember = z.strictObject({ role: memberRole });
export const createInvite = z.strictObject({
  role: memberRole,
  expires_in_days: z.number().int().min(1).max(30).default(7),
  // Leave out for a link anyone in a group chat can use until it expires.
  max_uses: z.number().int().min(1).max(100).nullable().optional(),
});
export const inviteToken = z.string().regex(SECRET_TOKEN_PATTERN, 'Invalid invite link.');
export type CreateInvite = z.infer<typeof createInvite>;
