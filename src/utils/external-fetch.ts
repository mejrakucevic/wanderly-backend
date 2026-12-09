import { ApiError } from './api-error.js';

/**
 * Requests to public data services (place search, country facts, holidays, weather). No user data
 * is ever sent: only the search text or country. Results are cached in memory, and tests replace
 * the fetch function so they never reach the internet.
 */
const USER_AGENT = 'Wanderly/0.1 (student travel app)';
const TIMEOUT_MS = 8000;

let fetchImpl: typeof fetch = (...args) => fetch(...args);
/** Tests call this with a fake fetch. */
export function setExternalFetch(fn: typeof fetch) {
  fetchImpl = fn;
}

/** A plain GET for services whose error codes matter (no cache). Throws on network failure or timeout. */
export function externalFetch(url: string, timeoutMs = TIMEOUT_MS) {
  return fetchImpl(url, { headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' }, signal: AbortSignal.timeout(timeoutMs) });
}

const cache = new Map<string, { expires: number; value: unknown }>();
const MAX_CACHE_ENTRIES = 2000;

/** GET a JSON document, cached for `ttlSeconds`. Throws 502 when the service fails or times out. */
export async function getJson<T>(url: string, ttlSeconds: number, { optional = false, timeoutMs = TIMEOUT_MS, cacheOnly = false } = {}): Promise<T | null> {
  const hit = cache.get(url);
  if (hit && hit.expires > Date.now()) return hit.value as T;
  if (cacheOnly) return null; // only asking whether it is cached
  let response: Response;
  try {
    const request = () => fetchImpl(url, { headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' }, signal: AbortSignal.timeout(timeoutMs) });
    response = await request();
    // Too many requests: wait a moment and try once more.
    if (response.status === 429) {
      await new Promise((resolve) => setTimeout(resolve, 1000));
      response = await request();
    }
  } catch {
    if (optional) return null;
    throw new ApiError(502, 'An outside data service is not reachable right now. Please try again later.');
  }
  if (response.status === 404 && optional) return null;
  if (!response.ok) {
    if (optional) return null;
    throw new ApiError(502, 'An outside data service is not reachable right now. Please try again later.');
  }
  const value = (await response.json()) as T;
  if (cache.size >= MAX_CACHE_ENTRIES) cache.delete(cache.keys().next().value as string);
  cache.set(url, { expires: Date.now() + ttlSeconds * 1000, value });
  return value;
}

export function clearExternalCache() {
  cache.clear();
}
