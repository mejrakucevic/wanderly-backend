import type { Request, Response } from 'express';
import * as shareLinkService from '../services/share-link.service.js';
import type { AuthResponse, CreateDb } from '../types/api.js';
import { uuid } from '../validators/common.validator.js';
import { inviteToken } from '../validators/member.validator.js';
import { createShareLink, updateShareLink } from '../validators/share-link.validator.js';

const tripId = (req: Request) => uuid.parse(req.params.id);
const linkId = (req: Request) => uuid.parse(req.params.linkId);
const me = (res: AuthResponse) => res.locals.user.id;

export async function list(req: Request, res: AuthResponse) {
  res.json(await shareLinkService.listShareLinks(res.locals.db, me(res), tripId(req)));
}
export async function create(req: Request, res: AuthResponse) {
  const input = createShareLink.parse(req.body);
  res.status(201).json(await shareLinkService.createShareLink(res.locals.db, me(res), tripId(req), input));
}
export async function update(req: Request, res: AuthResponse) {
  const input = updateShareLink.parse(req.body);
  res.json(await shareLinkService.updateShareLink(res.locals.db, me(res), tripId(req), linkId(req), input));
}
export async function remove(req: Request, res: AuthResponse) {
  await shareLinkService.deleteShareLink(res.locals.db, me(res), tripId(req), linkId(req));
  res.sendStatus(204);
}

/** GET /api/public/trips/:token, without sign-in. */
export function publicTrip(createDb: CreateDb) {
  return async (req: Request, res: Response) => {
    const token = inviteToken.parse(req.params.token);
    res.json(await shareLinkService.getPublicTrip(createDb(), token));
  };
}

/** GET /api/public/trips/:token/cover, without sign-in. */
export function publicCover(createDb: CreateDb) {
  return async (req: Request, res: Response) => {
    const token = inviteToken.parse(req.params.token);
    const { bytes, type } = await shareLinkService.getPublicCover(createDb(), token);
    res.type(type).send(bytes);
  };
}
