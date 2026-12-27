import { z } from 'zod';

/** GET /api/updates: only what happened after `since` (the newest item the app has already shown). */
export const updatesQuery = z.strictObject({
  since: z.iso.datetime({ offset: true }).optional(),
});
