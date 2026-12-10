import type { Db } from '../types/api.js';
import { ApiError } from '../utils/api-error.js';
import { throwIfDbError } from '../utils/database-error.js';
import { TRIP_PHOTOS_BUCKET } from '../utils/photo-path.js';
import type { FeedQuery } from '../validators/social.validator.js';

/**
 * The Wanderly feed and people search (ported from the web backend). Only what an author posted on
 * purpose is shown: public diary entries posted to the feed, with their name, photo and bio. People
 * can be found only once they have posted. The database functions in
 * supabase/migrations/20261214_feed.sql return only these fields: never emails, trips or other
 * entries.
 */
const NOT_FOUND = 'This person has no public posts.';
const LINK_SECONDS = 60 * 60;

type PersonRow = { id: string; full_name: string | null; username: string | null; avatar_path: string | null };

/** Signed links for files in a private bucket; the Storage rules decide what may be signed. */
async function signAll(db: Db, bucket: string, paths: string[]) {
  const unique = [...new Set(paths.filter(Boolean))];
  if (!unique.length) return new Map<string, string>();
  const { data } = await db.storage.from(bucket).createSignedUrls(unique, LINK_SECONDS);
  const links = new Map<string, string>();
  for (const item of data ?? []) if (item.path && item.signedUrl) links.set(item.path, item.signedUrl);
  return links;
}

/** What others see of a person. Without a name on their profile: "Wanderly traveler". */
function person(row: PersonRow, avatars: Map<string, string>) {
  return {
    id: row.id,
    name: row.full_name?.trim() || (row.username ? `@${row.username}` : 'Wanderly traveler'),
    username: row.username ?? null,
    avatar_url: row.avatar_path ? avatars.get(row.avatar_path) ?? null : null,
  };
}

/** Posts, newest first: the feed, or one person's posts with `author`. */
export async function feed(db: Db, { limit, before, author }: FeedQuery) {
  const { data, error } = await db.rpc('feed_posts', { p_limit: limit, p_before: before ?? null, p_author: author ?? null });
  throwIfDbError(error);
  const posts = data ?? [];
  if (!posts.length) return [];
  const photos = await db.rpc('feed_photos', { p_entry_ids: posts.map((post) => post.id) });
  throwIfDbError(photos.error);
  const [avatarLinks, photoLinks] = await Promise.all([
    signAll(db, 'avatars', posts.map((post) => post.author_avatar_path ?? '')),
    signAll(db, TRIP_PHOTOS_BUCKET, (photos.data ?? []).map((photo) => photo.storage_path)),
  ]);
  return posts.map((post) => ({
    id: post.id,
    title: post.title,
    content: post.content,
    entry_date: post.entry_date,
    place: post.place,
    posted_at: post.posted_at,
    mine: post.mine,
    author: person({ id: post.author_id, full_name: post.author_full_name, username: post.author_username, avatar_path: post.author_avatar_path }, avatarLinks),
    photos: (photos.data ?? []).filter((photo) => photo.entry_id === post.id).map((photo) => ({ id: photo.id, url: photoLinks.get(photo.storage_path) ?? null })),
  }));
}

/** People who have posted, by name or username (at most 20). */
export async function searchPeople(db: Db, q: string) {
  const { data, error } = await db.rpc('search_people', { p_query: q });
  throwIfDbError(error);
  const rows = data ?? [];
  const avatars = await signAll(db, 'avatars', rows.map((row) => row.avatar_path ?? ''));
  return rows.map((row) => ({ ...person(row, avatars), posts: Number(row.posts) }));
}

/** A person's public profile: only once they have posted (or when it is me). */
export async function getPerson(db: Db, id: string) {
  const { data, error } = await db.rpc('public_person', { p_id: id });
  throwIfDbError(error);
  const row = data?.[0];
  if (!row) throw new ApiError(404, NOT_FOUND);
  const avatars = await signAll(db, 'avatars', [row.avatar_path ?? '']);
  return { ...person(row, avatars), bio: row.bio ?? null, posts: Number(row.posts) };
}
