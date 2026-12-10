import { ApiError } from './api-error.js';

/**
 * Money is split and added in whole minor units (cents, feninga) as integers, never as
 * floating-point decimals, so 0.1 + 0.2 problems cannot make a split lose or gain a cent.
 */

/** Decimal places of a currency: 2 for EUR/BAM/USD, 0 for JPY, 3 for KWD. */
export function currencyDigits(currency: string) {
  try {
    return new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits ?? 2;
  } catch {
    return 2;
  }
}

/** 18.5 EUR -> 1850. Rejects amounts with more decimals than the currency has (e.g. 1.234 EUR). */
export function toMinor(amount: number, currency: string) {
  const factor = 10 ** currencyDigits(currency);
  const minor = Math.round(amount * factor);
  if (Math.abs(minor - amount * factor) > 1e-6) {
    throw new ApiError(400, `${currency} amounts can have at most ${currencyDigits(currency)} decimal places.`);
  }
  return minor;
}

/** 1850 -> 18.5 */
export function fromMinor(minor: number, currency: string) {
  return minor / 10 ** currencyDigits(currency);
}

/**
 * Splits `total` minor units in proportion to `weights`, so the parts always add up to exactly
 * `total`. Cents left over by rounding go to the largest remainders (ties: earlier entries first).
 * Example: 1000 split 1:1:1 -> [334, 333, 333].
 */
export function allocate(total: number, weights: number[]) {
  const sum = weights.reduce((a, b) => a + b, 0);
  if (sum <= 0) throw new ApiError(400, 'The split must give a positive share to someone.');
  const exact = weights.map((weight) => (total * weight) / sum);
  const parts = exact.map(Math.floor);
  let left = total - parts.reduce((a, b) => a + b, 0);
  const order = exact.map((value, index) => ({ index, remainder: value - Math.floor(value) }))
    .sort((a, b) => b.remainder - a.remainder || a.index - b.index);
  for (const { index } of order) {
    if (left <= 0) break;
    parts[index] += 1;
    left -= 1;
  }
  return parts;
}
