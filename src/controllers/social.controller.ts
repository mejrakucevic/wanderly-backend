import type { Request } from 'express';
import * as social from '../services/social.service.js';
import type { AuthResponse } from '../types/api.js';
import { uuid } from '../validators/common.validator.js';
import { feedQuery, peopleQuery } from '../validators/social.validator.js';

/** GET /api/feed?limit=20&before=<posted_at>&author=<user id> */
export async function feed(req: Request, res: AuthResponse) {
  res.json(await social.feed(res.locals.db, feedQuery.parse(req.query)));
}
/** GET /api/people?q= */
export async function search(req: Request, res: AuthResponse) {
  res.json(await social.searchPeople(res.locals.db, peopleQuery.parse(req.query).q));
}
/** GET /api/people/:id */
export async function person(req: Request, res: AuthResponse) {
  res.json(await social.getPerson(res.locals.db, uuid.parse(req.params.id)));
}
