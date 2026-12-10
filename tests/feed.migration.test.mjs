import assert from 'node:assert/strict';
import test from 'node:test';
import { hostedDb, migration, users } from './helpers/hosted-db.mjs';

// Runs the migrations up to 20261214_feed.sql and checks posting, the feed functions and photos.
const tripId = '00000000-0000-4000-8000-000000000101';

test('feed migration: public posts only, listed fields only, findable only after posting', async (t) => {
  const { db, rows, as } = await hostedDb();
  try {
    for (const name of ['20261204_trip_members.sql', '20261207_profile_photos.sql', '20261210_trip_photos.sql', '20261211_share_links.sql', '20261213_places.sql']) {
      await db.exec(await migration(name));
    }
    await db.exec(`
      insert into public.trips (id, user_id, title, destination, start_date, end_date) values ('${tripId}', '${users.alice}', 'Secret trip', 'Hidden', '2027-04-01', '2027-04-05');
      insert into public.profiles (id, full_name, username, avatar_path) values ('${users.alice}', 'Abc Traveller', 'abc', '${users.alice}/me.jpg'), ('${users.dave}', 'Dave', 'dave', null);
      insert into storage.objects (bucket_id, name) values
        ('avatars', '${users.alice}/me.jpg'), ('avatars', '${users.dave}/me.jpg'),
        ('trip-photos', '${tripId}/${users.alice}/posted.jpg'), ('trip-photos', '${tripId}/${users.alice}/private.jpg');
    `);
    let posted;

    await t.test('applies cleanly twice', async () => {
      const sql = await migration('20261214_feed.sql');
      await db.exec(sql);
      await db.exec(sql);
    });

    await t.test('only public entries are posted, and leaving public takes them off', async () => {
      await as('alice');
      const [notPublic] = await rows(`insert into public.diary_entries (trip_id, title, visibility, posted_at) values ($1, 'x', 'trip', now()) returning posted_at`, [tripId]);
      assert.equal(notPublic.posted_at, null); // the trigger never lets a non-public entry be posted
      [posted] = await rows(`insert into public.diary_entries (trip_id, title, content, visibility, posted_at) values ($1, 'Sunrise', 'Wow', 'public', now()) returning id`, [tripId]);
      const [quiet] = await rows(`insert into public.diary_entries (trip_id, title, visibility) values ($1, 'Only for links', 'public') returning id`, [tripId]);
      const [later] = await rows(`insert into public.diary_entries (trip_id, title, visibility, posted_at) values ($1, 'Later', 'public', now()) returning id`, [tripId]);
      await rows(`update public.diary_entries set visibility = 'trip' where id = $1`, [later.id]);
      const [{ posted_at }] = await rows('select posted_at from public.diary_entries where id = $1', [later.id]);
      assert.equal(posted_at, null);
      await rows(`insert into public.diary_photos (entry_id, user_id, storage_path) values ($1, auth.uid(), $2), ($3, auth.uid(), $4)`,
        [posted.id, `${tripId}/${users.alice}/posted.jpg`, quiet.id, `${tripId}/${users.alice}/private.jpg`]);
    });

    await t.test('the feed shows posted entries with the listed fields, to signed-in users only', async () => {
      await as('carol'); // not in the trip
      const feed = await rows('select * from public.feed_posts(20, null, null)');
      assert.deepEqual(feed.map((p) => p.title), ['Sunrise']);
      assert.deepEqual(Object.keys(feed[0]).sort(), ['author_avatar_path', 'author_full_name', 'author_id', 'author_username', 'content', 'entry_date', 'id', 'mine', 'place', 'posted_at', 'title']);
      assert.doesNotMatch(JSON.stringify(feed), /Secret trip|Hidden|00000000-0000-4000-8000-000000000101/);
      assert.deepEqual((await rows('select storage_path from public.feed_photos($1)', [[posted.id]])).map((r) => r.storage_path.split('/').pop()), ['posted.jpg']);
      await as(null);
      await assert.rejects(db.query('select * from public.feed_posts(20, null, null)'), { code: '42501' });
    });

    await t.test('people search is plain text; only people who post are found or shown', async () => {
      await as('carol');
      assert.deepEqual((await rows(`select username from public.search_people('abc')`)).map((r) => r.username), ['abc']);
      assert.deepEqual(await rows(`select * from public.search_people('a_c')`), []); // "_" is a character, not a wildcard
      assert.deepEqual(await rows(`select * from public.search_people('dave')`), []);
      assert.equal((await rows('select * from public.public_person($1)', [users.alice]))[0].posts, 1);
      assert.deepEqual(await rows('select * from public.public_person($1)', [users.dave]), []);
      assert.equal((await rows('select * from public.public_person($1)', [users.carol])).length, 1); // yourself
    });

    await t.test('signed-in users may load posted photos and posters’ avatars, nothing else', async () => {
      await as('carol');
      assert.deepEqual((await rows('select name from storage.objects')).map((r) => r.name.split('/').pop()).sort(), ['me.jpg', 'posted.jpg']);
      assert.deepEqual((await rows(`select name from storage.objects where bucket_id = 'avatars'`)).map((r) => r.name.split('/')[0]), [users.alice]);
    });

    await t.test('usernames are unique, ignoring case', async () => {
      await db.exec('reset role;');
      await assert.rejects(db.query(`insert into public.profiles (id, username) values ($1, 'ABC')`, [users.bob]), { code: '23505' });
    });
  } finally {
    await db.close();
  }
});
