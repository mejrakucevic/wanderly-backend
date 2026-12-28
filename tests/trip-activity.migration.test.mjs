import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';

// Runs 20261217_trip_activity.sql (twice) on small copies of the tables it reads, and checks that
// people only hear about others' changes in their own trips, never private entries.
const users = {
  alice: '00000000-0000-4000-8000-000000000001', // owner
  bob: '00000000-0000-4000-8000-000000000002', // editor
  carol: '00000000-0000-4000-8000-000000000003', // viewer
  dave: '00000000-0000-4000-8000-000000000004', // not in the trip
};
const trip = '00000000-0000-4000-8000-000000000101';
const otherTrip = '00000000-0000-4000-8000-000000000102';

test('trip activity migration: others\' changes in my trips only', async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      create role anon nologin;
      create role authenticated nologin;
      create schema auth;
      create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid; $$;
      grant usage on schema auth to anon, authenticated;
      create table public.profiles (id uuid primary key, full_name text, username text);
      insert into public.profiles values ('${users.alice}', 'Alice A', null), ('${users.bob}', ' ', 'bob');
      create table public.trips (id uuid primary key, user_id uuid not null, title text);
      create table public.trip_members (trip_id uuid, user_id uuid, role text, created_at timestamptz default now());
      create table public.diary_entries (id uuid primary key default gen_random_uuid(), trip_id uuid, user_id uuid, title text, visibility text, created_at timestamptz default now());
      create table public.trip_activities (id uuid primary key default gen_random_uuid(), trip_id uuid, user_id uuid, title text, created_at timestamptz default now());
      create table public.expenses (id uuid primary key default gen_random_uuid(), trip_id uuid, user_id uuid, title text, is_settlement boolean default false, created_at timestamptz default now());
      create table public.trip_capsules (id uuid primary key default gen_random_uuid(), trip_id uuid, created_by uuid, title text, created_at timestamptz default now());
      insert into public.trips values ('${trip}', '${users.alice}', 'Rome'), ('${otherTrip}', '${users.dave}', 'Secret');
      insert into public.trip_members (trip_id, user_id, role) values ('${trip}', '${users.bob}', 'editor');
      insert into public.trip_members (trip_id, user_id, role, created_at) values ('${trip}', '${users.carol}', 'viewer', now() - interval '30 days');
      insert into public.diary_entries (trip_id, user_id, title, visibility) values
        ('${trip}', '${users.bob}', 'Shared day', 'trip'), ('${trip}', '${users.bob}', 'Bob only', 'private'),
        ('${trip}', '${users.alice}', 'Mine', 'trip'), ('${otherTrip}', '${users.dave}', 'Elsewhere', 'trip');
      insert into public.trip_activities (trip_id, user_id, title) values ('${trip}', '${users.alice}', 'Colosseum');
      insert into public.expenses (trip_id, user_id, title, is_settlement) values ('${trip}', '${users.bob}', 'Pizza', false), ('${trip}', '${users.carol}', 'Paid back', true);
      insert into public.trip_capsules (trip_id, created_by, title) values ('${trip}', '${users.carol}', 'In a year');
      insert into public.diary_entries (trip_id, user_id, title, visibility, created_at) values ('${trip}', '${users.bob}', 'Long ago', 'trip', now() - interval '20 days');
    `);
    const sql = await readFile(new URL('../supabase/migrations/20261217_trip_activity.sql', import.meta.url), 'utf8');
    await db.exec(sql);
    await db.exec(sql);

    const as = async (user, since = null) => {
      await db.exec('reset role;');
      await db.query("select set_config('request.jwt.claim.sub', $1, false)", [users[user] ?? '']);
      await db.exec('set role authenticated;');
      return (await db.query('select kind, title, actor_name, trip_title from public.recent_trip_activity($1) order by kind, title', [since])).rows;
    };

    // Alice (owner) hears about Bob and Carol, not herself, not private entries, not other trips.
    assert.deepEqual(await as('alice'), [
      { kind: 'capsule', title: 'In a year', actor_name: 'Someone in your trip', trip_title: 'Rome' },
      { kind: 'entry', title: 'Shared day', actor_name: '@bob', trip_title: 'Rome' },
      { kind: 'expense', title: 'Pizza', actor_name: '@bob', trip_title: 'Rome' },
      { kind: 'member', title: null, actor_name: '@bob', trip_title: 'Rome' },
      { kind: 'payback', title: 'Paid back', actor_name: 'Someone in your trip', trip_title: 'Rome' },
    ]);
    // Carol (viewer) also hears about Alice's plan and entry, by name.
    const carol = await as('carol');
    assert.ok(carol.some((row) => row.kind === 'plan' && row.actor_name === 'Alice A'));
    assert.ok(carol.some((row) => row.title === 'Mine'));
    assert.ok(!carol.some((row) => row.kind === 'capsule'), 'her own capsule is left out');
    // Dave is not in the trip; "since" limits the results.
    assert.deepEqual((await as('dave')).map((row) => row.title), []);
    assert.deepEqual(await as('alice', new Date(Date.now() + 60_000).toISOString()), []);
    // Signed out: not allowed at all.
    await db.exec('reset role;');
    await db.exec('set role anon;');
    await assert.rejects(db.query('select * from public.recent_trip_activity(null)'), /permission denied/);
  } finally {
    await db.close();
  }
});
