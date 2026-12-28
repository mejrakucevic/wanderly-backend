import { z } from 'zod';
import { currencyCode, date, expectedVersion, NOT_EMPTY_MESSAGE, notEmpty, title, uuid } from './common.validator.js';

const currency = currencyCode;
const amount = z.number().finite().positive('The amount must be more than 0.').max(10_000_000, 'An amount can be at most 10,000,000.');
const people = z.array(uuid).min(1).max(50);

/**
 * Who shares the cost. Leave out to keep the expense as the payer's own.
 * - equal:   { type: "equal", user_ids: [...] }                       everyone pays the same
 * - exact:   { type: "exact", shares: [{ user_id, amount }] }         amounts must add up to the total
 * - percent: { type: "percent", shares: [{ user_id, percent }] }      percents must add up to 100
 */
export const split = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('equal'), user_ids: people }),
  z.strictObject({ type: z.literal('exact'), shares: z.array(z.strictObject({ user_id: uuid, amount: z.number().finite().min(0) })).min(1).max(50) }),
  z.strictObject({ type: z.literal('percent'), shares: z.array(z.strictObject({ user_id: uuid, percent: z.number().finite().min(0).max(100) })).min(1).max(50) }),
]).refine((value) => {
  const ids = value.type === 'equal' ? value.user_ids : value.shares.map((share) => share.user_id);
  return new Set(ids).size === ids.length;
}, 'Each person can appear only once in a split.');

const expenseFields = {
  title,
  amount,
  // Defaults to the trip currency.
  currency: currency.optional(),
  category: z.enum(['accommodation', 'transport', 'food', 'activities', 'other']),
  expense_date: date,
  // Defaults to you.
  paid_by: uuid.optional(),
  split: split.optional(),
  // Units of the trip currency for 1 unit of the expense currency (e.g. your card's rate). Otherwise looked up.
  exchange_rate: z.number().finite().positive().max(1_000_000).optional(),
};
export const createExpense = z.strictObject({ trip_id: uuid, ...expenseFields });
// The trip can't change after creation; move an expense by deleting and re-adding it.
export const updateExpense = z.strictObject(expenseFields).partial().extend(expectedVersion).refine(notEmpty, NOT_EMPTY_MESSAGE);

// "Ana paid Marko back": from defaults to you.
export const createSettlement = z.strictObject({
  from_user_id: uuid.optional(),
  to_user_id: uuid,
  amount,
  currency: currency.optional(),
  date: date.optional(),
});
export const rateQuery = z.object({ from: currency, to: currency, date: date.optional() });

export type Split = z.infer<typeof split>;
export type CreateExpense = z.infer<typeof createExpense>;
export type UpdateExpense = z.infer<typeof updateExpense>;
export type CreateSettlement = z.infer<typeof createSettlement>;
