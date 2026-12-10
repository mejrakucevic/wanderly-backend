import type { Request } from 'express';
import { z } from 'zod';
import * as photoService from '../services/photo.service.js';
import type { AuthResponse } from '../types/api.js';
import { uuid } from '../validators/common.validator.js';

export const addPhotoBody = z.strictObject({ storage_path: z.string().min(1).max(300) });

export async function list(req: Request, res: AuthResponse) {
  res.json(await photoService.listPhotos(res.locals.db, res.locals.user.id, uuid.parse(req.params.id)));
}

export async function add(req: Request, res: AuthResponse) {
  const { storage_path } = addPhotoBody.parse(req.body);
  res.status(201).json(await photoService.addPhoto(res.locals.db, res.locals.user.id, uuid.parse(req.params.id), storage_path));
}

export async function remove(req: Request, res: AuthResponse) {
  await photoService.deletePhoto(res.locals.db, res.locals.user.id, uuid.parse(req.params.id), uuid.parse(req.params.photoId));
  res.sendStatus(204);
}
