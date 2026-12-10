import type { Db } from '../types/api.js';
import { ApiError } from '../utils/api-error.js';
import { throwIfDbError } from '../utils/database-error.js';
import { currencyDigits, fromMinor } from '../utils/money.js';
import type { CreateSettlement } from '../validators/expense.validator.js';
import { requireTripRole, tripParticipantIds } from './access.service.js';
import { createSettlementExpense, type Share } from './expense.service.js';

type Person = { paid: number; share: number; balance: number };

/**
 * Who paid what, what each person's share was, and who owes whom, in the trip currency.
 * balance > 0: others owe this person. balance < 0: this person owes others.
 */
export async function getBalances(db: Db, userId: string, tripId: string) {
  const { trip } = await requireTripRole(db, userId, tripId, 'viewer');
  const factor = 10 ** currencyDigits(trip.currency);
  const minor = (value: number) => Math.round(value * factor);
  const people = new Map<string, Person>();
  const person = (id: string) => {
    if (!people.has(id)) people.set(id, { paid: 0, share: 0, balance: 0 });
    return people.get(id) as Person;
  };
  for (const id of await tripParticipantIds(db, trip)) person(id);

  const { data: expenses, error } = await db.from('expenses').select('*').eq('trip_id', tripId);
  throwIfDbError(error);
  let totalSpent = 0;
  for (const expense of expenses ?? []) {
    const payer = expense.paid_by ?? expense.user_id;
    const total = minor(Number(expense.amount_in_base ?? expense.amount));
    const stored = Array.isArray(expense.shares) ? expense.shares as Share[] : [];
    // Rows from before splitting existed belong entirely to whoever paid.
    const shares = stored.length ? stored.map((share) => ({ id: share.user_id, value: minor(share.amount_in_base) })) : [{ id: payer, value: total }];
    person(payer).balance += total;
    for (const share of shares) person(share.id).balance -= share.value;
    if (!expense.is_settlement) {
      totalSpent += total;
      person(payer).paid += total;
      for (const share of shares) person(share.id).share += share.value;
    }
  }

  // Emails come from the members list (the database function), as auth.users isn't readable.
  const members = await db.rpc('list_trip_members', { p_trip_id: tripId });
  throwIfDbError(members.error);
  const emails = new Map((members.data ?? []).map((m) => [m.user_id, m.email]));
  const money = (value: number) => fromMinor(value, trip.currency);
  return {
    currency: trip.currency,
    total_spent: money(totalSpent),
    members: [...people].map(([id, values]) => ({
      user_id: id,
      email: emails.get(id) ?? null, // null: no longer in the trip, or the account was deleted
      paid: money(values.paid),
      share: money(values.share),
      balance: money(values.balance),
    })),
    settle_up: settleUp(people).map(({ from, to, amount }) => ({
      from_user_id: from, from_email: emails.get(from) ?? null, to_user_id: to, to_email: emails.get(to) ?? null, amount: money(amount),
    })),
  };
}

/**
 * Suggests few payments that settle everything: the person who owes the most pays the person
 * who is owed the most, until everyone is at zero (greedy; close to optimal for small groups).
 */
function settleUp(people: Map<string, Person>) {
  const debtors = [...people].filter(([, p]) => p.balance < 0).map(([id, p]) => ({ id, left: -p.balance }));
  const creditors = [...people].filter(([, p]) => p.balance > 0).map(([id, p]) => ({ id, left: p.balance }));
  const payments: { from: string; to: string; amount: number }[] = [];
  const largestFirst = (a: { left: number }, b: { left: number }) => b.left - a.left;
  while (debtors.length && creditors.length) {
    debtors.sort(largestFirst);
    creditors.sort(largestFirst);
    const debtor = debtors[0];
    const creditor = creditors[0];
    const amount = Math.min(debtor.left, creditor.left);
    payments.push({ from: debtor.id, to: creditor.id, amount });
    debtor.left -= amount;
    creditor.left -= amount;
    if (debtor.left === 0) debtors.shift();
    if (creditor.left === 0) creditors.shift();
  }
  return payments;
}

/** Anyone in the trip can record a payment they made or received; editors and the owner can record any. */
export async function recordSettlement(db: Db, userId: string, tripId: string, input: CreateSettlement) {
  const { trip, role } = await requireTripRole(db, userId, tripId, 'viewer');
  const from = input.from_user_id ?? userId;
  if (from === input.to_user_id) throw new ApiError(400, 'A payment needs two different people.');
  if (role === 'viewer' && userId !== from && userId !== input.to_user_id) {
    throw new ApiError(403, 'Viewers can only record payments they made or received.');
  }
  return createSettlementExpense(db, trip, userId, {
    from,
    to: input.to_user_id,
    amount: input.amount,
    currency: input.currency ?? trip.currency,
    date: input.date ?? new Date().toISOString().slice(0, 10),
  });
}
