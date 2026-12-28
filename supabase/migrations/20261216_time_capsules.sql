-- Time capsules: messages (with an optional photo) that a trip's travellers seal until a date.
--
-- Until then nobody can read a message or photo, its author included: the tables have no policies
-- or grants at all, and everything goes through the SECURITY DEFINER functions below, which return
-- messages only once the capsule is open. Before that, people in the trip see the title, the
-- opening date and who has added something. Days are counted in UTC.
--
-- Photos are normal trip photos ("<trip id>/<user id>/<file>" in the trip-photos bucket). A
-- restrictive Storage policy hides them while sealed; once open, everyone in the trip can read them.
--
-- Needs 20261204_trip_members.sql and 20261210_trip_photos.sql. Run once in the Supabase SQL Editor
-- (as the postgres role). Safe to run again.

-- 1. Tables --------------------------------------------------------------------------------------

create table if not exists public.trip_capsules (
  id uuid primary key default gen_random_uuid(),
  trip_id uuid not null references public.trips (id) on delete cascade,
  created_by uuid references auth.users (id) on delete set null,
  title text not null check (char_length(btrim(title)) between 1 and 100),
  opens_on date not null,
  created_at timestamptz not null default now()
);
create index if not exists trip_capsules_trip_idx on public.trip_capsules (trip_id);

create table if not exists public.capsule_notes (
  id uuid primary key default gen_random_uuid(),
  capsule_id uuid not null references public.trip_capsules (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  message text not null default '' check (char_length(message) <= 2000),
  photo_path text,
  created_at timestamptz not null default now(),
  constraint capsule_notes_one_each unique (capsule_id, user_id),
  constraint capsule_notes_not_empty check (btrim(message) <> '' or photo_path is not null)
);
create index if not exists capsule_notes_photo_idx on public.capsule_notes (photo_path) where photo_path is not null;

alter table public.trip_capsules enable row level security;
alter table public.capsule_notes enable row level security;
revoke all on public.trip_capsules, public.capsule_notes from anon, authenticated;

-- 2. Functions -----------------------------------------------------------------------------------

create or replace function public.capsule_is_open(p_opens_on date)
returns boolean
language sql
stable
set search_path = ''
as $$ select p_opens_on <= (now() at time zone 'utc')::date; $$;

-- The trip's capsules. "notes" is null while a capsule is sealed.
create or replace function public.list_trip_capsules(p_trip_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not public.has_trip_role(p_trip_id, 'viewer') then
    raise exception 'Trip not found' using errcode = 'P0002';
  end if;
  return (
    select coalesce(jsonb_agg(jsonb_build_object(
      'id', c.id,
      'title', c.title,
      'opens_on', c.opens_on,
      'is_open', public.capsule_is_open(c.opens_on),
      'created_at', c.created_at,
      'can_delete', c.created_by = (select auth.uid()) or public.has_trip_role(c.trip_id, 'owner'),
      'i_added', exists (select 1 from public.capsule_notes m where m.capsule_id = c.id and m.user_id = (select auth.uid())),
      'authors', (
        select coalesce(jsonb_agg(jsonb_build_object(
          'user_id', n.user_id, 'name', coalesce(nullif(btrim(p.full_name), ''), p.username)
        ) order by n.created_at, n.id), '[]'::jsonb)
        from public.capsule_notes n left join public.profiles p on p.id = n.user_id
        where n.capsule_id = c.id
      ),
      'notes', case when public.capsule_is_open(c.opens_on) then (
        select coalesce(jsonb_agg(jsonb_build_object(
          'id', n.id, 'user_id', n.user_id, 'name', coalesce(nullif(btrim(p.full_name), ''), p.username),
          'message', n.message, 'photo_path', n.photo_path, 'created_at', n.created_at
        ) order by n.created_at, n.id), '[]'::jsonb)
        from public.capsule_notes n left join public.profiles p on p.id = n.user_id
        where n.capsule_id = c.id
      ) end
    ) order by c.opens_on, c.created_at, c.id), '[]'::jsonb)
    from public.trip_capsules c where c.trip_id = p_trip_id
  );
end;
$$;

-- Seals my message in a capsule of the trip. Each person adds one message per capsule.
create or replace function public.add_capsule_note(p_trip_id uuid, p_capsule_id uuid, p_message text, p_photo_path text)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_opens date;
  v_id uuid;
begin
  if not public.has_trip_role(p_trip_id, 'viewer') then
    raise exception 'Trip not found' using errcode = 'P0002';
  end if;
  select c.opens_on into v_opens from public.trip_capsules c where c.id = p_capsule_id and c.trip_id = p_trip_id for share;
  if not found then
    raise exception 'Capsule not found' using errcode = 'P0002';
  end if;
  if public.capsule_is_open(v_opens) then
    raise exception 'Capsule is open' using errcode = '55000';
  end if;
  -- Only a file directly in my own folder of this trip.
  if p_photo_path is not null and (
    split_part(p_photo_path, '/', 1) <> p_trip_id::text
    or split_part(p_photo_path, '/', 2) <> (select auth.uid())::text
    or p_photo_path !~ '^[^/]+/[^/]+/[^/]+$'
  ) then
    raise exception 'Invalid photo' using errcode = '22023';
  end if;
  insert into public.capsule_notes (capsule_id, user_id, message, photo_path)
    values (p_capsule_id, (select auth.uid()), coalesce(btrim(p_message), ''), p_photo_path)
    returning id into v_id;
  return v_id;
end;
$$;

-- A new capsule with my message as its first one, in one step.
create or replace function public.create_trip_capsule(p_trip_id uuid, p_title text, p_opens_on date, p_message text, p_photo_path text)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_today date := (now() at time zone 'utc')::date;
  v_id uuid;
begin
  if not public.has_trip_role(p_trip_id, 'viewer') then
    raise exception 'Trip not found' using errcode = 'P0002';
  end if;
  if p_opens_on is null or p_opens_on <= v_today or p_opens_on > v_today + interval '10 years' then
    raise exception 'Invalid opening date' using errcode = '22023';
  end if;
  insert into public.trip_capsules (trip_id, created_by, title, opens_on)
    values (p_trip_id, (select auth.uid()), btrim(p_title), p_opens_on)
    returning id into v_id;
  perform public.add_capsule_note(p_trip_id, v_id, p_message, p_photo_path);
  return v_id;
end;
$$;

-- Takes my message out again, only while sealed. Returns its photo, to remove the file.
create or replace function public.remove_capsule_note(p_trip_id uuid, p_capsule_id uuid)
returns text
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_opens date;
  v_photo text;
begin
  if not public.has_trip_role(p_trip_id, 'viewer') then
    raise exception 'Trip not found' using errcode = 'P0002';
  end if;
  select c.opens_on into v_opens from public.trip_capsules c where c.id = p_capsule_id and c.trip_id = p_trip_id;
  if not found then
    raise exception 'Capsule not found' using errcode = 'P0002';
  end if;
  if public.capsule_is_open(v_opens) then
    raise exception 'Capsule is open' using errcode = '55000';
  end if;
  delete from public.capsule_notes n where n.capsule_id = p_capsule_id and n.user_id = (select auth.uid())
    returning n.photo_path into v_photo;
  if not found then
    raise exception 'Message not found' using errcode = 'P0002';
  end if;
  return v_photo;
end;
$$;

-- Deletes a capsule with every message in it: whoever started it, or the trip's owner.
-- Returns my own photo in it, to remove the file.
create or replace function public.delete_trip_capsule(p_trip_id uuid, p_capsule_id uuid)
returns text
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_creator uuid;
  v_photo text;
begin
  if not public.has_trip_role(p_trip_id, 'viewer') then
    raise exception 'Trip not found' using errcode = 'P0002';
  end if;
  select c.created_by into v_creator from public.trip_capsules c where c.id = p_capsule_id and c.trip_id = p_trip_id for update;
  if not found then
    raise exception 'Capsule not found' using errcode = 'P0002';
  end if;
  if v_creator is distinct from (select auth.uid()) and not public.has_trip_role(p_trip_id, 'owner') then
    raise exception 'Not allowed' using errcode = '42501';
  end if;
  select n.photo_path into v_photo from public.capsule_notes n where n.capsule_id = p_capsule_id and n.user_id = (select auth.uid());
  delete from public.trip_capsules c where c.id = p_capsule_id;
  return v_photo;
end;
$$;

-- 3. Photos --------------------------------------------------------------------------------------

create or replace function public.is_sealed_capsule_photo(p_name text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.capsule_notes n join public.trip_capsules c on c.id = n.capsule_id
    where n.photo_path = p_name and not public.capsule_is_open(c.opens_on)
  );
$$;

create or replace function public.is_open_capsule_photo(p_name text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.capsule_notes n join public.trip_capsules c on c.id = n.capsule_id
    where n.photo_path = p_name and public.capsule_is_open(c.opens_on) and public.has_trip_role(c.trip_id, 'viewer')
  );
$$;

-- Restrictive: applies on top of every other read policy, so not even the uploader sees it early.
drop policy if exists "sealed capsule photos hidden" on storage.objects;
create policy "sealed capsule photos hidden" on storage.objects as restrictive for select to authenticated
  using (bucket_id <> 'trip-photos' or not public.is_sealed_capsule_photo(name));
drop policy if exists "opened capsule photos read" on storage.objects;
create policy "opened capsule photos read" on storage.objects for select to authenticated
  using (bucket_id = 'trip-photos' and public.is_open_capsule_photo(name));

-- 4. Who may call them ---------------------------------------------------------------------------

revoke execute on function
  public.list_trip_capsules(uuid), public.add_capsule_note(uuid, uuid, text, text),
  public.create_trip_capsule(uuid, text, date, text, text), public.remove_capsule_note(uuid, uuid),
  public.delete_trip_capsule(uuid, uuid), public.is_sealed_capsule_photo(text), public.is_open_capsule_photo(text)
  from public, anon;
grant execute on function
  public.list_trip_capsules(uuid), public.add_capsule_note(uuid, uuid, text, text),
  public.create_trip_capsule(uuid, text, date, text, text), public.remove_capsule_note(uuid, uuid),
  public.delete_trip_capsule(uuid, uuid), public.is_sealed_capsule_photo(text), public.is_open_capsule_photo(text)
  to authenticated;
