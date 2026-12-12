/**
 * Finds a country's ISO code from its English name as people type it ("Portugal", "Bosnia and
 * Herzegovina", "USA"). Names come from the built-in Intl.DisplayNames, plus common short and
 * older names (ported from the web backend).
 */
const ALIASES: Record<string, string> = {
  usa: 'US', us: 'US', 'united states of america': 'US', america: 'US',
  uk: 'GB', 'great britain': 'GB', britain: 'GB', england: 'GB', scotland: 'GB', wales: 'GB', 'northern ireland': 'GB',
  bosnia: 'BA', bih: 'BA', 'bosnia herzegovina': 'BA',
  'czech republic': 'CZ', turkey: 'TR', holland: 'NL', 'the netherlands': 'NL',
  'ivory coast': 'CI', macedonia: 'MK', 'republic of korea': 'KR', korea: 'KR', 'north korea': 'KP',
  burma: 'MM', swaziland: 'SZ', 'cape verde': 'CV', 'east timor': 'TL', vatican: 'VA', 'the vatican': 'VA',
  palestine: 'PS', uae: 'AE', emirates: 'AE', russia: 'RU', 'the bahamas': 'BS', 'the gambia': 'GM',
};

/** Lower case, no accents, "&" as "and", no punctuation, single spaces. */
export function normalizeName(text: string) {
  return text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
    .replace(/&/g, ' and ').replace(/[^\p{L}\p{N} ]+/gu, ' ').replace(/\s+/g, ' ').trim();
}

let byName: Map<string, string> | null = null;
function names() {
  if (byName) return byName;
  byName = new Map(Object.entries(ALIASES));
  const display = new Intl.DisplayNames(['en'], { type: 'region', fallback: 'none' });
  for (let a = 65; a <= 90; a++) {
    for (let b = 65; b <= 90; b++) {
      const code = String.fromCharCode(a, b);
      // Old codes share a name with today's one (FX is also "France"): keep only the current code.
      if (Intl.getCanonicalLocales(`und-${code}`)[0] !== `und-${code}`) continue;
      const name = display.of(code);
      if (name && name !== code) byName.set(normalizeName(name), code);
    }
  }
  return byName;
}

/** The ISO code of a country name, or null. */
export function countryCodeOf(name: string) {
  return names().get(normalizeName(name)) ?? null;
}

/** The English name of a country code ("PT" → "Portugal"). */
export function countryNameOf(code: string) {
  return new Intl.DisplayNames(['en'], { type: 'region' }).of(code) ?? code;
}
