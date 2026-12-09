import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { hostedDb, migration, users } from './helpers/hosted-db.mjs';

// Runs the sharing, photos and share-links migrations and checks what owners, members and
// visitors without an account can do.
const tripId = '00000000-0000-4000-8000-000000000101';
const hash = (token) => createHash('sha256').update(token).digest('hex');

test('share links migration: owner-only links, a public view with listed fields only', async (t) => {
  const { db, rows, as } = await hostedDb();
  try {
    for (const name of ['20261204_trip_members.sql', '20261210_trip_photos.sql']) await db.exec(await migration(name));
    await db.exec(`
      insert into storage.buckets (id, name) values ('trip-photos', 'trip-photos') on conflict do nothing;
      insert into public.trips (id, user_id, title, destination, start_date, end_date, budget, cover_image_path)
        values ('${tripId}', '${users.alice}', 'Porto', 'Porto', '2027-10-01', '2027-10-04', 900, '${tripId}/${users.alice}/cover.jpg');
      insert into public.trip_members (trip_id, user_id, role) values ('${tripId}', '${users.bob}', 'editor');
      insert into public.trip_activities (trip_id, user_id, title, activity_date, cost) values ('${tripId}', '${users.alice}', 'Tasting', '2027-10-02', 40);
      insert into storage.objects (bucket_id, name) values ('trip-photos', '${tripId}/${users.alice}/cover.jpg'), ('trip-photos', '${tripId}/${users.alice}/other.jpg');
    `);

    await t.test('applies cleanly twice and allows the "public" visibility', async () => {
      const sql = await migration('20261211_share_links.sql');
      await db.exec(sql);
      await db.exec(sql);
      await as('alice');
      await rows(`insert into public.diary_entries (trip_id, title, content, visibility) values ($1, 'Postcard', 'Hi all', 'public'), ($1, 'Secret', 'Mine', 'private')`, [tripId]);
      await assert.rejects(db.query(`insert into public.diary_entries (trip_id, title, visibility) values ($1, 'x', 'everyone')`, [tripId]), { code: '23514' });
      await as('bob');
      assert.deepEqual((await rows('select title from public.diary_entries')).map((r) => r.title), ['Postcard']); // public = the trip too
    });

    await t.test('only the owner manages links', async () => {
      await as('bob');
      await assert.rejects(db.query(`insert into public.trip_share_links (trip_id, token_hash) values ($1, $2)`, [tripId, hash('bob')]), { code: '42501' });
      await as('alice');
      await rows(`insert into public.trip_share_links (trip_id, token_hash, show_diary) values ($1, $2, true)`, [tripId, hash('family')]);
      await rows(`insert into public.trip_share_links (trip_id, token_hash, expires_at) values ($1, $2, now() - interval '1 day')`, [tripId, hash('old')]);
      await as('bob');
      assert.deepEqual(await rows('select * from public.trip_share_links'), []);
      await as(null);
      await assert.rejects(db.query('select * from public.trip_share_links'), { code: '42501' });
    });

    await t.test('a visitor sees only the listed fields, and the view is counted', async () => {
      await as(null);
      const [{ page }] = await rows('select public.public_trip($1) as page', [hash('family')]);
      assert.deepEqual(Object.keys(page.trip).sort(), ['description', 'destination', 'end_date', 'has_cover', 'start_date', 'title']);
      assert.equal(page.trip.has_cover, true);
      assert.match((await rows('select public.public_trip_cover($1) as p', [hash('family')]))[0].p, /cover\.jpg$/);
      assert.equal((await rows('select public.public_trip_cover($1) as p', [hash('old')]))[0].p, null);
      assert.deepEqual(Object.keys(page.plan[0]).sort(), ['activity_date', 'category', 'description', 'end_date', 'icon', 'start_time', 'title']);
      assert.deepEqual(page.diary.map((e) => e.title), ['Postcard']);
      assert.doesNotMatch(JSON.stringify(page), /00000000-0000-4000-8000-00000000000|900|Secret/);
      assert.equal((await rows('select public.public_trip($1) as page', [hash('old')]))[0].page, null);
      assert.equal((await rows('select public.public_trip($1) as page', [hash('nope')]))[0].page, null);
      await db.exec('reset role;');
      const [link] = await rows(`select view_count, last_viewed_at from public.trip_share_links where token_hash = $1`, [hash('family')]);
      assert.equal(link.view_count, 1);
      assert.ok(link.last_viewed_at);
    });

    await t.test('a visitor may load the shared trip’s cover, nothing else', async () => {
      await as(null);
      assert.deepEqual((await rows('select name from storage.objects')).map((r) => r.name.split('/').pop()), ['cover.jpg']);
      await as('alice');
      await rows('delete from public.trip_share_links where trip_id = $1', [tripId]);
      await as(null);
      assert.deepEqual(await rows('select name from storage.objects'), []);
    });
  } finally {
    await db.close();
  }
});
