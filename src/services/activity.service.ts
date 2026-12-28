import type { Db } from '../types/api.js';
import { ApiError } from '../utils/api-error.js';
import { throwIfDbError } from '../utils/database-error.js';
import { newVersion, notUpdated } from '../utils/version.js';
import type { CreateActivity, UpdateActivity } from '../validators/activity.validator.js';
import type { Page } from '../validators/common.validator.js';
import { accessibleTripIds, requireTripRecord, requireTripRole } from './access.service.js';
import { requireOwnedLocation } from './ownership.service.js';

const NOT_FOUND = 'Plan item not found.';

/** Plan items must fall inside the trip; a stay's end date may not pass the trip's last day. */
function checkWithinTrip(trip: { start_date: string; end_date: string }, start: string, end: string | null | undefined) {
  if (start < trip.start_date || start > trip.end_date) throw new ApiError(400, 'The date must be within the trip dates.');
  if (end && end < start) throw new ApiError(400, 'The end date cannot be before the start date.');
  if (end && end > trip.end_date) throw new ApiError(400, 'The end date must be within the trip dates.');
}

async function findActivity(db: Db, id: string) {
  const { data, error } = await db.from('trip_activities').select('*').eq('id', id).maybeSingle();
  throwIfDbError(error);
  return data;
}

/** The plan of one trip, or of every trip I'm in. Every member sees the whole plan. */
export async function listActivities(db: Db, userId: string, { limit, offset }: Page, tripId?: string) {
  if (tripId) await requireTripRole(db, userId, tripId, 'viewer');
  const tripIds = tripId ? [tripId] : await accessibleTripIds(db, userId);
  if (!tripIds.length) return [];
  const { data, error } = await db.from('trip_activities').select('*').in('trip_id', tripIds)
    .order('activity_date').order('start_time', { nullsFirst: true }).order('sort_order').order('id')
    .range(offset, offset + limit - 1);
  throwIfDbError(error);
  return data;
}

export async function getActivity(db: Db, userId: string, id: string) {
  return (await requireTripRecord(db, await findActivity(db, id), userId, 'viewer', NOT_FOUND)).record;
}

/** Editors and the owner add plan items; user_id records who added it. */
export async function createActivity(db: Db, userId: string, input: CreateActivity) {
  const { trip } = await requireTripRole(db, userId, input.trip_id, 'editor', 'The linked trip was not found.');
  checkWithinTrip(trip, input.activity_date, input.end_date);
  if (input.location_id) await requireOwnedLocation(db, userId, input.location_id);
  // ai_generated is never accepted from clients; only a future server-side AI endpoint may set it.
  const { data, error } = await db.from('trip_activities').insert({ ...input, user_id: userId, ai_generated: false }).select().single();
  throwIfDbError(error);
  return data;
}

export async function updateActivity(db: Db, userId: string, id: string, { expected_updated_at: expected, ...input }: UpdateActivity) {
  const { record: existing, trip } = await requireTripRecord(db, await findActivity(db, id), userId, 'editor', NOT_FOUND);
  if (input.activity_date !== undefined || input.end_date !== undefined) {
    const end = input.end_date !== undefined ? input.end_date : existing.end_date;
    checkWithinTrip(trip, input.activity_date ?? existing.activity_date, end);
  }
  if (input.location_id) await requireOwnedLocation(db, userId, input.location_id);
  let query = db.from('trip_activities').update({ ...input, ...newVersion() }).eq('id', id).eq('trip_id', existing.trip_id);
  if (expected) query = query.eq('updated_at', expected);
  const { data, error } = await query.select().maybeSingle();
  throwIfDbError(error);
  if (!data) throw notUpdated(expected, NOT_FOUND);
  return data;
}

export async function deleteActivity(db: Db, userId: string, id: string) {
  const { record } = await requireTripRecord(db, await findActivity(db, id), userId, 'editor', NOT_FOUND);
  const { data, error } = await db.from('trip_activities').delete().eq('id', id).eq('trip_id', record.trip_id).select('id').maybeSingle();
  throwIfDbError(error);
  if (!data) throw new ApiError(404, NOT_FOUND);
}
