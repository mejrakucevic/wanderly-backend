import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { hostedDb, migration, users } from './helpers/hosted-db.mjs';

// Runs the migrations up to 20261213_places.sql and checks place values and pins on share links.
const tripId = '00000000-0000-4000-8000-000000000101';
const hash = (token) => createHash('sha256').update(token).digest('hex');

test('places migration: checked place values, pins on share links without provider IDs', async (t) => {
  const { db, rows, as } = await hostedDb();
  try {
    for (const name of ['20261204_trip_members.sql', '20261210_trip_photos.sql', '20261211_share_links.sql']) await db.exec(await migration(name));
    await db.exec(`insert into public.trips (id, user_id, title, destination, start_date, end_date) values ('${tripId}', '${users.alice}', 'Lisbon', 'Lisbon', '2027-05-01', '2027-05-03');`);

    await t.test('applies cleanly twice', async () => {
      const sql = await migration('20261213_places.sql');
      await db.exec(sql);
      await db.exec(sql);
    });

    await t.test('only well-formed places are stored', async () => {
      await as('alice');
      const insert = (place) => db.query(`insert into public.trip_activities (trip_id, user_id, title, activity_date, place) values ($1, auth.uid(), 'Hotel', '2027-05-01', $2::jsonb)`, [tripId, JSON.stringify(place)]);
      await insert({ name: 'Hotel Alfama', lat: 38.71, lng: -9.13, address: 'Rua do Salvador 2b', provider_id: 'osm:N42' });
      await assert.rejects(insert({ name: 'Nowhere', lat: 120, lng: 0 }), { code: '23514' });
      await assert.rejects(insert({ lat: 1, lng: 1 }), { code: '23514' });
      await assert.rejects(insert('just text'), { code: '23514' });
      await rows(`insert into public.diary_entries (trip_id, title, visibility, place) values ($1, 'Tram', 'public', '{"name":"Tram 28","lat":38.7,"lng":-9.1}')`, [tripId]);
    });

    await t.test('share links show name, address and coordinates only', async () => {
      await as('alice');
      await rows(`insert into public.trip_share_links (trip_id, token_hash, show_diary) values ($1, $2, true)`, [tripId, hash('x')]);
      await as(null);
      const [{ page }] = await rows('select public.public_trip($1) as page', [hash('x')]);
      assert.deepEqual(page.plan[0].place, { name: 'Hotel Alfama', address: 'Rua do Salvador 2b', lat: 38.71, lng: -9.13 });
      assert.equal(page.diary[0].place.name, 'Tram 28');
      assert.doesNotMatch(JSON.stringify(page), /osm:/);
    });
  } finally {
    await db.close();
  }
});
