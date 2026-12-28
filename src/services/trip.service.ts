import type { Db } from '../types/api.js';
import { ApiError } from '../utils/api-error.js';
import { checkTripPhotoPath } from '../utils/photo-path.js';
import { throwIfDbError } from '../utils/database-error.js';
import { newVersion, notUpdated } from '../utils/version.js';
import type { Page } from '../validators/common.validator.js';
import type { CreateTrip, UpdateTrip } from '../validators/trip.validator.js';
import { memberships, requireTripRole, withRole } from './access.service.js';
import { planTripRepricing } from './expense.service.js';
import { removeMyDeletedFiles } from './storage-cleanup.service.js';

const NOT_FOUND = 'Trip not found.';

function checkDateOrder(start: string, end: string) {
  if (end < start) throw new ApiError(400, 'The end date cannot be before the start date.');
}

/** Plan items must stay inside the trip, so dates that would leave some outside are refused. */
async function checkPlanFits(db: Db, tripId: string, start: string, end: string) {
  const { data, error } = await db.from('trip_activities').select('id,activity_date,end_date').eq('trip_id', tripId);
  throwIfDbError(error);
  const outside = (data ?? []).filter((item) => item.activity_date < start || item.activity_date > end || (item.end_date ?? item.activity_date) > end);
  if (outside.length) {
    const things = outside.length === 1 ? '1 plan item falls' : `${outside.length} plan items fall`;
    throw new ApiError(409, `${things} outside the new dates. Move or delete ${outside.length === 1 ? 'it' : 'them'} first, or keep the old dates.`);
  }
}

/** Trips I own plus trips shared with me, each with my role. */
export async function listTrips(db: Db, userId: string, { limit, offset }: Page) {
  const shared = await memberships(db, userId);
  const owned = await db.from('trips').select('id').eq('user_id', userId);
  throwIfDbError(owned.error);
  const ids = [...(owned.data ?? []).map((row) => row.id), ...shared.keys()];
  if (!ids.length) return [];
  const { data, error } = await db.from('trips').select('*').in('id', ids)
    .order('created_at', { ascending: false }).order('id').range(offset, offset + limit - 1);
  throwIfDbError(error);
  return (data ?? []).map((trip) => withRole(trip, trip.user_id === userId ? 'owner' : shared.get(trip.id) ?? 'viewer'));
}

export async function getTrip(db: Db, userId: string, id: string) {
  const { trip, role } = await requireTripRole(db, userId, id, 'viewer', NOT_FOUND);
  return withRole(trip, role);
}

export async function createTrip(db: Db, userId: string, input: CreateTrip) {
  checkDateOrder(input.start_date, input.end_date);
  // The photo folder needs the trip's ID, so a cover is added after the trip exists.
  if (input.cover_image_path) throw new ApiError(400, 'Add a cover photo after creating the trip.');
  const { data, error } = await db.from('trips').insert({ ...input, user_id: userId }).select().single();
  throwIfDbError(error);
  if (!data) throw new ApiError(502, 'The database request failed.');
  return withRole(data, 'owner');
}

/** Only the owner changes the trip itself. */
export async function updateTrip(db: Db, userId: string, id: string, { expected_updated_at: expected, ...input }: UpdateTrip) {
  const { trip } = await requireTripRole(db, userId, id, 'owner', NOT_FOUND);
  const start = input.start_date ?? trip.start_date;
  const end = input.end_date ?? trip.end_date;
  checkDateOrder(start, end);
  if (start !== trip.start_date || end !== trip.end_date) await checkPlanFits(db, id, start, end);
  if (input.cover_image_path) checkTripPhotoPath(input.cover_image_path, id, userId);
  // Balances are kept in the trip currency, so every expense is converted again. All new prices are
  // worked out first: if a rate can't be found, nothing has changed yet (no half-converted trip).
  const oldCurrency = trip.currency;
  const repriced = input.currency !== undefined && input.currency !== oldCurrency
    ? await planTripRepricing(db, userId, { ...trip, currency: input.currency }, oldCurrency)
    : [];
  let query = db.from('trips').update({ ...input, ...newVersion() }).eq('id', id).eq('user_id', userId);
  if (expected) query = query.eq('updated_at', expected);
  const { data, error } = await query.select().maybeSingle();
  throwIfDbError(error);
  if (!data) throw notUpdated(expected, NOT_FOUND);
  for (const { id: expenseId, priced } of repriced) {
    const update = await db.from('expenses').update(priced).eq('id', expenseId);
    throwIfDbError(update.error);
  }
  return withRole(data, 'owner');
}

/** Only the owner deletes the trip; members, invites, plan items, expenses and diary entries go with it. */
export async function deleteTrip(db: Db, userId: string, id: string) {
  await requireTripRole(db, userId, id, 'owner', NOT_FOUND);
  const { data, error } = await db.from('trips').delete().eq('id', id).eq('user_id', userId).select('id').maybeSingle();
  throwIfDbError(error);
  if (!data) throw new ApiError(404, NOT_FOUND);
  // The trip's files are now listed for removal: mine go now, other people's when they next open the app.
  await removeMyDeletedFiles(db);
}
