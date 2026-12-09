import { FEATURED_DESTINATIONS, THEMES } from '../data/featured-destinations.js';
import { ApiError } from '../utils/api-error.js';
import { countryCodeOf, countryNameOf } from '../utils/country-names.js';
import { getJson } from '../utils/external-fetch.js';

/**
 * Real information for the Explore tab, from free public sources that need no key:
 * - Wikidata (query.wikidata.org): a country's capital, population, languages, currencies
 * - Wikipedia (en.wikipedia.org REST API): description and photo of a country or place
 * - Nager.Date (date.nager.at): upcoming public holidays per country
 * - Open-Meteo (api.open-meteo.com): current weather
 * Only the country code or place name is sent. Answers are cached (see utils/external-fetch).
 */
const DAY = 24 * 60 * 60;

type WikiSummary = {
  title: string;
  description?: string;
  extract?: string;
  thumbnail?: { source: string };
  originalimage?: { source: string };
  coordinates?: { lat: number; lon: number };
  content_urls?: { mobile?: { page?: string }; desktop?: { page?: string } };
  type?: string;
};

/** Description, photo and link of a Wikipedia article, or null when there is none. */
async function wikipedia(title: string) {
  const summary = await getJson<WikiSummary>(
    `https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(title.replace(/ /g, '_'))}`, 7 * DAY, { optional: true },
  );
  if (!summary || summary.type === 'disambiguation') return null;
  return {
    title: summary.title,
    description: summary.description ?? null,
    extract: summary.extract ?? null,
    image: summary.originalimage?.source ?? summary.thumbnail?.source ?? null,
    thumbnail: summary.thumbnail?.source ?? null,
    coordinates: summary.coordinates ? { latitude: summary.coordinates.lat, longitude: summary.coordinates.lon } : null,
    url: summary.content_urls?.mobile?.page ?? summary.content_urls?.desktop?.page ?? null,
  };
}

/** WMO weather codes (Open-Meteo) in plain words. */
function weatherWords(code: number) {
  if (code === 0) return { text: 'Clear sky', emoji: '☀️' };
  if (code <= 2) return { text: 'Partly cloudy', emoji: '⛅' };
  if (code === 3) return { text: 'Overcast', emoji: '☁️' };
  if (code <= 48) return { text: 'Fog', emoji: '🌫️' };
  if (code <= 57) return { text: 'Drizzle', emoji: '🌦️' };
  if (code <= 67) return { text: 'Rain', emoji: '🌧️' };
  if (code <= 77) return { text: 'Snow', emoji: '❄️' };
  if (code <= 82) return { text: 'Rain showers', emoji: '🌦️' };
  if (code <= 86) return { text: 'Snow showers', emoji: '🌨️' };
  return { text: 'Thunderstorm', emoji: '⛈️' };
}

async function weather(latitude: number, longitude: number) {
  const params = new URLSearchParams({
    latitude: latitude.toFixed(2), longitude: longitude.toFixed(2), current: 'temperature_2m,weather_code', timezone: 'auto',
  });
  const result = await getJson<{ current?: { temperature_2m: number; weather_code: number; time: string }; timezone?: string }>(
    `https://api.open-meteo.com/v1/forecast?${params}`, 30 * 60, { optional: true },
  );
  if (!result?.current) return null;
  return { temperature_c: Math.round(result.current.temperature_2m), ...weatherWords(result.current.weather_code), local_time: result.current.time, timezone: result.timezone ?? null };
}

type Holiday = { date: string; name: string; localName: string; global?: boolean };

/** Public holidays in the next year (Nager.Date); empty when the country isn't covered. */
async function holidays(code: string) {
  const rows = await getJson<Holiday[]>(`https://date.nager.at/api/v3/NextPublicHolidays/${code}`, 12 * 60 * 60, { optional: true });
  return (Array.isArray(rows) ? rows : []).map((h) => ({ date: h.date, name: h.name, local_name: h.localName, country_code: code }));
}

type SparqlValue = { value: string } | undefined;
type FactsRow = { countryLabel?: SparqlValue; capitalLabel?: SparqlValue; population?: SparqlValue; coord?: SparqlValue; languages?: SparqlValue; currencies?: SparqlValue; article?: SparqlValue };

/** Capital (with position), population, official languages and current currencies from Wikidata. */
async function countryFacts(code: string) {
  const query = `
    SELECT ?countryLabel ?capitalLabel ?population ?coord ?article
      (GROUP_CONCAT(DISTINCT ?langLabel; separator="|") AS ?languages)
      (GROUP_CONCAT(DISTINCT ?currencyCode; separator="|") AS ?currencies)
    WHERE {
      ?country wdt:P297 "${code}".
      OPTIONAL { ?country wdt:P36 ?capital. OPTIONAL { ?capital wdt:P625 ?coord. } }
      OPTIONAL { ?country wdt:P1082 ?population. }
      OPTIONAL { ?country wdt:P37 ?lang. ?lang rdfs:label ?langLabel. FILTER(LANG(?langLabel) = "en") }
      OPTIONAL { ?country p:P38 ?cs. ?cs ps:P38 ?currency. ?currency wdt:P498 ?currencyCode. FILTER NOT EXISTS { ?cs pq:P582 [] } }
      OPTIONAL { ?article schema:about ?country; schema:isPartOf <https://en.wikipedia.org/>. }
      SERVICE wikibase:label { bd:serviceParam wikibase:language "en". }
    }
    GROUP BY ?countryLabel ?capitalLabel ?population ?coord ?article`;
  const result = await getJson<{ results?: { bindings?: FactsRow[] } }>(
    `https://query.wikidata.org/sparql?format=json&query=${encodeURIComponent(query)}`, 7 * DAY, { optional: true, timeoutMs: 15000 }, // a cold query can take a while
  );
  const rows = result?.results?.bindings ?? [];
  if (!rows.length) return null;
  // Several rows when a value has several statements: take the largest population and the first capital.
  const best = rows.reduce((a, b) => (Number(b.population?.value ?? 0) > Number(a.population?.value ?? 0) ? b : a));
  const point = /Point\(([-\d.]+) ([-\d.]+)\)/.exec(best.coord?.value ?? rows.find((r) => r.coord)?.coord?.value ?? '');
  const split = (field: 'languages' | 'currencies') => [...new Set(rows.flatMap((r) => (r[field]?.value ?? '').split('|')).filter(Boolean))];
  return {
    name: best.countryLabel?.value ?? code,
    capital: best.capitalLabel?.value ?? null,
    capital_coordinates: point ? { latitude: Number(point[2]), longitude: Number(point[1]) } : null,
    population: best.population ? Number(best.population.value) : null,
    languages: split('languages'),
    currencies: split('currencies'),
    wikipedia_title: best.article ? decodeURIComponent(best.article.value.split('/wiki/')[1] ?? '').replace(/_/g, ' ') : null,
  };
}

/** Everything the country page in Explore shows. */
export async function exploreCountry(code: string) {
  const facts = await countryFacts(code);
  if (!facts) throw new ApiError(404, 'Country not found.');
  const [about, now, upcoming] = await Promise.all([
    wikipedia(facts.wikipedia_title ?? facts.name),
    facts.capital_coordinates ? weather(facts.capital_coordinates.latitude, facts.capital_coordinates.longitude) : Promise.resolve(null),
    holidays(code),
  ]);
  return { code, ...facts, about, weather: now, holidays: upcoming.slice(0, 8), sources: ['Wikidata', 'Wikipedia', 'Nager.Date', 'Open-Meteo'] };
}

/** A city or other place: Wikipedia description and photo, and the weather there. */
export async function explorePlace(title: string) {
  const about = await wikipedia(title);
  if (!about) throw new ApiError(404, 'Nothing found about this place.');
  const now = about.coordinates ? await weather(about.coordinates.latitude, about.coordinates.longitude) : null;
  return { ...about, weather: now, sources: ['Wikipedia', 'Open-Meteo'] };
}

type WikiPage = { title: string; missing?: boolean; description?: string; extract?: string; thumbnail?: { source: string }; fullurl?: string };

/**
 * Featured destinations with their Wikipedia photo and description, and the travel themes. All
 * articles come in one request (Wikipedia's query API takes up to 20 titles), so a burst of
 * separate requests can't be rate-limited.
 */
export async function featured() {
  const params = new URLSearchParams({
    action: 'query', format: 'json', formatversion: '2', redirects: '1',
    prop: 'pageimages|description|extracts|info', inprop: 'url',
    exintro: '1', explaintext: '1', exsentences: '2', exlimit: '20',
    piprop: 'thumbnail', pithumbsize: '640',
    titles: FEATURED_DESTINATIONS.map((d) => d.title).join('|'),
  });
  const result = await getJson<{ query?: { pages?: WikiPage[]; redirects?: { from: string; to: string }[]; normalized?: { from: string; to: string }[] } }>(
    `https://en.wikipedia.org/w/api.php?${params}`, 7 * DAY,
  );
  // Titles can come back normalized or redirected; follow those so each destination finds its page.
  const renamed = new Map([...(result?.query?.normalized ?? []), ...(result?.query?.redirects ?? [])].map((r) => [r.from, r.to]));
  const finalTitle = (title: string) => { let t = title; for (let i = 0; i < 3 && renamed.has(t); i++) t = renamed.get(t) as string; return t; };
  const pages = new Map((result?.query?.pages ?? []).filter((p) => !p.missing).map((p) => [p.title, p]));
  const destinations = FEATURED_DESTINATIONS.flatMap((destination) => {
    const page = pages.get(finalTitle(destination.title));
    return page ? [{
      ...destination,
      name: page.title,
      description: page.description ?? null,
      extract: page.extract ?? null,
      image: page.thumbnail?.source ?? null,
      url: page.fullurl ?? null,
    }] : [];
  });
  return { themes: THEMES, destinations, sources: ['Wikipedia'] };
}

/** Upcoming public holidays in up to 10 countries (e.g. your wishlist), soonest first. */
export async function upcomingHolidays(codes: string[], days: number) {
  const until = new Date(Date.now() + days * DAY * 1000).toISOString().slice(0, 10);
  const all = (await Promise.all(codes.map(holidays))).flat();
  return all.filter((h) => h.date <= until).sort((a, b) => a.date.localeCompare(b.date) || a.country_code.localeCompare(b.country_code));
}

// ---- Default trip covers (ported from the web backend) -------------------------------------------

/** Flags, coats of arms, maps and other drawings are not photos (country articles usually lead with the flag). */
export function isPhoto(url: string) {
  const file = decodeURIComponent(url.split('/').pop() ?? '');
  if (/\.svg\b/i.test(url)) return false;
  return !/(^|[^a-z])(flag|coat[_ ]of[_ ]arms|emblem|seal|map|locator|location|orthographic|logo)/i.test(file.replace(/^\d+px-/, ''));
}

/** A Wikimedia thumbnail link at the standard 1280 px width, or the link as it is. */
export function coverSize(url: string) {
  return /\/thumb\//.test(url) ? url.replace(/\/\d+px-([^/?]+)(\?.*)?$/, '/1280px-$1') : url;
}

/** The article's photo when it is about a place (has coordinates) and leads with a real photo. */
async function placePhoto(title: string) {
  const page = await wikipedia(title);
  const image = page?.thumbnail ?? page?.image;
  if (!page || !page.coordinates || !image || !isPhoto(image)) return null;
  return { image: coverSize(image), title: page.title, url: page.url };
}

/**
 * A photo for a trip without its own cover: the destination city from Wikipedia ("Lisbon, Portugal"
 * → Lisbon; "Split, Croatia" is tried before "Split"), else the capital of the destination's
 * country. Null when neither is found. Nothing is stored.
 */
export async function defaultCover(destination: string) {
  const parts = destination.split(',').map((part) => part.trim()).filter(Boolean);
  if (!parts.length) return null;
  const code = countryCodeOf(parts[parts.length - 1]) ?? countryCodeOf(destination);
  const country = code ? countryNameOf(code) : null;
  const city = countryCodeOf(parts[0]) ? null : parts[0]; // "Japan" alone has no city
  if (city) {
    for (const title of country ? [`${city}, ${country}`, city] : [city]) {
      const photo = await placePhoto(title);
      if (photo) return { ...photo, kind: 'destination' as const, country_code: code };
    }
  }
  if (!code) return null;
  const facts = await countryFacts(code);
  const photo = facts?.capital ? (await placePhoto(`${facts.capital}, ${country}`)) ?? (await placePhoto(facts.capital)) : null;
  return photo ? { ...photo, kind: 'capital' as const, country_code: code } : null;
}
