import type { Database } from '../types/database.js';
import type { Db } from '../types/api.js';
import { ApiError } from '../utils/api-error.js';
import { throwIfDbError } from '../utils/database-error.js';

/**
 * Trip access rules, used by every service that touches trip data (ported from the web backend):
 * - owner (trips.user_id): everything, including members, invites and deleting the trip
 * - editor: read, and create/change/delete plan items and expenses
 * - viewer: read only (plus their own diary entries)
 * Someone who is not in the trip gets 404, so they cannot even learn that it exists.
 * The database enforces the same rules with RLS (supabase/migrations/20261204_trip_members.sql);
 * the API checks them too, so it never relies on RLS alone.
 */
export type TripRole = 'owner' | 'editor' | 'viewer';
type TripRow = Database['public']['Tables']['trips']['Row'];

const RANK: Record<TripRole, number> = { viewer: 1, editor: 2, owner: 3 };
const FORBIDDEN = 'Your role in this trip does not allow this action.';

/** The trip and the user's role in it, or null when the user is not in the trip. */
export async function getTripAccess(db: Db, userId: string, tripId: string): Promise<{ trip: TripRow; role: TripRole } | null> {
  const { data: trip, error } = await db.from('trips').select('*').eq('id', tripId).maybeSingle();
  throwIfDbError(error);
  if (!trip) return null;
  if (trip.user_id === userId) return { trip, role: 'owner' };
  const member = await db.from('trip_members').select('role').eq('trip_id', tripId).eq('user_id', userId).maybeSingle();
  throwIfDbError(member.error);
  return member.data ? { trip, role: member.data.role as TripRole } : null;
}

/** Throws 404 for people outside the trip and 403 for members whose role is too low. */
export async function requireTripRole(db: Db, userId: string, tripId: string, minimum: TripRole, notFound = 'Trip not found.') {
  const access = await getTripAccess(db, userId, tripId);
  if (!access) throw new ApiError(404, notFound);
  if (RANK[access.role] < RANK[minimum]) throw new ApiError(403, FORBIDDEN);
  return access;
}

/** Same check for a row that belongs to a trip (plan item, expense); a missing row is a 404. */
export async function requireTripRecord<T extends { trip_id: string }>(db: Db, record: T | null, userId: string, minimum: TripRole, notFound: string) {
  if (!record) throw new ApiError(404, notFound);
  const access = await getTripAccess(db, userId, record.trip_id);
  if (!access) throw new ApiError(404, notFound);
  if (RANK[access.role] < RANK[minimum]) throw new ApiError(403, FORBIDDEN);
  return { record, ...access };
}

/** Trips the user is a member of (not owner), with their role. */
export async function memberships(db: Db, userId: string) {
  const { data, error } = await db.from('trip_members').select('trip_id,role').eq('user_id', userId);
  throwIfDbError(error);
  return new Map((data ?? []).map((row) => [row.trip_id, row.role as TripRole]));
}

/** IDs of every trip the user owns or is a member of. */
export async function accessibleTripIds(db: Db, userId: string) {
  const owned = await db.from('trips').select('id').eq('user_id', userId);
  throwIfDbError(owned.error);
  return [...(owned.data ?? []).map((row) => row.id), ...(await memberships(db, userId)).keys()];
}

/** API shape of a trip: the stored fields plus the caller's role, so the app knows which buttons to show. */
export function withRole<T extends object>(trip: T, role: TripRole) {
  return { ...trip, role };
}

/** User IDs of everyone in the trip right now: the owner and all members. */
export async function tripParticipantIds(db: Db, trip: { id: string; user_id: string }) {
  const { data, error } = await db.from('trip_members').select('user_id').eq('trip_id', trip.id);
  throwIfDbError(error);
  return [trip.user_id, ...(data ?? []).map((row) => row.user_id)];
}
