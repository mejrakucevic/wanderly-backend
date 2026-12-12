import type { Request } from 'express';
import * as capsuleService from '../services/capsule.service.js';
import type { AuthResponse } from '../types/api.js';
import { capsuleNote, createCapsule } from '../validators/capsule.validator.js';
import { uuid } from '../validators/common.validator.js';

export async function list(req: Request, res: AuthResponse) {
  res.json(await capsuleService.listCapsules(res.locals.db, res.locals.user.id, uuid.parse(req.params.id)));
}

export async function create(req: Request, res: AuthResponse) {
  res.status(201).json(await capsuleService.createCapsule(res.locals.db, res.locals.user.id, uuid.parse(req.params.id), createCapsule.parse(req.body)));
}

export async function addNote(req: Request, res: AuthResponse) {
  res.status(201).json(await capsuleService.addNote(res.locals.db, res.locals.user.id, uuid.parse(req.params.id), uuid.parse(req.params.capsuleId), capsuleNote.parse(req.body)));
}

export async function removeNote(req: Request, res: AuthResponse) {
  await capsuleService.removeNote(res.locals.db, res.locals.user.id, uuid.parse(req.params.id), uuid.parse(req.params.capsuleId));
  res.sendStatus(204);
}

export async function remove(req: Request, res: AuthResponse) {
  await capsuleService.deleteCapsule(res.locals.db, res.locals.user.id, uuid.parse(req.params.id), uuid.parse(req.params.capsuleId));
  res.sendStatus(204);
}
