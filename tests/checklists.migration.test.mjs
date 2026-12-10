import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';

// Runs 20261204_trip_members.sql and 20261208_checklists.sql on a Postgres database shaped like the
// hosted one (columns and "own" policies before the sharing migration), then checks the list rules
// as real users would hit them through RLS.
const BOM = String.fromCharCode(0xfeff); // the schema files start with a byte order mark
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
// Created by the migrations, so not part of the "before" database.
const NEW_TABLES = ['trip_members', 'trip_invites', 'checklists', 'checklist_items'];

test('checklists migration: shared and personal lists enforced by the database', async (t) => {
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
      insert into auth.users values ${Object.values(users).map((id) => `('${id}', '${id}@example.com')`).join(', ')};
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
        values ('${tripId}', '${users.alice}', 'Lisbon', 'Lisbon', '2027-06-01', '2027-06-07');
      insert into public.trip_members (trip_id, user_id, role) values
        ('${tripId}', '${users.bob}', 'editor'), ('${tripId}', '${users.carol}', 'viewer');
    `);

    const rows = async (sql, params = []) => (await db.query(sql, params)).rows;
    async function as(user) {
      await db.exec('reset role;');
      await db.query("select set_config('request.jwt.claim.sub', $1, false)", [users[user] ?? '']);
      await db.exec(user ? 'set role authenticated;' : 'set role anon;');
    }
    const ids = {};

    await t.test('applies cleanly twice', async () => {
      const sql = await migration('20261208_checklists.sql');
      await db.exec(sql);
      await db.exec(sql);
    });

    await t.test('editors make shared lists; viewers only personal ones', async () => {
      await as('bob');
      [{ id: ids.shared }] = await rows(`insert into public.checklists (trip_id, title) values ($1, 'Packing') returning id`, [tripId]);
      await as('carol');
      await assert.rejects(db.query(`insert into public.checklists (trip_id, title) values ($1, 'Mine?')`, [tripId]), { code: '42501' });
      [{ id: ids.personal }] = await rows(`insert into public.checklists (trip_id, title, personal) values ($1, 'My suitcase', true) returning id`, [tripId]);
      await as('dave');
      await assert.rejects(db.query(`insert into public.checklists (trip_id, title, personal) values ($1, 'Sneaky', true)`, [tripId]), { code: '42501' });
    });

    await t.test('everyone in the trip reads shared lists; personal lists stay private', async () => {
      await as('alice');
      assert.deepEqual((await rows('select title from public.checklists order by title')).map((r) => r.title), ['Packing']);
      await as('carol');
      assert.deepEqual((await rows('select title from public.checklists order by title')).map((r) => r.title), ['My suitcase', 'Packing']);
      await as('dave');
      assert.deepEqual(await rows('select * from public.checklists'), []);
    });

    await t.test('items: editors add, viewers tick only what is assigned to them', async () => {
      await as('bob');
      [{ id: ids.passport }] = await rows(`insert into public.checklist_items (checklist_id, text) values ($1, 'Passport') returning id`, [ids.shared]);
      [{ id: ids.charger }] = await rows(`insert into public.checklist_items (checklist_id, text, assigned_to) values ($1, 'Charger', $2) returning id`, [ids.shared, users.carol]);
      await as('carol');
      assert.equal((await rows('select * from public.checklist_items')).length, 2);
      await assert.rejects(db.query(`insert into public.checklist_items (checklist_id, text) values ($1, 'Snacks')`, [ids.shared]), { code: '42501' });
      assert.equal((await rows(`update public.checklist_items set checked = true where id = $1 returning id`, [ids.charger])).length, 1);
      assert.deepEqual(await rows(`update public.checklist_items set checked = true where id = $1 returning id`, [ids.passport]), []);
      assert.deepEqual(await rows('delete from public.checklist_items returning id'), []);
      await rows(`insert into public.checklist_items (checklist_id, text) values ($1, 'Book')`, [ids.personal]);
      await as('alice');
      assert.equal((await rows('select * from public.checklist_items')).length, 2); // not Carol's book
      await as('dave');
      assert.deepEqual(await rows('select * from public.checklist_items'), []);
    });

    await t.test('leaving the trip deletes your personal lists and unassigns your items', async () => {
      await as('carol');
      await rows('delete from public.trip_members where user_id = $1', [users.carol]);
      await db.exec('reset role;');
      assert.deepEqual(await rows('select id from public.checklists where personal'), []);
      const [charger] = await rows('select assigned_to from public.checklist_items where id = $1', [ids.charger]);
      assert.equal(charger.assigned_to, null);
    });

    await t.test('deleting the trip deletes its lists and items', async () => {
      await as('alice');
      await rows('delete from public.trips where id = $1', [tripId]);
      await db.exec('reset role;');
      assert.deepEqual(await rows('select * from public.checklists'), []);
      assert.deepEqual(await rows('select * from public.checklist_items'), []);
    });
  } finally {
    await db.close();
  }
});
