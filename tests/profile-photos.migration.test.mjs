import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';

// Runs supabase/migrations/20261207_profile_photos.sql on a minimal stand-in for Supabase Storage
// (storage.buckets, storage.objects with RLS, storage.foldername) and checks the folder rules.
const migration = await readFile(new URL('../supabase/migrations/20261207_profile_photos.sql', import.meta.url), 'utf8');
const alice = '00000000-0000-4000-8000-000000000001';
const bob = '00000000-0000-4000-8000-000000000002';

test('profile photos migration: everyone reads and writes only their own folder', async (t) => {
  const db = new PGlite();
  try {
    await db.exec(`
      create role anon nologin;
      create role authenticated nologin;
      create schema auth;
      create function auth.uid() returns uuid language sql stable as $$
        select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid;
      $$;
      grant usage on schema auth to anon, authenticated;
      create schema storage;
      grant usage on schema storage to anon, authenticated;
      create table storage.buckets (id text primary key, name text not null, public boolean default false,
        file_size_limit bigint, allowed_mime_types text[]);
      create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text references storage.buckets (id),
        name text not null, owner uuid default auth.uid());
      alter table storage.objects enable row level security;
      grant select, insert, update, delete on storage.objects to anon, authenticated;
      create function storage.foldername(name text) returns text[] language sql immutable as $$
        select (string_to_array(name, '/'))[1:array_length(string_to_array(name, '/'), 1) - 1];
      $$;
      grant execute on function storage.foldername(text) to anon, authenticated;
    `);
    const rows = async (sql, params = []) => (await db.query(sql, params)).rows;
    async function as(user) {
      await db.exec('reset role;');
      await db.query("select set_config('request.jwt.claim.sub', $1, false)", [user ?? '']);
      await db.exec(user ? 'set role authenticated;' : 'set role anon;');
    }

    await t.test('creates a private avatars bucket and can run twice', async () => {
      await db.exec(migration);
      await db.exec(migration);
      const [bucket] = await rows("select public, file_size_limit, allowed_mime_types from storage.buckets where id = 'avatars'");
      assert.equal(bucket.public, false);
      assert.equal(Number(bucket.file_size_limit), 5242880);
      assert.deepEqual(bucket.allowed_mime_types, ['image/jpeg', 'image/png', 'image/webp']);
    });

    await t.test('a user uploads into their own folder only', async () => {
      await as(alice);
      await rows(`insert into storage.objects (bucket_id, name) values ('avatars', $1)`, [`${alice}/1.jpg`]);
      await assert.rejects(db.query(`insert into storage.objects (bucket_id, name) values ('avatars', $1)`, [`${bob}/evil.jpg`]), { code: '42501' });
      await assert.rejects(db.query(`insert into storage.objects (bucket_id, name) values ('avatars', 'loose.jpg')`), { code: '42501' });
    });

    await t.test('others cannot see, replace or delete it', async () => {
      await as(bob);
      assert.deepEqual(await rows('select name from storage.objects'), []);
      assert.deepEqual(await rows(`update storage.objects set name = $1 returning id`, [`${bob}/stolen.jpg`]), []);
      assert.deepEqual(await rows('delete from storage.objects returning id'), []);
      await as(null);
      assert.deepEqual(await rows('select name from storage.objects'), []); // signed out: nothing
      await as(alice);
      assert.deepEqual((await rows('select name from storage.objects')).map((r) => r.name), [`${alice}/1.jpg`]);
      assert.equal((await rows('delete from storage.objects returning id')).length, 1);
    });
  } finally {
    await db.close();
  }
});
