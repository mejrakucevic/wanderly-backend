import type { Request } from 'express';
import * as balanceService from '../services/balance.service.js';
import { getRate } from '../services/fx.service.js';
import type { AuthResponse } from '../types/api.js';
import { uuid } from '../validators/common.validator.js';
import { createSettlement, rateQuery } from '../validators/expense.validator.js';

/** GET /api/trips/:id/balances */
export async function balances(req: Request, res: AuthResponse) {
  res.json(await balanceService.getBalances(res.locals.db, res.locals.user.id, uuid.parse(req.params.id)));
}

/** POST /api/trips/:id/settlements */
export async function settle(req: Request, res: AuthResponse) {
  const input = createSettlement.parse(req.body);
  res.status(201).json(await balanceService.recordSettlement(res.locals.db, res.locals.user.id, uuid.parse(req.params.id), input));
}

/** GET /api/currencies/rate?from=USD&to=EUR&date=2026-12-01, for the expense form's preview. */
export async function rate(req: Request, res: AuthResponse) {
  const { from, to, date } = rateQuery.parse(req.query);
  res.json(await getRate(res.locals.db, res.locals.user.id, from, to, date ?? new Date().toISOString().slice(0, 10)));
}
