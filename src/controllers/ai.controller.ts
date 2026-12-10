import type { Request } from 'express';
import * as aiService from '../services/ai/ai.service.js';
import type { AuthResponse } from '../types/api.js';
import { aiChatRequest, aiPlanRequest } from '../validators/ai.validator.js';
import { uuid } from '../validators/common.validator.js';

/** POST /api/trips/:id/ai/plan */
export async function plan(req: Request, res: AuthResponse) {
  res.json(await aiService.suggestPlan(res.locals.db, res.locals.user.id, uuid.parse(req.params.id), aiPlanRequest.parse(req.body ?? {})));
}

/** POST /api/trips/:id/ai/chat */
export async function chat(req: Request, res: AuthResponse) {
  res.json(await aiService.chat(res.locals.db, res.locals.user.id, uuid.parse(req.params.id), aiChatRequest.parse(req.body)));
}
