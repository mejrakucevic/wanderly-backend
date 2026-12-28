import type { Database } from '../types/database.js';
import type { Db } from '../types/api.js';
import { ApiError } from '../utils/api-error.js';
import { throwIfDbError } from '../utils/database-error.js';
import { newVersion, notUpdated } from '../utils/version.js';
import { allocate, currencyDigits, fromMinor, toMinor } from '../utils/money.js';
import type { Page } from '../validators/common.validator.js';
import type { CreateExpense, Split, UpdateExpense } from '../validators/expense.validator.js';
import { accessibleTripIds, requireTripRecord, requireTripRole, tripParticipantIds } from './access.service.js';
import { getRate, type RateResult } from './fx.service.js';

/**
 * Spending of a trip (ported from the web backend). An expense can be in any currency and split
 * between people in the trip; each part is worked out in whole cents so the parts always add up,
 * and the rate to the trip currency is frozen when the expense is saved.
 */
const NOT_FOUND = 'Expense not found.';

type ExpenseRow = Database['public']['Tables']['expenses']['Row'];
type TripInfo = { id: string; user_id: string; currency: string };
export type Share = { user_id: string; amount: number; amount_in_base: number; percent: number | null };
type PriceInput = { amount: number; currency: string; date: string; paidBy: string; split: Split; manualRate?: number };

/** Every person named in a new payer or split must be in the trip right now. */
async function requireParticipants(db: Db, trip: TripInfo, userIds: string[]) {
  const participants = new Set(await tripParticipantIds(db, trip));
  if (userIds.some((id) => !participants.has(id))) throw new ApiError(400, 'Everyone in a split must be a member of the trip.');
}

const sharesOf = (row: Pick<ExpenseRow, 'shares'>) => (Array.isArray(row.shares) ? row.shares as Share[] : []);

/** The split an expense already has, so a changed amount can be split the same way again. */
export function existingSplit(existing: ExpenseRow, amountChanged: boolean): Split {
  const payer = existing.paid_by ?? existing.user_id;
  const shares = sharesOf(existing);
  if (!shares.length) return { type: 'equal', user_ids: [payer] }; // rows from before splitting existed
  if (existing.split_type === 'percent') {
    return { type: 'percent', shares: shares.map((share) => ({ user_id: share.user_id, percent: share.percent ?? 0 })) };
  }
  if (existing.split_type === 'exact') {
    if (amountChanged) throw new ApiError(400, 'Send the split again: exact amounts must add up to the new total.');
    return { type: 'exact', shares: shares.map((share) => ({ user_id: share.user_id, amount: share.amount })) };
  }
  return { type: 'equal', user_ids: shares.map((share) => share.user_id) };
}

/**
 * Works out each person's share (in whole cents, so it always adds up exactly), converts the
 * total into the trip currency with the rate of the expense date, and freezes that rate.
 */
async function price(db: Db, userId: string, trip: TripInfo, { amount, currency, date, paidBy, split, manualRate }: PriceInput) {
  const total = toMinor(amount, currency);
  let weights: number[];
  let userIds: string[];
  let percents: (number | null)[];
  if (split.type === 'equal') {
    userIds = split.user_ids;
    weights = userIds.map(() => 1);
    percents = userIds.map(() => null);
  } else if (split.type === 'percent') {
    userIds = split.shares.map((share) => share.user_id);
    percents = split.shares.map((share) => share.percent);
    if (Math.abs(percents.reduce((a: number, b) => a + (b ?? 0), 0) - 100) > 0.001) throw new ApiError(400, 'Percentages must add up to 100.');
    weights = percents as number[];
  } else {
    userIds = split.shares.map((share) => share.user_id);
    weights = split.shares.map((share) => toMinor(share.amount, currency));
    percents = userIds.map(() => null);
    if (weights.reduce((a, b) => a + b, 0) !== total) throw new ApiError(400, `The split amounts must add up to ${amount} ${currency}.`);
  }
  const shareMinor = split.type === 'exact' ? weights : allocate(total, weights);

  const base = trip.currency;
  const fx: RateResult = currency === base
    ? { rate: 1, rate_date: date, source: 'same' }
    : manualRate ? { rate: manualRate, rate_date: date, source: 'manual' } : await getRate(db, userId, currency, base, date);
  const baseTotal = Math.round(fromMinor(total, currency) * fx.rate * 10 ** currencyDigits(base));
  const baseShares = allocate(baseTotal, shareMinor.some((part) => part > 0) ? shareMinor : shareMinor.map(() => 1));

  const shares: Share[] = userIds.map((user_id, index) => ({
    user_id,
    amount: fromMinor(shareMinor[index], currency),
    amount_in_base: fromMinor(baseShares[index], base),
    percent: percents[index],
  }));
  return {
    amount: fromMinor(total, currency),
    currency,
    paid_by: paidBy,
    split_type: split.type,
    shares,
    amount_in_base: fromMinor(baseTotal, base),
    fx_base: base,
    fx_rate: fx.rate,
    fx_rate_date: fx.rate_date,
    fx_source: fx.source,
  };
}

async function findExpense(db: Db, id: string) {
  const { data, error } = await db.from('expenses').select('*').eq('id', id).maybeSingle();
  throwIfDbError(error);
  return data;
}

/** Spending of one trip, or of every trip I'm in. Every member sees the trip's spending. */
export async function listExpenses(db: Db, userId: string, { limit, offset }: Page, tripId?: string) {
  if (tripId) await requireTripRole(db, userId, tripId, 'viewer');
  const tripIds = tripId ? [tripId] : await accessibleTripIds(db, userId);
  if (!tripIds.length) return [];
  const { data, error } = await db.from('expenses').select('*').in('trip_id', tripIds)
    .order('expense_date', { ascending: false }).order('created_at', { ascending: false }).order('id')
    .range(offset, offset + limit - 1);
  throwIfDbError(error);
  return data;
}

export async function getExpense(db: Db, userId: string, id: string) {
  return (await requireTripRecord(db, await findExpense(db, id), userId, 'viewer', NOT_FOUND)).record;
}

const splitIds = (split: Split) => (split.type === 'equal' ? split.user_ids : split.shares.map((share) => share.user_id));

/** Editors and the owner log spending; user_id records who entered it, paid_by who paid. */
export async function createExpense(db: Db, userId: string, input: CreateExpense) {
  const { trip } = await requireTripRole(db, userId, input.trip_id, 'editor', 'The linked trip was not found.');
  const { split, paid_by, exchange_rate, currency, trip_id, ...rest } = input;
  const paidBy = paid_by ?? userId;
  const chosenSplit: Split = split ?? { type: 'equal', user_ids: [paidBy] };
  await requireParticipants(db, trip, [paidBy, ...splitIds(chosenSplit)]);
  const priced = await price(db, userId, trip, {
    amount: input.amount, currency: currency ?? trip.currency, date: input.expense_date, paidBy, split: chosenSplit, manualRate: exchange_rate,
  });
  const { data, error } = await db.from('expenses').insert({ ...rest, ...priced, trip_id, user_id: userId }).select().single();
  throwIfDbError(error);
  return data;
}

export async function updateExpense(db: Db, userId: string, id: string, { expected_updated_at: expected, ...input }: UpdateExpense) {
  const { record: existing, trip } = await requireTripRecord(db, await findExpense(db, id), userId, 'editor', NOT_FOUND);
  if (existing.is_settlement) throw new ApiError(400, 'A payment between people can’t be edited; delete it and record it again.');
  const { split, paid_by, exchange_rate, currency, amount, expense_date, ...plain } = input;
  const moneyChanged = [split, paid_by, exchange_rate, currency, amount, expense_date].some((value) => value !== undefined);
  let priced = {};
  if (moneyChanged) {
    const newIds = [...(paid_by ? [paid_by] : []), ...(split ? splitIds(split) : [])];
    if (newIds.length) await requireParticipants(db, trip, newIds);
    const amountChanged = (amount !== undefined && amount !== Number(existing.amount)) || (currency !== undefined && currency !== existing.currency);
    priced = await price(db, userId, trip, {
      amount: amount ?? Number(existing.amount),
      currency: currency ?? existing.currency ?? trip.currency,
      date: expense_date ?? existing.expense_date,
      paidBy: paid_by ?? existing.paid_by ?? existing.user_id,
      split: split ?? existingSplit(existing, amountChanged),
      // A rate typed in earlier stays, unless the currency changes or a new one is sent.
      manualRate: exchange_rate ?? (existing.fx_source === 'manual' && currency === undefined ? Number(existing.fx_rate) : undefined),
    });
  }
  let query = db.from('expenses').update({ ...plain, ...(expense_date ? { expense_date } : {}), ...priced, ...newVersion() })
    .eq('id', id).eq('trip_id', existing.trip_id);
  if (expected) query = query.eq('updated_at', expected);
  const { data, error } = await query.select().maybeSingle();
  throwIfDbError(error);
  if (!data) throw notUpdated(expected, NOT_FOUND);
  return data;
}

export async function deleteExpense(db: Db, userId: string, id: string) {
  const { record } = await requireTripRecord(db, await findExpense(db, id), userId, 'editor', NOT_FOUND);
  const { data, error } = await db.from('expenses').delete().eq('id', id).eq('trip_id', record.trip_id).select('id').maybeSingle();
  throwIfDbError(error);
  if (!data) throw new ApiError(404, NOT_FOUND);
}

/** Records a payment between two people in the trip ("Ana paid Marko back 20 EUR"). */
export async function createSettlementExpense(db: Db, trip: TripInfo, enteredBy: string, input: { from: string; to: string; amount: number; currency: string; date: string }) {
  await requireParticipants(db, trip, [input.from, input.to]);
  const priced = await price(db, enteredBy, trip, {
    amount: input.amount, currency: input.currency, date: input.date, paidBy: input.from,
    split: { type: 'exact', shares: [{ user_id: input.to, amount: input.amount }] },
  });
  const { data, error } = await db.from('expenses').insert({
    ...priced, trip_id: trip.id, user_id: enteredBy, title: 'Settlement', category: 'other', expense_date: input.date, is_settlement: true,
  }).select().single();
  throwIfDbError(error);
  return data;
}

/**
 * When the trip currency changes, every expense is converted again into the new currency: this
 * works out the new prices (`trip` already has the new currency) without saving anything, so the
 * caller can stop before any change when a rate is missing. Old rows without a currency were in the
 * old trip currency. Splits stay the same; rates typed in by hand no longer fit and are looked up.
 */
export async function planTripRepricing(db: Db, userId: string, trip: TripInfo, oldCurrency: string) {
  const { data, error } = await db.from('expenses').select('*').eq('trip_id', trip.id);
  throwIfDbError(error);
  const plan: { id: string; priced: Awaited<ReturnType<typeof price>> }[] = [];
  for (const expense of data ?? []) {
    const priced = await price(db, userId, trip, {
      amount: Number(expense.amount),
      currency: expense.currency ?? oldCurrency,
      date: expense.expense_date,
      paidBy: expense.paid_by ?? expense.user_id,
      split: existingSplit(expense, false),
    });
    plan.push({ id: expense.id, priced });
  }
  return plan;
}
