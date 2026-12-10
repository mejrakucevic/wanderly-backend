import assert from 'node:assert/strict';
import test from 'node:test';
import { hostedDb, migration, users } from './helpers/hosted-db.mjs';

// Runs the sharing and group-expenses migrations and checks payments by viewers and the rate cache.
const tripId = '00000000-0000-4000-8000-000000000101';

test('group expenses migration: viewers record their own paybacks; rates stay per user', async (t) => {
  const { db, rows, as } = await hostedDb();
  try {
    await db.exec(await migration('20261204_trip_members.sql'));
    await db.exec(`
      insert into public.trips (id, user_id, title, destination, start_date, end_date) values ('${tripId}', '${users.alice}', 'Rome', 'Rome', '2027-06-01', '2027-06-05');
      insert into public.trip_members (trip_id, user_id, role) values ('${tripId}', '${users.carol}', 'viewer');
    `);
    const settlement = (from, to) => db.query(
      `insert into public.expenses (trip_id, user_id, title, amount, category, paid_by, shares, is_settlement) values ($1, auth.uid(), 'Settlement', 5, 'other', $2, $3::jsonb, true)`,
      [tripId, users[from], JSON.stringify([{ user_id: users[to], amount: 5, amount_in_base: 5, percent: null }])],
    );

    await t.test('applies cleanly twice', async () => {
      const sql = await migration('20261212_group_expenses.sql');
      await db.exec(sql);
      await db.exec(sql);
    });

    await t.test('a viewer records payments she made or received, nothing else', async () => {
      await as('carol');
      await settlement('carol', 'alice');
      await settlement('alice', 'carol');
      await assert.rejects(settlement('alice', 'bob'), { code: '42501' });
      await assert.rejects(db.query(`insert into public.expenses (trip_id, user_id, title, amount, category) values ($1, auth.uid(), 'Pizza', 9, 'food')`, [tripId]), { code: '42501' });
      await as('dave');
      await assert.rejects(settlement('dave', 'alice'), { code: '42501' });
    });

    await t.test('bad money values are refused by the database', async () => {
      await as('alice');
      await assert.rejects(db.query(`insert into public.expenses (trip_id, user_id, title, amount, category, currency) values ($1, auth.uid(), 'x', 1, 'food', 'euro')`, [tripId]), { code: '23514' });
      await assert.rejects(db.query(`insert into public.expenses (trip_id, user_id, title, amount, category, shares) values ($1, auth.uid(), 'x', 1, 'food', '{}'::jsonb)`, [tripId]), { code: '23514' });
    });

    await t.test('cached rates belong to the user who fetched them', async () => {
      await as('alice');
      await rows(`insert into public.exchange_rates (base, quote, date, rate, rate_date, source) values ('USD', 'EUR', '2027-06-01', 0.9, '2027-06-01', 'frankfurter')`);
      await assert.rejects(db.query(`insert into public.exchange_rates (user_id, base, quote, date, rate, rate_date, source) values ($1, 'USD', 'EUR', '2027-06-01', 99, '2027-06-01', 'frankfurter')`, [users.carol]), { code: '42501' });
      await as('carol');
      assert.deepEqual(await rows('select * from public.exchange_rates'), []);
    });
  } finally {
    await db.close();
  }
});
