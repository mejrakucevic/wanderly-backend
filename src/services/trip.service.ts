import type { Db } from '../types/api.js';
import { ApiError } from '../utils/api-error.js';
import { checkTripPhotoPath } from '../utils/photo-path.js';
import { throwIfDbError } from '../utils/database-error.js';
import type { Page } from '../validators/common.validator.js';
import type { CreateTrip, UpdateTrip } from '../validators/trip.validator.js';
import { memberships, requireTripRole, withRole } from './access.service.js';
import { repriceTripExpenses } from './expense.service.js';

const NOT_FOUND = 'Trip not found.';

function checkDateOrder(start: string, end: string) {
  if (end < start) throw new ApiError(400, 'The end date cannot be before the start date.');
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
export async function updateTrip(db: Db, userId: string, id: string, input: UpdateTrip) {
  const { trip } = await requireTripRole(db, userId, id, 'owner', NOT_FOUND);
  checkDateOrder(input.start_date ?? trip.start_date, input.end_date ?? trip.end_date);
  if (input.cover_image_path) checkTripPhotoPath(input.cover_image_path, id, userId);
  const oldCurrency = trip.currency;
  const { data, error } = await db.from('trips').update(input).eq('id', id).eq('user_id', userId).select().maybeSingle();
  throwIfDbError(error);
  if (!data) throw new ApiError(404, NOT_FOUND);
  // Balances are kept in the trip currency, so every expense is converted again.
  if (input.currency !== undefined && input.currency !== oldCurrency) await repriceTripExpenses(db, userId, data, oldCurrency);
  return withRole(data, 'owner');
}

/** Only the owner deletes the trip; members, invites, plan items, expenses and diary entries go with it. */
export async function deleteTrip(db: Db, userId: string, id: string) {
  await requireTripRole(db, userId, id, 'owner', NOT_FOUND);
  const { data, error } = await db.from('trips').delete().eq('id', id).eq('user_id', userId).select('id').maybeSingle();
  throwIfDbError(error);
  if (!data) throw new ApiError(404, NOT_FOUND);
}
