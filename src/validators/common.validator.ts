import { z } from 'zod';

export const uuid = z.uuid();
export const title = z.string().trim().min(1).max(150);
export const date = z.iso.date();
export const pagination = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(20),
  offset: z.coerce.number().int().min(0).max(100000).default(0),
});
export const tripFilter = z.object({ trip_id: uuid.optional() });
export const notEmpty = (value: object) => Object.keys(value).length > 0;
export const NOT_EMPTY_MESSAGE = 'Provide at least one field.';
export type Page = z.infer<typeof pagination>;

/** A pinned place on a plan item or diary entry (usually from GET /api/places/lookup). null removes it. */
export const place = z.strictObject({
  name: z.string().trim().min(1).max(200),
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
  address: z.string().trim().max(300).nullable().optional(),
  country_code: z.string().regex(/^[A-Z]{2}$/).nullable().optional(),
  // Where it came from, e.g. "osm:W244890529", to recognise the same place again.
  provider_id: z.string().max(100).nullable().optional(),
});
export type Place = z.infer<typeof place>;
