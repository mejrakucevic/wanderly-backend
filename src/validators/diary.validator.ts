import { z } from 'zod';
import { date, expectedVersion, NOT_EMPTY_MESSAGE, notEmpty, place, title, uuid } from './common.validator.js';

export const createDiary = z.strictObject({
  trip_id: uuid,
  location_id: uuid.nullable().optional(),
  title,
  content: z.string().max(50000).optional(),
  entry_date: date.optional(),
  // private (default): only you. trip: everyone in the trip. public: the trip, and share links that show the diary.
  visibility: z.enum(['private', 'trip', 'public']).optional(),
  place: place.nullable().optional(),
  // Post to the Wanderly feed (needs visibility public), or take it off with false.
  in_feed: z.boolean().optional(),
});
export const updateDiary = createDiary.partial().extend(expectedVersion).refine(notEmpty, NOT_EMPTY_MESSAGE);
export type CreateDiary = z.infer<typeof createDiary>;
export type UpdateDiary = z.infer<typeof updateDiary>;
