import { z } from 'zod';
import { date, NOT_EMPTY_MESSAGE, notEmpty } from './common.validator.js';

const countryCode = z.string().regex(/^[A-Z]{2}$/, 'Use a 2-letter ISO country code, e.g. BA.');
const status = z.enum(['visited', 'wishlist']);

/** A city picked from GET /api/places/search. */
export const createCity = z.strictObject({
  place_id: z.string().regex(/^[NWR][0-9]{1,15}$/, 'Use a place_id from the place search.'),
  name: z.string().trim().min(1).max(120),
  country_code: countryCode,
  region: z.string().trim().max(120).nullable().optional(),
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  status: status.default('visited'),
  visited_at: date.nullable().optional(),
});
export const updateCity = z.strictObject({
  status: status.optional(),
  visited_at: date.nullable().optional(),
}).refine(notEmpty, NOT_EMPTY_MESSAGE);
export const cityFilter = z.object({ country: countryCode.optional() });
/** GET /api/places/cities?country=FR */
export const countryCities = z.object({ country: countryCode });

/** submit=1: the user pressed Enter (search on purpose), so the backup search may be used. */
const submit = z.enum(['1', 'true', '0', 'false']).optional().transform((value) => value === '1' || value === 'true');

export const placeSearch = z.object({
  q: z.string().trim().min(2).max(100),
  country: countryCode.optional(),
  // Optional point to rank nearby places first (e.g. the country's capital).
  lat: z.coerce.number().min(-90).max(90).optional(),
  lon: z.coerce.number().min(-180).max(180).optional(),
  submit,
});

export type CreateCity = z.infer<typeof createCity>;
export type UpdateCity = z.infer<typeof updateCity>;
export type PlaceSearch = z.infer<typeof placeSearch>;

/** GET /api/places/lookup: any place (hotels, museums, addresses), ranked near lat/lng. */
export const placeLookup = z.object({
  q: z.string().trim().min(2).max(100),
  lat: z.coerce.number().min(-90).max(90).optional(),
  lng: z.coerce.number().min(-180).max(180).optional(),
  limit: z.coerce.number().int().min(1).max(10).default(6),
  submit,
});
export type PlaceLookup = z.infer<typeof placeLookup>;
