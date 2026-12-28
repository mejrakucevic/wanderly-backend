# Wanderly backend

Independent Node.js 24 + Express 5 + TypeScript API. This repository owns database operations, input validation, access-token verification, schema metadata, and backend tests. The separate `wanderly` repository is the Expo frontend.

## Project structure

```text
src/
  server.ts       Starts the HTTP server
  app.ts          Global middleware, routes, and error handling
  config/         Environment variables and Supabase client
  routes/         URLs and HTTP methods
  middleware/     Authentication, CORS, not-found, and error handling
  controllers/    Read the request, call a service, send the response
  services/       Business logic and Supabase queries
  validators/     Zod schemas for request data
  utils/          Shared API and database error helpers
  docs/           OpenAPI description for Swagger UI
  types/          TypeScript types
```

Request flow: `route -> auth middleware -> controller -> validator -> service -> Supabase -> JSON response`. Any thrown error goes to the error middleware.

## Run locally

```powershell
npm.cmd ci
Copy-Item .env.example .env
# Fill in SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY in .env
npm.cmd run dev
```

Use the same Supabase project as the frontend. You do not need a service-role/secret key. `.env` is ignored by Git. Port defaults to 3000 and the development host is `0.0.0.0` so a phone on the same Wi-Fi can connect. Use HTTPS when deploying; do not expose a local development API publicly.

For a production build:

```powershell
npm.cmd run build
npm.cmd start
```

`GET http://localhost:3000/health` returns the process health status. It does not check database connectivity. `GET /api/me` with a valid bearer token verifies authentication.

## Frontend connection

In the Expo repository's `.env.local`, set `EXPO_PUBLIC_API_URL=http://YOUR_COMPUTER_WIFI_IP:3000`. Use `http://localhost:3000` for a browser running on the same computer. A physical iPhone cannot use localhost to reach the computer. If the computer's Wi-Fi address changes, update the app variable and reload Expo. Add the exact Expo web origin to `CORS_ORIGINS` when testing a browser. Native requests without an Origin header are accepted; authentication is still required.

The Expo frontend currently signs up/signs in directly with Supabase Auth, while API clients such as Postman can use `/api/auth/*`. Both pass the resulting access token as `Authorization: Bearer <token>`. This API validates the token with Supabase `getUser(token)` before handling requests. Each request uses a separate Supabase client carrying that user's token, so RLS remains in force. Server queries also filter by the verified owner, and diary links are checked against owned trips/locations. The API forwards passwords to Supabase Auth only for register/login and never stores or logs them. Do not disable database RLS: the Supabase Data API still exists independently of this API.

## Endpoints

Except for `/api/auth/register` and `/api/auth/login`, all `/api` endpoints require a bearer token. JSON success responses are direct objects/arrays. Errors have `{ "error": "..." }`, with field details on validation errors.

| Method | Path | Behavior |
| --- | --- | --- |
| GET | `/health` | Public liveness check |
| POST | `/api/auth/register` | Create an account: `{ email, password }` (password at least 8 characters); returns `user` and `session` (`session` is null if email confirmation is required) |
| POST | `/api/auth/login` | Sign in: `{ email, password }`; returns `user` and `session.access_token` |
| POST | `/api/auth/logout` | End the current session |
| GET | `/api/me` | Current verified user ID and email |
| GET | `/api/trips?limit=20&offset=0` | Trips I own or am a member of; each has my `role` (owner, editor, viewer) |
| GET | `/api/trips/:id` | Get a trip I am in, with my `role` |
| POST | `/api/trips` | Create a trip; server supplies owner |
| PATCH | `/api/trips/:id` | Update allowed trip fields (owner only) |
| DELETE | `/api/trips/:id` | Delete a trip with its members, invites, plan, spending and diary (owner only) |
| GET | `/api/diary-entries?trip_id=UUID&limit=20&offset=0` | My diary entries plus entries other members shared with the trip; trip filter optional |
| GET | `/api/diary-entries/:id` | Get my entry, or one shared with a trip I am in |
| POST | `/api/diary-entries` | Create an entry in a trip I am in (viewers too); `visibility`: `private` (default) or `trip` |
| PATCH | `/api/diary-entries/:id` | Update owned entry |
| DELETE | `/api/diary-entries/:id` | Delete owned entry |
| GET | `/api/profile` | Own profile, or null if absent |
| PATCH | `/api/profile` | Insert/update own profile |
| GET | `/api/activities?trip_id=UUID&limit=20&offset=0` | Plan items of the trips I am in; trip filter optional |
| GET | `/api/activities/:id` | Get a plan item of a trip I am in |
| POST | `/api/activities` | Add a plan item (`category`: stay, transport, activity, food, other; optional `cost`, `end_date`, `start_time` HH:MM, `icon`) to a trip (owner or editor); dates must be inside the trip |
| PATCH | `/api/activities/:id` | Update a plan item (owner or editor) |
| DELETE | `/api/activities/:id` | Delete a plan item (owner or editor) |
| GET | `/api/expenses?trip_id=UUID&limit=20&offset=0` | Spending of the trips I am in, newest first; trip filter optional |
| GET | `/api/expenses/:id` | Get an expense of a trip I am in |
| POST | `/api/expenses` | Add an expense (`title`, `amount` > 0, `category`: accommodation, transport, food, activities, other, `expense_date`) to a trip (owner or editor) |
| PATCH | `/api/expenses/:id` | Update an expense (owner or editor; the trip cannot change) |
| DELETE | `/api/expenses/:id` | Delete an expense (owner or editor) |
| GET | `/api/countries` | List own countries (`visited` or `wishlist`) |
| GET | `/api/countries/:id` | Get owned country |
| POST | `/api/countries` | Add a country: `{ country_code: "BA", status: "visited" \| "wishlist", visited_at? }`; 409 if already listed |
| PATCH | `/api/countries/:id` | Change status or visit date; moving to `wishlist` clears `visited_at` |
| DELETE | `/api/countries/:id` | Remove own country |
| GET | `/api/checklist-templates` | Ready-made packing and to-do lists (Essentials, Beach, City break, Winter, Hiking, Business, Before you go) |
| GET | `/api/trips/:id/checklists` | The trip's shared lists and my personal ones, with items and `can_edit` |
| POST | `/api/trips/:id/checklists` | Create a list: `{ title?, kind?, personal?, templates? }`; shared lists need the owner or an editor, anyone in the trip can make a personal list |
| GET / PATCH / DELETE | `/api/checklists/:id` | Get, rename (`{ title }`) or delete a list |
| POST | `/api/checklists/:id/items` | Add up to 50 items `{ items: [{ text, quantity?, category?, assigned_to? }] }`, or `{ template }` to add what is missing from a template |
| PATCH / DELETE | `/api/checklists/:id/items/:itemId` | Edit, tick (`{ checked }`) or delete an item; a viewer may tick only items assigned to them |
| POST | `/api/checklists/:id/reset` | Untick everything |
| GET | `/api/places/search?q=…&country=BA&lat=&lon=` | Search cities and towns (OpenStreetMap via Photon); only the search text and country are sent, results cached for a day |
| GET | `/api/places/cities?country=BA` | The country's 60 biggest cities, biggest first (OpenStreetMap via Overpass; countries with under 15 cities also get their bigger towns): `{ place_id, name, country_code, region, latitude, longitude, population }`. Only the country code is sent; cached for a month |
| GET | `/api/cities?country=BA` | My cities, A–Z |
| POST | `/api/cities` | Add a city from the search: `{ place_id, name, country_code, region?, latitude, longitude, status, visited_at? }`; 409 if already listed |
| PATCH / DELETE | `/api/cities/:id` | Change status or visit date (wishlist clears the date), or remove |
| GET | `/api/explore/featured` | Featured destinations by theme with Wikipedia photo and description (one batched Wikipedia request, cached a week) |
| GET | `/api/explore/countries/:code` | Country facts from Wikidata (capital, population, languages, currencies), Wikipedia description and photo, weather in the capital (Open-Meteo), upcoming public holidays (Nager.Date) |
| GET | `/api/explore/places/:title` | A city or place by English Wikipedia title: description, photo, weather |
| GET | `/api/explore/holidays?countries=IT,JP&days=90` | Upcoming public holidays in up to 10 countries, soonest first |
| GET | `/api/explore/cover?destination=Lisbon,%20Portugal` | A photo for a trip without its own cover: the destination city on Wikipedia ("City, Country" first, must have coordinates), else its country's capital; flags, coats of arms and maps are skipped; 1280 px thumbnail; `{ image: null }` when none. Nothing is stored |
| GET | `/api/feed?limit=20&before=<posted_at>&author=<user id>` | Posted public diary entries, newest first: `{ id, title, content, entry_date, place, posted_at, mine, author: { id, name, username, avatar_url }, photos: [{ id, url }] }`; never emails, trips or other entries. Post with `in_feed: true` on a public diary entry (400 otherwise); `in_feed: false`, or making it less than public, takes it off |
| GET | `/api/updates?since=<ISO time>` | What others did lately in my trips, newest first, for notifications: `{ kind, trip_id, trip_title, item_id, title, actor: { id, name }, created_at }`; `kind` is `entry`, `plan`, `expense`, `payback`, `member` or `capsule`. Never my own changes, private entries or emails; 14 days and 50 items at most (`recent_trip_activity()`) |
| POST | `/api/storage/cleanup` | Removes my photos of deleted trips, diary entries and time capsules: `{ removed }`. Only files in my own folders (my token); the app calls it when it opens. Deleting a trip or entry also does it right away for the person deleting (`claim_storage_trash()`) |
| GET | `/api/people?q=` | People who have posted, by name or username (2+ characters, leading "@" ignored, plain text); at most 20; 60 searches a minute |
| GET | `/api/people/:id` | `{ id, name, username, avatar_url, bio, posts }`; 404 "This person has no public posts." unless they posted (or it is you) |
| GET / POST | `/api/diary-entries/:id/photos` | Photos of an entry with one-hour links; the author registers a photo uploaded to `trip-photos/<trip id>/<own id>/<file>` (at most 10) |
| DELETE | `/api/diary-entries/:id/photos/:photoId` | Remove a photo and its file (author only) |
| GET / POST | `/api/trips/:id/share-links` | Public read-only links (owner only): list without tokens, with `view_count` and `last_viewed_at`; create `{ label?, show_plan?, show_diary?, expires_in_days? (1–365) }` returns the token once |
| PATCH / DELETE | `/api/trips/:id/share-links/:linkId` | Change `label`, `show_plan`, `show_diary`, or revoke (owner only) |
| GET | `/api/public/trips/:token` | **No sign-in.** `{ trip, plan, diary }` built field by field by `public_trip()`: no IDs, emails, members, costs, expenses or budget; diary only `public` entries and only when `show_diary`. 60 requests a minute per IP; `no-store`, `noindex`, `no-referrer` |
| GET | `/api/public/trips/:token/cover` | **No sign-in.** The shared trip's cover image, streamed so its storage path (which contains IDs) is never shown |
| GET | `/api/trips/:id/balances` | Per person `paid`, `share` and `balance` in the trip currency, `total_spent`, and greedy `settle_up` suggestions |
| POST | `/api/trips/:id/settlements` | Record a payback `{ to_user_id, amount, from_user_id?, currency?, date? }` (an expense with `is_settlement: true`: changes balances, not total spent). Viewers record only payments they made or received |
| GET | `/api/currencies/rate?from=&to=&date=` | Exchange rate preview (Frankfurter; EUR↔BAM peg 1.95583 when it is down; otherwise 503: enter a rate) |
| GET | `/api/places/lookup?q=&lat=&lng=&limit=` | Any place (hotels, museums, addresses) from Photon: `{ name, address, lat, lng, country_code, provider_id, kind }`; cached a week, 30 searches a minute per user (shared with `/api/places/search`). Plan items and diary entries accept `place: { name, lat, lng, address?, country_code?, provider_id? }`; `null` removes it |
| | **When Photon is down** | It is skipped for 60 s; while typing, both place searches answer 503 "Press Enter to search". With `submit=1` (Enter) they use Nominatim (`format=jsonv2`, `viewbox` ±1°, for cities `featureType=settlement` and `countrycodes`, only `city`/`town`). Per Nominatim's policy: never while typing, one request every 1.1 s across the server (503 "busy" past 5 s), results cached a week |
| GET | `/api/trips/:id/members` | Owner and members with email and role (any member) |
| PATCH | `/api/trips/:id/members/:userId` | Change a member's role: `{ role: "editor" \| "viewer" }` (owner only) |
| DELETE | `/api/trips/:id/members/:userId` | Remove a member (owner), or leave the trip with your own user ID |
| POST | `/api/trips/:id/invites` | Create an invite link: `{ role, expires_in_days? (1–30, default 7), max_uses? }` (owner only); returns the secret `token` once |
| GET | `/api/trips/:id/invites` | Invite links that have not expired, without tokens (owner only) |
| DELETE | `/api/trips/:id/invites/:inviteId` | Revoke an invite link (owner only) |
| GET | `/api/invites/:token` | Preview an invite: trip, role, `already_member` |
| POST | `/api/invites/:token/accept` | Join the trip; someone already in it keeps their role |

Trip creation requires title, destination, start_date, and end_date (`YYYY-MM-DD`). Optional fields: description, cover_image_path, budget, currency. Diary creation requires title and trip_id; optional fields: location_id, content, entry_date. Profile fields: username, full_name, avatar_path, bio. Payloads cannot supply ownership, IDs, or timestamps. Pagination accepts 1–100 rows and a nonnegative offset. Unknown fields, invalid IDs/dates, negative budgets, and reversed date ranges are rejected.

**Editing from two places.** `PATCH` on trips, plan items, expenses and diary entries accepts `expected_updated_at`: the `updated_at` the form was opened with. If the record changed since (another tab, another person), the edit is refused with `409` instead of overwriting that change; every edit sets a new `updated_at`. Without the field an edit works as before. Changing trip dates so plan items fall outside them is refused with `409` too.

## Sharing trips

Ported from the Wanderly web backend. A trip can be shared with other people, who get a role:

| Role | Can do |
| --- | --- |
| owner (`trips.user_id`) | everything, including members, invite links and deleting the trip |
| editor | read the trip, and add, change and delete plan items and expenses |
| viewer | read the trip, plan and spending |

- **Diary entries are personal.** Every member (viewers too) writes their own entries, which only the author can change or delete. An entry is private unless its author sets `visibility: "trip"`; then every member can read it.
- **Not in the trip:** people outside the trip get 404, so they cannot even tell that it exists. A role that is too low gets 403.
- **Invite links:** `POST /api/trips/:id/invites` returns a 43-character token once; the app builds the link from it. Only a SHA-256 hash of the token is stored (`trip_invites.token_hash`).
  - Links expire after 1–30 days (default 7) and can be revoked.
  - `max_uses` limits how many people can join. Leave it out for a group link.
  - Someone already in the trip keeps their role and does not use up the link.
- **Leaving:** a member leaves with `DELETE /api/trips/:id/members/<their own ID>`. The plan items and expenses they added stay in the trip; their diary entries stay theirs.
- **Enforced twice:** the database enforces these rules with RLS and database functions (`20261204_trip_members.sql`), and the API checks them again before every query.

The six other database tables have types but no API endpoints yet. API hosting, and password recovery are future work. The existing database has not been changed by this repository split.

## Time capsules

Everyone in a trip (viewers too) can seal one message per capsule, with an optional photo. Nobody can read them until the opening date, their authors included: the tables cannot be read directly, and the database functions return messages only once the capsule is open. Days are counted in UTC.

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/api/trips/:id/capsules` | Capsules with who has added something; `notes` is `null` while sealed |
| POST | `/api/trips/:id/capsules` | Start one: `{ title, opens_on, message?, photo_path? }` (message or photo; tomorrow to 10 years ahead) |
| DELETE | `/api/trips/:id/capsules/:capsuleId` | Delete it with every message (whoever started it, or the owner) |
| POST | `/api/trips/:id/capsules/:capsuleId/notes` | Add your message: `{ message?, photo_path? }` |
| DELETE | `/api/trips/:id/capsules/:capsuleId/notes` | Take your message out, while sealed |

## AI trip planner and chat

Uses Google Gemini through `@google/genai`. Put a free API key from [Google AI Studio](https://aistudio.google.com/apikey) in `.env` as `GEMINI_API_KEY` (never commit it). `GEMINI_MODEL` defaults to `gemini-3.5-flash-lite` (free tier); it answers a plan in seconds, where larger models took minutes or were often overloaded. Without a key the two endpoints answer 503 and everything else works.

| Method | Path | Purpose |
| --- | --- | --- |
| POST | `/api/trips/:id/ai/plan` | `{ wishes? }` → `{ summary, items }`: suggested plan items (editors and owner) |
| POST | `/api/trips/:id/ai/chat` | `{ messages: [{ role: "user" \| "assistant", content }] }` (at most 20, last one the user's) → `{ reply, proposals }` (any member; only editors get proposals) |

- **Nothing is saved.** The app adds the suggestions a person picks with `POST /api/activities`, so the normal checks apply. Suggestions outside the trip dates or with a wrong category are dropped.
- **What Gemini sees:** the trip's title, destination, dates, currency, budget, notes, plan and spending totals. Never emails, user IDs or names of members. The chat history is kept by the app, not the server.
- **Free tier:** Google may use what is sent to improve its products, and the app tells people that trip details go to Google. Each person can make 10 AI requests a minute; when Google's free quota runs out, the API answers 429.

## Checks

```powershell
npm.cmd run lint
npm.cmd run typecheck
npm.cmd test
```

HTTP tests use a fake Supabase client and test the compiled server over actual HTTP, including missing/invalid tokens, ownership filtering without simulated RLS, strict input validation, and cross-owner diary links. Database tests reconstruct only the supplied columns/defaults and policies in PGlite; unknown hosted constraints/triggers/RLS flags are not inferred. No hosted account or row is modified by the tests.

## Database metadata

See `supabase/README.md`. Types cover the nine existing tables. Generate authoritative types with the Supabase CLI after linking your project; the saved snapshot is provisional. Do not run a table-creation migration over the existing database. The `inspect-schema.sql` query is read-only and can verify RLS flags, constraints, triggers and grants.

## Repositories

This folder has its own `.git` directory, package.json, lockfile, tests and environment. It does not import frontend code or rely on the frontend's node_modules. To publish, create a separate empty GitHub repository and add its URL as this repository's `origin`. Nothing has been pushed automatically.

## Swagger

Start the API and open `http://localhost:3000/api-docs`. Run **Auth → Login** with a test account, copy `session.access_token`, click **Authorize**, paste the token, then use **Try it out** on any route. Request bodies are generated from the Zod validators.

## Postman

Import `postman/wanderly-api.postman_collection.json`. Use a separate test account: set the `email` and `password` collection variables (do not commit real values), start the API, and run the folders in order. Login saves the token, and folder 10 deletes the test data.

## Database migrations

New schema changes live in `supabase/migrations/` and are applied by hand in the Supabase SQL Editor (they only add to the existing tables).

| File | What it does |
|---|---|
| `20261118_trip_activity_details.sql` | Adds `category`, `cost`, `end_date` and `icon` to `trip_activities` for the trip plan. Required by `/api/activities`. |
| `20261204_trip_members.sql` | Trip sharing. Required by the sharing endpoints and by the new access rules on trips, plan items, expenses and diary entries. Details below the table. |
| `20261205_fix_trip_create.sql` | Fixes creating trips (403 / RLS error) after the first version of `20261204_trip_members.sql`. Run it only if that older version was already run in Supabase. |
| `20261207_profile_photos.sql` | Private Storage bucket `avatars` for profile photos: each user reads and writes only `<their user id>/…`. The app uploads there; `PATCH /api/profile` accepts an `avatar_path` only inside the user's own folder. |
| `20261208_checklists.sql` | Packing and to-do lists: `checklists` and `checklist_items` with role-based RLS (shared lists: everyone reads, owner/editors change; personal lists: only their creator). Leaving a trip deletes your personal lists there and unassigns your items. Needs `20261204_trip_members.sql`. |
| `20261209_user_cities.sql` | Cities you visited or want to visit: `user_cities`, one row per user and OpenStreetMap place, own rows only. |
| `20261210_trip_photos.sql` | Private Storage bucket `trip-photos` for trip covers and diary photos (`<trip id>/<user id>/<file>`): upload into your own folder of a trip you are in; others in the trip see a file only when it is the cover or in an entry shared with the trip. Trip covers are set with `PATCH /api/trips/:id { cover_image_path }`. |
| `20261211_share_links.sql` | Public share links: `trip_share_links` (owner-only RLS, SHA-256 token hash, view count), `public_trip()` and `public_trip_cover()` for visitors without an account, diary visibility `public`, and a Storage rule that lets visitors load only a shared trip's cover. Needs `20261204` and `20261210`. |
| `20261212_group_expenses.sql` | Group spending: expense `currency`, `paid_by`, `split_type`, `shares` (jsonb), `amount_in_base` and the frozen rate (`fx_*`), `is_settlement`; viewers may insert their own paybacks; `exchange_rates` cache with own rows per user. Needs `20261204`. |
| `20261213_places.sql` | `place` (jsonb, shape checked) on `trip_activities` and `diary_entries`; share links show pins (name, address, coordinates; no `provider_id`). Run after `20261211` (it replaces `public_trip()`). |
| `20261214_feed.sql` | Feed: `diary_entries.posted_at` (only on public entries; a trigger clears it when an entry stops being public), unique usernames (ignoring case; fails if two profiles already share one), `feed_posts()`, `feed_photos()`, `search_people()`, `public_person()` returning only listed fields, and Storage rules so signed-in users can load posted photos and posters' profile photos. Needs `20261207`, `20261210`, `20261211`, `20261213`. |
| `20261215_diary_photo_paths.sql` | Lets diary photos use trip folders (`<trip id>/<user id>/<file>`): replaces the hosted rule `diary_photos_check` (path must start with `<user id>/`), which made adding photos fail. Old paths stay valid. |
| `20261216_time_capsules.sql` | Time capsules: `trip_capsules`, `capsule_notes` (no direct access), the functions that read and change them, and Storage rules that hide sealed photos from everyone. Needs `20261204`, `20261210`. |
| `20261217_trip_activity.sql` | `recent_trip_activity(since)` for notifications: what others did lately in your trips (diary entries shared with the trip, plan items, expenses and paybacks, people joining, time capsules), with their profile name; never your own changes, private entries or emails; 14 days and 50 items at most. Needs `20261204`, `20261211`, `20261212`, `20261216`. |
| `20261228_data_checks.sql` | Safety rules against contradictory data: a trip can't end before it starts, budget 0–100,000,000, trip/plan/diary/expense titles not blank, currency three capital letters. Added `NOT VALID`, so old rows can't make it fail; the file ends with a query that lists old rows breaking a rule. |
| `20261229_photo_cleanup.sql` | Photos of deleted trips, diary entries and capsules are removed from Storage: triggers list the files in `storage_trash` for the person whose folder they are in, and `claim_storage_trash()` hands each person their own list for the API to remove with their token. Also lists files already left behind (older than a day). Needs `20261210`, `20261216`. |

`20261204_trip_members.sql` changes the following:

- **New tables:** `trip_members` and `trip_invites`.
- **New column:** `diary_entries.visibility`.
- **Foreign keys:** the owner-only `(trip_id, user_id)` keys on plan items, expenses and diary entries are replaced by plain `trip_id` keys, because members now write rows too.
- **Policies:** the "own" policies on those tables are replaced by role-based ones.
- **Database functions:** `trip_role`, `has_trip_role`, `list_trip_members`, `preview_trip_invite` and `accept_trip_invite`.
- **Safety:** the migration is safe to run twice, and `tests/trip-members.migration.test.mjs` runs it on a copy of the hosted schema.
- **After applying it**, export the policies again into `supabase/schema/policies.json`.
