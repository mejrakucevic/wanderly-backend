import type { Db } from '../types/api.js';
import { throwIfDbError } from '../utils/database-error.js';

/**
 * What friends did lately in your trips, for the app's notifications. The database function
 * recent_trip_activity (supabase/migrations/20261217_trip_activity.sql) decides what you may hear
 * about: only trips you are in, never your own changes, private entries or emails.
 */
export async function recentUpdates(db: Db, since?: string) {
  const { data, error } = await db.rpc('recent_trip_activity', { p_since: since ?? null });
  throwIfDbError(error);
  return (data ?? []).map((row) => ({
    kind: row.kind,
    trip_id: row.trip_id,
    trip_title: row.trip_title,
    item_id: row.item_id,
    title: row.title,
    actor: { id: row.actor_id, name: row.actor_name },
    created_at: row.created_at,
  }));
}
