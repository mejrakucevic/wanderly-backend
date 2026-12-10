import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';

// Runs 20261204_trip_members.sql and 20261210_trip_photos.sql on a Postgres database shaped like the
// hosted one, with a minimal stand-in for Supabase Storage, and checks who may read which photo.
const BOM = String.fromCharCode(0xfeff);
const readJson = async (path) => JSON.parse((await readFile(new URL(path, import.meta.url), 'utf8')).replace(BOM, ''));
const migration = async (name) => readFile(new URL(`../supabase/migrations/${name}`, import.meta.url), 'utf8');
const quote = (name) => `"${name.replaceAll('"', '""')}"`;
const users = {
  alice: '00000000-0000-4000-8000-000000000001', // owner
  bob: '00000000-0000-4000-8000-000000000002', // editor
  carol: '00000000-0000-4000-8000-000000000003', // viewer
  dave: '00000000-0000-4000-8000-000000000004', // not in the trip
};
const tripId = '00000000-0000-4000-8000-000000000101';
const NEW_TABLES = ['trip_members', 'trip_invites', 'checklists', 'checklist_items', 'user_cities'];

test('trip photos migration: covers and shared diary photos only', async (t) => {
  const db = new PGlite();
  try {
    const columns = (await readJson('../supabase/schema/columns.json'))
      .filter((c) => !NEW_TABLES.includes(c.table_name) && !(c.table_name === 'diary_entries' && c.column_name === 'visibility'));
    const policies = (await readJson('../supabase/schema/policies.json')).filter((p) => !NEW_TABLES.includes(p.tablename));
    await db.exec(`
      create role anon nologin;
      create role authenticated nologin;
      create schema auth;
      create function auth.uid() returns uuid language sql stable as $$
        select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid;
      $$;
      grant usage on schema auth to anon, authenticated;
      create table auth.users (id uuid primary key, email text);
      insert into auth.users values ${Object.values(users).map((id) => `('${id}', null)`).join(', ')};
      create schema storage;
      grant usage on schema storage to anon, authenticated;
      create table storage.buckets (id text primary key, name text not null, public boolean default false, file_size_limit bigint, allowed_mime_types text[]);
      create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text references storage.buckets (id), name text not null);
      alter table storage.objects enable row level security;
      grant select, insert, update, delete on storage.objects to anon, authenticated;
      create function storage.foldername(name text) returns text[] language sql immutable as $$
        select (string_to_array(name, '/'))[1:array_length(string_to_array(name, '/'), 1) - 1];
      $$;
      grant execute on function storage.foldername(text) to anon, authenticated;
    `);
    for (const table of [...new Set(columns.map((c) => c.table_name))]) {
      const definitions = columns.filter((c) => c.table_name === table).map((c) =>
        `${quote(c.column_name)} ${c.data_type}${c.is_nullable === 'NO' ? ' not null' : ''}${c.column_default !== null ? ` default ${c.column_default}` : ''}`);
      const hasId = columns.some((c) => c.table_name === table && c.column_name === 'id');
      await db.exec(`create table public.${quote(table)} (${definitions.join(', ')}${hasId ? ', primary key (id)' : ''});
        alter table public.${quote(table)} enable row level security;
        grant select, insert, update, delete on public.${quote(table)} to authenticated, anon;`);
    }
    for (const policy of policies) {
      await db.exec(`create policy ${quote(policy.policyname)} on public.${quote(policy.tablename)} for ${policy.cmd} to authenticated
        ${policy.qual ? `using (${policy.qual})` : ''} ${policy.with_check ? `with check (${policy.with_check})` : ''};`);
    }
    await db.exec(await migration('20261204_trip_members.sql'));
    await db.exec(`
      insert into public.trips (id, user_id, title, destination, start_date, end_date)
        values ('${tripId}', '${users.alice}', 'Oslo', 'Oslo', '2027-09-01', '2027-09-03');
      insert into public.trip_members (trip_id, user_id, role) values ('${tripId}', '${users.bob}', 'editor'), ('${tripId}', '${users.carol}', 'viewer');
    `);

    const rows = async (sql, params = []) => (await db.query(sql, params)).rows;
    async function as(user) {
      await db.exec('reset role;');
      await db.query("select set_config('request.jwt.claim.sub', $1, false)", [users[user] ?? '']);
      await db.exec(user ? 'set role authenticated;' : 'set role anon;');
    }
    const file = (user, name) => `${tripId}/${users[user]}/${name}`;
    const upload = (user, name) => db.query(`insert into storage.objects (bucket_id, name) values ('trip-photos', $1)`, [file(user, name)]);
    const visible = async () => (await rows('select name from storage.objects')).map((r) => r.name.split('/').pop()).sort();

    await t.test('applies cleanly twice', async () => {
      const sql = await migration('20261210_trip_photos.sql');
      await db.exec(sql);
      await db.exec(sql);
      const [bucket] = await rows(`select public from storage.buckets where id = 'trip-photos'`);
      assert.equal(bucket.public, false);
    });

    await t.test('people in the trip upload only into their own folder', async () => {
      await as('alice');
      await upload('alice', 'cover.jpg');
      await upload('alice', 'private.jpg');
      await upload('alice', 'shared.jpg');
      await as('carol');
      await upload('carol', 'mine.jpg'); // viewers can keep diary photos too
      await assert.rejects(upload('alice', 'fake.jpg'), { code: '42501' });
      await as('dave');
      await assert.rejects(upload('dave', 'x.jpg'), { code: '42501' });
    });

    await t.test('others see a file only once it is the cover or in an entry shared with the trip', async () => {
      await as('bob');
      assert.deepEqual(await visible(), []);
      await as('alice');
      await rows(`update public.trips set cover_image_path = $1 where id = $2`, [file('alice', 'cover.jpg'), tripId]);
      const [privateEntry] = await rows(`insert into public.diary_entries (trip_id, user_id, title) values ($1, $2, 'Me') returning id`, [tripId, users.alice]);
      const [sharedEntry] = await rows(`insert into public.diary_entries (trip_id, user_id, title, visibility) values ($1, $2, 'Us', 'trip') returning id`, [tripId, users.alice]);
      await rows(`insert into public.diary_photos (entry_id, user_id, storage_path) values ($1, $2, $3), ($4, $2, $5)`,
        [privateEntry.id, users.alice, file('alice', 'private.jpg'), sharedEntry.id, file('alice', 'shared.jpg')]);
      assert.deepEqual(await visible(), ['cover.jpg', 'private.jpg', 'shared.jpg']); // her own files

      await as('bob');
      assert.deepEqual(await visible(), ['cover.jpg', 'shared.jpg']);
      assert.deepEqual((await rows('select storage_path from public.diary_photos')).map((r) => r.storage_path.split('/').pop()), ['shared.jpg']);
      await as('carol');
      assert.deepEqual(await visible(), ['cover.jpg', 'mine.jpg', 'shared.jpg']);
      await as('dave');
      assert.deepEqual(await visible(), []);
      assert.deepEqual(await rows('select * from public.diary_photos'), []);
    });

    await t.test('only the uploader deletes a file', async () => {
      await as('bob');
      assert.deepEqual(await rows(`delete from storage.objects returning name`), []);
      await as('alice');
      assert.equal((await rows(`delete from storage.objects where name = $1 returning name`, [file('alice', 'private.jpg')])).length, 1);
    });
  } finally {
    await db.close();
  }
});
