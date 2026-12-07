-- Trip photos: cover photos of trips and photos in diary entries, in the private Storage bucket
-- "trip-photos".
--
-- Files live at "<trip id>/<user id>/<file>": you upload only into your own folder of a trip you
-- are in. You can always read your own files. Other people in the trip can read a file only when it
-- is the trip's cover (trips.cover_image_path) or a photo of a diary entry shared with the trip.
-- diary_photos rows of entries shared with the trip become readable by everyone in the trip.
--
-- Needs 20261204_trip_members.sql. Run once in the Supabase SQL Editor (as the postgres role).
-- Safe to run again.

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('trip-photos', 'trip-photos', false, 10485760, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do update
  set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

-- May the signed-in user read this file? SECURITY DEFINER so it can look at trips and diary photos
-- whatever their own policies say; it only answers for auth.uid().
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
    return true; -- your own file
  end if;
  v_trip := v_parts[1]::uuid;
  if not public.has_trip_role(v_trip, 'viewer') then
    return false;
  end if;
  return exists (select 1 from public.trips t where t.id = v_trip and t.cover_image_path = p_name)
    or exists (
      select 1 from public.diary_photos p
      join public.diary_entries e on e.id = p.entry_id
      where p.storage_path = p_name and e.visibility = 'trip' and e.trip_id = v_trip
    );
end;
$$;
revoke execute on function public.can_read_trip_photo(text) from public, anon;
grant execute on function public.can_read_trip_photo(text) to authenticated;

drop policy if exists "trip photos read" on storage.objects;
drop policy if exists "trip photos upload" on storage.objects;
drop policy if exists "trip photos delete own" on storage.objects;
create policy "trip photos read" on storage.objects for select to authenticated
  using (bucket_id = 'trip-photos' and public.can_read_trip_photo(name));
create policy "trip photos upload" on storage.objects for insert to authenticated
  with check (
    bucket_id = 'trip-photos'
    and (storage.foldername(name))[2] = (select auth.uid())::text
    and (storage.foldername(name))[1] ~ '^[0-9a-f-]{36}$'
    and public.has_trip_role(((storage.foldername(name))[1])::uuid, 'viewer')
  );
create policy "trip photos delete own" on storage.objects for delete to authenticated
  using (bucket_id = 'trip-photos' and (storage.foldername(name))[2] = (select auth.uid())::text);

-- Photos of diary entries shared with the trip are visible to everyone in it (the author's own
-- "own" policies stay as they are).
drop policy if exists "shared entry photos select" on public.diary_photos;
create policy "shared entry photos select" on public.diary_photos for select to authenticated
  using (exists (
    select 1 from public.diary_entries e
    where e.id = entry_id and e.visibility = 'trip' and public.has_trip_role(e.trip_id, 'viewer')
  ));
