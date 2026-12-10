import { ApiError } from '../utils/api-error.js';
import { getJson } from '../utils/external-fetch.js';

/**
 * Shared by place lookup and city search (ported from the web backend): Photon outages, and
 * Nominatim (nominatim.openstreetmap.org, the same OpenStreetMap data) as the backup.
 * Nominatim's usage policy forbids search-as-you-type and allows at most one request a second,
 * so it is used only for searches the user submits on purpose (`submit=1`), and requests from the
 * whole server are spaced out. Results are cached like Photon's.
 */
const PHOTON_PAUSE_MS = 60_000;
const NOMINATIM_GAP_MS = 1100;
const NOMINATIM_MAX_WAIT_MS = 5000;
const WEEK = 7 * 24 * 60 * 60;

let photonDownUntil = 0;
let nominatimNext = 0;

/** After Photon fails it is skipped for a minute, so typing gets a quick answer instead of timeouts. */
export const photonIsDown = () => Date.now() < photonDownUntil;
export const markPhotonDown = () => { photonDownUntil = Date.now() + PHOTON_PAUSE_MS; };
/** Tests start from a working Photon and a free Nominatim slot. */
export function resetOsmState() {
  photonDownUntil = 0;
  nominatimNext = 0;
}

/** Waits for this server's next Nominatim slot (at most one request every 1.1 s). */
async function nominatimTurn() {
  const now = Date.now();
  const wait = Math.max(0, nominatimNext - now);
  if (wait > NOMINATIM_MAX_WAIT_MS) throw new ApiError(503, 'Place search is busy right now. Please try again in a few seconds.');
  nominatimNext = Math.max(now, nominatimNext) + NOMINATIM_GAP_MS;
  if (wait) await new Promise((resolve) => setTimeout(resolve, wait));
}

export type NominatimPlace = {
  osm_type?: string; osm_id?: number; lat?: string; lon?: string; name?: string; display_name?: string;
  category?: string; type?: string; addresstype?: string;
  address?: Record<string, string | undefined>;
};
export const OSM_TYPE: Record<string, string> = { node: 'N', way: 'W', relation: 'R' };

/** One Nominatim search (jsonv2, English). `extra` adds e.g. a viewbox, country or place type. */
export async function nominatim(q: string, limit: number, extra: Record<string, string> = {}) {
  const params = new URLSearchParams({ q, format: 'jsonv2', addressdetails: '1', limit: String(limit), 'accept-language': 'en', ...extra });
  const url = `https://nominatim.openstreetmap.org/search?${params}`;
  // A cached answer doesn't use a request slot.
  const cached = await getJson<NominatimPlace[]>(url, WEEK, { optional: true, cacheOnly: true });
  if (cached) return cached;
  await nominatimTurn();
  try {
    return (await getJson<NominatimPlace[]>(url, WEEK)) ?? [];
  } catch {
    throw new ApiError(503, 'Place search is unavailable right now. Please try again later.');
  }
}

/** Nominatim's ranking hint around a point (about ±1°), not a hard limit. */
export function viewbox(lat?: number, lng?: number): Record<string, string> {
  if (lat === undefined || lng === undefined) return {};
  return { viewbox: [lng - 1, lat + 1, lng + 1, lat - 1].map((n) => n.toFixed(3)).join(',') };
}
