import { z } from 'zod';

export const uuid = z.uuid();
export const title = z.string().trim().min(1).max(150);
// A real calendar day (2027-02-30 is refused) in a sensible range, so a mistyped year like 0202 or
// 20270 can't become a trip 1,800 years long.
export const date = z.iso.date('Use a date like 2027-06-01.')
  .refine((value) => value >= '1900-01-01' && value <= '2100-12-31', 'Use a date between 1900 and 2100.');
/** A currency that exists (ISO 4217), not just any three letters: "XYZ" would break every conversion. */
const KNOWN_CURRENCIES = new Set(Intl.supportedValuesOf('currency'));
export const currencyCode = z.string().regex(/^[A-Z]{3}$/, 'Use a 3-letter currency code, e.g. EUR or BAM.')
  .refine((code) => KNOWN_CURRENCIES.has(code), 'Unknown currency code. Use one like EUR, USD or BAM.');
export const pagination = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(20),
  offset: z.coerce.number().int().min(0).max(100000).default(0),
});
export const tripFilter = z.object({ trip_id: uuid.optional() });
/**
 * Optional on every edit: the updated_at the form was opened with. When the record has changed
 * since (another tab, another person), the edit is refused with 409 instead of silently
 * overwriting their change.
 */
export const expectedVersion = { expected_updated_at: z.iso.datetime({ offset: true }).optional() };
export const notEmpty = (value: object) => Object.keys(value).some((key) => key !== 'expected_updated_at');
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
