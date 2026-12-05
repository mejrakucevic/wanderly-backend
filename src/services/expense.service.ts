import type { Db } from '../types/api.js';
import { ApiError } from '../utils/api-error.js';
import { throwIfDbError } from '../utils/database-error.js';
import type { Page } from '../validators/common.validator.js';
import type { CreateExpense, UpdateExpense } from '../validators/expense.validator.js';
import { accessibleTripIds, requireTripRecord, requireTripRole } from './access.service.js';

const NOT_FOUND = 'Expense not found.';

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

/** Editors and the owner log spending; user_id records who entered it. */
export async function createExpense(db: Db, userId: string, input: CreateExpense) {
  await requireTripRole(db, userId, input.trip_id, 'editor', 'The linked trip was not found.');
  const { data, error } = await db.from('expenses').insert({ ...input, user_id: userId }).select().single();
  throwIfDbError(error);
  return data;
}

export async function updateExpense(db: Db, userId: string, id: string, input: UpdateExpense) {
  const { record } = await requireTripRecord(db, await findExpense(db, id), userId, 'editor', NOT_FOUND);
  const { data, error } = await db.from('expenses').update(input).eq('id', id).eq('trip_id', record.trip_id).select().maybeSingle();
  throwIfDbError(error);
  if (!data) throw new ApiError(404, NOT_FOUND);
  return data;
}

export async function deleteExpense(db: Db, userId: string, id: string) {
  const { record } = await requireTripRecord(db, await findExpense(db, id), userId, 'editor', NOT_FOUND);
  const { data, error } = await db.from('expenses').delete().eq('id', id).eq('trip_id', record.trip_id).select('id').maybeSingle();
  throwIfDbError(error);
  if (!data) throw new ApiError(404, NOT_FOUND);
}
