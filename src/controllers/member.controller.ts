import type { Request } from 'express';
import * as memberService from '../services/member.service.js';
import type { AuthResponse } from '../types/api.js';
import { uuid } from '../validators/common.validator.js';
import { createInvite, inviteToken, updateMember } from '../validators/member.validator.js';

const tripId = (req: Request) => uuid.parse(req.params.id);
const me = (res: AuthResponse) => res.locals.user.id;

export async function list(req: Request, res: AuthResponse) {
  res.json(await memberService.listMembers(res.locals.db, me(res), tripId(req)));
}

export async function updateRole(req: Request, res: AuthResponse) {
  const { role } = updateMember.parse(req.body);
  res.json(await memberService.updateMemberRole(res.locals.db, me(res), tripId(req), uuid.parse(req.params.userId), role));
}

export async function remove(req: Request, res: AuthResponse) {
  await memberService.removeMember(res.locals.db, me(res), tripId(req), uuid.parse(req.params.userId));
  res.sendStatus(204);
}

export async function listInvites(req: Request, res: AuthResponse) {
  res.json(await memberService.listInvites(res.locals.db, me(res), tripId(req)));
}

export async function createInviteLink(req: Request, res: AuthResponse) {
  const input = createInvite.parse(req.body);
  res.status(201).json(await memberService.createInvite(res.locals.db, me(res), tripId(req), input));
}

export async function revokeInvite(req: Request, res: AuthResponse) {
  await memberService.revokeInvite(res.locals.db, me(res), tripId(req), uuid.parse(req.params.inviteId));
  res.sendStatus(204);
}

export async function previewInvite(req: Request, res: AuthResponse) {
  res.json(await memberService.previewInvite(res.locals.db, inviteToken.parse(req.params.token)));
}

export async function acceptInvite(req: Request, res: AuthResponse) {
  res.json(await memberService.acceptInvite(res.locals.db, me(res), inviteToken.parse(req.params.token)));
}
