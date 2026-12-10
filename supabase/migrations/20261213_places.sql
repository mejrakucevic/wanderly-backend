-- Places on plan items and diary entries (ported from the Wanderly website).
--
-- A place is { name, lat, lng, address?, country_code?, provider_id? }, usually picked from the
-- place search (GET /api/places/lookup). It is stored on the record itself, so everyone in the trip
-- sees the same pin. Share links now show pins too: name, address and coordinates only (never
-- provider_id).
--
-- Needs 20261211_share_links.sql. Run once in the Supabase SQL Editor (as the postgres role).
-- Safe to run again.

alter table public.trip_activities add column if not exists place jsonb;
alter table public.diary_entries add column if not exists place jsonb;

do $$
declare
  tbl text;
begin
  foreach tbl in array array['trip_activities', 'diary_entries'] loop
    if not exists (select 1 from pg_constraint where conname = tbl || '_place_check') then
      execute format($c$alter table public.%I add constraint %I check (
        -- coalesce: a missing key gives NULL, and a check that is NULL would pass.
        place is null or coalesce(
          jsonb_typeof(place) = 'object'
          and jsonb_typeof(place -> 'name') = 'string' and char_length(place ->> 'name') between 1 and 200
          and jsonb_typeof(place -> 'lat') = 'number' and (place ->> 'lat')::numeric between -90 and 90
          and jsonb_typeof(place -> 'lng') = 'number' and (place ->> 'lng')::numeric between -180 and 180,
          false
        )
      )$c$, tbl, tbl || '_place_check');
    end if;
  end loop;
end $$;
comment on column public.trip_activities.place is 'Pinned place: { name, lat, lng, address?, country_code?, provider_id? }.';
comment on column public.diary_entries.place is 'Pinned place: { name, lat, lng, address?, country_code?, provider_id? }.';

-- What a share-link visitor may see of a place.
create or replace function public.public_place(p_place jsonb)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select case when p_place is null then null else jsonb_build_object(
    'name', p_place ->> 'name',
    'address', p_place ->> 'address',
    'lat', (p_place ->> 'lat')::numeric,
    'lng', (p_place ->> 'lng')::numeric
  ) end;
$$;

-- The public view of a share link, now with pins.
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
        'activity_date', a.activity_date, 'end_date', a.end_date, 'start_time', a.start_time,
        'place', public.public_place(a.place)
      ) order by a.activity_date, a.start_time nulls first, a.sort_order, a.id)
      from public.trip_activities a where a.trip_id = v_trip.id
    ), '[]'::jsonb) end,
    'diary', case when v_link.show_diary then coalesce((
      select jsonb_agg(jsonb_build_object(
        'title', e.title, 'content', e.content, 'entry_date', e.entry_date,
        'place', public.public_place(e.place)
      ) order by e.entry_date, e.id)
      from public.diary_entries e where e.trip_id = v_trip.id and e.visibility = 'public'
    ), '[]'::jsonb) end
  );
end;
$$;
revoke execute on function public.public_trip(text) from public;
grant execute on function public.public_trip(text) to anon, authenticated;
