import { ApiError } from '../utils/api-error.js';
import { getJson } from '../utils/external-fetch.js';
import type { PlaceLookup } from '../validators/city.validator.js';
import { markPhotonDown, nominatim, OSM_TYPE, photonIsDown, viewbox, type NominatimPlace } from './osm.service.js';

/**
 * Place search for pinning plan items and diary entries (ported from the web backend). Uses
 * Photon (photon.komoot.io): free, no key, OpenStreetMap data, made for search-as-you-type.
 * Results are cached in memory for a week (a shared database table could be fed wrong results by
 * any user, as this API has no admin key); the app waits until typing stops (debounce). When Photon
 * is down, searches sent on purpose use Nominatim (see osm.service.ts).
 */
export type PlaceResult = {
  name: string;
  address: string | null;
  lat: number;
  lng: number;
  country_code: string | null;
  provider_id: string;
  /** What kind of place, e.g. "hotel", "museum", "city". */
  kind: string | null;
};
type PhotonFeature = { geometry?: { coordinates?: [number, number] }; properties?: Record<string, string | number | undefined> };

const WEEK = 7 * 24 * 60 * 60;

/** Turns one Photon (GeoJSON) result into a place: a short name plus a readable address. */
export function fromPhoton(feature: PhotonFeature): PlaceResult | null {
  const p = feature.properties ?? {};
  const [lng, lat] = feature.geometry?.coordinates ?? [];
  if (typeof lat !== 'number' || typeof lng !== 'number') return null;
  const text = (key: string) => (typeof p[key] === 'string' && p[key] ? String(p[key]) : null);
  const street = [text('street'), text('housenumber')].filter(Boolean).join(' ') || null;
  const city = text('city') ?? text('town') ?? text('village');
  const name = text('name') ?? street ?? city ?? text('state') ?? text('country');
  if (!name) return null;
  // Address parts that don't repeat the name: "Rua do Salvador 2b, Lisbon, Portugal".
  const parts = [street, city, text('state'), text('country')].filter((part): part is string => Boolean(part) && part !== name);
  const unique = [...new Set(parts)];
  const country = text('countrycode')?.toUpperCase() ?? null;
  return {
    name: name.slice(0, 200),
    address: unique.length ? unique.join(', ').slice(0, 300) : null,
    lat: Math.round(lat * 1e6) / 1e6,
    lng: Math.round(lng * 1e6) / 1e6,
    country_code: country && /^[A-Z]{2}$/.test(country) ? country : null,
    provider_id: `osm:${p.osm_type ?? ''}${p.osm_id ?? `${lat},${lng}`}`.slice(0, 100),
    kind: text('osm_value') ?? text('type'),
  };
}

/** Turns one Nominatim (jsonv2) result into a place, in the same shape as Photon results. */
export function fromNominatim(place: NominatimPlace): PlaceResult | null {
  const lat = Number(place.lat);
  const lng = Number(place.lon);
  const type = OSM_TYPE[place.osm_type ?? ''];
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || !type || !place.osm_id) return null;
  const a = place.address ?? {};
  const street = [a.road, a.house_number].filter(Boolean).join(' ') || null;
  const city = a.city ?? a.town ?? a.village ?? null;
  const name = place.name || street || city || place.display_name?.split(',')[0]?.trim();
  if (!name) return null;
  const parts = [street, city, a.state ?? null, a.country ?? null].filter((part): part is string => Boolean(part) && part !== name);
  const unique = [...new Set(parts)];
  const country = a.country_code?.toUpperCase() ?? null;
  return {
    name: name.slice(0, 200),
    address: unique.length ? unique.join(', ').slice(0, 300) : null,
    lat: Math.round(lat * 1e6) / 1e6,
    lng: Math.round(lng * 1e6) / 1e6,
    country_code: country && /^[A-Z]{2}$/.test(country) ? country : null,
    provider_id: `osm:${type}${place.osm_id}`,
    kind: place.type ?? place.addresstype ?? null,
  };
}

const unique = (places: (PlaceResult | null)[]) => {
  const seen = new Set<string>();
  return places.filter((place): place is PlaceResult => {
    if (!place || seen.has(place.provider_id)) return false;
    seen.add(place.provider_id);
    return true;
  });
};

/**
 * Photon first. When it fails it is skipped for a minute: while typing the answer is a quick 503,
 * and a search sent on purpose (`submit`) goes to Nominatim instead.
 */
export async function lookupPlaces({ q, lat, lng, limit, submit }: PlaceLookup): Promise<PlaceResult[]> {
  if (!photonIsDown()) {
    const params = new URLSearchParams({ q: q.toLowerCase().replace(/\s+/g, ' '), limit: String(limit), lang: 'en' });
    // The bias point is rounded to about 10 km, so nearby searches share the cache.
    if (lat !== undefined && lng !== undefined) {
      params.set('lat', lat.toFixed(1));
      params.set('lon', lng.toFixed(1));
    }
    try {
      const body = await getJson<{ features?: PhotonFeature[] }>(`https://photon.komoot.io/api/?${params}`, WEEK, { timeoutMs: 5000 });
      return unique((body?.features ?? []).map(fromPhoton));
    } catch {
      markPhotonDown();
    }
  }
  if (!submit) throw new ApiError(503, 'Live place search is unavailable right now. Press Enter to search, or save without a place.');
  return unique((await nominatim(q, limit, viewbox(lat, lng))).map(fromNominatim));
}
