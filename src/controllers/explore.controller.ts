import type { Request, Response } from 'express';
import { z } from 'zod';
import * as exploreService from '../services/explore.service.js';

const countryCode = z.string().regex(/^[A-Z]{2}$/, 'Use a 2-letter ISO country code, e.g. BA.');
const holidaysQuery = z.object({
  countries: z.string().transform((value) => [...new Set(value.split(',').map((c) => c.trim().toUpperCase()).filter(Boolean))])
    .pipe(z.array(countryCode).min(1).max(10)),
  days: z.coerce.number().int().min(1).max(365).default(90),
});
const placeTitle = z.string().trim().min(1).max(150);

export async function featured(_req: Request, res: Response) {
  res.json(await exploreService.featured());
}

/** GET /api/explore/countries/BA */
export async function country(req: Request, res: Response) {
  res.json(await exploreService.exploreCountry(countryCode.parse(req.params.code)));
}

/** GET /api/explore/places/Kyoto */
export async function place(req: Request, res: Response) {
  res.json(await exploreService.explorePlace(placeTitle.parse(req.params.title)));
}

/** GET /api/explore/holidays?countries=IT,JP&days=90 */
export async function holidays(req: Request, res: Response) {
  const { countries, days } = holidaysQuery.parse(req.query);
  res.json(await exploreService.upcomingHolidays(countries, days));
}
