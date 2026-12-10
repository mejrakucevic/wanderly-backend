import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';

// Runs supabase/migrations/20261209_user_cities.sql on a minimal stand-in for auth and checks it.
const migration = await readFile(new URL('../supabase/migrations/20261209_user_cities.sql', import.meta.url), 'utf8');
const alice = '00000000-0000-4000-8000-000000000001';
const bob = '00000000-0000-4000-8000-000000000002';
const sarajevo = `'R2567380', 'Sarajevo', 'BA', 43.86, 18.41`;

test('user cities migration: one row per city, own rows only', async (t) => {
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
      create table auth.users (id uuid primary key);
      insert into auth.users values ('${alice}'), ('${bob}');
    `);
    const rows = async (sql, params = []) => (await db.query(sql, params)).rows;
    async function as(user) {
      await db.exec('reset role;');
      await db.query("select set_config('request.jwt.claim.sub', $1, false)", [user ?? '']);
      await db.exec(user ? 'set role authenticated;' : 'set role anon;');
    }
    const insert = `insert into public.user_cities (place_id, name, country_code, latitude, longitude) values (${sarajevo}) returning *`;

    await t.test('applies cleanly twice', async () => {
      await db.exec(migration);
      await db.exec(migration);
    });
    await t.test('a city is added once per user, with its owner set automatically', async () => {
      await as(alice);
      const [row] = await rows(insert);
      assert.equal(row.user_id, alice);
      assert.equal(row.status, 'visited');
      await assert.rejects(db.query(insert), { code: '23505' });
      await assert.rejects(db.query(`insert into public.user_cities (place_id, name, country_code, latitude, longitude) values ('Q1', 'Bad', 'BA', 0, 0)`), { code: '23514' });
      await as(bob);
      assert.equal((await rows(insert)).length, 1);
    });
    await t.test('nobody reads or changes someone else’s cities', async () => {
      await as(bob);
      assert.equal((await rows('select * from public.user_cities')).length, 1);
      await assert.rejects(db.query(`insert into public.user_cities (user_id, place_id, name, country_code, latitude, longitude) values ('${alice}', 'R1', 'X', 'BA', 0, 0)`), { code: '42501' });
      assert.deepEqual(await rows(`update public.user_cities set name = 'Mine' where user_id = '${alice}' returning id`), []);
      await as(null);
      await assert.rejects(db.query('select * from public.user_cities'), { code: '42501' });
    });
  } finally {
    await db.close();
  }
});
