import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';

// Runs 20261229_photo_cleanup.sql (twice) with a stand-in for Supabase's storage.objects, and checks
// that deleted trips, entries and capsules leave their files on the right person's list, that old
// leftovers are found, and that nobody sees someone else's list.
const sql = await readFile(new URL('../supabase/migrations/20261229_photo_cleanup.sql', import.meta.url), 'utf8');
const alice = '00000000-0000-4000-8000-000000000001';
const bob = '00000000-0000-4000-8000-000000000002';
const trip = '00000000-0000-4000-8000-000000000101';
const keep = '00000000-0000-4000-8000-000000000102';
const gone = '00000000-0000-4000-8000-000000000103'; // deleted before this migration

test('photo cleanup migration: files of deleted things go on their owner\u2019s list', async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      create role anon nologin;
      create role authenticated nologin;
      create schema auth;
      create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid; $$;
      create schema storage;
      create table storage.objects (bucket_id text, name text, created_at timestamptz default now());
      create table public.trips (id uuid primary key, cover_image_path text);
      create table public.diary_entries (id uuid primary key, trip_id uuid references public.trips on delete cascade);
      create table public.diary_photos (id uuid primary key default gen_random_uuid(), entry_id uuid references public.diary_entries on delete cascade, user_id uuid, storage_path text);
      create table public.trip_capsules (id uuid primary key, trip_id uuid references public.trips on delete cascade);
      create table public.capsule_notes (id uuid primary key default gen_random_uuid(), capsule_id uuid references public.trip_capsules on delete cascade, user_id uuid, photo_path text);
      insert into public.trips values ('${trip}', '${trip}/${alice}/cover.jpg'), ('${keep}', null);
      insert into public.diary_entries values ('00000000-0000-4000-8000-000000000201', '${trip}'), ('00000000-0000-4000-8000-000000000202', '${keep}');
      insert into public.diary_photos (entry_id, user_id, storage_path) values
        ('00000000-0000-4000-8000-000000000201', '${bob}', '${trip}/${bob}/day.jpg'),
        ('00000000-0000-4000-8000-000000000202', '${alice}', '${keep}/${alice}/used.jpg');
      insert into public.trip_capsules values ('00000000-0000-4000-8000-000000000301', '${keep}');
      insert into public.capsule_notes (capsule_id, user_id, photo_path) values ('00000000-0000-4000-8000-000000000301', '${bob}', '${keep}/${bob}/sealed.jpg');
      insert into storage.objects (bucket_id, name, created_at) values
        ('trip-photos', '${trip}/${alice}/cover.jpg', now()),
        ('trip-photos', '${trip}/${bob}/day.jpg', now()),
        ('trip-photos', '${trip}/${bob}/stray.jpg', now()),
        ('trip-photos', '${keep}/${alice}/used.jpg', now() - interval '3 days'),
        ('trip-photos', '${keep}/${bob}/sealed.jpg', now() - interval '3 days'),
        ('trip-photos', '${keep}/${alice}/forgotten.jpg', now() - interval '3 days'),
        ('trip-photos', '${keep}/${alice}/just-uploaded.jpg', now()),
        ('trip-photos', '${gone}/${bob}/old-trip.jpg', now() - interval '30 days'),
        ('avatars', '${alice}/me.jpg', now() - interval '30 days');
    `);
    await db.exec(sql);
    await db.exec(sql);
    const listed = async () => (await db.query('select path, user_id from public.storage_trash order by path')).rows.map((r) => `${r.user_id === alice ? 'alice' : 'bob'}:${r.path.split('/').at(-1)}`).sort();
    assert.deepEqual(await listed(), ['alice:forgotten.jpg', 'bob:old-trip.jpg'], 'leftovers older than a day; fresh uploads and used files stay');

    await db.exec(`delete from public.trips where id = '${trip}'`);
    assert.deepEqual(await listed(), ['alice:cover.jpg', 'alice:forgotten.jpg', 'bob:day.jpg', 'bob:old-trip.jpg', 'bob:stray.jpg']);
    await db.exec(`delete from public.trip_capsules where id = '00000000-0000-4000-8000-000000000301'`);
    assert.ok((await listed()).includes('bob:sealed.jpg'), 'a deleted capsule\u2019s photo');

    // Each person claims only their own files; files already gone drop off the list.
    const claim = async (who) => {
      await db.exec(`set request.jwt.claim.sub = '${who}'`);
      return (await db.query('select * from public.claim_storage_trash(100) as path')).rows.map((r) => r.path.split('/').at(-1)).sort();
    };
    assert.deepEqual(await claim(alice), ['cover.jpg', 'forgotten.jpg']);
    await db.exec(`delete from storage.objects where name like '%/cover.jpg' or name like '%/forgotten.jpg'`);
    assert.deepEqual(await claim(alice), [], 'removed files leave the list');
    assert.deepEqual(await claim(bob), ['day.jpg', 'old-trip.jpg', 'sealed.jpg', 'stray.jpg']);
    for (let i = 0; i < 4; i++) await claim(bob);
    assert.deepEqual(await claim(bob), [], 'a file that won\u2019t go is skipped after 5 tries');
    await db.exec(`set request.jwt.claim.sub = ''`);
    assert.equal((await db.query('select count(*)::int as n from public.claim_storage_trash(100)')).rows[0].n, 0, 'signed out: nothing');
  } finally {
    await db.close();
  }
});
