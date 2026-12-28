import assert from 'node:assert/strict';
import test from 'node:test';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import { createApp } from '../dist/app.js';
import { clearExternalCache, setExternalFetch } from '../dist/utils/external-fetch.js';

/** The last arguments the API sent to recent_trip_activity. */
let lastActivityArgs;
import { resetOsmState } from '../dist/services/osm.service.js';
import { configureAi } from '../dist/services/ai/provider.js';
import { ApiError } from '../dist/utils/api-error.js';

const alice = '00000000-0000-4000-8000-000000000001';
const bob = '00000000-0000-4000-8000-000000000002';
const carol = '00000000-0000-4000-8000-000000000003';
const dave = '00000000-0000-4000-8000-000000000004';
// Test tokens and the users they belong to; emails stand in for auth.users.
const tokens = { 'valid-alice': alice, 'valid-bob': bob, 'valid-carol': carol, 'valid-dave': dave };
const emails = { [alice]: 'alice@example.com', [bob]: 'bob@example.com', [carol]: 'carol@example.com', [dave]: 'dave@example.com' };
const sha256 = (text) => createHash('sha256').update(text).digest('hex');
const aliceTrip = '00000000-0000-4000-8000-000000000011';
const bobTrip = '00000000-0000-4000-8000-000000000012';
const bobLocation = '00000000-0000-4000-8000-000000000022';
const bobCountry = '00000000-0000-4000-8000-000000000032';
const bobExpense = '00000000-0000-4000-8000-000000000042';
const bobEntry = '00000000-0000-4000-8000-000000000052';
const bobActivity = '00000000-0000-4000-8000-000000000062';

test('HTTP API validates authentication, ownership and input', async (t) => {
  const tables = {
    trips: [
      { id: aliceTrip, user_id: alice, title: 'Lisbon', start_date: '2027-06-01', end_date: '2027-06-07' },
      { id: bobTrip, user_id: bob, title: 'Vienna', start_date: '2027-06-01', end_date: '2027-06-07' },
    ],
    locations: [{ id: bobLocation, user_id: bob }],
    diary_entries: [{ id: bobEntry, trip_id: bobTrip, user_id: bob, title: 'Bob day', entry_date: '2027-06-02' }],
    profiles: [{ id: alice, full_name: 'Alice' }, { id: bob, full_name: 'Bob' }],
    trip_activities: [{ id: bobActivity, trip_id: bobTrip, user_id: bob, category: 'stay', title: 'Bob hotel', activity_date: '2027-06-01' }],
    expenses: [{ id: bobExpense, trip_id: bobTrip, user_id: bob, title: 'Bob dinner', amount: 30, category: 'food', expense_date: '2027-06-02' }],
    user_countries: [{ id: bobCountry, user_id: bob, country_code: 'IT', status: 'visited', visited_at: null }],
    trip_members: [],
    trip_invites: [],
    checklists: [],
    checklist_items: [],
    user_cities: [],
    diary_photos: [],
    trip_share_links: [],
    trip_capsules: [],
    capsule_notes: [],
    exchange_rates: [],
  };
  const removedFiles = [];
  /** Files waiting for removal, as public.storage_trash would list them (20261229_photo_cleanup.sql). */
  const trash = [];
  let nextId = 100;
  /** Minimal PostgREST or() filter: "a.eq.x,b.in.(y,z),and(c.eq.w,...)". */
  function orFilter(expression) {
    const split = (text) => {
      const parts = [];
      let depth = 0;
      let current = '';
      for (const char of text) {
        if (char === ',' && depth === 0) { parts.push(current); current = ''; continue; }
        if (char === '(') depth += 1;
        if (char === ')') depth -= 1;
        current += char;
      }
      return [...parts, current];
    };
    const term = (text) => {
      if (text.startsWith('and(')) {
        const all = split(text.slice(4, -1)).map(term);
        return (row) => all.every((test) => test(row));
      }
      const [key, op, ...rest] = text.split('.');
      const value = rest.join('.');
      if (op === 'eq') return (row) => String(row[key]) === value;
      if (op === 'in') return (row) => value.slice(1, -1).split(',').includes(row[key]);
      if (op === 'is' && value === 'null') return (row) => row[key] === null || row[key] === undefined;
      if (op === 'gt') return (row) => row[key] > value;
      throw new Error(`Unsupported or() term ${text}`);
    };
    const any = split(expression).map(term);
    return (row) => any.some((test) => test(row));
  }
  const signedOut = [];
  const session = { access_token: 'access', refresh_token: 'refresh', token_type: 'bearer', expires_at: 2000000000, provider_token: 'must-not-leak' };
  // Deliberately NO simulated RLS: the API must apply its own ownership filters.
  function client(token) {
    return {
      storage: {
        from: () => ({
          download: async () => ({ data: new Blob([Uint8Array.from([0xff, 0xd8, 0xff])], { type: 'image/jpeg' }), error: null }),
          createSignedUrl: async (path) => ({ data: { signedUrl: `https://signed.example/${path}` }, error: null }),
          createSignedUrls: async (paths) => ({ data: paths.map((path) => ({ path, signedUrl: `https://signed.example/${path}` })), error: null }),
          remove: async (paths) => { removedFiles.push(...paths); return { data: paths.map((name) => ({ name })), error: null }; },
        }),
      },
      auth: {
        getUser: async () => tokens[token]
          ? { data: { user: { id: tokens[token], email: emails[tokens[token]] } }, error: null }
          : { data: { user: null }, error: { status: token === 'auth-down' ? 503 : 401 } },
        signUp: async ({ email }) => email === 'alice@example.com'
          ? { data: { user: null, session: null }, error: { status: 422, code: 'user_already_exists' } }
          : { data: { user: { id: bob, email, identities: [] }, session }, error: null },
        signInWithPassword: async ({ email, password }) => email === 'alice@example.com' && password === 'correct-password'
          ? { data: { user: { id: alice, email, aud: 'authenticated' }, session }, error: null }
          : { data: { user: null, session: null }, error: { status: 400, code: 'invalid_credentials' } },
        admin: { signOut: async (jwt, scope) => { signedOut.push({ jwt, scope }); return { data: null, error: null }; } },
      },
      // Database functions from supabase/migrations/20261204_trip_members.sql, without RLS.
      async rpc(name, args) {
        const me = tokens[token];
        const roleIn = (tripId) => {
          const trip = tables.trips.find((row) => row.id === tripId);
          if (!trip) return null;
          return trip.user_id === me ? 'owner' : tables.trip_members.find((m) => m.trip_id === tripId && m.user_id === me)?.role ?? null;
        };
        const usable = (invite) => invite && invite.expires_at > new Date().toISOString();
        if (name === 'public_trip') {
          // Like the SQL function: count the view, then build the answer field by field.
          const link = tables.trip_share_links.find((l) => l.token_hash === args.p_token_hash && (!l.expires_at || l.expires_at > new Date().toISOString()));
          if (!link) return { data: null, error: null };
          link.view_count = (link.view_count ?? 0) + 1;
          link.last_viewed_at = new Date().toISOString();
          const trip = tables.trips.find((row) => row.id === link.trip_id);
          return { data: {
            trip: { title: trip.title, destination: trip.destination, start_date: trip.start_date, end_date: trip.end_date, description: trip.description ?? null, has_cover: Boolean(trip.cover_image_path) },
            plan: link.show_plan ? tables.trip_activities.filter((a) => a.trip_id === trip.id).map((a) => ({ category: a.category, icon: a.icon ?? null, title: a.title, description: a.description ?? null, activity_date: a.activity_date, end_date: a.end_date ?? null, start_time: a.start_time ?? null, place: a.place ? { name: a.place.name, address: a.place.address ?? null, lat: a.place.lat, lng: a.place.lng } : null })) : null,
            diary: link.show_diary ? tables.diary_entries.filter((e) => e.trip_id === trip.id && e.visibility === 'public').map((e) => ({ title: e.title, content: e.content ?? '', entry_date: e.entry_date, place: e.place ? { name: e.place.name, address: e.place.address ?? null, lat: e.place.lat, lng: e.place.lng } : null })) : null,
          }, error: null };
        }
        // The capsule functions from supabase/migrations/20261216_time_capsules.sql.
        if (name.includes('capsule')) {
          const fail = (code) => ({ data: null, error: { code } });
          const id = () => `00000000-0000-4000-8000-${String(nextId++).padStart(12, '0')}`;
          const today = new Date().toISOString().slice(0, 10);
          const role = roleIn(args.p_trip_id);
          if (!role) return fail('P0002');
          if (name === 'list_trip_capsules') {
            return { data: tables.trip_capsules.filter((c) => c.trip_id === args.p_trip_id).map((c) => {
              const notes = tables.capsule_notes.filter((n) => n.capsule_id === c.id);
              return { id: c.id, title: c.title, opens_on: c.opens_on, is_open: c.opens_on <= today, created_at: 'now', can_delete: c.created_by === me || role === 'owner',
                i_added: notes.some((n) => n.user_id === me), authors: notes.map((n) => ({ user_id: n.user_id, name: null })), notes: c.opens_on <= today ? notes.map((n) => ({ ...n, name: null })) : null };
            }), error: null };
          }
          if (name === 'create_trip_capsule') {
            if (args.p_opens_on <= today) return fail('22023');
            const capsule = { id: id(), trip_id: args.p_trip_id, created_by: me, title: args.p_title, opens_on: args.p_opens_on };
            tables.trip_capsules.push(capsule);
            tables.capsule_notes.push({ id: id(), capsule_id: capsule.id, user_id: me, message: args.p_message, photo_path: args.p_photo_path });
            return { data: capsule.id, error: null };
          }
          const capsule = tables.trip_capsules.find((c) => c.id === args.p_capsule_id && c.trip_id === args.p_trip_id);
          if (!capsule) return fail('P0002');
          const mine = tables.capsule_notes.find((n) => n.capsule_id === capsule.id && n.user_id === me);
          if (name === 'delete_trip_capsule') {
            if (capsule.created_by !== me && role !== 'owner') return fail('42501');
            tables.trip_capsules = tables.trip_capsules.filter((c) => c !== capsule);
            return { data: mine?.photo_path ?? null, error: null };
          }
          if (capsule.opens_on <= today) return fail('55000');
          if (name === 'add_capsule_note') {
            if (mine) return fail('23505');
            tables.capsule_notes.push({ id: id(), capsule_id: capsule.id, user_id: me, message: args.p_message, photo_path: args.p_photo_path });
            return { data: 'note', error: null };
          }
          if (!mine) return fail('P0002');
          tables.capsule_notes = tables.capsule_notes.filter((n) => n !== mine);
          return { data: mine.photo_path, error: null };
        }
        // The feed functions from supabase/migrations/20261214_feed.sql.
        const posted = () => tables.diary_entries.filter((e) => e.posted_at && e.visibility === 'public');
        const profileOf = (id) => tables.profiles.find((p) => p.id === id) ?? {};
        if (name === 'feed_posts') {
          const rows = posted()
            .filter((e) => (!args.p_before || e.posted_at < args.p_before) && (!args.p_author || e.user_id === args.p_author))
            .sort((a, b) => b.posted_at.localeCompare(a.posted_at) || b.id.localeCompare(a.id))
            .slice(0, args.p_limit)
            .map((e) => ({ id: e.id, title: e.title, content: e.content ?? '', entry_date: e.entry_date, place: e.place ?? null, posted_at: e.posted_at, mine: e.user_id === me,
              author_id: e.user_id, author_full_name: profileOf(e.user_id).full_name ?? null, author_username: profileOf(e.user_id).username ?? null, author_avatar_path: profileOf(e.user_id).avatar_path ?? null }));
          return { data: rows, error: null };
        }
        if (name === 'claim_storage_trash') {
          const mine = trash.filter((item) => item.user_id === me).map((item) => item.path);
          trash.splice(0, trash.length, ...trash.filter((item) => item.user_id !== me));
          return { data: mine, error: null };
        }
        if (name === 'recent_trip_activity') {
          lastActivityArgs = args;
          return { data: [{ kind: 'entry', trip_id: 't1', trip_title: 'Rome', item_id: 'e1', title: 'Day one', actor_id: 'u2', actor_name: '@bob', created_at: '2026-12-17T10:00:00+00:00' }], error: null };
        }
        if (name === 'feed_photos') {
          const ids = new Set(posted().map((e) => e.id));
          return { data: tables.diary_photos.filter((p) => args.p_entry_ids.includes(p.entry_id) && ids.has(p.entry_id)).map((p) => ({ id: p.id, entry_id: p.entry_id, storage_path: p.storage_path })), error: null };
        }
        const postsBy = (id) => posted().filter((e) => e.user_id === id).length;
        if (name === 'search_people') {
          const q = args.p_query.toLowerCase();
          return { data: tables.profiles.filter((p) => postsBy(p.id) > 0 && ((p.full_name ?? '').toLowerCase().includes(q) || (p.username ?? '').toLowerCase().includes(q)))
            .map((p) => ({ id: p.id, full_name: p.full_name ?? null, username: p.username ?? null, avatar_path: p.avatar_path ?? null, posts: postsBy(p.id) })), error: null };
        }
        if (name === 'public_person') {
          if (args.p_id !== me && !postsBy(args.p_id)) return { data: [], error: null };
          const p = profileOf(args.p_id);
          return { data: [{ id: args.p_id, full_name: p.full_name ?? null, username: p.username ?? null, avatar_path: p.avatar_path ?? null, bio: p.bio ?? null, posts: postsBy(args.p_id) }], error: null };
        }
        if (name === 'public_trip_cover') {
          const link = tables.trip_share_links.find((l) => l.token_hash === args.p_token_hash && (!l.expires_at || l.expires_at > new Date().toISOString()));
          return { data: link ? tables.trips.find((row) => row.id === link.trip_id)?.cover_image_path ?? null : null, error: null };
        }
        if (name === 'list_trip_members') {
          if (!roleIn(args.p_trip_id)) return { data: null, error: { code: 'P0002' } };
          const trip = tables.trips.find((row) => row.id === args.p_trip_id);
          return { data: [
            { user_id: trip.user_id, email: emails[trip.user_id] ?? null, role: 'owner', joined_at: '2026-01-01T00:00:00Z' },
            ...tables.trip_members.filter((m) => m.trip_id === trip.id).map((m) => ({ user_id: m.user_id, email: emails[m.user_id] ?? null, role: m.role, joined_at: m.created_at })),
          ], error: null };
        }
        const invite = tables.trip_invites.find((row) => row.token_hash === args.p_token_hash);
        if (name === 'preview_trip_invite') {
          if (!usable(invite) || (invite.max_uses !== null && invite.uses >= invite.max_uses)) return { data: [], error: null };
          const trip = tables.trips.find((row) => row.id === invite.trip_id);
          return { data: [{ trip_id: trip.id, title: trip.title, destination: trip.destination, start_date: trip.start_date, end_date: trip.end_date, role: invite.role, expires_at: invite.expires_at, already_member: roleIn(trip.id) !== null }], error: null };
        }
        if (name === 'accept_trip_invite') {
          if (!usable(invite)) return { data: null, error: { code: 'P0002' } };
          const existing = roleIn(invite.trip_id);
          if (existing) return { data: [{ trip_id: invite.trip_id, role: existing }], error: null };
          if (invite.max_uses !== null && invite.uses >= invite.max_uses) return { data: null, error: { code: 'P0002' } };
          tables.trip_members.push({ trip_id: invite.trip_id, user_id: me, role: invite.role, created_at: new Date().toISOString() });
          invite.uses += 1;
          return { data: [{ trip_id: invite.trip_id, role: invite.role }], error: null };
        }
        throw new Error(`Unknown function ${name}`);
      },
      from(table) {
        const filters = [];
        let operation = 'select';
        let payload;
        let page;
        let columns = '*';
        function run(single = false) {
          let rows = tables[table].filter((row) => filters.every((matches) => matches(row)));
          if (operation === 'insert' && Array.isArray(payload)) {
            rows = payload.map((value) => ({ id: `00000000-0000-4000-8000-${String(nextId++).padStart(12, '0')}`, checked: false, ...value }));
            tables[table].push(...rows);
          } else if (table === 'user_cities' && operation === 'insert' && tables.user_cities.some((row) => row.user_id === payload.user_id && row.place_id === payload.place_id)) {
            return { data: null, error: { code: '23505' } }; // unique (user_id, place_id)
          } else if (table === 'profiles' && operation === 'upsert' && payload.username && tables.profiles.some((row) => row.id !== payload.id && row.username?.toLowerCase() === payload.username.toLowerCase())) {
            return { data: null, error: { code: '23505' } }; // profiles_username_unique
          } else if (operation === 'insert' || operation === 'upsert') {
            const existing = operation === 'upsert' ? tables[table].find((row) => row.id === payload.id) : null;
            const row = existing ?? { id: `00000000-0000-4000-8000-${String(nextId++).padStart(12, '0')}`, ...(table === 'trip_invites' ? { uses: 0, created_at: new Date(Date.now() + nextId).toISOString() } : {}) };
            Object.assign(row, payload);
            if (!existing) tables[table].push(row);
            rows = [row];
          } else if (operation === 'update') rows.forEach((row) => Object.assign(row, payload));
          else if (operation === 'delete') tables[table] = tables[table].filter((row) => !rows.includes(row));
          if (page) rows = rows.slice(page[0], page[1] + 1);
          // Like PostgREST, return only the selected columns.
          if (columns !== '*') rows = rows.map((row) => Object.fromEntries(columns.split(',').map((name) => [name, row[name]])));
          return { data: single ? rows[0] ?? null : rows, error: null };
        }
        const query = {
          select(fields = '*') { columns = fields; return query; },
          eq(key, value) { filters.push((row) => row[key] === value); return query; },
          in(key, values) { filters.push((row) => values.includes(row[key])); return query; },
          gt(key, value) { filters.push((row) => row[key] > value); return query; },
          or(expression) { filters.push(orFilter(expression)); return query; },
          order() { return query; },
          range(start, end) { page = [start, end]; return query; },
          limit(count) { page = [0, count - 1]; return query; },
          insert(value) { operation = 'insert'; payload = value; return query; },
          upsert(value) { operation = 'upsert'; payload = value; return query; },
          update(value) { operation = 'update'; payload = value; return query; },
          delete() { operation = 'delete'; return query; },
          maybeSingle: async () => run(true),
          single: async () => run(true),
          then(resolve, reject) { return Promise.resolve(run()).then(resolve, reject); },
        };
        return query;
      },
    };
  }
  const server = createApp({ createClient: client, allowedOrigins: ['http://localhost:8081'] }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  async function request(path, { token = 'valid-alice', body, method = 'GET', headers = {} } = {}) {
    const response = await fetch(`${base}${path}`, {
      method, headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return { status: response.status, data: response.status === 204 ? null : await response.json() };
  }
  try {
    await t.test('health works without authentication', async () => {
      assert.equal((await request('/health', { token: null })).status, 200);
    });
    await t.test('Swagger UI is served and documents every route', async () => {
      const page = await fetch(`${base}/api-docs/`);
      assert.equal(page.status, 200);
      assert.match(await page.text(), /swagger-ui/);
      const { openApiDocument } = await import('../dist/docs/openapi.js');
      const operations = Object.values(openApiDocument.paths).flatMap((item) => Object.keys(item).filter((key) => key !== 'parameters'));
      assert.equal(operations.length, 86); // 85 API routes + /health
      const tripBody = openApiDocument.paths['/api/trips'].post.requestBody.content['application/json'].schema;
      assert.deepEqual(tripBody.required.sort(), ['destination', 'end_date', 'start_date', 'title']);
      assert.equal(tripBody.additionalProperties, false);
    });
    await t.test('auth: register, login and logout return safe JSON and correct statuses', async () => {
      const registered = await request('/api/auth/register', { token: null, method: 'POST', body: { email: 'NEW@example.com ', password: 'long-enough' } });
      assert.equal(registered.status, 201);
      assert.deepEqual(registered.data.user, { id: bob, email: 'new@example.com' });
      assert.equal(registered.data.session.provider_token, undefined);
      assert.equal((await request('/api/auth/register', { token: null, method: 'POST', body: { email: 'alice@example.com', password: 'long-enough' } })).status, 409);
      assert.equal((await request('/api/auth/register', { token: null, method: 'POST', body: { email: 'not-an-email', password: 'long-enough' } })).status, 400);
      assert.equal((await request('/api/auth/register', { token: null, method: 'POST', body: { email: 'x@example.com', password: 'short' } })).status, 400);
      assert.equal((await request('/api/auth/login', { token: null, method: 'POST', body: { email: 'alice@example.com', password: 'wrong' } })).status, 401);
      const loggedIn = await request('/api/auth/login', { token: null, method: 'POST', body: { email: 'alice@example.com', password: 'correct-password' } });
      assert.equal(loggedIn.status, 200);
      assert.equal(loggedIn.data.session.access_token, 'access');
      assert.deepEqual(Object.keys(loggedIn.data.user).sort(), ['email', 'id']);
      assert.equal((await request('/api/auth/logout', { token: null, method: 'POST' })).status, 401);
      assert.equal((await request('/api/auth/logout', { method: 'POST' })).status, 204);
      assert.deepEqual(signedOut, [{ jwt: 'valid-alice', scope: 'local' }]);
    });
    await t.test('single-record reads return only the owner\u2019s records', async () => {
      for (const [path, id] of [['diary-entries', bobEntry], ['activities', bobActivity], ['expenses', bobExpense], ['countries', bobCountry]]) {
        assert.equal((await request(`/api/${path}/${id}`)).status, 404, path);
        assert.equal((await request(`/api/${path}/not-a-uuid`)).status, 400, path);
      }
      const entry = await request('/api/diary-entries', { method: 'POST', body: { title: 'Mine', trip_id: aliceTrip } });
      assert.equal((await request(`/api/diary-entries/${entry.data.id}`)).data.title, 'Mine');
      const expense = await request('/api/expenses', { method: 'POST', body: { trip_id: aliceTrip, title: 'Tea', amount: 3, category: 'food', expense_date: '2027-06-02' } });
      assert.equal((await request(`/api/expenses/${expense.data.id}`)).data.title, 'Tea');
      const activity = await request('/api/activities', { method: 'POST', body: { trip_id: aliceTrip, category: 'food', title: 'Dinner', activity_date: '2027-06-02' } });
      assert.equal((await request(`/api/activities/${activity.data.id}`)).data.title, 'Dinner');
      const country = await request('/api/countries', { method: 'POST', body: { country_code: 'ES', status: 'wishlist' } });
      assert.equal((await request(`/api/countries/${country.data.id}`)).data.country_code, 'ES');
      for (const [path, id] of [['diary-entries', entry.data.id], ['expenses', expense.data.id], ['activities', activity.data.id], ['countries', country.data.id]]) {
        assert.equal((await request(`/api/${path}/${id}`, { method: 'DELETE' })).status, 204);
      }
    });
    await t.test('missing and invalid tokens are rejected; outages remain distinguishable', async () => {
      assert.equal((await request('/api/trips', { token: null })).status, 401);
      assert.equal((await request('/api/trips', { token: 'invalid' })).status, 401);
      assert.equal((await request('/api/trips', { token: 'auth-down' })).status, 503);
    });
    await t.test('untrusted browser origins are rejected', async () => {
      assert.equal((await request('/health', { headers: { Origin: 'https://untrusted.example' } })).status, 403);
      assert.equal((await request('/health', { headers: { Origin: 'http://localhost:8081' } })).status, 200);
    });
    await t.test('lists contain only the authenticated owner’s records', async () => {
      const result = await request('/api/trips');
      assert.equal(result.status, 200);
      assert.deepEqual(result.data.map((row) => row.id), [aliceTrip]);
      assert.equal((await request('/api/me')).data.id, alice);
    });
    await t.test('cannot read, patch, or delete another owner’s trip', async () => {
      assert.equal((await request(`/api/trips/${bobTrip}`)).status, 404);
      assert.equal((await request(`/api/trips/${bobTrip}`, { method: 'PATCH', body: { title: 'Stolen' } })).status, 404);
      assert.equal((await request(`/api/trips/${bobTrip}`, { method: 'DELETE' })).status, 404);
    });
    const validTrip = { title: 'Summer', destination: 'Lisbon', start_date: '2027-06-01', end_date: '2027-06-07' };
    await t.test('trip creation derives ownership and rejects owner spoofing', async () => {
      const created = await request('/api/trips', { method: 'POST', body: validTrip });
      assert.equal(created.status, 201);
      assert.equal(created.data.user_id, alice);
      assert.equal((await request('/api/trips', { method: 'POST', body: { ...validTrip, user_id: bob } })).status, 400);
    });
    await t.test('invalid dates, IDs, pagination and empty updates are rejected', async () => {
      assert.equal((await request('/api/trips', { method: 'POST', body: { ...validTrip, end_date: '2027-05-01' } })).status, 400);
      assert.equal((await request(`/api/trips/${aliceTrip}`, { method: 'PATCH', body: { start_date: '2027-07-01' } })).status, 400);
      assert.equal((await request('/api/trips/not-a-uuid')).status, 400);
      assert.equal((await request('/api/trips?limit=10000')).status, 400);
      assert.equal((await request(`/api/trips/${aliceTrip}`, { method: 'PATCH', body: {} })).status, 400);
    });
    await t.test('diary entries can link only to owned trips and locations', async () => {
      assert.equal((await request('/api/diary-entries', { method: 'POST', body: { title: 'No', trip_id: bobTrip } })).status, 404);
      assert.equal((await request('/api/diary-entries', { method: 'POST', body: { title: 'No', trip_id: aliceTrip, location_id: bobLocation } })).status, 404);
      const created = await request('/api/diary-entries', { method: 'POST', body: { title: 'First day', trip_id: aliceTrip } });
      assert.equal(created.status, 201);
      assert.equal(created.data.user_id, alice);
      assert.equal((await request(`/api/diary-entries/${created.data.id}`, { method: 'PATCH', body: { trip_id: bobTrip } })).status, 404);
      assert.equal((await request(`/api/diary-entries/${created.data.id}`, { method: 'DELETE' })).status, 204);
    });
    await t.test('plan items: owned trips only, dates inside the trip, no client-set AI flag', async () => {
      const stay = { trip_id: aliceTrip, category: 'stay', title: 'Hotel Alfama', activity_date: '2027-06-01', end_date: '2027-06-04', cost: 420 };
      const created = await request('/api/activities', { method: 'POST', body: stay });
      assert.equal(created.status, 201);
      assert.equal(created.data.user_id, alice);
      assert.equal(created.data.ai_generated, false);
      assert.equal((await request('/api/activities', { method: 'POST', body: { ...stay, trip_id: bobTrip } })).status, 404);
      assert.equal((await request('/api/activities', { method: 'POST', body: { ...stay, ai_generated: true } })).status, 400);
      assert.equal((await request('/api/activities', { method: 'POST', body: { ...stay, category: 'spa' } })).status, 400);
      assert.equal((await request('/api/activities', { method: 'POST', body: { ...stay, cost: -5 } })).status, 400);
      assert.equal((await request('/api/activities', { method: 'POST', body: { ...stay, activity_date: '2027-05-31' } })).status, 400);
      assert.equal((await request('/api/activities', { method: 'POST', body: { ...stay, end_date: '2027-06-08' } })).status, 400);
      assert.equal((await request('/api/activities', { method: 'POST', body: { ...stay, start_time: '25:00' } })).status, 400);
      assert.equal((await request('/api/activities', { method: 'POST', body: { ...stay, icon: '<script>' } })).status, 400);
      assert.equal((await request(`/api/activities/${created.data.id}`, { method: 'PATCH', body: { icon: 'apartment' } })).data.icon, 'apartment');
      const train = await request('/api/activities', { method: 'POST', body: { trip_id: aliceTrip, category: 'transport', title: 'Train to Porto', activity_date: '2027-06-05', start_time: '09:30' } });
      assert.equal(train.status, 201);
      assert.deepEqual((await request(`/api/activities?trip_id=${aliceTrip}`)).data.map((row) => row.title).sort(), ['Hotel Alfama', 'Train to Porto']);
      assert.equal((await request(`/api/activities/${created.data.id}`, { method: 'PATCH', body: { end_date: '2027-05-30' } })).status, 400);
      assert.equal((await request(`/api/activities/${created.data.id}`, { method: 'PATCH', body: { cost: 390.5 } })).data.cost, 390.5);
      assert.equal((await request(`/api/activities/${created.data.id}`, { method: 'PATCH', body: { trip_id: bobTrip } })).status, 400);
      assert.equal((await request(`/api/activities/${train.data.id}`, { method: 'DELETE' })).status, 204);
    });
    await t.test('expenses: owned trips only, positive amounts, known categories', async () => {
      const lunch = { trip_id: aliceTrip, title: 'Lunch', amount: 18.5, category: 'food', expense_date: '2027-06-02' };
      const created = await request('/api/expenses', { method: 'POST', body: lunch });
      assert.equal(created.status, 201);
      assert.equal(created.data.user_id, alice);
      assert.equal((await request('/api/expenses', { method: 'POST', body: { ...lunch, trip_id: bobTrip } })).status, 404);
      assert.equal((await request('/api/expenses', { method: 'POST', body: { ...lunch, amount: 0 } })).status, 400);
      assert.equal((await request('/api/expenses', { method: 'POST', body: { ...lunch, amount: -3 } })).status, 400);
      assert.equal((await request('/api/expenses', { method: 'POST', body: { ...lunch, category: 'casino' } })).status, 400);
      assert.equal((await request('/api/expenses', { method: 'POST', body: { ...lunch, category: 'shopping' } })).status, 400);
      const stay = await request('/api/expenses', { method: 'POST', body: { ...lunch, title: 'Hostel', category: 'accommodation' } });
      assert.equal(stay.status, 201);
      assert.equal((await request(`/api/expenses/${stay.data.id}`, { method: 'DELETE' })).status, 204);
      assert.equal((await request('/api/expenses', { method: 'POST', body: { ...lunch, user_id: bob } })).status, 400);
      assert.deepEqual((await request('/api/expenses')).data.map((row) => row.title), ['Lunch']);
      assert.equal((await request(`/api/expenses/${created.data.id}`, { method: 'PATCH', body: { amount: 21 } })).data.amount, 21);
      assert.equal((await request(`/api/expenses/${created.data.id}`, { method: 'PATCH', body: { trip_id: bobTrip } })).status, 400);
      assert.equal((await request(`/api/expenses/${bobExpense}`, { method: 'PATCH', body: { amount: 1 } })).status, 404);
      assert.equal((await request(`/api/expenses/${bobExpense}`, { method: 'DELETE' })).status, 404);
      assert.equal((await request(`/api/expenses/${created.data.id}`, { method: 'DELETE' })).status, 204);
      assert.equal(tables.expenses.find((row) => row.id === bobExpense).amount, 30);
    });
    await t.test('trip sharing: invite links, roles, diary visibility, leaving and removing', async () => {
      const as = (who) => ({ token: `valid-${who}` });
      const call = (who, path, method = 'GET', body) => request(path, { ...as(who), method, body });

      // Only the owner creates invite links; the token is shown once and only its hash is stored.
      assert.equal((await call('bob', `/api/trips/${aliceTrip}/invites`, 'POST', { role: 'editor' })).status, 404);
      const editorLink = await call('alice', `/api/trips/${aliceTrip}/invites`, 'POST', { role: 'editor', max_uses: 1 });
      assert.equal(editorLink.status, 201);
      assert.match(editorLink.data.token, /^[A-Za-z0-9_-]{43}$/);
      assert.equal(editorLink.data.token_hash, undefined);
      assert.equal(tables.trip_invites.at(-1).token_hash, sha256(editorLink.data.token));
      assert.equal((await call('alice', `/api/trips/${aliceTrip}/invites`, 'POST', { role: 'owner' })).status, 400);
      assert.equal((await call('alice', `/api/trips/${aliceTrip}/invites`, 'POST', { role: 'viewer', expires_in_days: 31 })).status, 400);

      // Bob previews and joins as editor.
      const preview = await call('bob', `/api/invites/${editorLink.data.token}`);
      assert.deepEqual([preview.data.trip.title, preview.data.role, preview.data.already_member], ['Lisbon', 'editor', false]);
      const joined = await call('bob', `/api/invites/${editorLink.data.token}/accept`, 'POST');
      assert.deepEqual([joined.status, joined.data.id, joined.data.role], [200, aliceTrip, 'editor']);
      assert.deepEqual((await call('bob', '/api/trips')).data.map((trip) => `${trip.title}:${trip.role}`).sort(), ['Lisbon:editor', 'Vienna:owner']);
      assert.equal((await call('dave', `/api/invites/${editorLink.data.token}/accept`, 'POST')).status, 404); // one person only
      assert.equal((await call('dave', `/api/invites/${'x'.repeat(43)}`)).status, 404);
      assert.equal((await call('dave', '/api/invites/short')).status, 400);

      // Editors add and change plan items and spending; only the owner changes the trip.
      const tram = await call('bob', '/api/activities', 'POST', { trip_id: aliceTrip, category: 'transport', title: 'Tram 28', activity_date: '2027-06-02' });
      assert.deepEqual([tram.status, tram.data.user_id], [201, bob]);
      assert.ok((await call('alice', `/api/activities?trip_id=${aliceTrip}`)).data.some((row) => row.title === 'Tram 28'));
      assert.equal((await call('bob', '/api/expenses', 'POST', { trip_id: aliceTrip, title: 'Tickets', amount: 6, category: 'transport', expense_date: '2027-06-02' })).status, 201);
      assert.equal((await call('bob', `/api/trips/${aliceTrip}`, 'PATCH', { title: 'Mine' })).status, 403);
      assert.equal((await call('bob', `/api/trips/${aliceTrip}`, 'DELETE')).status, 403);
      assert.equal((await call('bob', `/api/trips/${aliceTrip}/invites`, 'POST', { role: 'viewer' })).status, 403);

      // Carol joins through a group link as a viewer: she reads, but cannot write.
      const viewerLink = await call('alice', `/api/trips/${aliceTrip}/invites`, 'POST', { role: 'viewer' });
      assert.equal((await call('carol', `/api/invites/${viewerLink.data.token}/accept`, 'POST')).data.role, 'viewer');
      assert.equal((await call('carol', `/api/invites/${editorLink.data.token}/accept`, 'POST')).data.role, 'viewer'); // another link never changes a member's role
      assert.equal((await call('carol', `/api/invites/${viewerLink.data.token}`)).data.already_member, true);
      assert.equal((await call('carol', `/api/invites/${viewerLink.data.token}/accept`, 'POST')).data.role, 'viewer'); // already in: keeps role
      assert.equal(tables.trip_invites.find((row) => row.token_hash === sha256(viewerLink.data.token)).uses, 1);
      assert.ok((await call('carol', `/api/expenses?trip_id=${aliceTrip}`)).data.some((row) => row.title === 'Tickets'));
      assert.equal((await call('carol', '/api/activities', 'POST', { trip_id: aliceTrip, category: 'food', title: 'No', activity_date: '2027-06-02' })).status, 403);
      assert.equal((await call('carol', `/api/activities/${tram.data.id}`, 'PATCH', { title: 'x' })).status, 403);
      assert.equal((await call('carol', `/api/activities/${tram.data.id}`, 'DELETE')).status, 403);
      assert.equal((await call('dave', `/api/activities/${tram.data.id}`)).status, 404);
      assert.equal((await call('dave', `/api/trips/${aliceTrip}`)).status, 404);

      // Everyone in the trip sees the members; only the owner sees invite links.
      const members = await call('carol', `/api/trips/${aliceTrip}/members`);
      assert.deepEqual(members.data.map((m) => `${m.email}:${m.role}`), ['alice@example.com:owner', 'bob@example.com:editor', 'carol@example.com:viewer']);
      assert.equal((await call('dave', `/api/trips/${aliceTrip}/members`)).status, 404);
      assert.equal((await call('bob', `/api/trips/${aliceTrip}/invites`)).status, 403);
      const invites = await call('alice', `/api/trips/${aliceTrip}/invites`);
      assert.equal(invites.data.length, 2);
      assert.ok(invites.data.every((row) => row.token === undefined && row.token_hash === undefined));

      // Diary entries are personal; "trip" visibility shares one with the members.
      const secret = await call('bob', '/api/diary-entries', 'POST', { trip_id: aliceTrip, title: 'Secret' });
      const postcard = await call('bob', '/api/diary-entries', 'POST', { trip_id: aliceTrip, title: 'Postcard', visibility: 'trip' });
      assert.equal((await call('bob', '/api/diary-entries', 'POST', { trip_id: aliceTrip, title: 'x', visibility: 'everyone' })).status, 400);
      assert.deepEqual((await call('carol', `/api/diary-entries?trip_id=${aliceTrip}`)).data.map((e) => e.title), ['Postcard']);
      assert.ok((await call('carol', '/api/diary-entries')).data.some((e) => e.title === 'Postcard'));
      assert.equal((await call('carol', `/api/diary-entries/${secret.data.id}`)).status, 404);
      assert.equal((await call('carol', `/api/diary-entries/${postcard.data.id}`)).data.title, 'Postcard');
      assert.equal((await call('alice', `/api/diary-entries/${postcard.data.id}`, 'PATCH', { title: 'Edited' })).status, 404); // only the author
      assert.equal((await call('carol', '/api/diary-entries', 'POST', { trip_id: aliceTrip, title: 'My view' })).status, 201); // viewers keep a diary too

      // Roles and removal: owner only, but anyone can leave.
      assert.equal((await call('bob', `/api/trips/${aliceTrip}/members/${carol}`, 'PATCH', { role: 'editor' })).status, 403);
      assert.equal((await call('alice', `/api/trips/${aliceTrip}/members/${carol}`, 'PATCH', { role: 'editor' })).data.role, 'editor');
      assert.equal((await call('alice', `/api/trips/${aliceTrip}/members/${alice}`, 'PATCH', { role: 'viewer' })).status, 400);
      assert.equal((await call('alice', `/api/trips/${aliceTrip}/members/${dave}`, 'PATCH', { role: 'viewer' })).status, 404);
      assert.equal((await call('bob', `/api/trips/${aliceTrip}/members/${carol}`, 'DELETE')).status, 403);
      assert.equal((await call('alice', `/api/trips/${aliceTrip}/members/${alice}`, 'DELETE')).status, 400);
      assert.equal((await call('bob', `/api/trips/${aliceTrip}/members/${bob}`, 'DELETE')).status, 204);
      assert.equal((await call('bob', `/api/trips/${aliceTrip}`)).status, 404);
      assert.equal((await call('bob', `/api/diary-entries/${secret.data.id}`)).data.title, 'Secret'); // still their own
      assert.equal((await call('alice', `/api/trips/${aliceTrip}/members/${carol}`, 'DELETE')).status, 204);
      assert.deepEqual((await call('alice', `/api/trips/${aliceTrip}/members`)).data.map((m) => m.role), ['owner']);

      // Revoked links stop working.
      assert.equal((await call('alice', `/api/trips/${aliceTrip}/invites/${viewerLink.data.id}`, 'DELETE')).status, 204);
      assert.equal((await call('alice', `/api/trips/${aliceTrip}/invites/${viewerLink.data.id}`, 'DELETE')).status, 404);
      assert.equal((await call('dave', `/api/invites/${viewerLink.data.token}/accept`, 'POST')).status, 404);
      tables.trip_activities = tables.trip_activities.filter((row) => row.trip_id !== aliceTrip);
      tables.expenses = tables.expenses.filter((row) => row.trip_id !== aliceTrip);
      tables.diary_entries = tables.diary_entries.filter((row) => row.trip_id !== aliceTrip);
    });
    await t.test('countries: owner-only, one row per country, wishlist has no visit date', async () => {
      assert.deepEqual((await request('/api/countries')).data, []);
      const added = await request('/api/countries', { method: 'POST', body: { country_code: 'BA', status: 'visited', visited_at: '2026-05-01' } });
      assert.equal(added.status, 201);
      assert.equal(added.data.user_id, alice);
      assert.equal((await request('/api/countries', { method: 'POST', body: { country_code: 'BA', status: 'wishlist' } })).status, 409);
      // Bob already has IT, but Alice can still add it.
      assert.equal((await request('/api/countries', { method: 'POST', body: { country_code: 'IT', status: 'wishlist' } })).status, 201);
      assert.equal((await request('/api/countries', { method: 'POST', body: { country_code: 'bosnia', status: 'visited' } })).status, 400);
      assert.equal((await request('/api/countries', { method: 'POST', body: { country_code: 'FR', status: 'maybe' } })).status, 400);
      assert.equal((await request('/api/countries', { method: 'POST', body: { country_code: 'FR', status: 'visited', user_id: bob } })).status, 400);
      const moved = await request(`/api/countries/${added.data.id}`, { method: 'PATCH', body: { status: 'wishlist' } });
      assert.equal(moved.data.status, 'wishlist');
      assert.equal(moved.data.visited_at, null);
      assert.equal((await request(`/api/countries/${bobCountry}`, { method: 'PATCH', body: { status: 'wishlist' } })).status, 404);
      assert.equal((await request(`/api/countries/${bobCountry}`, { method: 'DELETE' })).status, 404);
      assert.equal((await request(`/api/countries/${added.data.id}`, { method: 'DELETE' })).status, 204);
      assert.equal(tables.user_countries.filter((row) => row.user_id === bob).length, 1);
    });
    await t.test('profile writes cannot choose another user’s ID', async () => {
      assert.equal((await request('/api/profile', { method: 'PATCH', body: { id: bob, full_name: 'No' } })).status, 400);
      assert.equal((await request('/api/profile', { method: 'PATCH', body: { username: 'no spaces' } })).status, 400);
      // A profile photo must be in the user's own avatars folder.
      assert.equal((await request('/api/profile', { method: 'PATCH', body: { avatar_path: `${bob}/photo.jpg` } })).status, 400);
      assert.equal((await request('/api/profile', { method: 'PATCH', body: { avatar_path: `${alice}/../${bob}/photo.jpg` } })).status, 400);
      assert.equal((await request('/api/profile', { method: 'PATCH', body: { avatar_path: 'photo.jpg' } })).status, 400);
      assert.equal((await request('/api/profile', { method: 'PATCH', body: { avatar_path: `${alice}/1733500000.jpg` } })).status, 200);
      const updated = await request('/api/profile', { method: 'PATCH', body: { full_name: 'Alice Updated' } });
      assert.equal(updated.data.id, alice);
      assert.equal(tables.profiles.find((row) => row.id === bob).full_name, 'Bob');
    });
    await t.test('cities: search (Photon), add once, own rows only', async () => {
      const searches = [];
      setExternalFetch(async (url) => {
        searches.push(String(url));
        return new Response(JSON.stringify({ features: [
          { properties: { osm_type: 'R', osm_id: 2567380, name: 'Sarajevo', state: 'FBiH', countrycode: 'BA' }, geometry: { coordinates: [18.41, 43.86] } },
          { properties: { osm_type: 'R', osm_id: 3955288, name: 'Saratov', countrycode: 'RU' }, geometry: { coordinates: [46.03, 51.53] } },
        ] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      });
      const found = await request('/api/places/search?q=sara&country=BA&lat=43.8&lon=18.4');
      assert.equal(found.status, 200);
      assert.deepEqual(found.data.map((place) => place.place_id), ['R2567380']);
      assert.match(searches[0], /^https:\/\/photon\.komoot\.io\/api\/\?q=sara/);
      assert.doesNotMatch(searches[0], /alice|valid-/); // nothing about the user leaves the server
      assert.equal((await request('/api/places/search?q=s')).status, 400);

      // The biggest cities of a country, without typing: biggest first, towns only for small countries.
      const asked = [];
      setExternalFetch(async (url) => {
        asked.push(decodeURIComponent(String(url)));
        const towns = String(url).includes('town');
        return new Response(JSON.stringify({ elements: towns ? [
          { type: 'node', id: 30, lat: 43.3, lon: 17.8, tags: { name: 'Mostar', population: '105 797' } },
        ] : [
          { type: 'node', id: 10, lat: 43.86, lon: 18.41, tags: { name: 'Sarajevo', population: '275,524' } },
          { type: 'node', id: 20, lat: 44.77, lon: 17.19, tags: { name: 'Banja Luka', 'name:en': 'Banja Luka', population: '185042' } },
          { type: 'node', id: 10, lat: 43.86, lon: 18.41, tags: { name: 'Sarajevo' } },
          { type: 'node', id: 40, lat: 44.5, lon: 18.6, tags: { name: 'Tuzla' } },
          { type: 'way', id: 50, tags: { name: 'Not a node' } },
        ] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      });
      const biggest = await request('/api/places/cities?country=BA');
      assert.equal(biggest.status, 200);
      assert.deepEqual(biggest.data.map((city) => [city.place_id, city.name, city.population]), [
        ['N10', 'Sarajevo', 275524], ['N20', 'Banja Luka', 185042], ['N30', 'Mostar', 105797], ['N40', 'Tuzla', null],
      ]);
      assert.match(asked[0], /^https:\/\/overpass-api\.de\/api\/interpreter\?data=.*"ISO3166-1"="BA"/);
      assert.equal(asked.length, 2, 'few cities: towns are asked too');
      assert.doesNotMatch(asked.join(' '), /alice|valid-/);
      assert.equal((await request('/api/places/cities?country=bosnia')).status, 400);
      assert.equal((await request('/api/places/cities')).status, 400);

      const sarajevo = { ...found.data[0], status: 'visited', visited_at: '2026-05-01' };
      const added = await request('/api/cities', { method: 'POST', body: sarajevo });
      assert.equal(added.status, 201);
      assert.equal(added.data.user_id, alice);
      assert.equal((await request('/api/cities', { method: 'POST', body: sarajevo })).status, 409);
      assert.equal((await request('/api/cities', { method: 'POST', body: { ...sarajevo, user_id: bob } })).status, 400);
      assert.equal((await request('/api/cities', { method: 'POST', body: { ...sarajevo, place_id: 'X1' } })).status, 400);
      // Bob can add the same city for himself, but can't see or change Alice's.
      assert.equal((await request('/api/cities', { token: 'valid-bob', method: 'POST', body: sarajevo })).status, 201);
      assert.equal((await request('/api/cities?country=BA', { token: 'valid-bob' })).data.length, 1);
      assert.equal((await request(`/api/cities/${added.data.id}`, { token: 'valid-bob', method: 'DELETE' })).status, 404);
      const moved = await request(`/api/cities/${added.data.id}`, { method: 'PATCH', body: { status: 'wishlist' } });
      assert.equal(moved.data.visited_at, null);
      assert.equal((await request('/api/cities?country=IT')).data.length, 0);
      assert.equal((await request(`/api/cities/${added.data.id}`, { method: 'DELETE' })).status, 204);
    });
    await t.test('places: lookup (Photon), pins on plan items and diary entries, share links without provider IDs', async () => {
      const asked = [];
      setExternalFetch(async (input) => {
        asked.push(String(input));
        return new Response(JSON.stringify({ features: [
          { properties: { osm_type: 'N', osm_id: 42, name: 'Hotel Alfama', street: 'Rua do Salvador', housenumber: '2b', city: 'Lisbon', country: 'Portugal', countrycode: 'pt', osm_value: 'hotel' }, geometry: { coordinates: [-9.13, 38.71] } },
          { properties: { osm_type: 'N', osm_id: 42, name: 'Hotel Alfama' }, geometry: { coordinates: [-9.13, 38.71] } },
        ] }), { status: 200 });
      });
      const found = await request('/api/places/lookup?q=Hotel%20Alfama&lat=38.7&lng=-9.1');
      assert.equal(found.status, 200);
      assert.deepEqual(found.data, [{ name: 'Hotel Alfama', address: 'Rua do Salvador 2b, Lisbon, Portugal', lat: 38.71, lng: -9.13, country_code: 'PT', provider_id: 'osm:N42', kind: 'hotel' }]);
      assert.match(asked[0], /lat=38\.7&lon=-9\.1/);
      assert.equal((await request('/api/places/lookup?q=a')).status, 400);

      const trip = (await request('/api/trips', { method: 'POST', body: { title: 'Pins', destination: 'Lisbon', start_date: '2027-05-01', end_date: '2027-05-03' } })).data;
      const { kind, ...pin } = found.data[0]; // a saved place has no kind
      assert.equal(kind, 'hotel');
      const item = await request('/api/activities', { method: 'POST', body: { trip_id: trip.id, category: 'stay', title: 'Hotel', activity_date: '2027-05-01', place: pin } });
      assert.equal(item.status, 201);
      assert.deepEqual(item.data.place, pin);
      assert.equal((await request('/api/activities', { method: 'POST', body: { trip_id: trip.id, category: 'stay', title: 'x', activity_date: '2027-05-01', place: { ...pin, lat: 120 } } })).status, 400);
      assert.equal((await request('/api/activities', { method: 'POST', body: { trip_id: trip.id, category: 'stay', title: 'x', activity_date: '2027-05-01', place: { ...pin, secret: 1 } } })).status, 400);
      const entry = await request('/api/diary-entries', { method: 'POST', body: { trip_id: trip.id, title: 'Tram 28', visibility: 'public', place: { name: 'Tram 28', lat: 38.71, lng: -9.13 } } });
      assert.equal(entry.data.place.name, 'Tram 28');

      // Share links show pins with name, address and coordinates, never the provider ID.
      const link = await request(`/api/trips/${trip.id}/share-links`, { method: 'POST', body: { show_diary: true } });
      const page = await (await fetch(`${base}/api/public/trips/${link.data.token}`)).json();
      assert.deepEqual(page.plan[0].place, { name: 'Hotel Alfama', address: 'Rua do Salvador 2b, Lisbon, Portugal', lat: 38.71, lng: -9.13 });
      assert.equal(page.diary[0].place.name, 'Tram 28');
      assert.doesNotMatch(JSON.stringify(page), /osm:/);

      // null removes the pin.
      const cleared = await request(`/api/activities/${item.data.id}`, { method: 'PATCH', body: { place: null } });
      assert.equal(cleared.data.place, null);
      // 30 searches a minute per user.
      const statuses = [];
      for (let i = 0; i < 31; i++) statuses.push((await request('/api/places/lookup?q=Hotel%20Alfama', { token: 'valid-dave' })).status);
      assert.equal(statuses.at(-1), 429);
    });
    await t.test('place search falls back to Nominatim on Enter when Photon is down', async () => {
      resetOsmState();
      const calls = [];
      setExternalFetch(async (input) => {
        const url = String(input);
        calls.push({ url, at: Date.now() });
        if (url.startsWith('https://photon.komoot.io/')) return new Response('down', { status: 502 });
        if (url.startsWith('https://nominatim.openstreetmap.org/search?')) {
          const params = new URL(url).searchParams;
          if (params.get('featureType') === 'settlement') {
            return new Response(JSON.stringify([
              { osm_type: 'relation', osm_id: 2567380, lat: '43.86', lon: '18.41', name: 'Sarajevo', addresstype: 'city', address: { state: 'FBiH', country_code: 'ba' } },
              { osm_type: 'node', osm_id: 5, lat: '43.9', lon: '18.3', name: 'Sarajevo village', addresstype: 'village', address: { country_code: 'ba' } },
            ]), { status: 200 });
          }
          return new Response(JSON.stringify([
            { osm_type: 'way', osm_id: 77, lat: '38.71', lon: '-9.13', name: 'Hotel Alfama', type: 'hotel', address: { road: 'Rua do Salvador', house_number: '2b', city: 'Lisbon', country: 'Portugal', country_code: 'pt' } },
          ]), { status: 200 });
        }
        throw new Error(`Unexpected request ${url}`);
      });
      const photonCalls = () => calls.filter((c) => c.url.startsWith('https://photon.komoot.io/')).length;
      const as = (path) => request(path, { token: 'valid-carol' });

      // While typing: a quick 503, and Photon is skipped for a minute after failing.
      const typing = await as('/api/places/lookup?q=fallback%20hotel');
      assert.equal(typing.status, 503);
      assert.equal(typing.data.error, 'Live place search is unavailable right now. Press Enter to search, or save without a place.');
      assert.equal((await as('/api/places/search?q=sarajevo&country=BA')).data.error, 'Live city search is unavailable right now. Press Enter to search.');
      assert.equal(photonCalls(), 1);

      // Enter: Nominatim, mapped to the same shapes.
      const places = await as('/api/places/lookup?q=fallback%20hotel&lat=38.7&lng=-9.1&submit=1');
      assert.equal(places.status, 200);
      assert.deepEqual(places.data, [{ name: 'Hotel Alfama', address: 'Rua do Salvador 2b, Lisbon, Portugal', lat: 38.71, lng: -9.13, country_code: 'PT', provider_id: 'osm:W77', kind: 'hotel' }]);
      const placeCall = new URL(calls.at(-1).url).searchParams;
      assert.equal(placeCall.get('format'), 'jsonv2');
      assert.equal(placeCall.get('addressdetails'), '1');
      assert.equal(placeCall.get('accept-language'), 'en');
      assert.equal(placeCall.get('viewbox'), '-10.100,39.700,-8.100,37.700');
      const cities = await as('/api/places/search?q=sarajevo&country=BA&lat=43.8&lon=18.4&submit=1');
      assert.deepEqual(cities.data.map((c) => c.place_id), ['R2567380']); // villages are left out
      const cityCall = new URL(calls.at(-1).url).searchParams;
      assert.equal(cityCall.get('featureType'), 'settlement');
      assert.equal(cityCall.get('countrycodes'), 'ba');
      // At most one Nominatim request every 1.1 s across the server.
      const nominatimTimes = calls.filter((c) => c.url.startsWith('https://nominatim')).map((c) => c.at);
      assert.ok(nominatimTimes[1] - nominatimTimes[0] >= 1000);
      assert.equal(photonCalls(), 1);
      // A cached search doesn't wait or ask again.
      const before = calls.length;
      assert.equal((await as('/api/places/lookup?q=fallback%20hotel&lat=38.7&lng=-9.1&submit=1')).status, 200);
      assert.equal(calls.length, before);
      // Too many at once: answered "busy" instead of waiting more than 5 s.
      const burst = await Promise.all(['a1', 'a2', 'a3', 'a4', 'a5', 'a6'].map((q) => as(`/api/places/lookup?q=${q}&submit=1`)));
      assert.ok(burst.some((r) => r.status === 503 && /busy/.test(r.data.error)));
      resetOsmState();
    });
    await t.test('explore: a default cover is a photo of the destination city, else of the capital, never a flag', async () => {
      const { countryCodeOf } = await import('../dist/utils/country-names.js');
      const { isPhoto, coverSize } = await import('../dist/services/explore.service.js');
      assert.deepEqual(['Portugal', 'bosnia & herzegovina', 'Bosnia and Herzegovina', 'USA', 'Turkey', 'Türkiye', "Cote d'Ivoire", 'Lisbon'].map(countryCodeOf), ['PT', 'BA', 'BA', 'US', 'TR', 'TR', 'CI', null]);
      // Names that an old code (FX, DD, YD…) shares with today's one.
      assert.deepEqual(['France', 'Germany', 'Yemen', 'Vietnam'].map(countryCodeOf), ['FR', 'DE', 'YE', 'VN']);
      assert.equal(isPhoto('https://upload.wikimedia.org/wikipedia/commons/thumb/4/41/Lisbon.jpg/330px-Lisbon.jpg'), true);
      assert.equal(isPhoto('https://upload.wikimedia.org/wikipedia/commons/thumb/a/a8/Flag_of_Portugal.svg/960px-Flag_of_Portugal.svg.png'), false);
      assert.equal(isPhoto('https://upload.wikimedia.org/wikipedia/commons/thumb/x/xx/Coat_of_arms_of_Lisbon.png/330px-Coat_of_arms_of_Lisbon.png'), false);
      assert.equal(isPhoto('https://upload.wikimedia.org/wikipedia/commons/x/xx/Portugal_location_map.png'), false);
      assert.equal(coverSize('https://upload.wikimedia.org/wikipedia/commons/thumb/4/41/Lisbon.jpg/330px-Lisbon.jpg?utm_source=x'), 'https://upload.wikimedia.org/wikipedia/commons/thumb/4/41/Lisbon.jpg/1280px-Lisbon.jpg');
      const photo = (name) => `https://upload.wikimedia.org/wikipedia/commons/thumb/a/ab/${name}.jpg/330px-${name}.jpg`;
      const pages = {
        'Lisbon, Portugal': { title: 'Lisbon', thumbnail: { source: photo('Lisbon') }, coordinates: { lat: 38.7, lon: -9.1 } },
        Split: { title: 'Split', type: 'disambiguation' },
        'Split, Croatia': { title: 'Split, Croatia', thumbnail: { source: photo('Split') }, coordinates: { lat: 43.5, lon: 16.4 } },
        Smallville: { title: 'Smallville', thumbnail: { source: photo('Smallville_comic') } }, // no coordinates: not a place
        'Tokyo, Japan': { title: 'Tokyo', thumbnail: { source: photo('Shinjuku') }, coordinates: { lat: 35.7, lon: 139.7 } },
        Japan: { title: 'Japan', thumbnail: { source: 'https://upload.wikimedia.org/wikipedia/en/thumb/9/9e/Flag_of_Japan.svg/960px-Flag_of_Japan.svg.png' }, coordinates: { lat: 36, lon: 138 } },
      };
      const asked = [];
      clearExternalCache();
      setExternalFetch(async (input) => {
        const url = decodeURIComponent(String(input));
        asked.push(url);
        if (url.startsWith('https://query.wikidata.org/sparql')) {
          return Response.json({ results: { bindings: url.includes('"JP"') ? [{ countryLabel: { value: 'Japan' }, capitalLabel: { value: 'Tokyo' } }] : [] } });
        }
        const title = url.split('/summary/')[1]?.replace(/_/g, ' ');
        return pages[title] ? Response.json(pages[title]) : Response.json({ title: 'Not found' }, { status: 404 });
      });
      const cover = (destination) => request(`/api/explore/cover?destination=${encodeURIComponent(destination)}`);
      const lisbon = await cover('Lisbon, Portugal');
      assert.deepEqual([lisbon.data.kind, lisbon.data.title, lisbon.data.country_code], ['destination', 'Lisbon', 'PT']);
      assert.match(lisbon.data.image, /\/1280px-Lisbon\.jpg$/);
      assert.equal((await cover('Split, Croatia')).data.title, 'Split, Croatia');
      const japan = await cover('Japan'); // the country page leads with the flag: the capital instead
      assert.deepEqual([japan.data.kind, japan.data.title], ['capital', 'Tokyo']);
      assert.equal((await cover('Smallville, Japan')).data.kind, 'capital');
      assert.deepEqual((await cover('Smallville')).data, { image: null });
      assert.equal((await cover('')).status, 400);
      assert.equal((await request('/api/explore/cover?destination=Oslo&x=1')).status, 400);
      assert.equal((await request('/api/explore/cover?destination=Oslo', { token: null })).status, 401);
      assert.ok(asked.every((url) => !url.includes(alice) && !url.includes('example.com')));
      clearExternalCache();
    });
    await t.test('feed: posting on purpose, public only, no private data; people search and profiles', async () => {
      const trip = (await request('/api/trips', { method: 'POST', body: { title: 'Secret trip name', destination: 'Hidden place', start_date: '2027-04-01', end_date: '2027-04-05' } })).data;
      const entry = (body) => request('/api/diary-entries', { method: 'POST', body: { trip_id: trip.id, entry_date: '2027-04-02', ...body } });
      const feed = (query = '', token = 'valid-bob') => request(`/api/feed${query}`, { token });

      // Only public entries can be posted, and being public is not enough by itself.
      const notPublic = await entry({ title: 'Mine', visibility: 'trip', in_feed: true });
      assert.equal(notPublic.status, 400);
      assert.equal(notPublic.data.error, 'Only public entries can be posted to the feed. Set "Who can read it" to Public.');
      const quiet = await entry({ title: 'Just public', visibility: 'public' });
      assert.equal(quiet.data.posted_at ?? null, null);
      const first = await entry({ title: 'Sunrise', content: 'Wow', visibility: 'public', in_feed: true });
      assert.ok(first.data.posted_at);
      const photoPath = `${trip.id}/${alice}/sun.jpg`;
      tables.diary_photos.push({ id: '00000000-0000-4000-8000-00000000aaaa', entry_id: first.data.id, user_id: alice, storage_path: photoPath, sort_order: 0 });
      tables.profiles.find((p) => p.id === alice).avatar_path = `${alice}/me.jpg`;

      const shown = await feed();
      assert.equal(shown.status, 200);
      assert.deepEqual(shown.data.map((p) => p.title), ['Sunrise']);
      const post = shown.data[0];
      assert.deepEqual(Object.keys(post).sort(), ['author', 'content', 'entry_date', 'id', 'mine', 'photos', 'place', 'posted_at', 'title']);
      assert.deepEqual(Object.keys(post.author).sort(), ['avatar_url', 'id', 'name', 'username']);
      const aliceName = tables.profiles.find((p) => p.id === alice).full_name;
      assert.equal(post.author.name, aliceName);
      assert.equal(post.mine, false);
      assert.equal(post.photos[0].url, `https://signed.example/${photoPath}`);
      const text = JSON.stringify(shown.data.map(({ photos, author, ...rest }) => ({ ...rest, author: { ...author, avatar_url: null }, photos: photos.length })));
      assert.doesNotMatch(text, /example\.com|Secret trip|Hidden place|Just public|trip_id/);
      assert.doesNotMatch(text, new RegExp(trip.id));

      // Newest first, in pages; posting again keeps the first time; off the feed by choice or by privacy.
      await new Promise((resolve) => setTimeout(resolve, 5));
      const second = await entry({ title: 'Sunset', visibility: 'public', in_feed: true });
      assert.deepEqual((await feed()).data.map((p) => p.title), ['Sunset', 'Sunrise']);
      const page1 = await feed('?limit=1');
      assert.deepEqual(page1.data.map((p) => p.title), ['Sunset']);
      assert.deepEqual((await feed(`?limit=1&before=${encodeURIComponent(page1.data[0].posted_at)}`)).data.map((p) => p.title), ['Sunrise']);
      assert.deepEqual((await feed(`?author=${bob}`)).data, []);
      const again = await request(`/api/diary-entries/${first.data.id}`, { method: 'PATCH', body: { in_feed: true } });
      assert.equal(again.data.posted_at, first.data.posted_at);
      await request(`/api/diary-entries/${second.data.id}`, { method: 'PATCH', body: { in_feed: false } });
      await request(`/api/diary-entries/${first.data.id}`, { method: 'PATCH', body: { visibility: 'trip' } });
      assert.deepEqual((await feed()).data, []);
      await request(`/api/diary-entries/${first.data.id}`, { method: 'PATCH', body: { visibility: 'public', in_feed: true } });

      // People: findable by name or @username once they have posted; plain text, not patterns.
      assert.equal((await request('/api/profile', { method: 'PATCH', body: { username: 'alice_travels', bio: 'Sunrises' } })).status, 200);
      assert.equal((await request('/api/profile', { token: 'valid-bob', method: 'PATCH', body: { username: 'Alice_Travels' } })).data.error, 'This username is taken.');
      const people = await request('/api/people?q=@alice', { token: 'valid-bob' });
      assert.deepEqual(people.data.map((p) => [p.name, p.username, p.posts]), [[aliceName, 'alice_travels', 1]]);
      assert.deepEqual(Object.keys(people.data[0]).sort(), ['avatar_url', 'id', 'name', 'posts', 'username']);
      assert.deepEqual((await request('/api/people?q=bob', { token: 'valid-carol' })).data, []); // no posts, not findable
      assert.deepEqual((await request('/api/people?q=%25', { token: 'valid-carol' })).status, 400);
      assert.deepEqual((await request('/api/people?q=a%25', { token: 'valid-carol' })).data, []);
      assert.equal((await request('/api/people?q=a', { token: 'valid-carol' })).status, 400);
      const profile = await request(`/api/people/${alice}`, { token: 'valid-bob' });
      assert.deepEqual([profile.data.bio, profile.data.posts], ['Sunrises', 1]);
      assert.equal((await request(`/api/people/${bob}`, { token: 'valid-carol' })).data.error, 'This person has no public posts.');
      assert.equal((await request(`/api/people/${bob}`, { token: 'valid-bob' })).status, 200); // yourself
      assert.equal((await request('/api/feed', { token: null })).status, 401);

      // Friends' activity for notifications: shaped for the app, "since" passed on, checked.
      const activity = await request('/api/updates?since=2026-12-16T10:00:00Z');
      assert.equal(activity.status, 200);
      assert.deepEqual(activity.data, [{ kind: 'entry', trip_id: 't1', trip_title: 'Rome', item_id: 'e1', title: 'Day one', actor: { id: 'u2', name: '@bob' }, created_at: '2026-12-17T10:00:00+00:00' }]);
      assert.deepEqual(lastActivityArgs, { p_since: '2026-12-16T10:00:00Z' });
      assert.equal((await request('/api/updates?since=yesterday')).status, 400);
      assert.equal((await request('/api/updates', { token: null })).status, 401);
    });
    await t.test('group spending: splits in whole cents, currencies, balances and paybacks', async () => {
      let ratesDown = false;
      const rates = { 'USD/EUR': 0.9, 'EUR/USD': 1.1, 'GBP/EUR': 1.2, 'GBP/USD': 1.3 };
      setExternalFetch(async (input) => {
        const url = String(input);
        if (!url.startsWith('https://api.frankfurter.dev/v2/rate/')) throw new Error(`Unexpected request ${url}`);
        if (ratesDown) throw new Error('down');
        const [from, to] = url.split('/rate/')[1].split('?')[0].split('/');
        const rate = rates[`${from}/${to}`];
        if (!rate) return new Response(JSON.stringify({ message: 'not found' }), { status: 422 });
        return new Response(JSON.stringify({ base: from, quote: to, date: '2027-06-01', rate }), { status: 200 });
      });
      const trip = (await request('/api/trips', { method: 'POST', body: { title: 'Split', destination: 'Rome', start_date: '2027-06-01', end_date: '2027-06-05', currency: 'EUR' } })).data;
      tables.trip_members.push({ trip_id: trip.id, user_id: bob, role: 'editor' }, { trip_id: trip.id, user_id: carol, role: 'viewer' });
      const spend = (body, token = 'valid-alice') => request('/api/expenses', { token, method: 'POST', body: { trip_id: trip.id, category: 'food', expense_date: '2027-06-02', ...body } });

      const dinner = await spend({ title: 'Dinner', amount: 10, split: { type: 'equal', user_ids: [alice, bob, carol] } });
      assert.equal(dinner.status, 201);
      assert.deepEqual(dinner.data.shares.map((s) => s.amount), [3.34, 3.33, 3.33]); // always adds up exactly
      assert.equal(dinner.data.paid_by, alice);
      assert.equal(dinner.data.amount_in_base, 10);
      assert.equal(dinner.data.fx_source, 'same');
      assert.equal((await spend({ title: 'x', amount: 10, split: { type: 'exact', shares: [{ user_id: alice, amount: 6 }, { user_id: bob, amount: 3 }] } })).status, 400);
      assert.equal((await spend({ title: 'x', amount: 10, split: { type: 'percent', shares: [{ user_id: alice, percent: 50 }, { user_id: bob, percent: 40 }] } })).status, 400);
      assert.equal((await spend({ title: 'x', amount: 10, split: { type: 'equal', user_ids: [alice, dave] } })).status, 400);
      assert.equal((await spend({ title: 'x', amount: 10, split: { type: 'equal', user_ids: [alice, alice] } })).status, 400);
      assert.equal((await spend({ title: 'x', amount: 1.234 })).status, 400);
      assert.equal((await spend({ title: 'x', amount: 5 }, 'valid-carol')).status, 403); // viewers don't log spending

      // Other currencies: the rate of the expense date is frozen; a typed-in rate wins.
      const taxi = await spend({ title: 'Taxi', amount: 20, currency: 'USD', paid_by: bob, split: { type: 'percent', shares: [{ user_id: bob, percent: 50 }, { user_id: carol, percent: 50 }] } });
      assert.equal(taxi.status, 201);
      assert.equal(taxi.data.amount_in_base, 18);
      assert.equal(taxi.data.fx_rate, 0.9);
      assert.equal(taxi.data.fx_source, 'frankfurter');
      const manual = await spend({ title: 'Card', amount: 10, currency: 'GBP', exchange_rate: 1.25 });
      assert.equal(manual.data.amount_in_base, 12.5);
      assert.equal(manual.data.fx_source, 'manual');
      assert.equal((await spend({ title: 'x', amount: 10, currency: 'XYZ' })).status, 400);
      ratesDown = true;
      assert.equal((await spend({ title: 'x', amount: 10, currency: 'CHF' })).status, 503);
      assert.equal((await request('/api/currencies/rate?from=EUR&to=BAM')).data.rate, 1.95583); // the peg works offline
      ratesDown = false;
      assert.equal((await request('/api/currencies/rate?from=EUR&to=USD&date=2027-06-01')).data.rate, 1.1);

      // Balances: Alice paid 10 + 12.5, Bob paid 18.
      const balances = await request(`/api/trips/${trip.id}/balances`);
      const of = (id) => balances.data.members.find((m) => m.user_id === id);
      assert.equal(balances.data.total_spent, 40.5);
      assert.equal(of(alice).paid, 22.5);
      assert.equal(of(alice).balance, 22.5 - 3.34 - 12.5);
      assert.equal(of(carol).balance, -(3.33 + 9));
      assert.equal(of(alice).email, 'alice@example.com');
      assert.ok(balances.data.settle_up.every((p) => p.amount > 0));
      assert.equal((await request(`/api/trips/${trip.id}/balances`, { token: 'valid-dave' })).status, 404);

      // Paybacks: a viewer records her own; it changes balances but not total spent.
      const settle = (body, token) => request(`/api/trips/${trip.id}/settlements`, { token, method: 'POST', body });
      assert.equal((await settle({ from_user_id: bob, to_user_id: alice, amount: 5 }, 'valid-carol')).status, 403);
      assert.equal((await settle({ to_user_id: carol, amount: 5 }, 'valid-carol')).status, 400);
      const paid = await settle({ to_user_id: bob, amount: 9 }, 'valid-carol');
      assert.equal(paid.status, 201);
      assert.equal(paid.data.is_settlement, true);
      const after = await request(`/api/trips/${trip.id}/balances`);
      assert.equal(after.data.total_spent, 40.5);
      assert.equal(after.data.members.find((m) => m.user_id === carol).balance, -3.33);
      assert.equal((await request(`/api/expenses/${paid.data.id}`, { method: 'PATCH', body: { amount: 1 } })).status, 400);

      // Changing the trip currency converts every expense again.
      const moved = await request(`/api/trips/${trip.id}`, { method: 'PATCH', body: { currency: 'USD' } });
      assert.equal(moved.status, 200, JSON.stringify(moved.data));
      const converted = tables.expenses.find((e) => e.id === dinner.data.id);
      assert.equal(converted.amount_in_base, 11);
      assert.equal(converted.fx_base, 'USD');
      // A typed-in rate no longer fits the new currency, so it is looked up.
      const card = tables.expenses.find((e) => e.id === manual.data.id);
      assert.equal(card.fx_source, 'frankfurter');
      assert.equal(card.amount_in_base, 13);
    });
    await t.test('share links: owner only, token once, public view without IDs or private data', async () => {
      const trip = (await request('/api/trips', { method: 'POST', body: { title: 'Follow me', destination: 'Porto', start_date: '2027-10-01', end_date: '2027-10-04', budget: 900 } })).data;
      await request('/api/activities', { method: 'POST', body: { trip_id: trip.id, category: 'activity', title: 'Port tasting', activity_date: '2027-10-02', cost: 40 } });
      await request('/api/diary-entries', { method: 'POST', body: { trip_id: trip.id, title: 'Secret', content: 'Only me', visibility: 'private' } });
      await request('/api/diary-entries', { method: 'POST', body: { trip_id: trip.id, title: 'Postcard', content: 'Hello all', visibility: 'public', entry_date: '2027-10-02' } });
      tables.trip_members.push({ trip_id: trip.id, user_id: bob, role: 'editor' });
      const links = `/api/trips/${trip.id}/share-links`;

      assert.equal((await request(links, { token: 'valid-bob', method: 'POST', body: {} })).status, 403);
      assert.equal((await request(links, { token: 'valid-dave' })).status, 404);
      assert.equal((await request(links, { method: 'POST', body: { expires_in_days: 400 } })).status, 400);
      const created = await request(links, { method: 'POST', body: { label: 'Family' } });
      assert.equal(created.status, 201);
      assert.match(created.data.token, /^[A-Za-z0-9_-]{43}$/);
      assert.equal(created.data.show_plan, true);
      assert.equal(created.data.show_diary, false);
      assert.equal(created.data.token_hash, undefined);
      assert.equal(tables.trip_share_links.at(-1).token_hash.length, 64); // only the hash is stored
      const listed = await request(links);
      assert.equal(listed.data.length, 1);
      assert.equal(listed.data[0].token, undefined);
      assert.equal(listed.data[0].token_hash, undefined);

      // A visitor needs no account and gets only the listed fields.
      const page = await fetch(`${base}/api/public/trips/${created.data.token}`);
      assert.equal(page.status, 200);
      assert.equal(page.headers.get('cache-control'), 'no-store');
      assert.equal(page.headers.get('x-robots-tag'), 'noindex');
      assert.equal(page.headers.get('referrer-policy'), 'no-referrer');
      const shown = await page.json();
      assert.deepEqual(Object.keys(shown).sort(), ['diary', 'plan', 'trip']);
      assert.equal(shown.trip.title, 'Follow me');
      assert.equal(shown.trip.budget, undefined);
      assert.equal(shown.trip.id, undefined);
      assert.equal(shown.plan[0].title, 'Port tasting');
      assert.equal(shown.plan[0].cost, undefined);
      assert.equal(shown.diary, null); // the diary is off by default
      assert.equal(shown.trip.cover_url, null);
      // With a cover, the visitor gets a link through the API, never the storage path (it has IDs).
      tables.trips.find((row) => row.id === trip.id).cover_image_path = `${trip.id}/${alice}/c.jpg`;
      const covered = await (await fetch(`${base}/api/public/trips/${created.data.token}`)).json();
      assert.equal(covered.trip.cover_url, `/api/public/trips/${created.data.token}/cover`);
      assert.doesNotMatch(JSON.stringify(covered), /00000000-0000-4000-8000/);
      const image = await fetch(`${base}${covered.trip.cover_url}`);
      assert.equal(image.status, 200);
      assert.equal(image.headers.get('content-type'), 'image/jpeg');
      const text = JSON.stringify(shown);
      assert.doesNotMatch(text, /00000000-0000-4000-8000|@example\.com|Only me/);
      assert.equal(tables.trip_share_links.at(-1).view_count, 2); // two visits so far; the cover isn't counted

      // Turning the diary on shows public entries only.
      const linkId = created.data.id;
      assert.equal((await request(`${links}/${linkId}`, { method: 'PATCH', body: { show_diary: true, show_plan: false } })).status, 200);
      const withDiary = await (await fetch(`${base}/api/public/trips/${created.data.token}`)).json();
      assert.equal(withDiary.plan, null);
      assert.deepEqual(withDiary.diary.map((e) => e.title), ['Postcard']);
      assert.equal((await request(`${links}/${linkId}`, { method: 'PATCH', body: {} })).status, 400);

      // Revoked or unknown links stop working; malformed tokens are rejected.
      assert.equal((await request(`${links}/${linkId}`, { token: 'valid-bob', method: 'DELETE' })).status, 403);
      assert.equal((await request(`${links}/${linkId}`, { method: 'DELETE' })).status, 204);
      assert.equal((await fetch(`${base}/api/public/trips/${created.data.token}`)).status, 404);
      assert.equal((await fetch(`${base}/api/public/trips/short`)).status, 400);
      // Expired links are neither listed nor opened.
      const expired = await request(links, { method: 'POST', body: { expires_in_days: 1 } });
      tables.trip_share_links.at(-1).expires_at = '2000-01-01T00:00:00.000Z';
      assert.deepEqual((await request(links)).data, []);
      assert.equal((await fetch(`${base}/api/public/trips/${expired.data.token}`)).status, 404);
    });
    await t.test('photos: trip covers and diary photos stay in the uploader’s folder of the trip', async () => {
      assert.equal((await request('/api/trips', { method: 'POST', body: { title: 'P', destination: 'Oslo', start_date: '2027-09-01', end_date: '2027-09-03', cover_image_path: 'x/y/z.jpg' } })).status, 400);
      const trip = (await request('/api/trips', { method: 'POST', body: { title: 'Photos', destination: 'Oslo', start_date: '2027-09-01', end_date: '2027-09-03' } })).data;
      assert.equal((await request(`/api/trips/${trip.id}`, { method: 'PATCH', body: { cover_image_path: `${trip.id}/${bob}/cover.jpg` } })).status, 400);
      assert.equal((await request(`/api/trips/${trip.id}`, { method: 'PATCH', body: { cover_image_path: `${aliceTrip}/${alice}/cover.jpg` } })).status, 400);
      const covered = await request(`/api/trips/${trip.id}`, { method: 'PATCH', body: { cover_image_path: `${trip.id}/${alice}/cover.jpg` } });
      assert.equal(covered.data.cover_image_path, `${trip.id}/${alice}/cover.jpg`);

      const entry = (await request('/api/diary-entries', { method: 'POST', body: { trip_id: trip.id, title: 'Fjords' } })).data;
      const photos = `/api/diary-entries/${entry.id}/photos`;
      assert.equal((await request(photos, { method: 'POST', body: { storage_path: `${trip.id}/${alice}/../x.jpg` } })).status, 400);
      assert.equal((await request(photos, { method: 'POST', body: { storage_path: `${trip.id}/${alice}/a.gif` } })).status, 400);
      const added = await request(photos, { method: 'POST', body: { storage_path: `${trip.id}/${alice}/1733.jpg` } });
      assert.equal(added.status, 201);
      assert.equal(added.data.user_id, alice);
      const listed = await request(photos);
      assert.equal(listed.data[0].url, `https://signed.example/${trip.id}/${alice}/1733.jpg`);
      // Someone outside the trip can't see the entry or its photos.
      assert.equal((await request(photos, { token: 'valid-dave' })).status, 404);
      assert.equal((await request(`${photos}/${added.data.id}`, { token: 'valid-dave', method: 'DELETE' })).status, 404);
      assert.equal((await request(`${photos}/${added.data.id}`, { method: 'DELETE' })).status, 204);
      assert.ok(removedFiles.includes(`${trip.id}/${alice}/1733.jpg`));
      assert.deepEqual((await request(photos)).data, []);
    });
    await t.test('explore: real country facts, places, holidays and featured destinations', async () => {
      const asked = [];
      const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
      setExternalFetch(async (input) => {
        const url = String(input);
        asked.push(url);
        if (url.startsWith('https://query.wikidata.org/sparql')) {
          if (!decodeURIComponent(url).includes('"BA"')) return json({ results: { bindings: [] } });
          return json({ results: { bindings: [
            { countryLabel: { value: 'Bosnia and Herzegovina' }, capitalLabel: { value: 'Sarajevo' }, population: { value: '3816459' }, coord: { value: 'Point(18.41 43.86)' }, languages: { value: 'Bosnian|Croatian' }, currencies: { value: 'BAM' }, article: { value: 'https://en.wikipedia.org/wiki/Bosnia_and_Herzegovina' } },
            { countryLabel: { value: 'Bosnia and Herzegovina' }, capitalLabel: { value: 'Sarajevo' }, population: { value: '3500000' }, languages: { value: 'Serbian' }, currencies: { value: 'BAM' } },
          ] } });
        }
        if (url.includes('/rest_v1/page/summary/')) {
          if (url.endsWith('/Nowhere_place')) return json({ title: 'Not found' }, 404);
          return json({ title: decodeURIComponent(url.split('/summary/')[1]).replace(/_/g, ' '), description: 'A place', extract: 'About it.', thumbnail: { source: 'https://upload.wikimedia.org/t.jpg' }, coordinates: { lat: 35, lon: 135.7 }, content_urls: { mobile: { page: 'https://en.m.wikipedia.org/wiki/X' } } });
        }
        if (url.startsWith('https://en.wikipedia.org/w/api.php')) {
          const titles = new URL(url).searchParams.get('titles').split('|');
          return json({ query: { pages: titles.map((title) => ({ title, description: 'Nice', extract: 'Lovely.', thumbnail: { source: 'https://upload.wikimedia.org/x.jpg' }, fullurl: 'https://en.wikipedia.org/wiki/X' })) } });
        }
        if (url.startsWith('https://date.nager.at/')) {
          const code = url.split('/').pop();
          return json([{ date: new Date(Date.now() + 86400000).toISOString().slice(0, 10), name: `${code} Day`, localName: `${code} dan` }, { date: '2099-01-01', name: 'Far away', localName: 'Daleko' }]);
        }
        if (url.startsWith('https://api.open-meteo.com/')) return json({ current: { temperature_2m: 3.6, weather_code: 3, time: '2026-12-07T21:00' }, timezone: 'Europe/Sarajevo' });
        throw new Error(`Unexpected request ${url}`);
      });

      const country = await request('/api/explore/countries/BA');
      assert.equal(country.status, 200);
      assert.equal(country.data.capital, 'Sarajevo');
      assert.equal(country.data.population, 3816459); // the larger of two population statements
      assert.deepEqual(country.data.languages.sort(), ['Bosnian', 'Croatian', 'Serbian']);
      assert.deepEqual(country.data.currencies, ['BAM']);
      assert.deepEqual(country.data.capital_coordinates, { latitude: 43.86, longitude: 18.41 });
      assert.equal(country.data.weather.temperature_c, 4);
      assert.equal(country.data.weather.text, 'Overcast');
      assert.equal(country.data.about.title, 'Bosnia and Herzegovina');
      assert.equal(country.data.holidays[0].name, 'BA Day');
      assert.equal((await request('/api/explore/countries/XX')).status, 404);
      assert.equal((await request('/api/explore/countries/bosnia')).status, 400);
      assert.equal((await request('/api/explore/countries/BA', { token: null })).status, 401);

      const place = await request('/api/explore/places/Kyoto');
      assert.equal(place.status, 200);
      assert.equal(place.data.image, 'https://upload.wikimedia.org/t.jpg');
      assert.equal(place.data.weather.emoji, '☁️');
      assert.equal((await request('/api/explore/places/Nowhere%20place')).status, 404);

      const holidays = await request('/api/explore/holidays?countries=it,JP&days=30');
      assert.deepEqual(holidays.data.map((h) => h.country_code), ['IT', 'JP']); // "Far away" is outside 30 days
      assert.equal((await request('/api/explore/holidays?countries=')).status, 400);
      assert.equal((await request('/api/explore/holidays?countries=AT,BE,CH,DE,ES,FR,GR,HR,IT,NL,PT')).status, 400); // at most 10

      const featured = await request('/api/explore/featured');
      assert.equal(featured.data.destinations.length, 20);
      assert.ok(featured.data.themes.some((theme) => theme.id === 'nature'));
      // Only country codes and place names go out: never tokens or user IDs.
      assert.ok(asked.every((url) => !/valid-|00000000-0000-4000-8000/.test(url)));
    });
    await t.test('packing lists: templates, shared and personal lists, roles and assignees', async () => {
      const trip = await request('/api/trips', { method: 'POST', body: { title: 'Packing', destination: 'Rome', start_date: '2027-08-01', end_date: '2027-08-05' } });
      const tripId = trip.data.id;
      tables.trip_members.push({ trip_id: tripId, user_id: bob, role: 'editor' }, { trip_id: tripId, user_id: carol, role: 'viewer' });
      const as = (token) => (path, options = {}) => request(path, { ...options, token });

      const templates = await request('/api/checklist-templates');
      assert.ok(templates.data.some((template) => template.id === 'essentials'));
      // Essentials + Beach: items with the same text are added once.
      const created = await as('valid-bob')(`/api/trips/${tripId}/checklists`, { method: 'POST', body: { templates: ['essentials', 'beach'] } });
      assert.equal(created.status, 201);
      assert.equal(created.data.title, 'Essentials');
      assert.equal(created.data.can_edit, true);
      const texts = created.data.items.map((item) => item.text.toLowerCase());
      assert.equal(new Set(texts).size, texts.length);
      assert.ok(texts.includes('passport or id card') && texts.includes('sunscreen'));
      const listId = created.data.id;

      // A viewer can't make a shared list, but can keep a personal one that nobody else sees.
      assert.equal((await as('valid-carol')(`/api/trips/${tripId}/checklists`, { method: 'POST', body: { title: 'Ours' } })).status, 403);
      const personal = await as('valid-carol')(`/api/trips/${tripId}/checklists`, { method: 'POST', body: { title: 'My suitcase', personal: true } });
      assert.equal(personal.status, 201);
      assert.deepEqual((await request(`/api/trips/${tripId}/checklists`)).data.map((list) => list.title), ['Essentials']);
      assert.equal((await request(`/api/checklists/${personal.data.id}`)).status, 404);
      assert.equal((await as('valid-dave')(`/api/trips/${tripId}/checklists`)).status, 404);

      // Items: assign only to people in the trip; personal lists can't be assigned.
      assert.equal((await request(`/api/checklists/${listId}/items`, { method: 'POST', body: { items: [{ text: 'Camera', assigned_to: dave }] } })).status, 400);
      const withCamera = await request(`/api/checklists/${listId}/items`, { method: 'POST', body: { items: [{ text: 'Camera', assigned_to: carol }] } });
      const camera = withCamera.data.items.find((item) => item.text === 'Camera');
      assert.equal((await as('valid-carol')(`/api/checklists/${personal.data.id}/items`, { method: 'POST', body: { items: [{ text: 'Book', assigned_to: bob }] } })).status, 400);

      // The viewer ticks the item assigned to her, but nothing else.
      const ticked = await as('valid-carol')(`/api/checklists/${listId}/items/${camera.id}`, { method: 'PATCH', body: { checked: true } });
      assert.equal(ticked.status, 200);
      const tickedCamera = ticked.data.items.find((item) => item.id === camera.id);
      assert.equal(tickedCamera.checked, true);
      assert.equal(tickedCamera.checked_by, carol);
      assert.equal((await as('valid-carol')(`/api/checklists/${listId}/items/${camera.id}`, { method: 'PATCH', body: { text: 'Big camera' } })).status, 403);
      const other = created.data.items[0];
      assert.equal((await as('valid-carol')(`/api/checklists/${listId}/items/${other.id}`, { method: 'PATCH', body: { checked: true } })).status, 403);

      // A template added later brings only what is missing; untick all; rename; delete.
      const before = (await request(`/api/checklists/${listId}`)).data.items.length;
      const withCity = await request(`/api/checklists/${listId}/items`, { method: 'POST', body: { template: 'city' } });
      assert.ok(withCity.data.items.length > before);
      assert.equal((await request(`/api/checklists/${listId}/items`, { method: 'POST', body: { template: 'city' } })).data.items.length, withCity.data.items.length);
      const reset = await request(`/api/checklists/${listId}/reset`, { method: 'POST' });
      assert.ok(reset.data.items.every((item) => item.checked === false));
      assert.equal((await as('valid-carol')(`/api/checklists/${listId}`, { method: 'PATCH', body: { title: 'Mine' } })).status, 403);
      assert.equal((await request(`/api/checklists/${listId}`, { method: 'PATCH', body: { title: 'Rome bag' } })).data.title, 'Rome bag');
      assert.equal((await request(`/api/checklists/${listId}/items/${camera.id}`, { method: 'DELETE' })).data.items.some((item) => item.id === camera.id), false);
      assert.equal((await as('valid-carol')(`/api/checklists/${listId}`, { method: 'DELETE' })).status, 403);
      assert.equal((await request(`/api/checklists/${listId}`, { method: 'DELETE' })).status, 204);
      assert.equal((await request(`/api/checklists/${listId}`)).status, 404);
    });
    await t.test('AI planner and chat: roles, trip-only context, checked suggestions, clear errors', async () => {
      const trip = (await request('/api/trips', { method: 'POST', body: { title: 'AI trip', destination: 'Rome', start_date: '2027-06-01', end_date: '2027-06-03', currency: 'EUR' } })).data;
      tables.trip_members.push({ trip_id: trip.id, user_id: bob, role: 'editor' }, { trip_id: trip.id, user_id: carol, role: 'viewer' });
      await request('/api/activities', { method: 'POST', body: { trip_id: trip.id, category: 'stay', title: 'Hotel Roma', activity_date: '2027-06-01' } });
      const plan = (wishes, token = 'valid-alice') => request(`/api/trips/${trip.id}/ai/plan`, { token, method: 'POST', body: wishes ? { wishes } : {} });
      const ask = (messages, token = 'valid-alice') => request(`/api/trips/${trip.id}/ai/chat`, { token, method: 'POST', body: { messages } });

      configureAi(null);
      assert.equal((await plan()).status, 503); // no GEMINI_API_KEY

      const calls = [];
      let answer = {};
      configureAi(async (req) => { calls.push(req); return typeof answer === 'function' ? answer() : answer; });
      answer = {
        summary: 'Three days of Rome.',
        items: [
          { category: 'activity', title: 'Colosseum', description: 'Book ahead.', activity_date: '2027-06-02', start_time: '09:00', estimated_cost: 18 },
          { category: 'food', title: 'Trastevere dinner', description: '', activity_date: '2027-06-01', start_time: '', estimated_cost: 0 },
          { category: 'activity', title: 'Too late', description: '', activity_date: '2027-06-09', start_time: '10:00', estimated_cost: 5 },
          { category: 'party', title: 'Bad category', description: '', activity_date: '2027-06-02', start_time: '', estimated_cost: 0 },
          { category: 'activity', title: '  ', description: '', activity_date: '2027-06-02', start_time: '', estimated_cost: 0 },
          { category: 'activity', title: 'Bad time', description: '', activity_date: '2027-06-03', start_time: '25:99', estimated_cost: -3 },
          'nonsense',
        ],
      };
      const suggested = await plan('museums and pasta');
      assert.equal(suggested.status, 200);
      assert.equal(suggested.data.summary, 'Three days of Rome.');
      assert.deepEqual(suggested.data.items.map((item) => item.title), ['Trastevere dinner', 'Colosseum', 'Bad time']);
      assert.deepEqual(suggested.data.items[1], { category: 'activity', title: 'Colosseum', description: 'Book ahead.', activity_date: '2027-06-02', start_time: '09:00', cost: 18 });
      assert.equal(suggested.data.items[2].start_time, null);
      assert.equal(suggested.data.items[2].cost, null);
      // The model sees the trip and its plan, never emails or user IDs.
      const sent = JSON.stringify(calls.at(-1));
      assert.match(sent, /Rome/);
      assert.match(sent, /Hotel Roma/);
      assert.match(sent, /museums and pasta/);
      for (const secret of [alice, bob, carol, 'alice@example.com', trip.id]) assert.equal(sent.includes(secret), false);
      // Suggestions fit the normal plan endpoint as they are.
      const { cost, ...rest } = suggested.data.items[1];
      assert.equal((await request('/api/activities', { method: 'POST', body: { trip_id: trip.id, ...rest, cost } })).status, 201);

      assert.equal((await plan(undefined, 'valid-bob')).status, 200);
      assert.equal((await plan(undefined, 'valid-carol')).status, 403); // viewers can't plan
      assert.equal((await plan(undefined, 'valid-dave')).status, 404); // outsiders don't see the trip
      assert.equal((await plan('x'.repeat(1001))).status, 400);

      answer = { reply: 'Try the Pantheon at 9.', proposals: [{ category: 'activity', title: 'Pantheon', description: '', activity_date: '2027-06-03', start_time: '09:00', estimated_cost: 5 }] };
      const chat = await ask([{ role: 'user', content: 'What else?' }, { role: 'assistant', content: 'Ask me.' }, { role: 'user', content: 'Morning ideas?' }]);
      assert.equal(chat.status, 200);
      assert.equal(chat.data.reply, 'Try the Pantheon at 9.');
      assert.equal(chat.data.proposals.length, 1);
      assert.deepEqual(calls.at(-1).turns.map((turn) => turn.role), ['user', 'model', 'user']);
      const viewer = await ask([{ role: 'user', content: 'Ideas?' }], 'valid-carol');
      assert.equal(viewer.status, 200);
      assert.deepEqual(viewer.data.proposals, []); // viewers get answers, not plan items
      assert.equal((await ask([{ role: 'user', content: 'Hi' }], 'valid-dave')).status, 404);
      assert.equal((await ask([{ role: 'assistant', content: 'Hi' }])).status, 400);
      assert.equal((await ask([])).status, 400);
      assert.equal((await ask(Array.from({ length: 21 }, () => ({ role: 'user', content: 'Hi' })))).status, 400);

      answer = { reply: '', proposals: 'nope' };
      const empty = await ask([{ role: 'user', content: 'Hi' }]);
      assert.equal(empty.status, 200);
      assert.ok(empty.data.reply.length > 0);
      assert.deepEqual(empty.data.proposals, []);

      answer = () => { throw new ApiError(429, 'The AI has reached its free limit for now. Please try again in a minute.'); };
      const limited = await ask([{ role: 'user', content: 'Hi' }], 'valid-bob');
      assert.equal(limited.status, 429);
      assert.match(limited.data.message ?? limited.data.error ?? '', /free limit/);

      // Ten AI requests a minute per person.
      answer = { reply: 'ok', proposals: [] };
      const statuses = [];
      for (let i = 0; i < 11; i++) statuses.push((await ask([{ role: 'user', content: 'Hi' }], 'valid-carol')).status);
      assert.equal(statuses.at(-1), 429);
      configureAi(null);
    });
    await t.test('time capsules: sealed until the date, one message each, roles and photos', async () => {
      const trip = (await request('/api/trips', { method: 'POST', body: { title: 'Capsule', destination: 'Prague', start_date: '2027-06-01', end_date: '2027-06-03', currency: 'EUR' } })).data;
      tables.trip_members.push({ trip_id: trip.id, user_id: bob, role: 'editor' }, { trip_id: trip.id, user_id: carol, role: 'viewer' });
      const url = `/api/trips/${trip.id}/capsules`;
      const opens = new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10);
      const start = (body, token = 'valid-alice') => request(url, { token, method: 'POST', body: { title: 'Us, later', opens_on: opens, ...body } });
      const path = `${trip.id}/${alice}/secret.jpg`;

      assert.equal((await start({})).status, 400); // a message or a photo
      assert.equal((await start({ message: 'x', opens_on: '2020-01-01' })).status, 400);
      assert.equal((await start({ message: 'x', photo_path: `${trip.id}/${bob}/a.jpg` })).status, 400);
      assert.equal((await start({ message: 'x' }, 'valid-dave')).status, 404);
      const created = await start({ message: 'Alice secret', photo_path: path });
      assert.equal(created.status, 201);
      const one = `${url}/${created.data.id}`;

      const note = (message, token) => request(`${one}/notes`, { token, method: 'POST', body: { message } });
      assert.equal((await note('Carol secret', 'valid-carol')).status, 201); // viewers join in
      assert.equal((await note('Again', 'valid-carol')).status, 409);
      assert.equal((await note('Hi', 'valid-dave')).status, 404);
      const sealed = await request(url);
      assert.equal(sealed.data[0].notes, null);
      assert.equal(JSON.stringify(sealed.data).includes('secret'), false);
      assert.equal((await request(url, { token: 'valid-dave' })).status, 404);

      assert.equal((await request(`${one}/notes`, { token: 'valid-carol', method: 'DELETE' })).status, 204);
      assert.equal((await note('Carol again', 'valid-carol')).status, 201);
      assert.equal((await request(one, { token: 'valid-bob', method: 'DELETE' })).status, 403);

      tables.trip_capsules.find((c) => c.id === created.data.id).opens_on = '2020-01-01';
      const open = await request(url, { token: 'valid-bob' });
      assert.deepEqual(open.data[0].notes.map((n) => n.message), ['Alice secret', 'Carol again']);
      assert.equal(open.data[0].notes[0].photo_url, `https://signed.example/${path}`);
      assert.equal('photo_path' in open.data[0].notes[0], false);
      assert.equal((await note('Late', 'valid-bob')).status, 409);
      assert.equal((await request(`${one}/notes`, { method: 'DELETE' })).status, 409);
      assert.equal((await request(one, { method: 'DELETE' })).status, 204);
      assert.equal((await request(one, { method: 'DELETE' })).status, 404);
    });
    await t.test('user mistakes: impossible dates, unknown currencies, huge budgets', async () => {
      const trip = { title: 'Oops', destination: 'Rome', start_date: '2027-05-01', end_date: '2027-05-03' };
      const post = (body) => request('/api/trips', { method: 'POST', body: { ...trip, ...body } });
      assert.equal((await post({ start_date: '2027-02-30' })).status, 400, 'no 30 February');
      assert.equal((await post({ start_date: '0202-05-01' })).status, 400, 'a mistyped year');
      assert.equal((await post({ end_date: '20270-05-01' })).status, 400);
      assert.equal((await post({ currency: 'XYZ' })).status, 400, 'three letters that are no currency');
      assert.equal((await post({ currency: 'eur' })).status, 400);
      assert.equal((await post({ budget: 1e12 })).status, 400);
      assert.equal((await post({ budget: -5 })).status, 400);
      assert.equal((await post({ title: '   ' })).status, 400, 'whitespace is no name');
      const ok = await post({ currency: 'BAM', start_date: '2027-05-01', end_date: '2027-05-01', title: '🏖️ Day trip' });
      assert.equal(ok.status, 201, 'a one-day trip, an emoji and BAM are fine');
      const expense = await request('/api/expenses', { method: 'POST', body: { trip_id: ok.data.id, title: 'Tea', amount: 0, category: 'food', expense_date: '2027-05-01' } });
      assert.equal(expense.status, 400);
      assert.match(expense.data.details[0].message, /more than 0/);
    });
    await t.test('shortening a trip can’t strand its plan items', async () => {
      const trip = (await request('/api/trips', { method: 'POST', body: { title: 'Plan', destination: 'Oslo', start_date: '2027-07-01', end_date: '2027-07-10' } })).data;
      const item = await request('/api/activities', { method: 'POST', body: { trip_id: trip.id, category: 'stay', title: 'Hotel', activity_date: '2027-07-08', end_date: '2027-07-10' } });
      assert.equal(item.status, 201);
      const patch = (body) => request(`/api/trips/${trip.id}`, { method: 'PATCH', body });
      const shorter = await patch({ end_date: '2027-07-09' });
      assert.equal(shorter.status, 409);
      assert.match(shorter.data.error, /1 plan item falls outside/);
      assert.equal((await patch({ start_date: '2027-07-09' })).status, 409);
      assert.equal((await patch({ start_date: '2027-07-02', end_date: '2027-07-12' })).status, 200, 'still covers the hotel');
      assert.equal((await patch({ end_date: '2027-06-01' })).status, 400, 'end before start');
      assert.equal((await patch({ title: 'Plan B' })).status, 200, 'other changes don’t care');
    });
    await t.test('an entry with photos can’t move to another trip', async () => {
      const make = (title) => request('/api/trips', { method: 'POST', body: { title, destination: 'Bled', start_date: '2027-08-01', end_date: '2027-08-03' } });
      const first = (await make('First')).data;
      const second = (await make('Second')).data;
      const entry = (await request('/api/diary-entries', { method: 'POST', body: { trip_id: first.id, title: 'Lake' } })).data;
      assert.equal((await request(`/api/diary-entries/${entry.id}`, { method: 'PATCH', body: { trip_id: second.id } })).status, 200, 'no photos: it moves');
      tables.diary_photos.push({ id: 'photo-move', entry_id: entry.id, user_id: alice, storage_path: `${second.id}/${alice}/a.jpg`, sort_order: 0 });
      const moved = await request(`/api/diary-entries/${entry.id}`, { method: 'PATCH', body: { trip_id: first.id } });
      assert.equal(moved.status, 409);
      assert.equal((await request(`/api/diary-entries/${entry.id}`, { method: 'PATCH', body: { trip_id: second.id, title: 'Same trip' } })).status, 200);
    });
    await t.test('password guessing is slowed down per email', async () => {
      const statuses = [];
      for (let i = 0; i < 11; i++) {
        statuses.push((await request('/api/auth/login', { token: null, method: 'POST', body: { email: 'Guess@Example.com', password: `wrong-${i}` } })).status);
      }
      assert.ok(statuses.slice(0, 10).every((status) => status === 401));
      assert.equal(statuses[10], 429);
      const other = await request('/api/auth/login', { token: null, method: 'POST', body: { email: 'alice@example.com', password: 'correct-password' } });
      assert.equal(other.status, 200, 'another account is not locked out');
    });
    await t.test('an edit based on an old version is refused instead of overwriting', async () => {
      const trip = (await request('/api/trips', { method: 'POST', body: { title: 'Tabs', destination: 'Rome', start_date: '2027-09-01', end_date: '2027-09-05' } })).data;
      const opened = trip.updated_at ?? '2027-01-01T00:00:00.000Z';
      tables.trips.find((row) => row.id === trip.id).updated_at = opened;
      const first = await request(`/api/trips/${trip.id}`, { method: 'PATCH', body: { title: 'Tab one', expected_updated_at: opened } });
      assert.equal(first.status, 200);
      assert.notEqual(first.data.updated_at, opened, 'every edit makes a new version');
      const second = await request(`/api/trips/${trip.id}`, { method: 'PATCH', body: { title: 'Tab two', expected_updated_at: opened } });
      assert.equal(second.status, 409);
      assert.match(second.data.error, /changed somewhere else/);
      assert.equal(tables.trips.find((row) => row.id === trip.id).title, 'Tab one', 'the first change is kept');
      assert.equal((await request(`/api/trips/${trip.id}`, { method: 'PATCH', body: { title: 'Fresh', expected_updated_at: first.data.updated_at } })).status, 200);
      assert.equal((await request(`/api/trips/${trip.id}`, { method: 'PATCH', body: { expected_updated_at: opened } })).status, 400, 'a version alone is no change');
      assert.equal((await request(`/api/trips/${trip.id}`, { method: 'PATCH', body: { title: 'Old app' } })).status, 200, 'apps that send no version still work');
    });
    await t.test('photos of deleted trips are removed with the owner’s own token', async () => {
      const trip = (await request('/api/trips', { method: 'POST', body: { title: 'Gone', destination: 'Rome', start_date: '2027-09-01', end_date: '2027-09-05' } })).data;
      // What the database trigger lists when the trip is deleted: Alice's cover and Bob's photo.
      const removeTrip = request(`/api/trips/${trip.id}`, { method: 'DELETE' });
      trash.push({ path: `${trip.id}/${alice}/cover.jpg`, user_id: alice }, { path: `${trip.id}/${bob}/day.jpg`, user_id: bob });
      assert.equal((await removeTrip).status, 204);
      assert.ok(removedFiles.includes(`${trip.id}/${alice}/cover.jpg`), 'the owner’s file goes right away');
      assert.equal(removedFiles.includes(`${trip.id}/${bob}/day.jpg`), false, 'never someone else’s file with my token');
      const later = await request('/api/storage/cleanup', { token: 'valid-bob', method: 'POST' });
      assert.deepEqual(later.data, { removed: 1 });
      assert.ok(removedFiles.includes(`${trip.id}/${bob}/day.jpg`), 'Bob’s file goes when Bob opens the app');
      assert.deepEqual((await request('/api/storage/cleanup', { method: 'POST' })).data, { removed: 0 });
      assert.equal((await request('/api/storage/cleanup', { token: null, method: 'POST' })).status, 401);
    });
    await t.test('public pages allow 60 requests a minute per IP', async () => {
      const statuses = [];
      for (let i = 0; i < 61; i++) statuses.push((await fetch(`${base}/api/public/trips/${'x'.repeat(43)}`)).status);
      assert.equal(statuses.at(-1), 429);
      assert.ok(statuses.slice(0, 50).every((status) => status === 404));
    });
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});
