import { ApiError } from './api-error.js';

/** Shown when an edit was based on an older version of the record (see expectedVersion). */
export const CHANGED_ELSEWHERE = 'This was changed somewhere else (in another tab, or by someone in your trip) after you opened it. Reload to see the latest version, then make your change again.';

/** Every edit sets a new updated_at, so the next edit can tell whether it saw the latest version. */
export const newVersion = () => ({ updated_at: new Date().toISOString() });

/** The error for an update that changed no row: 409 when a version was given, else not found. */
export const notUpdated = (expected: string | undefined, notFound: string) =>
  new ApiError(expected ? 409 : 404, expected ? CHANGED_ELSEWHERE : notFound);
