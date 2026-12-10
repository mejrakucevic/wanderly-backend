import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';

// A PGlite database shaped like the hosted one before the app's migrations: auth stand-in, the
// supplied columns and "own" policies, and a minimal Supabase Storage. Migration tests start here.
const BOM = String.fromCharCode(0xfeff);
const readJson = async (path) => JSON.parse((await readFile(new URL(path, import.meta.url), 'utf8')).replace(BOM, ''));
const quote = (name) => `"${name.replaceAll('"', '""')}"`;
export const users = {
  alice: '00000000-0000-4000-8000-000000000001',
  bob: '00000000-0000-4000-8000-000000000002',
  carol: '00000000-0000-4000-8000-000000000003',
  dave: '00000000-0000-4000-8000-000000000004',
};
// Created by the migrations themselves.
const MIGRATION_TABLES = ['trip_members', 'trip_invites', 'checklists', 'checklist_items', 'user_cities', 'trip_share_links', 'exchange_rates'];

export const migration = (name) => readFile(new URL(`../../supabase/migrations/${name}`, import.meta.url), 'utf8');

export async function hostedDb() {
  const db = new PGlite();
  const columns = (await readJson('../../supabase/schema/columns.json'))
    .filter((c) => !MIGRATION_TABLES.includes(c.table_name) && !(c.table_name === 'diary_entries' && c.column_name === 'visibility'));
  const policies = (await readJson('../../supabase/schema/policies.json')).filter((p) => !MIGRATION_TABLES.includes(p.tablename));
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
  const rows = async (sql, params = []) => (await db.query(sql, params)).rows;
  async function as(user) {
    await db.exec('reset role;');
    await db.query("select set_config('request.jwt.claim.sub', $1, false)", [users[user] ?? '']);
    await db.exec(user ? 'set role authenticated;' : 'set role anon;');
  }
  return { db, rows, as };
}
