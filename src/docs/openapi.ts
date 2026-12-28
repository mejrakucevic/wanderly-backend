import { aiChatRequest, aiPlanRequest } from '../validators/ai.validator.js';
import { capsuleNote, createCapsule } from '../validators/capsule.validator.js';
import { z } from 'zod';
import { createActivity, updateActivity } from '../validators/activity.validator.js';
import { login, register } from '../validators/auth.validator.js';
import { createCountry, updateCountry } from '../validators/country.validator.js';
import { createDiary, updateDiary } from '../validators/diary.validator.js';
import { createExpense, updateExpense } from '../validators/expense.validator.js';
import { addPhotoBody } from '../controllers/photo.controller.js';
import { createCity, updateCity } from '../validators/city.validator.js';
import { createSettlement } from '../validators/expense.validator.js';
import { addItems, createChecklist, updateChecklist, updateItem } from '../validators/checklist.validator.js';
import { createInvite, updateMember } from '../validators/member.validator.js';
import { createShareLink, updateShareLink } from '../validators/share-link.validator.js';
import { updateProfile } from '../validators/profile.validator.js';
import { createTrip, updateTrip } from '../validators/trip.validator.js';

/**
 * OpenAPI description shown by Swagger UI at /api-docs.
 * Request bodies are generated from the Zod validators, so the docs follow the real rules.
 */

// Zod schema -> JSON Schema for a request body.
function schema(zodSchema: z.ZodType) {
  const json: Record<string, unknown> = z.toJSONSchema(zodSchema, { io: 'input', unrepresentable: 'any' });
  delete json.$schema; // OpenAPI documents declare the JSON Schema version themselves.
  return json;
}

const json = (body: object) => ({ content: { 'application/json': { schema: body } } });
const body = (zodSchema: z.ZodType) => ({ required: true, ...json(schema(zodSchema)) });
const errorResponse = (description: string) => ({ description, ...json({ $ref: '#/components/schemas/Error' }) });
const ok = (description: string) => ({ description, ...json({ type: 'object' }) });

const errors = {
  400: errorResponse('Invalid request data'),
  401: errorResponse('Missing or invalid token'),
};
const idParameter = { name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } };
const userIdParameter = { name: 'userId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } };
const itemIdParameter = { name: 'itemId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } };
const capsuleIdParameter = { name: 'capsuleId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } };
const inviteIdParameter = { name: 'inviteId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } };
const tokenParameter = { name: 'token', in: 'path', required: true, schema: { type: 'string', pattern: '^[A-Za-z0-9_-]{43}$' }, description: 'The token from the invite link' };
const pageParameters = [
  { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 100, default: 20 } },
  { name: 'offset', in: 'query', schema: { type: 'integer', minimum: 0, default: 0 } },
];
const tripIdFilter = { name: 'trip_id', in: 'query', description: 'Only rows of this trip', schema: { type: 'string', format: 'uuid' } };

type Resource = {
  path: string;
  tag: string;
  name: string;
  plural: string;
  create: z.ZodType;
  update: z.ZodType;
  listParameters: object[];
};

// The five CRUD operations every resource has: list, create, get one, update, delete.
function crudPaths({ path, tag, name, plural, create, update, listParameters }: Resource) {
  const notFound = errorResponse(`${name} not found`);
  return {
    [path]: {
      get: { tags: [tag], summary: `List my ${plural}`, parameters: listParameters, responses: { 200: ok('Array of rows'), ...errors } },
      post: { tags: [tag], summary: `Create a ${name.toLowerCase()}`, requestBody: body(create), responses: { 201: ok('Created row'), ...errors, 404: notFound, 409: errorResponse('Already exists') } },
    },
    [`${path}/{id}`]: {
      parameters: [idParameter],
      get: { tags: [tag], summary: `Get one ${name.toLowerCase()}`, responses: { 200: ok('One row'), ...errors, 404: notFound } },
      patch: { tags: [tag], summary: `Update a ${name.toLowerCase()} (only the sent fields)`, requestBody: body(update), responses: { 200: ok('Updated row'), ...errors, 404: notFound } },
      delete: { tags: [tag], summary: `Delete a ${name.toLowerCase()}`, responses: { 204: { description: 'Deleted' }, ...errors, 404: notFound } },
    },
  };
}

export const openApiDocument = {
  openapi: '3.1.0',
  info: {
    title: 'Wanderly API',
    version: '0.1.0',
    description: 'Travel planner and journal API. Use a test account: run Login, copy session.access_token, click Authorize and paste it.',
  },
  servers: [{ url: '/', description: 'This server' }],
  tags: ['Health', 'Auth', 'Profile', 'Trips', 'Trip plan', 'Spending', 'Diary', 'Countries', 'Sharing'].map((name) => ({ name })),
  security: [{ bearerAuth: [] }],
  components: {
    securitySchemes: { bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' } },
    schemas: {
      Error: {
        type: 'object',
        properties: {
          error: { type: 'string' },
          details: { type: 'array', items: { type: 'object', properties: { field: { type: 'string' }, message: { type: 'string' } } } },
        },
        required: ['error'],
      },
    },
  },
  paths: {
    '/health': {
      get: { tags: ['Health'], summary: 'Check that the server is running', security: [], responses: { 200: ok('Server is running') } },
    },
    '/api/auth/register': {
      post: { tags: ['Auth'], summary: 'Create an account', security: [], requestBody: body(register), responses: { 201: ok('User and session'), 400: errors[400], 409: errorResponse('Account already exists') } },
    },
    '/api/auth/login': {
      post: { tags: ['Auth'], summary: 'Sign in and get an access token', security: [], requestBody: body(login), responses: { 200: ok('User and session.access_token'), 400: errors[400], 401: errorResponse('Wrong email or password') } },
    },
    '/api/auth/logout': {
      post: { tags: ['Auth'], summary: 'End the current session', responses: { 204: { description: 'Signed out' }, 401: errors[401] } },
    },
    '/api/me': {
      get: { tags: ['Auth'], summary: 'Current user from the token', responses: { 200: ok('User ID and email'), 401: errors[401] } },
    },
    '/api/trips/{id}/members': {
      parameters: [idParameter],
      get: { tags: ['Sharing'], summary: 'Everyone in the trip with email and role, owner first (any member)', responses: { 200: ok('[{ user_id, email, role, joined_at }]'), ...errors, 404: errorResponse('Trip not found') } },
    },
    '/api/trips/{id}/members/{userId}': {
      parameters: [idParameter, userIdParameter],
      patch: { tags: ['Sharing'], summary: 'Change a member\'s role (owner only)', requestBody: body(updateMember), responses: { 200: ok('{ user_id, role }'), ...errors, 403: errorResponse('Not the owner'), 404: errorResponse('Member not found') } },
      delete: { tags: ['Sharing'], summary: 'Remove a member (owner), or leave the trip with your own user ID', responses: { 204: { description: 'Removed' }, ...errors, 403: errorResponse('Only the owner removes others'), 404: errorResponse('Member not found') } },
    },
    '/api/trips/{id}/invites': {
      parameters: [idParameter],
      get: { tags: ['Sharing'], summary: 'Invite links that have not expired, without tokens (owner only)', responses: { 200: ok('Array of invites'), ...errors, 403: errorResponse('Not the owner') } },
      post: { tags: ['Sharing'], summary: 'Create an invite link (owner only); the token is returned once', requestBody: body(createInvite), responses: { 201: ok('Invite with token'), ...errors, 403: errorResponse('Not the owner'), 404: errorResponse('Trip not found') } },
    },
    '/api/trips/{id}/invites/{inviteId}': {
      parameters: [idParameter, inviteIdParameter],
      delete: { tags: ['Sharing'], summary: 'Revoke an invite link (owner only)', responses: { 204: { description: 'Revoked' }, ...errors, 404: errorResponse('Invite not found') } },
    },
    '/api/invites/{token}': {
      parameters: [tokenParameter],
      get: { tags: ['Sharing'], summary: 'Preview an invite: trip, role, already_member', responses: { 200: ok('{ trip, role, expires_at, already_member }'), 400: errors[400], 401: errors[401], 404: errorResponse('Invalid or expired link') } },
    },
    '/api/invites/{token}/accept': {
      parameters: [tokenParameter],
      post: { tags: ['Sharing'], summary: 'Join the trip; someone already in it keeps their role', responses: { 200: ok('The trip with your role'), 400: errors[400], 401: errors[401], 404: errorResponse('Invalid, used up or expired link') } },
    },
    '/api/checklist-templates': {
      get: { tags: ['Lists'], summary: 'Ready-made packing and to-do lists (Essentials, Beach, City break…)', responses: { 200: ok('Array of templates'), 401: errors[401] } },
    },
    '/api/trips/{id}/checklists': {
      parameters: [idParameter],
      get: { tags: ['Lists'], summary: 'The trip’s shared lists and my personal ones, with items and can_edit', responses: { 200: ok('Array of lists'), ...errors, 404: errorResponse('Trip not found') } },
      post: { tags: ['Lists'], summary: 'Create a list, optionally from templates (shared: owner/editors; personal: anyone in the trip)', requestBody: body(createChecklist), responses: { 201: ok('The new list'), ...errors, 403: errorResponse('Role too low'), 404: errorResponse('Trip not found') } },
    },
    '/api/checklists/{id}': {
      parameters: [idParameter],
      get: { tags: ['Lists'], summary: 'One list with its items', responses: { 200: ok('List'), ...errors, 404: errorResponse('List not found') } },
      patch: { tags: ['Lists'], summary: 'Rename a list', requestBody: body(updateChecklist), responses: { 200: ok('List'), ...errors, 403: errorResponse('Cannot change this list'), 404: errorResponse('List not found') } },
      delete: { tags: ['Lists'], summary: 'Delete a list and its items', responses: { 204: { description: 'Deleted' }, ...errors, 403: errorResponse('Cannot change this list'), 404: errorResponse('List not found') } },
    },
    '/api/checklists/{id}/items': {
      parameters: [idParameter],
      post: { tags: ['Lists'], summary: 'Add up to 50 items, or a template’s items that are missing', requestBody: body(addItems), responses: { 201: ok('List'), ...errors, 403: errorResponse('Cannot change this list'), 404: errorResponse('List not found') } },
    },
    '/api/checklists/{id}/items/{itemId}': {
      parameters: [idParameter, itemIdParameter],
      patch: { tags: ['Lists'], summary: 'Edit or tick an item (viewers may tick items assigned to them)', requestBody: body(updateItem), responses: { 200: ok('List'), ...errors, 403: errorResponse('Cannot change this item'), 404: errorResponse('Item not found') } },
      delete: { tags: ['Lists'], summary: 'Delete an item', responses: { 200: ok('List'), ...errors, 403: errorResponse('Cannot change this list'), 404: errorResponse('Item not found') } },
    },
    '/api/checklists/{id}/reset': {
      parameters: [idParameter],
      post: { tags: ['Lists'], summary: 'Untick every item', responses: { 200: ok('List'), ...errors, 403: errorResponse('Cannot change this list'), 404: errorResponse('List not found') } },
    },
    '/api/cities': {
      get: { tags: ['Cities'], summary: 'My cities, A–Z', parameters: [{ name: 'country', in: 'query', description: 'Only cities in this country (ISO code)', schema: { type: 'string', pattern: '^[A-Z]{2}$' } }], responses: { 200: ok('Array of cities'), ...errors } },
      post: { tags: ['Cities'], summary: 'Add a city picked from the place search; 409 if already listed', requestBody: body(createCity), responses: { 201: ok('Created city'), ...errors, 409: errorResponse('Already on your list') } },
    },
    '/api/cities/{id}': {
      parameters: [idParameter],
      patch: { tags: ['Cities'], summary: 'Change status or visit date; moving to wishlist clears visited_at', requestBody: body(updateCity), responses: { 200: ok('Updated city'), ...errors, 404: errorResponse('City not found') } },
      delete: { tags: ['Cities'], summary: 'Remove one of my cities', responses: { 204: { description: 'Removed' }, ...errors, 404: errorResponse('City not found') } },
    },
    '/api/places/search': {
      get: {
        tags: ['Cities'], summary: 'Search cities and towns (OpenStreetMap via Photon)',
        parameters: [
          { name: 'q', in: 'query', required: true, schema: { type: 'string', minLength: 2 } },
          { name: 'country', in: 'query', description: 'Only places in this country', schema: { type: 'string', pattern: '^[A-Z]{2}$' } },
          { name: 'lat', in: 'query', description: 'Rank places near this point first', schema: { type: 'number' } },
          { name: 'lon', in: 'query', schema: { type: 'number' } },
          { name: 'submit', in: 'query', description: '1 when the user pressed Enter: if Photon is down, the search uses Nominatim', schema: { type: 'string', enum: ['1', '0'] } },
        ],
        responses: { 200: ok('[{ place_id, name, country_code, region, latitude, longitude }]'), ...errors, 502: errorResponse('Place search unavailable') },
      },
    },
    '/api/places/cities': {
      get: {
        tags: ['Cities'], summary: 'The biggest cities of a country (OpenStreetMap via Overpass), biggest first; cached for a month',
        parameters: [{ name: 'country', in: 'query', required: true, schema: { type: 'string', pattern: '^[A-Z]{2}$' } }],
        responses: { 200: ok('[{ place_id, name, country_code, region, latitude, longitude, population }] (at most 60)'), ...errors, 502: errorResponse('City list unavailable') },
      },
    },
    '/api/explore/featured': {
      get: { tags: ['Explore'], summary: 'Featured destinations with Wikipedia photo and description, and travel themes', responses: { 200: ok('{ themes, destinations }'), 401: errors[401] } },
    },
    '/api/explore/countries/{code}': {
      parameters: [{ name: 'code', in: 'path', required: true, schema: { type: 'string', pattern: '^[A-Z]{2}$' } }],
      get: { tags: ['Explore'], summary: 'A country: capital, population, languages, currencies (Wikidata), description and photo (Wikipedia), weather in the capital (Open-Meteo), upcoming holidays (Nager.Date)', responses: { 200: ok('Country details'), ...errors, 404: errorResponse('Country not found') } },
    },
    '/api/explore/places/{title}': {
      parameters: [{ name: 'title', in: 'path', required: true, description: 'English Wikipedia title, e.g. Kyoto', schema: { type: 'string' } }],
      get: { tags: ['Explore'], summary: 'A city or place: Wikipedia description and photo, weather', responses: { 200: ok('Place details'), ...errors, 404: errorResponse('Nothing found') } },
    },
    '/api/explore/cover': {
      get: {
        tags: ['Explore'], summary: 'A photo for a trip without its own cover: the destination city from Wikipedia, else the capital of its country (flags and maps are skipped)',
        parameters: [{ name: 'destination', in: 'query', required: true, schema: { type: 'string', minLength: 1, maxLength: 200 }, example: 'Lisbon, Portugal' }],
        responses: { 200: ok('{ image, title, url, kind: destination | capital, country_code } or { image: null }'), 400: errors[400], 401: errors[401] },
      },
    },
    '/api/explore/holidays': {
      get: {
        tags: ['Explore'], summary: 'Upcoming public holidays in up to 10 countries, soonest first',
        parameters: [
          { name: 'countries', in: 'query', required: true, description: 'Comma-separated ISO codes, e.g. IT,JP', schema: { type: 'string' } },
          { name: 'days', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 365, default: 90 } },
        ],
        responses: { 200: ok('[{ date, name, local_name, country_code }]'), ...errors },
      },
    },
    '/api/diary-entries/{id}/photos': {
      parameters: [idParameter],
      get: { tags: ['Diary'], summary: 'Photos of an entry with links valid for an hour', responses: { 200: ok('[{ id, storage_path, url, sort_order }]'), ...errors, 404: errorResponse('Entry not found') } },
      post: { tags: ['Diary'], summary: 'Register a photo uploaded to trip-photos/<trip id>/<your id>/<file> (author only, at most 10)', requestBody: body(addPhotoBody), responses: { 201: ok('Photo row'), ...errors, 403: errorResponse('Not the author'), 404: errorResponse('Entry not found') } },
    },
    '/api/diary-entries/{id}/photos/{photoId}': {
      parameters: [idParameter, { name: 'photoId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
      delete: { tags: ['Diary'], summary: 'Remove a photo and its file (author only)', responses: { 204: { description: 'Removed' }, ...errors, 403: errorResponse('Not the author'), 404: errorResponse('Photo not found') } },
    },
    '/api/trips/{id}/share-links': {
      parameters: [idParameter],
      get: { tags: ['Share links'], summary: 'Public links that still work, without tokens, with view counts (owner only)', responses: { 200: ok('Array of links'), ...errors, 403: errorResponse('Not the owner') } },
      post: { tags: ['Share links'], summary: 'Create a public read-only link (owner only); the token is returned once', requestBody: body(createShareLink), responses: { 201: ok('Link with token'), ...errors, 403: errorResponse('Not the owner'), 404: errorResponse('Trip not found') } },
    },
    '/api/trips/{id}/share-links/{linkId}': {
      parameters: [idParameter, { name: 'linkId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
      patch: { tags: ['Share links'], summary: 'Change label, show_plan or show_diary (owner only)', requestBody: body(updateShareLink), responses: { 200: ok('Link'), ...errors, 404: errorResponse('Link not found') } },
      delete: { tags: ['Share links'], summary: 'Revoke a link (owner only)', responses: { 204: { description: 'Revoked' }, ...errors, 404: errorResponse('Link not found') } },
    },
    '/api/public/trips/{token}': {
      parameters: [tokenParameter],
      get: {
        tags: ['Share links'], summary: 'What a visitor sees: { trip, plan, diary } (no sign-in; 60 requests a minute per IP)', security: [],
        responses: { 200: ok('{ trip, plan, diary }'), 400: errors[400], 404: errorResponse('Invalid or expired link'), 429: errorResponse('Too many requests') },
      },
    },
    '/api/public/trips/{token}/cover': {
      parameters: [tokenParameter],
      get: { tags: ['Share links'], summary: 'The shared trip\u2019s cover image (no sign-in)', security: [], responses: { 200: { description: 'Image bytes' }, 404: errorResponse('No cover or invalid link') } },
    },
    '/api/trips/{id}/balances': {
      parameters: [idParameter],
      get: { tags: ['Spending'], summary: 'Per person paid, share and balance in the trip currency, and settle-up suggestions', responses: { 200: ok('{ currency, total_spent, members, settle_up }'), ...errors, 404: errorResponse('Trip not found') } },
    },
    '/api/trips/{id}/settlements': {
      parameters: [idParameter],
      post: { tags: ['Spending'], summary: 'Record a payback between two people (viewers: only payments they made or received)', requestBody: body(createSettlement), responses: { 201: ok('Settlement (an expense with is_settlement: true)'), ...errors, 403: errorResponse('Role too low'), 404: errorResponse('Trip not found') } },
    },
    '/api/trips/{id}/ai/plan': {
      parameters: [idParameter],
      post: {
        tags: ['AI'], summary: 'Suggested plan items from Google Gemini (editors and owner; 10 AI requests a minute). Nothing is saved: add the ones you like with POST /api/activities',
        requestBody: body(aiPlanRequest),
        responses: { 200: ok('{ summary, items: [{ category, title, description, activity_date, start_time, cost }] }'), ...errors, 403: errorResponse('Role too low'), 404: errorResponse('Trip not found'), 429: errorResponse('Too many requests or the free AI limit is reached'), 502: errorResponse('The AI did not answer'), 503: errorResponse('AI is not set up on this server') },
      },
    },
    '/api/trips/{id}/ai/chat': {
      parameters: [idParameter],
      post: {
        tags: ['AI'], summary: 'Ask the trip assistant (any member). The app keeps the conversation and sends the last 20 messages; proposals are only given to editors',
        requestBody: body(aiChatRequest),
        responses: { 200: ok('{ reply, proposals: [plan item suggestions] }'), ...errors, 404: errorResponse('Trip not found'), 429: errorResponse('Too many requests or the free AI limit is reached'), 502: errorResponse('The AI did not answer'), 503: errorResponse('AI is not set up on this server') },
      },
    },
    '/api/trips/{id}/capsules': {
      parameters: [idParameter],
      get: { tags: ['Time capsules'], summary: 'Time capsules of a trip. "notes" is null until the opening date (UTC), for everyone', responses: { 200: ok('[{ id, title, opens_on, is_open, i_added, can_delete, authors, notes }]'), ...errors, 404: errorResponse('Trip not found') } },
      post: { tags: ['Time capsules'], summary: 'Start a capsule with your own sealed message (anyone in the trip)', requestBody: body(createCapsule), responses: { 201: ok('{ id }'), ...errors, 404: errorResponse('Trip not found') } },
    },
    '/api/trips/{id}/capsules/{capsuleId}': {
      parameters: [idParameter, capsuleIdParameter],
      delete: { tags: ['Time capsules'], summary: 'Delete a capsule with every message in it (whoever started it, or the trip owner)', responses: { 204: { description: 'Deleted' }, ...errors, 403: errorResponse('Not yours to delete'), 404: errorResponse('Capsule not found') } },
    },
    '/api/trips/{id}/capsules/{capsuleId}/notes': {
      parameters: [idParameter, capsuleIdParameter],
      post: { tags: ['Time capsules'], summary: 'Seal your message in a capsule (one per person)', requestBody: body(capsuleNote), responses: { 201: ok('{ id }'), ...errors, 404: errorResponse('Capsule not found'), 409: errorResponse('Already added, or already open') } },
      delete: { tags: ['Time capsules'], summary: 'Take your message out, while the capsule is sealed', responses: { 204: { description: 'Removed' }, ...errors, 404: errorResponse('No message of yours'), 409: errorResponse('Already open') } },
    },
    '/api/currencies/rate': {
      get: {
        tags: ['Spending'], summary: 'Exchange rate preview (Frankfurter; EUR/BAM peg when it is down)',
        parameters: ['from', 'to'].map((name) => ({ name, in: 'query', required: true, schema: { type: 'string', pattern: '^[A-Z]{3}$' } })).concat([{ name: 'date', in: 'query', required: false, schema: { type: 'string', format: 'date' } } as never]),
        responses: { 200: ok('{ rate, rate_date, source }'), ...errors, 503: errorResponse('Rates unavailable: enter one yourself') },
      },
    },
    '/api/places/lookup': {
      get: {
        tags: ['Places'], summary: 'Search any place (hotels, museums, addresses) to pin on a plan item or diary entry (Photon; 30 searches a minute)',
        parameters: [
          { name: 'q', in: 'query', required: true, schema: { type: 'string', minLength: 2 } },
          { name: 'lat', in: 'query', description: 'Rank places near this point first', schema: { type: 'number' } },
          { name: 'lng', in: 'query', schema: { type: 'number' } },
          { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 10, default: 6 } },
          { name: 'submit', in: 'query', description: '1 when the user pressed Enter: if Photon is down, the search uses Nominatim', schema: { type: 'string', enum: ['1', '0'] } },
        ],
        responses: { 200: ok('[{ name, address, lat, lng, country_code, provider_id, kind }]'), ...errors, 429: errorResponse('Too many searches'), 503: errorResponse('Place search unavailable') },
      },
    },
    '/api/storage/cleanup': {
      post: {
        tags: ['Diary'], summary: 'Removes my photos of deleted trips, diary entries and time capsules (only files in my own folders): { removed }. The app calls it when it opens',
        responses: { 200: ok('{ removed: number }'), ...errors },
      },
    },
    '/api/updates': {
      get: {
        tags: ['Feed'], summary: 'What others did lately in my trips, newest first (14 days at most, 50 items): { kind, trip_id, trip_title, item_id, title, actor: { id, name }, created_at }; kind is entry, plan, expense, payback, member or capsule. Never my own changes, private entries or emails',
        parameters: [{ name: 'since', in: 'query', description: 'Only after this time (ISO 8601)', schema: { type: 'string', format: 'date-time' } }],
        responses: { 200: ok('Activity items'), ...errors },
      },
    },
    '/api/feed': {
      get: {
        tags: ['Feed'], summary: 'Posted public diary entries, newest first: { id, title, content, entry_date, place, posted_at, mine, author, photos }',
        parameters: [
          { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 50, default: 20 } },
          { name: 'before', in: 'query', description: 'posted_at of the last post shown (older posts)', schema: { type: 'string', format: 'date-time' } },
          { name: 'author', in: 'query', description: 'Only this person\u2019s posts', schema: { type: 'string', format: 'uuid' } },
        ],
        responses: { 200: ok('Array of posts'), ...errors },
      },
    },
    '/api/people': {
      get: { tags: ['Feed'], summary: 'People who have posted, by name or username (at least 2 characters; 60 searches a minute)', parameters: [{ name: 'q', in: 'query', required: true, schema: { type: 'string', minLength: 2, maxLength: 50 } }], responses: { 200: ok('[{ id, name, username, avatar_url, posts }]'), ...errors, 429: errorResponse('Too many searches') } },
    },
    '/api/people/{id}': {
      parameters: [idParameter],
      get: { tags: ['Feed'], summary: 'A person\u2019s public profile (only once they have posted, or yourself)', responses: { 200: ok('{ id, name, username, avatar_url, bio, posts }'), ...errors, 404: errorResponse('This person has no public posts.') } },
    },
    '/api/profile': {
      get: { tags: ['Profile'], summary: 'Get my profile', responses: { 200: ok('Profile'), 401: errors[401] } },
      patch: { tags: ['Profile'], summary: 'Update my profile', requestBody: body(updateProfile), responses: { 200: ok('Updated profile'), ...errors, 409: errorResponse('Username taken') } },
    },
    ...crudPaths({ path: '/api/trips', tag: 'Trips', name: 'Trip', plural: 'trips', create: createTrip, update: updateTrip, listParameters: pageParameters }),
    ...crudPaths({ path: '/api/activities', tag: 'Trip plan', name: 'Plan item', plural: 'plan items', create: createActivity, update: updateActivity, listParameters: [...pageParameters, tripIdFilter] }),
    ...crudPaths({ path: '/api/expenses', tag: 'Spending', name: 'Expense', plural: 'expenses', create: createExpense, update: updateExpense, listParameters: [...pageParameters, tripIdFilter] }),
    ...crudPaths({ path: '/api/diary-entries', tag: 'Diary', name: 'Diary entry', plural: 'diary entries', create: createDiary, update: updateDiary, listParameters: [...pageParameters, tripIdFilter] }),
    ...crudPaths({ path: '/api/countries', tag: 'Countries', name: 'Country', plural: 'countries', create: createCountry, update: updateCountry, listParameters: [] }),
  },
};
