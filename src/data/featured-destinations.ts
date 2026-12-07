/**
 * Destinations the Explore tab features, by travel theme. Text and photos come live from
 * Wikipedia (`title` is the English Wikipedia article), so only the choice of places is kept here.
 */
export type Theme = 'culture' | 'nature' | 'beach' | 'adventure' | 'city';
export type FeaturedDestination = { title: string; country_code: string; theme: Theme };

export const THEMES: { id: Theme; label: string; emoji: string }[] = [
  { id: 'nature', label: 'Nature', emoji: '🌲' },
  { id: 'adventure', label: 'Adventure', emoji: '🧗' },
  { id: 'beach', label: 'Beach', emoji: '🏖️' },
  { id: 'culture', label: 'Culture', emoji: '🏛️' },
  { id: 'city', label: 'City break', emoji: '🏙️' },
];

export const FEATURED_DESTINATIONS: FeaturedDestination[] = [
  { title: 'Kyoto', country_code: 'JP', theme: 'culture' },
  { title: 'Petra', country_code: 'JO', theme: 'culture' },
  { title: 'Marrakesh', country_code: 'MA', theme: 'culture' },
  { title: 'Sarajevo', country_code: 'BA', theme: 'culture' },
  { title: 'Banff National Park', country_code: 'CA', theme: 'nature' },
  { title: 'Hallstatt', country_code: 'AT', theme: 'nature' },
  { title: 'Plitvice Lakes National Park', country_code: 'HR', theme: 'nature' },
  { title: 'Torres del Paine National Park', country_code: 'CL', theme: 'nature' },
  { title: 'Santorini', country_code: 'GR', theme: 'beach' },
  { title: 'Zanzibar', country_code: 'TZ', theme: 'beach' },
  { title: 'Bali', country_code: 'ID', theme: 'beach' },
  { title: 'Maldives', country_code: 'MV', theme: 'beach' },
  { title: 'Queenstown, New Zealand', country_code: 'NZ', theme: 'adventure' },
  { title: 'Cusco', country_code: 'PE', theme: 'adventure' },
  { title: 'Interlaken', country_code: 'CH', theme: 'adventure' },
  { title: 'Cappadocia', country_code: 'TR', theme: 'adventure' },
  { title: 'Lisbon', country_code: 'PT', theme: 'city' },
  { title: 'Copenhagen', country_code: 'DK', theme: 'city' },
  { title: 'Seoul', country_code: 'KR', theme: 'city' },
  { title: 'Cape Town', country_code: 'ZA', theme: 'city' },
];
