import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';

// Runs supabase/migrations/20261204_trip_members.sql on a Postgres database shaped like the hosted
// one before the migration (columns, keys and "own" policies), then checks the sharing rules as
// real users would hit them through RLS.
const readJson = async (path) => JSON.parse((await readFile(new URL(path, import.meta.url), 'utf8')).replace(/^\uFEFF/, ''));
const migration = await readFile(new URL('../supabase/migrations/20261204_trip_members.sql', import.meta.url), 'utf8');
const quote = (name) => `"${name.replaceAll('"', '""')}"`;
const users = {
  alice: '00000000-0000-4000-8000-000000000001',
  bob: '00000000-0000-4000-8000-000000000002',
  carol: '00000000-0000-4000-8000-000000000003',
  dave: '00000000-0000-4000-8000-000000000004',
};
const hash = (token) => createHash('sha256').update(token).digest('hex');
// Added by this migration, so not part of the "before" database.
const NEW_TABLES = ['trip_members', 'trip_invites'];
const NEW_COLUMNS = [['diary_entries', 'visibility']];

test('trip members migration: sharing rules enforced by the database', async (t) => {
  const db = new PGlite();
  try {
    const columns = (await readJson('../supabase/schema/columns.json'))
      .filter((c) => !NEW_TABLES.includes(c.table_name) && !NEW_COLUMNS.some(([table, column]) => c.table_name === table && c.column_name === column));
    const policies = await readJson('../supabase/schema/policies.json');
    await db.exec(`
      create role anon nologin;
      create role authenticated nologin;
      create schema auth;
      create function auth.uid() returns uuid language sql stable as $$
        select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid;
      $$;
      grant usage on schema auth to anon, authenticated;
      create table auth.users (id uuid primary key, email text);
      insert into auth.users values
        ('${users.alice}', 'alice@example.com'), ('${users.bob}', 'bob@example.com'),
        ('${users.carol}', 'carol@example.com'), ('${users.dave}', 'dave@example.com');
    `);
    for (const table of [...new Set(columns.map((c) => c.table_name))]) {
      const definitions = columns.filter((c) => c.table_name === table).map((c) =>
        `${quote(c.column_name)} ${c.data_type}${c.is_nullable === 'NO' ? ' not null' : ''}${c.column_default !== null ? ` default ${c.column_default}` : ''}`);
      const hasId = columns.some((c) => c.table_name === table && c.column_name === 'id');
      await db.exec(`create table public.${quote(table)} (${definitions.join(', ')}${hasId ? ', primary key (id)' : ''});
        alter table public.${quote(table)} enable row level security;
        grant select, insert, update, delete on public.${quote(table)} to authenticated, anon;`);
    }
    // The hosted keys that make plan items, expenses and diary entries belong to the trip owner.
    await db.exec(`
      alter table public.trips add constraint trips_id_user_id_key unique (id, user_id);
      alter table public.trip_activities add constraint trip_activities_trip_owner_fkey foreign key (trip_id, user_id) references public.trips (id, user_id) on delete cascade;
      alter table public.expenses add constraint expenses_trip_owner_fkey foreign key (trip_id, user_id) references public.trips (id, user_id) on delete cascade;
      alter table public.diary_entries add constraint diary_entries_trip_owner_fkey foreign key (trip_id, user_id) references public.trips (id, user_id) on delete cascade;
    `);
    for (const policy of policies) {
      await db.exec(`create policy ${quote(policy.policyname)} on public.${quote(policy.tablename)} for ${policy.cmd} to authenticated
        ${policy.qual ? `using (${policy.qual})` : ''} ${policy.with_check ? `with check (${policy.with_check})` : ''};`);
    }

    const tripId = '00000000-0000-4000-8000-000000000101';
    const otherTrip = '00000000-0000-4000-8000-000000000102';
    await db.exec(`
      insert into public.trips (id, user_id, title, destination, start_date, end_date) values
        ('${tripId}', '${users.alice}', 'Lisbon', 'Lisbon', '2027-06-01', '2027-06-07'),
        ('${otherTrip}', '${users.dave}', 'Oslo', 'Oslo', '2027-07-01', '2027-07-05');
      insert into public.trip_activities (trip_id, user_id, title, activity_date) values ('${tripId}', '${users.alice}', 'Hotel', '2027-06-01');
    `);

    async function as(user) {
      await db.exec('reset role;');
      await db.query("select set_config('request.jwt.claim.sub', $1, false)", [user ? users[user] : '']);
      await db.exec(user ? 'set role authenticated;' : 'set role anon;');
    }
    const rows = async (sql, params = []) => (await db.query(sql, params)).rows;
    async function invite(role, { maxUses = null, expires = "now() + interval '7 days'", token = `${role}-${Math.random()}` } = {}) {
      await as('alice');
      await db.query(`insert into public.trip_invites (trip_id, token_hash, role, max_uses, expires_at) values ($1, $2, $3, $4, ${expires})`,
        [tripId, hash(token), role, maxUses]);
      return hash(token);
    }

    await t.test('applies cleanly twice and swaps the owner-only keys for plain trip keys', async () => {
      await db.exec(migration);
      await db.exec(migration); // safe to run again
      await db.exec('reset role;');
      const keys = await rows(`select rel.relname, cardinality(con.conkey) as columns from pg_constraint con join pg_class rel on rel.oid = con.conrelid
        where con.contype = 'f' and con.confrelid = 'public.trips'::regclass order by 1, 2`);
      assert.deepEqual(keys.map((k) => `${k.relname}:${k.columns}`),
        ['diary_entries:1', 'expenses:1', 'trip_activities:1', 'trip_invites:1', 'trip_members:1']);
      const [{ visibility }] = await rows(`insert into public.diary_entries (trip_id, user_id, title) values ($1, $2, 'Old entry') returning visibility`, [tripId, users.alice]);
      assert.equal(visibility, 'private');
    });

    await t.test('the owner creates a trip and gets it back (insert ... returning, as POST /api/trips does)', async () => {
      await as('carol');
      const [trip] = await rows(`insert into public.trips (user_id, title, destination, start_date, end_date)
        values ($1, 'Rome', 'Rome', '2027-08-01', '2027-08-03') returning id, user_id`, [users.carol]);
      assert.equal(trip.user_id, users.carol);
      await rows('delete from public.trips where id = $1', [trip.id]);
    });

    await t.test('people outside the trip see nothing and cannot join without a usable link', async () => {
      await as('bob');
      assert.deepEqual(await rows('select * from public.trips'), []);
      assert.deepEqual(await rows('select * from public.trip_activities'), []);
      assert.deepEqual(await rows('select public.trip_role($1) as role', [tripId]), [{ role: null }]);
      await assert.rejects(db.query('select * from public.list_trip_members($1)', [tripId]), { code: 'P0002' });
      await assert.rejects(db.query('insert into public.trip_members (trip_id, user_id, role) values ($1, $2, $3)', [tripId, users.bob, 'editor']), { code: '42501' });
      await assert.rejects(db.query('insert into public.trip_activities (trip_id, user_id, title, activity_date) values ($1, $2, $3, $4)', [tripId, users.bob, 'Spam', '2027-06-02']), { code: '42501' });
      assert.deepEqual(await rows('select * from public.preview_trip_invite($1)', [hash('made-up')]), []);
      await assert.rejects(db.query('select * from public.accept_trip_invite($1)', [hash('made-up')]), { code: 'P0002' });
      // Only the owner makes invites.
      await assert.rejects(db.query(`insert into public.trip_invites (trip_id, token_hash, role, expires_at) values ($1, $2, 'editor', now() + interval '1 day')`, [tripId, hash('bob')]), { code: '42501' });
    });

    let carolLink;
    await t.test('an invite link previews the trip, then joins with its role exactly once per person', async () => {
      const editorLink = await invite('editor', { maxUses: 1 });
      await as('bob');
      const [preview] = await rows('select * from public.preview_trip_invite($1)', [editorLink]);
      assert.deepEqual([preview.title, preview.role, preview.already_member], ['Lisbon', 'editor', false]);
      assert.deepEqual(await rows('select * from public.accept_trip_invite($1)', [editorLink]), [{ trip_id: tripId, role: 'editor' }]);
      assert.deepEqual(await rows('select * from public.accept_trip_invite($1)', [editorLink]), [{ trip_id: tripId, role: 'editor' }]); // already in: no use spent
      await as('carol');
      assert.deepEqual(await rows('select * from public.preview_trip_invite($1)', [editorLink]), []); // used up
      await assert.rejects(db.query('select * from public.accept_trip_invite($1)', [editorLink]), { code: 'P0002' });

      const expired = await invite('viewer', { expires: "now() - interval '1 minute'" });
      await as('carol');
      await assert.rejects(db.query('select * from public.accept_trip_invite($1)', [expired]), { code: 'P0002' });
      carolLink = await invite('viewer');
      await as('carol');
      assert.equal((await rows('select * from public.accept_trip_invite($1)', [carolLink]))[0].role, 'viewer');

      await as('alice');
      assert.deepEqual((await rows('select uses, max_uses from public.trip_invites order by created_at')).map((i) => i.uses), [1, 0, 1]);
      await as('bob');
      assert.deepEqual(await rows('select * from public.trip_invites'), []); // members don't see invite links
      await as(null);
      await assert.rejects(db.query('select * from public.accept_trip_invite($1)', [carolLink]), { code: '42501' }); // anon cannot even call it
    });

    await t.test('members list shows everyone with email and role, owner first', async () => {
      await as('carol');
      const members = await rows('select user_id, email, role from public.list_trip_members($1)', [tripId]);
      assert.deepEqual(members.map((m) => `${m.email}:${m.role}`), ['alice@example.com:owner', 'bob@example.com:editor', 'carol@example.com:viewer']);
    });

    await t.test('editors write plan items and expenses; viewers only read; only the owner changes the trip', async () => {
      await as('bob');
      assert.equal((await rows('select * from public.trips')).length, 1);
      const [item] = await rows(`insert into public.trip_activities (trip_id, user_id, title, activity_date) values ($1, $2, 'Tram 28', '2027-06-02') returning *`, [tripId, users.bob]);
      assert.equal(item.user_id, users.bob);
      await rows(`insert into public.expenses (trip_id, user_id, title, amount, category) values ($1, $2, 'Lunch', 12, 'food')`, [tripId, users.bob]);
      assert.equal((await rows(`update public.trip_activities set title = 'Hotel Alfama' where title = 'Hotel' returning id`)).length, 1);
      // Editors cannot pretend another person wrote a new row, nor touch the trip itself.
      await assert.rejects(db.query(`insert into public.trip_activities (trip_id, user_id, title, activity_date) values ($1, $2, 'Fake', '2027-06-02')`, [tripId, users.alice]), { code: '42501' });
      assert.deepEqual(await rows(`update public.trips set title = 'Mine' returning id`), []);
      assert.deepEqual(await rows('delete from public.trips returning id'), []);
      assert.deepEqual(await rows(`update public.trip_members set role = 'editor' where user_id = $1 returning *`, [users.carol]), []); // only the owner sets roles

      await as('carol');
      assert.equal((await rows('select * from public.trip_activities')).length, 2);
      assert.equal((await rows('select * from public.expenses')).length, 1);
      await assert.rejects(db.query(`insert into public.trip_activities (trip_id, user_id, title, activity_date) values ($1, $2, 'Nope', '2027-06-02')`, [tripId, users.carol]), { code: '42501' });
      assert.deepEqual(await rows(`update public.trip_activities set title = 'x' returning id`), []);
      assert.deepEqual(await rows('delete from public.expenses returning id'), []);
      // Nothing of Dave's trip, which nobody shared.
      assert.deepEqual(await rows('select * from public.trips where id = $1', [otherTrip]), []);
    });

    await t.test('diary entries are personal, and shared with the trip only when the author says so', async () => {
      await as('bob');
      const [secret] = await rows(`insert into public.diary_entries (trip_id, user_id, title) values ($1, $2, 'Secret') returning id`, [tripId, users.bob]);
      const [postcard] = await rows(`insert into public.diary_entries (trip_id, user_id, title, visibility) values ($1, $2, 'Postcard', 'trip') returning id`, [tripId, users.bob]);
      await assert.rejects(db.query(`insert into public.diary_entries (trip_id, user_id, title) values ($1, $2, 'Elsewhere')`, [otherTrip, users.bob]), { code: '42501' });
      await assert.rejects(db.query(`insert into public.diary_entries (trip_id, user_id, title, visibility) values ($1, $2, 'Bad', 'everyone')`, [tripId, users.bob]), { code: '23514' });
      await as('carol');
      const visible = (await rows('select title from public.diary_entries order by title')).map((e) => e.title);
      assert.deepEqual(visible, ['Postcard']);
      await as('alice');
      assert.deepEqual(await rows(`update public.diary_entries set title = 'Edited' where id = $1 returning id`, [postcard.id]), []); // only the author edits
      assert.deepEqual(await rows('delete from public.diary_entries where id = $1 returning id', [secret.id]), []);
      assert.deepEqual((await rows('select title from public.diary_entries order by title')).map((e) => e.title), ['Old entry', 'Postcard']);
    });

    await t.test('the owner removes people, anyone can leave, and leaving ends access but keeps their plan items', async () => {
      await as('bob');
      assert.deepEqual(await rows('delete from public.trip_members where user_id = $1 returning user_id', [users.carol]), []); // not the owner
      await as('alice');
      assert.equal((await rows('delete from public.trip_members where user_id = $1 returning user_id', [users.carol])).length, 1);
      await as('carol');
      assert.deepEqual(await rows('select * from public.trips'), []);
      await as('bob');
      assert.equal((await rows('delete from public.trip_members where user_id = $1 returning user_id', [users.bob])).length, 1);
      assert.deepEqual(await rows('select * from public.trip_activities'), []);
      assert.deepEqual((await rows('select title from public.diary_entries order by title')).map((e) => e.title), ['Postcard', 'Secret']); // still their own
      await as('alice');
      assert.ok((await rows('select title from public.trip_activities')).some((a) => a.title === 'Tram 28'));
    });

    await t.test('deleting the trip removes its members, invites and everything written in it', async () => {
      await as('alice');
      assert.equal((await rows('delete from public.trips where id = $1 returning id', [tripId])).length, 1);
      await db.exec('reset role;');
      for (const table of ['trip_members', 'trip_invites', 'trip_activities', 'expenses', 'diary_entries']) {
        assert.equal(Number((await rows(`select count(*) from public.${table} where trip_id = $1`, [tripId]))[0].count), 0, table);
      }
    });
  } finally {
    await db.close();
  }
});
