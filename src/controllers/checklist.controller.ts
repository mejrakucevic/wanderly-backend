import type { Request } from 'express';
import * as checklistService from '../services/checklist.service.js';
import type { AuthResponse } from '../types/api.js';
import { addItems, createChecklist, updateChecklist, updateItem } from '../validators/checklist.validator.js';
import { uuid } from '../validators/common.validator.js';

const me = (res: AuthResponse) => res.locals.user.id;
const db = (res: AuthResponse) => res.locals.db;
const id = (req: Request) => uuid.parse(req.params.id);
const itemId = (req: Request) => uuid.parse(req.params.itemId);

export function templates(_req: Request, res: AuthResponse) {
  res.json(checklistService.listTemplates());
}

/** GET /api/trips/:id/checklists */
export async function listForTrip(req: Request, res: AuthResponse) {
  res.json(await checklistService.listChecklists(db(res), me(res), id(req)));
}

/** POST /api/trips/:id/checklists */
export async function create(req: Request, res: AuthResponse) {
  const input = createChecklist.parse(req.body);
  res.status(201).json(await checklistService.createChecklist(db(res), me(res), id(req), input));
}

export async function getOne(req: Request, res: AuthResponse) {
  res.json(await checklistService.getChecklist(db(res), me(res), id(req)));
}

export async function rename(req: Request, res: AuthResponse) {
  const { title } = updateChecklist.parse(req.body);
  res.json(await checklistService.renameChecklist(db(res), me(res), id(req), title));
}

export async function remove(req: Request, res: AuthResponse) {
  await checklistService.deleteChecklist(db(res), me(res), id(req));
  res.sendStatus(204);
}

export async function addListItems(req: Request, res: AuthResponse) {
  const input = addItems.parse(req.body);
  res.status(201).json(await checklistService.addItems(db(res), me(res), id(req), input));
}

export async function updateListItem(req: Request, res: AuthResponse) {
  const input = updateItem.parse(req.body);
  res.json(await checklistService.updateItem(db(res), me(res), id(req), itemId(req), input));
}

export async function removeListItem(req: Request, res: AuthResponse) {
  res.json(await checklistService.deleteItem(db(res), me(res), id(req), itemId(req)));
}

export async function reset(req: Request, res: AuthResponse) {
  res.json(await checklistService.resetChecklist(db(res), me(res), id(req)));
}
