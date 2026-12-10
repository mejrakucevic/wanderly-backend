-- Cities: places you have been to or want to visit, inside your countries.
--
-- One row per user and place. place_id is the OpenStreetMap ID from the place search
-- (GET /api/places/search, which uses Photon), e.g. "R2567380" for Sarajevo, so the same city
-- cannot be added twice. Each user sees and changes only their own cities.
--
-- Run once in the Supabase SQL Editor (as the postgres role). Safe to run again.

create table if not exists public.user_cities (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  place_id text not null check (place_id ~ '^[NWR][0-9]{1,15}$'),
  name text not null check (char_length(name) between 1 and 120),
  country_code text not null check (country_code ~ '^[A-Z]{2}$'),
  region text check (region is null or char_length(region) <= 120),
  latitude double precision not null check (latitude between -90 and 90),
  longitude double precision not null check (longitude between -180 and 180),
  status text not null default 'visited' check (status in ('visited', 'wishlist')),
  visited_at date,
  created_at timestamptz not null default now(),
  unique (user_id, place_id)
);
create index if not exists user_cities_user_country_idx on public.user_cities (user_id, country_code);
comment on table public.user_cities is 'Cities a user has visited or wants to visit (OpenStreetMap place IDs).';

alter table public.user_cities enable row level security;
revoke all on public.user_cities from anon;
grant select, insert, update, delete on public.user_cities to authenticated;

drop policy if exists "own select" on public.user_cities;
drop policy if exists "own insert" on public.user_cities;
drop policy if exists "own update" on public.user_cities;
drop policy if exists "own delete" on public.user_cities;
create policy "own select" on public.user_cities for select to authenticated using (user_id = (select auth.uid()));
create policy "own insert" on public.user_cities for insert to authenticated with check (user_id = (select auth.uid()));
create policy "own update" on public.user_cities for update to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy "own delete" on public.user_cities for delete to authenticated using (user_id = (select auth.uid()));
