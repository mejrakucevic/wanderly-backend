-- Photos of deleted trips, diary entries and time capsules are removed from Storage.
--
-- Deleting a trip removed its rows (plan, diary, photos list, capsules) but left every file in the
-- trip's Storage folder behind, and deleting a diary entry left its photos. Files can't be deleted
-- with SQL (Supabase only allows the Storage API), and the API has no admin key: each person may
-- delete only the files in their own folder ("trip photos delete own").
--
-- So the database keeps a list of files to remove, public.storage_trash, filled by triggers when a
-- trip, a diary photo or a capsule message is deleted. Each file is listed for the person whose
-- folder it is in. The API then removes that person's files with their own token: right away for
-- the one who deleted (the trip owner's own photos, an entry's author), and for everyone else the
-- next time they open the app. The list also picks up files already left behind (older than a day,
-- in a trip folder that no longer has a trip, or no longer used by any cover, diary photo or capsule).
--
-- Needs 20261210_trip_photos.sql and 20261216_time_capsules.sql.
-- Run once in the Supabase SQL Editor (as the postgres role). Safe to run again.

create table if not exists public.storage_trash (
  path text primary key,
  user_id uuid not null,
  attempts integer not null default 0,
  created_at timestamptz not null default now()
);
create index if not exists storage_trash_user_idx on public.storage_trash (user_id, created_at);
alter table public.storage_trash enable row level security;
-- No policies: only the functions below read or change it.
revoke all on public.storage_trash from anon, authenticated;

-- "<trip id>/<user id>/<file>": the user part as a uuid, or null for anything else.
create or replace function public.trip_photo_owner(p_name text)
returns uuid
language sql
immutable
set search_path = ''
as $$
  select case when p_name ~ '^[0-9a-f-]{36}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[^/]+$'
    then split_part(p_name, '/', 2)::uuid end;
$$;

-- A deleted trip: every file in its folder, for whoever's folder it is.
create or replace function public.trash_trip_files()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.storage_trash (path, user_id)
  select o.name, public.trip_photo_owner(o.name)
  from storage.objects o
  where o.bucket_id = 'trip-photos' and o.name like old.id::text || '/%' and public.trip_photo_owner(o.name) is not null
  on conflict (path) do nothing;
  return old;
end;
$$;

-- A deleted diary photo (also when its entry or trip is deleted).
create or replace function public.trash_diary_photo()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.storage_trash (path, user_id) values (old.storage_path, old.user_id) on conflict (path) do nothing;
  return old;
end;
$$;

-- A deleted capsule message with a photo (also when its capsule or trip is deleted).
create or replace function public.trash_capsule_photo()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if old.photo_path is not null then
    insert into public.storage_trash (path, user_id) values (old.photo_path, old.user_id) on conflict (path) do nothing;
  end if;
  return old;
end;
$$;

drop trigger if exists trips_trash_files on public.trips;
create trigger trips_trash_files after delete on public.trips for each row execute function public.trash_trip_files();
drop trigger if exists diary_photos_trash_file on public.diary_photos;
create trigger diary_photos_trash_file after delete on public.diary_photos for each row execute function public.trash_diary_photo();
drop trigger if exists capsule_notes_trash_photo on public.capsule_notes;
create trigger capsule_notes_trash_photo after delete on public.capsule_notes for each row execute function public.trash_capsule_photo();

-- The signed-in user's files to remove, at most p_limit. Entries whose file is already gone are
-- dropped first; a file that still won't go after 5 tries is skipped (it stays listed, for a look).
create or replace function public.claim_storage_trash(p_limit integer default 100)
returns setof text
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_me uuid := (select auth.uid());
begin
  if v_me is null then
    return;
  end if;
  delete from public.storage_trash t
  where t.user_id = v_me
    and not exists (select 1 from storage.objects o where o.bucket_id = 'trip-photos' and o.name = t.path);
  return query
  update public.storage_trash t set attempts = t.attempts + 1
  where t.path in (
    select x.path from public.storage_trash x
    where x.user_id = v_me and x.attempts < 5
    order by x.created_at
    limit least(greatest(coalesce(p_limit, 100), 1), 500)
  )
  returning t.path;
end;
$$;
comment on function public.claim_storage_trash(integer) is
  'Files in the signed-in user''s own trip-photos folders that belong to deleted trips, entries or capsules; the API removes them with the user''s token.';

revoke execute on function public.trash_trip_files(), public.trash_diary_photo(), public.trash_capsule_photo() from public, anon, authenticated;
revoke execute on function public.claim_storage_trash(integer) from public, anon;
grant execute on function public.claim_storage_trash(integer) to authenticated;

-- Files already left behind before this migration.
insert into public.storage_trash (path, user_id)
select o.name, public.trip_photo_owner(o.name)
from storage.objects o
where o.bucket_id = 'trip-photos'
  and public.trip_photo_owner(o.name) is not null
  and o.created_at < now() - interval '1 day'
  and (
    not exists (select 1 from public.trips t where t.id::text = split_part(o.name, '/', 1))
    or (
      not exists (select 1 from public.trips t where t.cover_image_path = o.name)
      and not exists (select 1 from public.diary_photos p where p.storage_path = o.name)
      and not exists (select 1 from public.capsule_notes n where n.photo_path = o.name)
    )
  )
on conflict (path) do nothing;
