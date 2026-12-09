import type { Db } from '../types/api.js';
import { ApiError } from '../utils/api-error.js';
import { externalFetch } from '../utils/external-fetch.js';

/**
 * Exchange rates from Frankfurter (https://frankfurter.dev): free, no API key, central-bank data,
 * includes BAM and RSD. Kept in memory for the whole server, and in the user's own rows of
 * exchange_rates (a shared table could be fed wrong rates by any user, as there is no admin key).
 */
export type RateSource = 'same' | 'frankfurter' | 'peg' | 'manual';
export type RateResult = { rate: number; rate_date: string; source: RateSource };

// The convertible mark is pegged to the euro, so this pair works even when the rate API is down.
const EUR_BAM = 1.95583;
const SIX_HOURS = 6 * 60 * 60 * 1000;
const memory = new Map<string, { value: RateResult; expires: number | null }>();
const today = () => new Date().toISOString().slice(0, 10);

async function frankfurter(from: string, to: string, date: string | null) {
  const response = await externalFetch(`https://api.frankfurter.dev/v2/rate/${from}/${to}${date ? `?date=${date}` : ''}`, 5000);
  if (response.status === 422 || response.status === 404) throw new ApiError(400, `Unknown currency: ${from} or ${to}.`);
  if (!response.ok) throw new Error(`Frankfurter answered ${response.status}`);
  const body = (await response.json()) as { rate?: unknown; date?: unknown };
  if (typeof body.rate !== 'number' || !(body.rate > 0) || typeof body.date !== 'string') throw new Error('Unexpected rate response');
  return { rate: body.rate, date: body.date };
}

/**
 * How many units of `to` one unit of `from` is worth on `date` (YYYY-MM-DD).
 * Future dates (planned expenses) use today's rate.
 */
export async function getRate(db: Db, userId: string, from: string, to: string, date: string): Promise<RateResult> {
  if (from === to) return { rate: 1, rate_date: date, source: 'same' };
  const day = date > today() ? today() : date;
  const key = `${from}/${to}/${day}`;
  const hit = memory.get(key);
  if (hit && (hit.expires === null || hit.expires > Date.now())) return hit.value;

  const cached = await db.from('exchange_rates').select('rate,rate_date,source,expires_at')
    .eq('user_id', userId).eq('base', from).eq('quote', to).eq('date', day).maybeSingle();
  if (cached.data && (!cached.data.expires_at || cached.data.expires_at > new Date().toISOString())) {
    const value = { rate: Number(cached.data.rate), rate_date: cached.data.rate_date, source: cached.data.source as RateSource };
    memory.set(key, { value, expires: cached.data.expires_at ? Date.parse(cached.data.expires_at) : null });
    return value;
  }

  let result: RateResult;
  try {
    const fetched = await frankfurter(from, to, day === today() ? null : day);
    result = { rate: fetched.rate, rate_date: fetched.date, source: 'frankfurter' };
  } catch (error) {
    if (error instanceof ApiError) throw error;
    if (from === 'EUR' && to === 'BAM') result = { rate: EUR_BAM, rate_date: day, source: 'peg' };
    else if (from === 'BAM' && to === 'EUR') result = { rate: 1 / EUR_BAM, rate_date: day, source: 'peg' };
    else throw new ApiError(503, 'Exchange rates are temporarily unavailable. Enter the exchange rate yourself (exchange_rate).');
  }
  // Today's rate can still change during the day; keep it for 6 hours. Past rates are final.
  const expires = day === today() ? Date.now() + SIX_HOURS : null;
  memory.set(key, { value: result, expires });
  // Saving the cache row is a convenience; a failure must not break the expense.
  await db.from('exchange_rates').upsert({
    user_id: userId, base: from, quote: to, date: day, rate: result.rate, rate_date: result.rate_date,
    source: result.source as 'frankfurter' | 'peg', expires_at: expires ? new Date(expires).toISOString() : null,
  }, { onConflict: 'user_id,base,quote,date' });
  return result;
}

/** Tests start each run with an empty memory cache. */
export function clearRateMemory() {
  memory.clear();
}
