import { z } from 'zod';
import { currencyCode, date, expectedVersion, NOT_EMPTY_MESSAGE, notEmpty, title } from './common.validator.js';

export const createTrip = z.strictObject({
  title,
  destination: z.string().trim().min(1).max(200),
  start_date: date,
  end_date: date,
  description: z.string().max(10000).nullable().optional(),
  cover_image_path: z.string().max(1024).nullable().optional(),
  budget: z.number().finite().nonnegative().max(100_000_000, 'A budget can be at most 100,000,000.').optional(),
  currency: currencyCode.optional(),
});
export const updateTrip = createTrip.partial().extend(expectedVersion).refine(notEmpty, NOT_EMPTY_MESSAGE);
export type CreateTrip = z.infer<typeof createTrip>;
export type UpdateTrip = z.infer<typeof updateTrip>;
