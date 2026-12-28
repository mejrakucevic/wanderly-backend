import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';

// Runs 20261216_time_capsules.sql (twice) next to the real trip-members and trip-photos migrations'
// helpers, and checks that nobody, the author included, can read a capsule before it opens.
const migration = async (name) => readFile(new URL(`../supabase/migrations/${name}`, import.meta.url), 'utf8');
const users = {
  alice: '00000000-0000-4000-8000-000000000001', // owner
  bob: '00000000-0000-4000-8000-000000000002', // editor
  carol: '00000000-0000-4000-8000-000000000003', // viewer
  dave: '00000000-0000-4000-8000-000000000004', // not in the trip
};
const trip = '00000000-0000-4000-8000-000000000101';
const otherTrip = '00000000-0000-4000-8000-000000000102';

test('time capsules migration: sealed for everyone until the date', async (t) => {
  const db = new PGlite();
  try {
    await db.exec(`
      create role anon nologin;
      create role authenticated nologin;
      alter default privileges in schema public grant all on tables to anon, authenticated; -- like Supabase
      create schema auth;
      create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid; $$;
      grant usage on schema auth to anon, authenticated;
      create table auth.users (id uuid primary key);
      insert into auth.users values ${Object.values(users).map((id) => `('${id}')`).join(', ')};
      create table public.profiles (id uuid primary key, full_name text, username text);
      insert into public.profiles values ('${users.alice}', 'Alice A', null), ('${users.bob}', ' ', 'bob');
      create table public.trips (id uuid primary key, user_id uuid not null);
      create table public.trip_members (trip_id uuid, user_id uuid, role text);
      insert into public.trips values ('${trip}', '${users.alice}'), ('${otherTrip}', '${users.dave}');
      insert into public.trip_members values ('${trip}', '${users.bob}', 'editor'), ('${trip}', '${users.carol}', 'viewer');
      create schema storage;
      grant usage on schema storage to anon, authenticated;
      create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text, name text not null);
      alter table storage.objects enable row level security;
      grant select, insert, update, delete on storage.objects to authenticated;
      create policy "own files" on storage.objects for select to authenticated using (split_part(name, '/', 2) = auth.uid()::text);
      create policy "own delete" on storage.objects for delete to authenticated using (split_part(name, '/', 2) = auth.uid()::text);
    `);
    // The real role helpers.
    const members = await migration('20261204_trip_members.sql');
    for (const name of ['trip_role', 'has_trip_role']) {
      const start = members.indexOf(`create or replace function public.${name}(`);
      assert.ok(start >= 0, name);
      await db.exec(members.slice(start, members.indexOf('$$;', start) + 3));
    }
    const sql = await migration('20261216_time_capsules.sql');
    await db.exec(sql);
    await db.exec(sql);

    const rows = async (query, params = []) => (await db.query(query, params)).rows;
    async function as(user) {
      await db.exec('reset role;');
      await db.query("select set_config('request.jwt.claim.sub', $1, false)", [users[user] ?? '']);
      if (user) await db.exec('set role authenticated;');
    }
    const photo = (user) => `${trip}/${users[user]}/p.jpg`;
    const list = async () => (await rows('select public.list_trip_capsules($1) as c', [trip]))[0].c;
    const create = (opens, path = null, message = 'Dear us') => rows(
      `select public.create_trip_capsule($1, 'Us in a year', (now() at time zone 'utc')::date + $2::int, $3, $4) as id`, [trip, opens, message, path]);
    const add = (capsule, message, path = null) => rows('select public.add_capsule_note($1, $2, $3, $4)', [trip, capsule, message, path]);
    const files = async () => (await rows('select name from storage.objects')).map((r) => r.name);
    await rows(`insert into storage.objects (bucket_id, name) values ('trip-photos', $1)`, [photo('alice')]);

    await as('alice');
    assert.deepEqual(await files(), [photo('alice')]);
    const [{ id }] = await create(365, photo('alice'));

    await t.test('sealed: no messages, photos or direct table access, not even for the author', async () => {
      await as('bob');
      await add(id, 'Secret from Bob');
      await as('carol');
      await add(id, 'Viewers can join in');
      for (const user of ['alice', 'bob', 'carol']) {
        await as(user);
        const [capsule] = await list();
        assert.equal(capsule.is_open, false);
        assert.equal(capsule.notes, null);
        assert.equal(capsule.i_added, true);
        assert.deepEqual(capsule.authors.map((a) => a.name), ['Alice A', 'bob', null]);
        assert.equal(JSON.stringify(capsule).includes('Secret'), false);
        assert.deepEqual(await files(), []);
        await assert.rejects(rows('select * from public.capsule_notes'), { code: '42501' });
        await assert.rejects(rows(`update public.trip_capsules set opens_on = '2020-01-01'`), { code: '42501' });
      }
    });

    await t.test('rules: one each, future date, own photo, trip members only', async () => {
      await as('bob');
      await assert.rejects(add(id, 'Again'), { code: '23505' });
      await assert.rejects(create(0), { code: '22023' });
      await assert.rejects(create(4000), { code: '22023' });
      await assert.rejects(create(5, photo('alice')), { code: '22023' });
      await assert.rejects(create(5, null, '  '), { code: '23514' });
      assert.equal((await list()).length, 1); // a refused message leaves no empty capsule
      await as('dave');
      await assert.rejects(list(), { code: 'P0002' });
      await assert.rejects(add(id, 'Hi'), { code: 'P0002' });
      // His own trip's ID doesn't get him into another trip's capsule.
      await assert.rejects(rows('select public.add_capsule_note($1, $2, $3, null)', [otherTrip, id, 'Hi']), { code: 'P0002' });
      await assert.rejects(rows('select public.delete_trip_capsule($1, $2)', [otherTrip, id]), { code: 'P0002' });
      await db.exec('reset role; set role anon;');
      await assert.rejects(list(), { code: '42501' });
    });

    await t.test('opened: everyone in the trip reads it, and it can no longer change', async () => {
      await as(null);
      await rows(`update public.trip_capsules set opens_on = (now() at time zone 'utc')::date where id = $1`, [id]);
      await as('carol');
      const [capsule] = await list();
      assert.equal(capsule.is_open, true);
      assert.deepEqual(capsule.notes.map((n) => n.message), ['Dear us', 'Secret from Bob', 'Viewers can join in']);
      assert.deepEqual(await files(), [photo('alice')]);
      await assert.rejects(rows('select public.remove_capsule_note($1, $2)', [trip, id]), { code: '55000' });
      await as('dave');
      assert.deepEqual(await files(), []);
    });

    await t.test('taking a message out, and who may delete a capsule', async () => {
      await as('bob');
      const [{ id: second }] = await create(30);
      await as('carol');
      await assert.rejects(rows('select public.remove_capsule_note($1, $2)', [trip, second]), { code: 'P0002' });
      await assert.rejects(rows('select public.delete_trip_capsule($1, $2)', [trip, second]), { code: '42501' });
      await as('bob');
      await rows('select public.remove_capsule_note($1, $2)', [trip, second]);
      assert.deepEqual((await list()).find((c) => c.id === second).authors, []);
      await rows('select public.delete_trip_capsule($1, $2)', [trip, second]);
      await as('alice'); // the owner deletes any capsule and gets her photo's path back
      assert.equal((await rows('select public.delete_trip_capsule($1, $2) as p', [trip, id]))[0].p, photo('alice'));
      assert.deepEqual(await list(), []);
    });
  } finally {
    await db.close();
  }
});
