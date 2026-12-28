import type { PostgrestError } from '@supabase/supabase-js';
import type { Db } from '../types/api.js';
import { ApiError } from '../utils/api-error.js';
import { throwIfDbError } from '../utils/database-error.js';
import { checkTripPhotoPath, TRIP_PHOTOS_BUCKET } from '../utils/photo-path.js';
import type { CapsuleNote, CreateCapsule } from '../validators/capsule.validator.js';
import { requireTripRole } from './access.service.js';

/**
 * Time capsules of a trip: everyone in it (viewers too) can seal one message per capsule, with an
 * optional photo. Until the opening date nobody can read them, their authors included. The database
 * functions in supabase/migrations/20261216_time_capsules.sql enforce that; the tables themselves
 * cannot be read by anyone.
 */
const LINK_SECONDS = 60 * 60;

type Note = { id: string; user_id: string; name: string | null; message: string; photo_path: string | null; created_at: string };
type Capsule = {
  id: string;
  title: string;
  opens_on: string;
  is_open: boolean;
  created_at: string;
  can_delete: boolean;
  i_added: boolean;
  authors: { user_id: string; name: string | null }[];
  /** null while the capsule is sealed. */
  notes: Note[] | null;
};

function throwIfCapsuleError(error: PostgrestError | null) {
  if (error?.code === '23505') throw new ApiError(409, 'You already sealed a message in this capsule.');
  if (error?.code === '55000') throw new ApiError(409, 'This capsule is already open.');
  if (error?.code === '22023') throw new ApiError(400, 'Choose an opening date from tomorrow up to 10 years from now.');
  if (error?.code === 'P0002') throw new ApiError(404, 'Time capsule not found.');
  throwIfDbError(error);
}

/** The trip's capsules; opened ones include their messages, with photo links that work for an hour. */
export async function listCapsules(db: Db, userId: string, tripId: string) {
  await requireTripRole(db, userId, tripId, 'viewer');
  const { data, error } = await db.rpc('list_trip_capsules', { p_trip_id: tripId });
  throwIfCapsuleError(error);
  const capsules = (data ?? []) as Capsule[];
  const paths = capsules.flatMap((capsule) => (capsule.notes ?? []).flatMap((note) => note.photo_path ?? []));
  const signed = paths.length ? await db.storage.from(TRIP_PHOTOS_BUCKET).createSignedUrls(paths, LINK_SECONDS) : null;
  const urls = new Map((signed?.data ?? []).map((item) => [item.path, item.signedUrl]));
  return capsules.map((capsule) => ({
    ...capsule,
    notes: capsule.notes?.map(({ photo_path, ...note }) => ({ ...note, has_photo: photo_path !== null, photo_url: photo_path ? urls.get(photo_path) ?? null : null })) ?? null,
  }));
}

export async function createCapsule(db: Db, userId: string, tripId: string, input: CreateCapsule) {
  await requireTripRole(db, userId, tripId, 'viewer');
  if (input.photo_path) checkTripPhotoPath(input.photo_path, tripId, userId);
  const { data, error } = await db.rpc('create_trip_capsule', {
    p_trip_id: tripId, p_title: input.title, p_opens_on: input.opens_on, p_message: input.message, p_photo_path: input.photo_path ?? null,
  });
  throwIfCapsuleError(error);
  return { id: data };
}

export async function addNote(db: Db, userId: string, tripId: string, capsuleId: string, input: CapsuleNote) {
  await requireTripRole(db, userId, tripId, 'viewer');
  if (input.photo_path) checkTripPhotoPath(input.photo_path, tripId, userId);
  const { data, error } = await db.rpc('add_capsule_note', {
    p_trip_id: tripId, p_capsule_id: capsuleId, p_message: input.message, p_photo_path: input.photo_path ?? null,
  });
  throwIfCapsuleError(error);
  return { id: data };
}

/** The row is gone; removing my file is tidy-up, so a failure here is not an error for the user. */
async function removeFile(db: Db, path: string | null) {
  if (path) await db.storage.from(TRIP_PHOTOS_BUCKET).remove([path]);
}

/** Takes my message out again, while the capsule is still sealed. */
export async function removeNote(db: Db, userId: string, tripId: string, capsuleId: string) {
  await requireTripRole(db, userId, tripId, 'viewer');
  const { data, error } = await db.rpc('remove_capsule_note', { p_trip_id: tripId, p_capsule_id: capsuleId });
  throwIfCapsuleError(error);
  await removeFile(db, data);
}

/** Deletes a capsule with everyone's messages: whoever started it, or the trip's owner. */
export async function deleteCapsule(db: Db, userId: string, tripId: string, capsuleId: string) {
  await requireTripRole(db, userId, tripId, 'viewer');
  const { data, error } = await db.rpc('delete_trip_capsule', { p_trip_id: tripId, p_capsule_id: capsuleId });
  throwIfCapsuleError(error);
  await removeFile(db, data);
}
