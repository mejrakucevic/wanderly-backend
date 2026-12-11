import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';

// Runs 20261215_diary_photo_paths.sql (twice) on a diary_photos table with the hosted rule that
// every path starts with "<user id>/", and checks which paths are accepted afterwards.
const sql = await readFile(new URL('../supabase/migrations/20261215_diary_photo_paths.sql', import.meta.url), 'utf8');
const alice = '00000000-0000-4000-8000-000000000001';
const bob = '00000000-0000-4000-8000-000000000002';
const trip = '00000000-0000-4000-8000-000000000101';

test('diary photo paths migration: trip folders are accepted, other users are not', async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      create table public.diary_photos (
        id uuid primary key default gen_random_uuid(),
        entry_id uuid not null,
        user_id uuid not null,
        storage_path text not null,
        check (storage_path like ((user_id)::text || '/%'))
      );
      insert into public.diary_photos (entry_id, user_id, storage_path) values (gen_random_uuid(), '${alice}', '${alice}/old.jpg');
    `);
    const add = (user, path) => db.query('insert into public.diary_photos (entry_id, user_id, storage_path) values (gen_random_uuid(), $1, $2)', [user, path]);
    await assert.rejects(add(alice, `${trip}/${alice}/a.jpg`)); // the bug: the old rule refuses trip folders

    await db.exec(sql);
    await db.exec(sql); // safe to run again

    await add(alice, `${trip}/${alice}/a.jpg`);
    await add(alice, `${alice}/still-fine.jpg`);
    await assert.rejects(add(alice, `${trip}/${bob}/a.jpg`)); // someone else's folder
    await assert.rejects(add(alice, `${trip}/${alice}/nested/a.jpg`));
    await assert.rejects(add(alice, `not-a-trip/${alice}/a.jpg`));
    await assert.rejects(add(alice, `${bob}/a.jpg`));
    const { rows } = await db.query("select conname from pg_constraint where conrelid = 'public.diary_photos'::regclass and contype = 'c'");
    assert.deepEqual(rows.map((row) => row.conname), ['diary_photos_storage_path_check']);
  } finally {
    await db.close();
  }
});
