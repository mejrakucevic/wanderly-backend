import type { Request } from 'express';
import * as updates from '../services/updates.service.js';
import type { AuthResponse } from '../types/api.js';
import { updatesQuery } from '../validators/updates.validator.js';

/** GET /api/updates?since=<ISO time>: what friends did lately in my trips. */
export async function recent(req: Request, res: AuthResponse) {
  res.json(await updates.recentUpdates(res.locals.db, updatesQuery.parse(req.query).since));
}
