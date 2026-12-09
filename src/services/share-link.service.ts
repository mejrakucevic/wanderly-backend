import type { Db } from '../types/api.js';
import { ApiError } from '../utils/api-error.js';
import { throwIfDbError } from '../utils/database-error.js';
import { TRIP_PHOTOS_BUCKET } from '../utils/photo-path.js';
import { createSecretToken, hashSecretToken } from '../utils/secret-token.js';
import type { CreateShareLink, UpdateShareLink } from '../validators/share-link.validator.js';
import { requireTripRole } from './access.service.js';

const NOT_FOUND = 'Share link not found.';
const INVALID_LINK = 'This link is invalid or has expired.';
// The token hash never leaves the server.
const LINK_FIELDS = 'id,trip_id,label,show_plan,show_diary,expires_at,view_count,last_viewed_at,created_at';

/** Creates a public link (owner only). The secret token is returned only here, once. */
export async function createShareLink(db: Db, userId: string, tripId: string, input: CreateShareLink) {
  await requireTripRole(db, userId, tripId, 'owner');
  const token = createSecretToken();
  const { expires_in_days, ...options } = input;
  const { data, error } = await db.from('trip_share_links').insert({
    ...options,
    label: options.label ?? null,
    trip_id: tripId,
    token_hash: hashSecretToken(token),
    created_by: userId,
    expires_at: expires_in_days ? new Date(Date.now() + expires_in_days * 24 * 60 * 60 * 1000).toISOString() : null,
  }).select(LINK_FIELDS).single();
  throwIfDbError(error);
  return { ...data, token };
}

/** Links that still work, newest first, with how often they were opened. */
export async function listShareLinks(db: Db, userId: string, tripId: string) {
  await requireTripRole(db, userId, tripId, 'owner');
  const { data, error } = await db.from('trip_share_links').select(LINK_FIELDS).eq('trip_id', tripId)
    .or(`expires_at.is.null,expires_at.gt.${new Date().toISOString()}`).order('created_at', { ascending: false });
  throwIfDbError(error);
  return data;
}

export async function updateShareLink(db: Db, userId: string, tripId: string, linkId: string, input: UpdateShareLink) {
  await requireTripRole(db, userId, tripId, 'owner');
  const { data, error } = await db.from('trip_share_links').update(input).eq('id', linkId).eq('trip_id', tripId).select(LINK_FIELDS).maybeSingle();
  throwIfDbError(error);
  if (!data) throw new ApiError(404, NOT_FOUND);
  return data;
}

/** Deleting the link is how it is revoked: it stops working immediately. */
export async function deleteShareLink(db: Db, userId: string, tripId: string, linkId: string) {
  await requireTripRole(db, userId, tripId, 'owner');
  const { data, error } = await db.from('trip_share_links').delete().eq('id', linkId).eq('trip_id', tripId).select('id').maybeSingle();
  throwIfDbError(error);
  if (!data) throw new ApiError(404, NOT_FOUND);
}

type PublicTrip = { trip: { has_cover: boolean } & Record<string, unknown>; plan: unknown[] | null; diary: unknown[] | null };

/**
 * What a visitor without an account sees. The database function public_trip() builds the answer
 * field by field (no IDs, emails, costs, expenses, budget, members or non-public diary entries) and
 * counts the view. `db` is a client without a user token. The cover is served by
 * getPublicCover(), so its storage path (which contains IDs) never reaches the visitor.
 */
export async function getPublicTrip(db: Db, token: string) {
  const { data, error } = await db.rpc('public_trip', { p_token_hash: hashSecretToken(token) });
  throwIfDbError(error);
  const result = data as PublicTrip | null;
  if (!result) throw new ApiError(404, INVALID_LINK);
  const { has_cover, ...trip } = result.trip;
  return { trip: { ...trip, cover_url: has_cover ? `/api/public/trips/${token}/cover` : null }, plan: result.plan, diary: result.diary };
}

/** The cover image of a shared trip, as bytes and type. */
export async function getPublicCover(db: Db, token: string) {
  const { data: path, error } = await db.rpc('public_trip_cover', { p_token_hash: hashSecretToken(token) });
  throwIfDbError(error);
  if (!path) throw new ApiError(404, 'No cover photo.');
  const file = await db.storage.from(TRIP_PHOTOS_BUCKET).download(path);
  if (file.error || !file.data) throw new ApiError(404, 'No cover photo.');
  return { bytes: Buffer.from(await file.data.arrayBuffer()), type: file.data.type || 'image/jpeg' };
}
