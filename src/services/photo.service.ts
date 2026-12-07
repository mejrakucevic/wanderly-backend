import type { Db } from '../types/api.js';
import { ApiError } from '../utils/api-error.js';
import { throwIfDbError } from '../utils/database-error.js';
import { checkTripPhotoPath, TRIP_PHOTOS_BUCKET } from '../utils/photo-path.js';
import { getEntry } from './diary.service.js';

/**
 * Photos of diary entries. The app uploads the file to Storage itself (with the user's token, so
 * Storage rules apply), then registers it here. Anyone who can read the entry sees its photos; only
 * the author adds or removes them.
 */
export const MAX_PHOTOS_PER_ENTRY = 10;
const SIGNED_URL_SECONDS = 60 * 60;

/** The entry's photos in order, each with a link that works for an hour. */
export async function listPhotos(db: Db, userId: string, entryId: string) {
  await getEntry(db, userId, entryId); // 404 unless the user may read the entry
  const { data, error } = await db.from('diary_photos').select('*').eq('entry_id', entryId).order('sort_order').order('created_at');
  throwIfDbError(error);
  const rows = data ?? [];
  if (!rows.length) return [];
  const signed = await db.storage.from(TRIP_PHOTOS_BUCKET).createSignedUrls(rows.map((row) => row.storage_path), SIGNED_URL_SECONDS);
  const urls = new Map((signed.data ?? []).map((item) => [item.path, item.signedUrl]));
  return rows.map((row) => ({ ...row, url: urls.get(row.storage_path) ?? null }));
}

async function ownEntry(db: Db, userId: string, entryId: string) {
  const entry = await getEntry(db, userId, entryId);
  if (entry.user_id !== userId) throw new ApiError(403, 'Only the author can change the photos of an entry.');
  return entry;
}

export async function addPhoto(db: Db, userId: string, entryId: string, storagePath: string) {
  const entry = await ownEntry(db, userId, entryId);
  checkTripPhotoPath(storagePath, entry.trip_id, userId);
  const existing = await db.from('diary_photos').select('id,sort_order').eq('entry_id', entryId);
  throwIfDbError(existing.error);
  const rows = existing.data ?? [];
  if (rows.length >= MAX_PHOTOS_PER_ENTRY) throw new ApiError(400, `An entry can have at most ${MAX_PHOTOS_PER_ENTRY} photos.`);
  const { data, error } = await db.from('diary_photos').insert({
    entry_id: entryId,
    user_id: userId,
    storage_path: storagePath,
    sort_order: rows.reduce((max, row) => Math.max(max, row.sort_order + 1), 0),
  }).select().single();
  throwIfDbError(error);
  return data;
}

export async function deletePhoto(db: Db, userId: string, entryId: string, photoId: string) {
  await ownEntry(db, userId, entryId);
  const { data, error } = await db.from('diary_photos').delete().eq('id', photoId).eq('entry_id', entryId).eq('user_id', userId)
    .select('storage_path').maybeSingle();
  throwIfDbError(error);
  if (!data) throw new ApiError(404, 'Photo not found.');
  // The row is gone; removing the file is tidy-up, so a failure here is not an error for the user.
  await db.storage.from(TRIP_PHOTOS_BUCKET).remove([data.storage_path]);
}
