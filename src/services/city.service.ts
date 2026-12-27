import type { Db } from '../types/api.js';
import { ApiError } from '../utils/api-error.js';
import { throwIfDbError } from '../utils/database-error.js';
import { getJson } from '../utils/external-fetch.js';
import { markPhotonDown, nominatim, OSM_TYPE, photonIsDown, viewbox, type NominatimPlace } from './osm.service.js';
import type { CreateCity, PlaceSearch, UpdateCity } from '../validators/city.validator.js';

const NOT_FOUND = 'City not found.';

/** My cities, optionally in one country, A–Z. */
export async function listCities(db: Db, userId: string, country?: string) {
  let query = db.from('user_cities').select('*').eq('user_id', userId);
  if (country) query = query.eq('country_code', country);
  const { data, error } = await query.order('name');
  throwIfDbError(error);
  return data;
}

export async function addCity(db: Db, userId: string, input: CreateCity) {
  const { data, error } = await db.from('user_cities').insert({
    ...input,
    region: input.region ?? null,
    // A city on the wishlist has no visit date.
    visited_at: input.status === 'wishlist' ? null : input.visited_at ?? null,
    user_id: userId,
  }).select().single();
  if (error?.code === '23505') throw new ApiError(409, 'This city is already on your list.');
  throwIfDbError(error);
  return data;
}

export async function updateCity(db: Db, userId: string, id: string, input: UpdateCity) {
  const changes = input.status === 'wishlist' ? { ...input, visited_at: null } : input;
  const { data, error } = await db.from('user_cities').update(changes).eq('id', id).eq('user_id', userId).select().maybeSingle();
  throwIfDbError(error);
  if (!data) throw new ApiError(404, NOT_FOUND);
  return data;
}

export async function deleteCity(db: Db, userId: string, id: string) {
  const { data, error } = await db.from('user_cities').delete().eq('id', id).eq('user_id', userId).select('id').maybeSingle();
  throwIfDbError(error);
  if (!data) throw new ApiError(404, NOT_FOUND);
}

type PhotonFeature = {
  properties: { osm_type?: string; osm_id?: number; name?: string; state?: string; county?: string; country?: string; countrycode?: string };
  geometry: { coordinates: [number, number] };
};

const CITY_TYPES = new Set(['city', 'town']);

/** Nominatim results → cities and towns in `country` (the backup for city search). */
export function citiesFromNominatim(places: NominatimPlace[], country?: string) {
  const seen = new Set<string>();
  const cities: { place_id: string; name: string; country_code: string; region: string | null; latitude: number; longitude: number }[] = [];
  for (const place of places) {
    const type = OSM_TYPE[place.osm_type ?? ''];
    const code = place.address?.country_code?.toUpperCase();
    const lat = Number(place.lat);
    const lng = Number(place.lon);
    if (!type || !place.osm_id || !place.name || !code || !Number.isFinite(lat) || !Number.isFinite(lng)) continue;
    if (!CITY_TYPES.has(place.addresstype ?? '')) continue;
    const placeId = `${type}${place.osm_id}`;
    if ((country && code !== country) || seen.has(placeId)) continue;
    seen.add(placeId);
    cities.push({ place_id: placeId, name: place.name, country_code: code, region: place.address?.state ?? place.address?.county ?? null, latitude: lat, longitude: lng });
  }
  return cities.slice(0, 10);
}

/**
 * Cities and towns matching the search, from Photon (OpenStreetMap, photon.komoot.io). Results are
 * limited to `country` when given; `lat`/`lon` rank places near that point first. When Photon is
 * down, a search sent on purpose (`submit`) uses Nominatim instead.
 */
export async function searchPlaces({ q, country, lat, lon, submit }: PlaceSearch) {
  if (!photonIsDown()) {
    const params = new URLSearchParams({ q, limit: '20', lang: 'en' });
    params.append('osm_tag', 'place:city');
    params.append('osm_tag', 'place:town');
    if (lat !== undefined && lon !== undefined) {
      params.set('lat', String(lat));
      params.set('lon', String(lon));
    }
    try {
      const result = await getJson<{ features?: PhotonFeature[] }>(`https://photon.komoot.io/api/?${params}`, 24 * 60 * 60);
      const seen = new Set<string>();
      return (result?.features ?? [])
        .filter((f) => f.properties.name && f.properties.osm_type && f.properties.osm_id && f.properties.countrycode)
        .filter((f) => !country || f.properties.countrycode?.toUpperCase() === country)
        .map((f) => ({
          place_id: `${f.properties.osm_type}${f.properties.osm_id}`,
          name: f.properties.name as string,
          country_code: (f.properties.countrycode as string).toUpperCase(),
          region: f.properties.state ?? f.properties.county ?? null,
          latitude: f.geometry.coordinates[1],
          longitude: f.geometry.coordinates[0],
        }))
        .filter((place) => /^[NWR][0-9]{1,15}$/.test(place.place_id) && !seen.has(place.place_id) && seen.add(place.place_id))
        .slice(0, 10);
    } catch {
      markPhotonDown();
    }
  }
  if (!submit) throw new ApiError(503, 'Live city search is unavailable right now. Press Enter to search.');
  const extra = { ...viewbox(lat, lon), featureType: 'settlement', ...(country ? { countrycodes: country.toLowerCase() } : {}) };
  return citiesFromNominatim(await nominatim(q, 20, extra), country);
}

type OverpassNode = { type: string; id: number; lat?: number; lon?: number; tags?: Record<string, string> };
const BIGGEST_CITIES = 60;
const OVERPASS = 'https://overpass-api.de/api/interpreter';

/** "1 234 567", "1,234,567" or "1.234.567" → 1234567; null when it isn't a number. */
export function parsePopulation(value?: string) {
  const digits = value?.split(/[;(]/)[0].replace(/[\s,.\u00a0\u202f']/g, '');
  return digits && /^\d{1,10}$/.test(digits) ? Number(digits) : null;
}

/** Overpass nodes → cities, biggest first (those without a population last, A–Z). */
export function citiesFromOverpass(elements: OverpassNode[], country: string) {
  const seen = new Set<string>();
  const cities = [];
  for (const element of elements) {
    const name = (element.tags?.['name:en'] || element.tags?.name)?.trim();
    if (element.type !== 'node' || !name || !Number.isFinite(element.lat) || !Number.isFinite(element.lon)) continue;
    const placeId = `N${element.id}`;
    if (seen.has(placeId) || !/^N[0-9]{1,15}$/.test(placeId)) continue;
    seen.add(placeId);
    cities.push({
      place_id: placeId,
      name: name.slice(0, 120),
      country_code: country,
      region: element.tags?.['is_in:state'] ?? element.tags?.['is_in:province'] ?? element.tags?.['is_in:region'] ?? null,
      latitude: element.lat as number,
      longitude: element.lon as number,
      population: parsePopulation(element.tags?.population),
    });
  }
  return cities
    .sort((a, b) => (b.population ?? -1) - (a.population ?? -1) || a.name.localeCompare(b.name))
    .slice(0, BIGGEST_CITIES);
}

/**
 * The biggest cities of a country, from OpenStreetMap (Overpass API), for picking a city without
 * typing. Countries with few cities also get their bigger towns. Cached for a month: city lists
 * hardly change, and the free service asks for fair use.
 */
export async function biggestCities(country: string) {
  const ask = async (places: string) => {
    const query = `[out:json][timeout:40];area["ISO3166-1"="${country}"][admin_level=2]->.a;(${places});out body;`;
    const result = await getJson<{ elements?: OverpassNode[] }>(`${OVERPASS}?data=${encodeURIComponent(query)}`, 30 * 24 * 60 * 60, { timeoutMs: 45_000 });
    return result?.elements ?? [];
  };
  try {
    let elements = await ask('node["place"="city"](area.a);');
    if (elements.length < 15) elements = [...elements, ...await ask('node["place"="town"]["population"](area.a);')];
    return citiesFromOverpass(elements, country);
  } catch {
    throw new ApiError(502, 'The list of cities is unavailable right now. Search for a city instead.');
  }
}
