import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';

// Runs 20261228_data_checks.sql (twice) on small copies of the tables, with one old bad row that
// must not stop the migration, and checks that new contradictory rows are refused.
const sql = await readFile(new URL('../supabase/migrations/20261228_data_checks.sql', import.meta.url), 'utf8');
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

test('data checks migration: old rows stay, new contradictory rows are refused', async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      create table public.trips (id uuid primary key, title text not null, destination text not null, start_date date not null, end_date date not null, budget numeric not null default 0, currency text not null default 'EUR');
      create table public.trip_activities (id uuid primary key, title text not null);
      create table public.diary_entries (id uuid primary key, title text not null);
      create table public.expenses (id uuid primary key, title text not null);
      insert into public.trips values ('${id(1)}', 'Old', 'Rome', '2026-05-10', '2026-05-01', 0, 'EUR');
    `);
    await db.exec(sql);
    await db.exec(sql);
    const fails = async (statement, rule) => {
      await assert.rejects(db.exec(statement), (error) => error.message.includes(rule), rule);
    };
    await db.exec(`insert into public.trips values ('${id(2)}', 'Fine', 'Rome', '2027-05-01', '2027-05-01', 500, 'BAM')`);
    await fails(`insert into public.trips values ('${id(3)}', 'Back', 'Rome', '2027-05-10', '2027-05-01', 0, 'EUR')`, 'trips_dates_check');
    await fails(`insert into public.trips values ('${id(4)}', 'Neg', 'Rome', '2027-05-01', '2027-05-02', -1, 'EUR')`, 'trips_budget_check');
    await fails(`insert into public.trips values ('${id(5)}', '   ', 'Rome', '2027-05-01', '2027-05-02', 0, 'EUR')`, 'trips_title_check');
    await fails(`insert into public.trips values ('${id(6)}', 'X', ' ', '2027-05-01', '2027-05-02', 0, 'EUR')`, 'trips_destination_check');
    await fails(`insert into public.trips values ('${id(7)}', 'X', 'Rome', '2027-05-01', '2027-05-02', 0, 'eur')`, 'trips_currency_check');
    await fails(`update public.trips set end_date = '2027-04-01' where id = '${id(2)}'`, 'trips_dates_check');
    await fails(`insert into public.trip_activities values ('${id(8)}', '')`, 'trip_activities_title_check');
    await fails(`insert into public.diary_entries values ('${id(9)}', ' ')`, 'diary_entries_title_check');
    await fails(`insert into public.expenses values ('${id(10)}', '')`, 'expenses_title_check');
    // The old row is still there, and still readable.
    assert.equal((await db.query(`select count(*)::int as n from public.trips`)).rows[0].n, 2);
  } finally {
    await db.close();
  }
});
