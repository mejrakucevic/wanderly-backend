import type { Request } from 'express';
import * as cityService from '../services/city.service.js';
import type { AuthResponse } from '../types/api.js';
import { lookupPlaces } from '../services/place.service.js';
import { cityFilter, countryCities, createCity, placeLookup, placeSearch, updateCity } from '../validators/city.validator.js';
import { uuid } from '../validators/common.validator.js';

export async function list(req: Request, res: AuthResponse) {
  const { country } = cityFilter.parse(req.query);
  res.json(await cityService.listCities(res.locals.db, res.locals.user.id, country));
}

export async function create(req: Request, res: AuthResponse) {
  const input = createCity.parse(req.body);
  res.status(201).json(await cityService.addCity(res.locals.db, res.locals.user.id, input));
}

export async function update(req: Request, res: AuthResponse) {
  const id = uuid.parse(req.params.id);
  const input = updateCity.parse(req.body);
  res.json(await cityService.updateCity(res.locals.db, res.locals.user.id, id, input));
}

export async function remove(req: Request, res: AuthResponse) {
  await cityService.deleteCity(res.locals.db, res.locals.user.id, uuid.parse(req.params.id));
  res.sendStatus(204);
}

/** GET /api/places/search?q=…&country=BA */
export async function searchPlaces(req: Request, res: AuthResponse) {
  res.json(await cityService.searchPlaces(placeSearch.parse(req.query)));
}

/** GET /api/places/cities?country=FR : the country's biggest cities, to pick from without typing. */
export async function biggestCities(req: Request, res: AuthResponse) {
  res.json(await cityService.biggestCities(countryCities.parse(req.query).country));
}

/** GET /api/places/lookup?q=…&lat=&lng=&limit= : any place, for plan items and diary entries. */
export async function lookup(req: Request, res: AuthResponse) {
  res.json(await lookupPlaces(placeLookup.parse(req.query)));
}
