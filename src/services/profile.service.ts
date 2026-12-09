import type { Db } from '../types/api.js';
import { ApiError } from '../utils/api-error.js';
import { throwIfDbError } from '../utils/database-error.js';
import type { UpdateProfile } from '../validators/profile.validator.js';

export async function getProfile(db: Db, userId: string) {
  const { data, error } = await db.from('profiles').select('*').eq('id', userId).maybeSingle();
  throwIfDbError(error);
  return data;
}

/** A profile photo lives in the user's own folder of the "avatars" bucket: "<user id>/<file>". */
const AVATAR_FILE = /^[A-Za-z0-9_-]{1,100}\.(jpg|jpeg|png|webp)$/;

export async function updateProfile(db: Db, userId: string, input: UpdateProfile) {
  if (input.avatar_path) {
    const [folder, file, ...rest] = input.avatar_path.split('/');
    if (folder !== userId || !file || rest.length > 0 || !AVATAR_FILE.test(file)) {
      throw new ApiError(400, 'The profile photo must be a file in your own avatars folder.');
    }
  }
  const { data, error } = await db.from('profiles').upsert({ ...input, id: userId }, { onConflict: 'id' }).select().single();
  // Usernames are unique (profiles_username_unique); the only other unique key is the ID.
  if (error?.code === '23505') throw new ApiError(409, 'This username is taken.');
  throwIfDbError(error);
  return data;
}
