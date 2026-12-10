-- Public read-only share links for trips ("follow my trip"), ported from the Wanderly website.
--
-- The owner creates links; people without an account open them. Only the SHA-256 hash of a
-- link's secret token is stored. A visitor reads the trip through public_trip(), which returns only
-- the listed fields (no IDs, emails, members, costs, expenses or budget) and counts the view.
-- Diary entries gain the visibility "public": only those appear on a link that shows the diary.
-- Everyone in the trip can read public entries, like "trip" entries.
--
-- Needs 20261204_trip_members.sql and 20261210_trip_photos.sql. Run once in the Supabase SQL
-- Editor (as the postgres role). Safe to run again.

-- 1. Diary visibility "public" -------------------------------------------------------------------

alter table public.diary_entries drop constraint if exists diary_entries_visibility_check;
alter table public.diary_entries
  add constraint diary_entries_visibility_check check (visibility in ('private', 'trip', 'public'));
comment on column public.diary_entries.visibility is
  'private: only the author. trip: everyone in the trip. public: everyone in the trip, and visitors of a share link that shows the diary.';

drop policy if exists "author or shared select" on public.diary_entries;
create policy "author or shared select" on public.diary_entries for select to authenticated
  using (user_id = (select auth.uid()) or (visibility in ('trip', 'public') and public.has_trip_role(trip_id, 'viewer')));

drop policy if exists "shared entry photos select" on public.diary_photos;
create policy "shared entry photos select" on public.diary_photos for select to authenticated
  using (exists (
    select 1 from public.diary_entries e
    where e.id = entry_id and e.visibility in ('trip', 'public') and public.has_trip_role(e.trip_id, 'viewer')
  ));

-- Photos of public entries are readable by the trip, like those of "trip" entries.
create or replace function public.can_read_trip_photo(p_name text)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_parts text[] := string_to_array(p_name, '/');
  v_trip uuid;
begin
  if array_length(v_parts, 1) <> 3 or v_parts[1] !~ '^[0-9a-f-]{36}$' then
    return false;
  end if;
  if v_parts[2] = (select auth.uid())::text then
    return true;
  end if;
  v_trip := v_parts[1]::uuid;
  if not public.has_trip_role(v_trip, 'viewer') then
    return false;
  end if;
  return exists (select 1 from public.trips t where t.id = v_trip and t.cover_image_path = p_name)
    or exists (
      select 1 from public.diary_photos p
      join public.diary_entries e on e.id = p.entry_id
      where p.storage_path = p_name and e.visibility in ('trip', 'public') and e.trip_id = v_trip
    );
end;
$$;

-- 2. Share links ---------------------------------------------------------------------------------

create table if not exists public.trip_share_links (
  id uuid primary key default gen_random_uuid(),
  trip_id uuid not null references public.trips (id) on delete cascade,
  -- SHA-256 (hex) of the secret token in the link. The token itself is never stored.
  token_hash text not null unique check (token_hash ~ '^[a-f0-9]{64}$'),
  created_by uuid not null default auth.uid() references auth.users (id) on delete cascade,
  label text check (label is null or char_length(label) <= 100),
  show_plan boolean not null default true,
  show_diary boolean not null default false,
  -- null: works until the owner deletes the link.
  expires_at timestamptz,
  view_count integer not null default 0 check (view_count >= 0),
  last_viewed_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists trip_share_links_trip_id_idx on public.trip_share_links (trip_id);
comment on table public.trip_share_links is 'Public read-only links to a trip. Revoke a link by deleting it.';

alter table public.trip_share_links enable row level security;
revoke all on public.trip_share_links from anon;
grant select, insert, update, delete on public.trip_share_links to authenticated;

drop policy if exists "owner select" on public.trip_share_links;
drop policy if exists "owner insert" on public.trip_share_links;
drop policy if exists "owner update" on public.trip_share_links;
drop policy if exists "owner delete" on public.trip_share_links;
create policy "owner select" on public.trip_share_links for select to authenticated
  using (public.has_trip_role(trip_id, 'owner'));
create policy "owner insert" on public.trip_share_links for insert to authenticated
  with check (created_by = (select auth.uid()) and public.has_trip_role(trip_id, 'owner'));
create policy "owner update" on public.trip_share_links for update to authenticated
  using (public.has_trip_role(trip_id, 'owner')) with check (public.has_trip_role(trip_id, 'owner'));
create policy "owner delete" on public.trip_share_links for delete to authenticated
  using (public.has_trip_role(trip_id, 'owner'));

-- 3. What a visitor sees -------------------------------------------------------------------------
-- Built field by field, never whole rows. Returns null for an unknown or expired link.

create or replace function public.public_trip(p_token_hash text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_link public.trip_share_links%rowtype;
  v_trip public.trips%rowtype;
begin
  update public.trip_share_links l
    set view_count = l.view_count + 1, last_viewed_at = now()
    where l.token_hash = p_token_hash and (l.expires_at is null or l.expires_at > now())
    returning * into v_link;
  if not found then
    return null;
  end if;
  select * into v_trip from public.trips t where t.id = v_link.trip_id;
  if not found then
    return null;
  end if;
  return jsonb_build_object(
    'trip', jsonb_build_object(
      'title', v_trip.title,
      'destination', v_trip.destination,
      'start_date', v_trip.start_date,
      'end_date', v_trip.end_date,
      'description', v_trip.description,
      -- The cover's path contains IDs, so only whether there is one; the API serves the image.
      'has_cover', v_trip.cover_image_path is not null
    ),
    'plan', case when v_link.show_plan then coalesce((
      select jsonb_agg(jsonb_build_object(
        'category', a.category, 'icon', a.icon, 'title', a.title, 'description', a.description,
        'activity_date', a.activity_date, 'end_date', a.end_date, 'start_time', a.start_time
      ) order by a.activity_date, a.start_time nulls first, a.sort_order, a.id)
      from public.trip_activities a where a.trip_id = v_trip.id
    ), '[]'::jsonb) end,
    'diary', case when v_link.show_diary then coalesce((
      select jsonb_agg(jsonb_build_object(
        'title', e.title, 'content', e.content, 'entry_date', e.entry_date
      ) order by e.entry_date, e.id)
      from public.diary_entries e where e.trip_id = v_trip.id and e.visibility = 'public'
    ), '[]'::jsonb) end
  );
end;
$$;
revoke execute on function public.public_trip(text) from public;
grant execute on function public.public_trip(text) to anon, authenticated;

-- The cover's storage path for a working link (not counted as a view), so the API can stream the
-- image without showing the path. Null when the link is unknown, expired or the trip has no cover.
create or replace function public.public_trip_cover(p_token_hash text)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select t.cover_image_path
  from public.trip_share_links l
  join public.trips t on t.id = l.trip_id
  where l.token_hash = p_token_hash and (l.expires_at is null or l.expires_at > now());
$$;
revoke execute on function public.public_trip_cover(text) from public;
grant execute on function public.public_trip_cover(text) to anon, authenticated;

-- A visitor's request may load the cover of a trip with a working share link, and nothing else.
create or replace function public.is_shared_trip_cover(p_name text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.trips t
    join public.trip_share_links l on l.trip_id = t.id
    where t.cover_image_path = p_name and (l.expires_at is null or l.expires_at > now())
  );
$$;
revoke execute on function public.is_shared_trip_cover(text) from public;
grant execute on function public.is_shared_trip_cover(text) to anon, authenticated;

drop policy if exists "shared trip covers read" on storage.objects;
create policy "shared trip covers read" on storage.objects for select to anon
  using (bucket_id = 'trip-photos' and public.is_shared_trip_cover(name));
