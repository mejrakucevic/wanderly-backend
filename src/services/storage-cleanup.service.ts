import type { Db } from '../types/api.js';
import { TRIP_PHOTOS_BUCKET } from '../utils/photo-path.js';

/**
 * Removes the signed-in user's files that belong to deleted trips, diary entries and time capsules
 * (listed by supabase/migrations/20261229_photo_cleanup.sql). It uses the user's own token, so
 * Storage only lets it remove files in their own folders. Tidying up must never break what the
 * user was doing, so problems are logged and the number of removed files is returned.
 */
export async function removeMyDeletedFiles(db: Db) {
  try {
    const { data, error } = await db.rpc('claim_storage_trash', { p_limit: 100 });
    if (error) {
      // Before the migration is run the function doesn't exist yet; nothing to do then.
      if (error.code !== 'PGRST202' && error.code !== '42883') console.warn(`Photo cleanup skipped: ${error.code}`);
      return 0;
    }
    const paths = (data ?? []).filter((path): path is string => typeof path === 'string');
    if (!paths.length) return 0;
    const removed = await db.storage.from(TRIP_PHOTOS_BUCKET).remove(paths);
    if (removed.error) {
      console.warn('Photo cleanup: Storage refused to remove files.');
      return 0;
    }
    return removed.data?.length ?? 0;
  } catch {
    console.warn('Photo cleanup failed.');
    return 0;
  }
}
