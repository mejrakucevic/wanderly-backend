import type { Db } from '../types/api.js';
import { ApiError } from '../utils/api-error.js';
import { throwIfDbError } from '../utils/database-error.js';
import { newVersion, notUpdated } from '../utils/version.js';
import type { Page } from '../validators/common.validator.js';
import type { CreateDiary, UpdateDiary } from '../validators/diary.validator.js';
import { accessibleTripIds, getTripAccess, requireTripRole } from './access.service.js';
import { requireOwnedLocation } from './ownership.service.js';
import { removeMyDeletedFiles } from './storage-cleanup.service.js';

const NOT_FOUND = 'Diary entry not found.';
const FEED_NEEDS_PUBLIC = 'Only public entries can be posted to the feed. Set "Who can read it" to Public.';

/**
 * Turns `in_feed` into `posted_at`: posting needs a public entry and keeps the first posting time;
 * taking it off, or making the entry less than public, removes it from the feed. (The database
 * enforces the same: posted_at only on public entries.)
 */
function feedChange(input: { in_feed?: boolean; visibility?: string }, current?: { visibility: string; posted_at: string | null }) {
  const visibility = input.visibility ?? current?.visibility ?? 'private';
  if (input.in_feed === true) {
    if (visibility !== 'public') throw new ApiError(400, FEED_NEEDS_PUBLIC);
    return { posted_at: current?.posted_at ?? new Date().toISOString() };
  }
  if (input.in_feed === false || visibility !== 'public') return { posted_at: null };
  return {};
}
const LINKED_TRIP_NOT_FOUND = 'The linked trip was not found.';

/**
 * The diary is personal: everyone writes their own entries, which stay private unless the
 * author sets visibility to "trip" or "public" (public entries also appear on share links). Only the author can change or delete an entry.
 */
export async function listEntries(db: Db, userId: string, { limit, offset }: Page, tripId?: string) {
  let query = db.from('diary_entries').select('*');
  if (tripId) {
    await requireTripRole(db, userId, tripId, 'viewer');
    query = query.eq('trip_id', tripId).or(`user_id.eq.${userId},visibility.in.(trip,public)`);
  } else {
    const tripIds = await accessibleTripIds(db, userId);
    query = tripIds.length
      ? query.or(`user_id.eq.${userId},and(visibility.in.(trip,public),trip_id.in.(${tripIds.join(',')}))`)
      : query.eq('user_id', userId);
  }
  const { data, error } = await query.order('entry_date', { ascending: false }).order('id').range(offset, offset + limit - 1);
  throwIfDbError(error);
  return data;
}

export async function getEntry(db: Db, userId: string, id: string) {
  const { data, error } = await db.from('diary_entries').select('*').eq('id', id).maybeSingle();
  throwIfDbError(error);
  if (!data) throw new ApiError(404, NOT_FOUND);
  if (data.user_id === userId) return data;
  // Another member's entry: only when shared with the trip and the user is still in the trip.
  if ((data.visibility === 'trip' || data.visibility === 'public') && (await getTripAccess(db, userId, data.trip_id))) return data;
  throw new ApiError(404, NOT_FOUND);
}

/** Any member, viewers included, can keep a diary for the trip. */
export async function createEntry(db: Db, userId: string, input: CreateDiary) {
  await requireTripRole(db, userId, input.trip_id, 'viewer', LINKED_TRIP_NOT_FOUND);
  if (input.location_id) await requireOwnedLocation(db, userId, input.location_id);
  const { in_feed: _inFeed, ...fields } = input;
  const { data, error } = await db.from('diary_entries').insert({ ...fields, ...feedChange(input), user_id: userId }).select().single();
  throwIfDbError(error);
  return data;
}

export async function updateEntry(db: Db, userId: string, id: string, { expected_updated_at: expected, ...input }: UpdateDiary) {
  if (input.trip_id) {
    await requireTripRole(db, userId, input.trip_id, 'viewer', LINKED_TRIP_NOT_FOUND);
    // Photos are stored in the trip's folder, which only that trip's people can open: moving the
    // entry would leave them unreadable for the new trip and break adding more.
    const current = await db.from('diary_entries').select('trip_id').eq('id', id).eq('user_id', userId).maybeSingle();
    throwIfDbError(current.error);
    if (!current.data) throw new ApiError(404, NOT_FOUND);
    if (current.data.trip_id !== input.trip_id) {
      const photos = await db.from('diary_photos').select('id').eq('entry_id', id).limit(1);
      throwIfDbError(photos.error);
      if (photos.data?.length) throw new ApiError(409, 'An entry with photos can’t move to another trip. Remove its photos first, or write a new entry there.');
    }
  }
  if (input.location_id) await requireOwnedLocation(db, userId, input.location_id);
  const { in_feed: _inFeed, ...fields } = input;
  let feed = {};
  if (input.in_feed !== undefined || input.visibility !== undefined) {
    const current = await db.from('diary_entries').select('visibility,posted_at').eq('id', id).eq('user_id', userId).maybeSingle();
    throwIfDbError(current.error);
    if (!current.data) throw new ApiError(404, NOT_FOUND);
    feed = feedChange(input, current.data);
  }
  let query = db.from('diary_entries').update({ ...fields, ...feed, ...newVersion() }).eq('id', id).eq('user_id', userId);
  if (expected) query = query.eq('updated_at', expected);
  const { data, error } = await query.select().maybeSingle();
  throwIfDbError(error);
  if (!data) {
    // Nothing changed: either the entry is gone (404) or someone saved a newer version first (409).
    const still = expected ? await db.from('diary_entries').select('id').eq('id', id).eq('user_id', userId).maybeSingle() : null;
    throw notUpdated(still?.data ? expected : undefined, NOT_FOUND);
  }
  return data;
}

export async function deleteEntry(db: Db, userId: string, id: string) {
  const { data, error } = await db.from('diary_entries').delete().eq('id', id).eq('user_id', userId).select('id').maybeSingle();
  throwIfDbError(error);
  if (!data) throw new ApiError(404, NOT_FOUND);
  await removeMyDeletedFiles(db); // the entry's photos (only the author adds them)
}
