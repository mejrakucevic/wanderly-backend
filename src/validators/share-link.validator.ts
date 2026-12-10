import { z } from 'zod';
import { NOT_EMPTY_MESSAGE, notEmpty } from './common.validator.js';

const label = z.string().trim().max(100).nullable().optional();

export const createShareLink = z.strictObject({
  label,
  show_plan: z.boolean().default(true),
  show_diary: z.boolean().default(false),
  // Leave out for a link that works until it is revoked.
  expires_in_days: z.number().int().min(1).max(365).optional(),
});
export const updateShareLink = z.strictObject({
  label,
  show_plan: z.boolean().optional(),
  show_diary: z.boolean().optional(),
}).refine(notEmpty, NOT_EMPTY_MESSAGE);

export type CreateShareLink = z.infer<typeof createShareLink>;
export type UpdateShareLink = z.infer<typeof updateShareLink>;
