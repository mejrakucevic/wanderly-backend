import type { Request } from 'express';
import { removeMyDeletedFiles } from '../services/storage-cleanup.service.js';
import type { AuthResponse } from '../types/api.js';

/** POST /api/storage/cleanup: removes my photos of deleted trips, entries and capsules. */
export async function cleanup(_req: Request, res: AuthResponse) {
  res.json({ removed: await removeMyDeletedFiles(res.locals.db) });
}
