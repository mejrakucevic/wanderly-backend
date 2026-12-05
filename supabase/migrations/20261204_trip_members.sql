-- Trip sharing: members with roles and invite links (ported from the Wanderly web backend).
--
-- Roles: the trip's owner (trips.user_id) can do everything. An "editor" can also add, change and
-- delete plan items and expenses. A "viewer" can only read. Diary entries stay personal: each
-- member writes their own, and an entry is visible to the trip only when its author sets
-- visibility = 'trip'. People who are not in a trip cannot see it at all.
--
-- Run once in the Supabase SQL Editor (as the postgres role). Safe to run again: every step checks
-- whether it was already done. Existing rows and data are kept.

-- 1. Members and invite links ------------------------------------------------------------------

create table if not exists public.trip_members (
  trip_id uuid not null references public.trips (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  role text not null check (role in ('editor', 'viewer')),
  created_at timestamptz not null default now(),
  primary key (trip_id, user_id)
);
create index if not exists trip_members_user_id_idx on public.trip_members (user_id);
comment on table public.trip_members is 'People a trip is shared with. The owner is trips.user_id and has no row here.';

create table if not exists public.trip_invites (
  id uuid primary key default gen_random_uuid(),
  trip_id uuid not null references public.trips (id) on delete cascade,
  -- SHA-256 (hex) of the secret token in the link. The token itself is never stored.
  token_hash text not null unique check (token_hash ~ '^[a-f0-9]{64}$'),
  role text not null check (role in ('editor', 'viewer')),
  -- null: anyone with the link can join until it expires (e.g. a group chat link).
  max_uses integer check (max_uses is null or max_uses between 1 and 100),
  uses integer not null default 0 check (uses >= 0),
  expires_at timestamptz not null,
  created_by uuid not null default auth.uid() references auth.users (id) on delete cascade,
  created_at timestamptz not null default now()
);
create index if not exists trip_invites_trip_id_idx on public.trip_invites (trip_id);
comment on table public.trip_invites is 'Invite links to join a trip. Expired links are ignored; revoke a link by deleting it.';

-- 2. Diary visibility ---------------------------------------------------------------------------

alter table public.diary_entries add column if not exists visibility text not null default 'private';
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'diary_entries_visibility_check') then
    alter table public.diary_entries
      add constraint diary_entries_visibility_check check (visibility in ('private', 'trip'));
  end if;
end $$;
comment on column public.diary_entries.visibility is 'private: only the author. trip: every member of the trip.';

-- 3. Rows written by members --------------------------------------------------------------------
-- Plan items, expenses and diary entries had a two-column foreign key (trip_id, user_id) ->
-- trips (id, user_id), so every row had to belong to the trip owner. Members now write rows too
-- (user_id = who wrote it), so that key is replaced by a plain trip_id key. The access rules
-- below decide who may write to which trip.

do $$
declare
  fk record;
  tbl text;
begin
  for fk in
    select con.conname, rel.relname
    from pg_constraint con
    join pg_class rel on rel.oid = con.conrelid
    join pg_namespace nsp on nsp.oid = rel.relnamespace
    where nsp.nspname = 'public'
      and rel.relname in ('trip_activities', 'expenses', 'diary_entries')
      and con.contype = 'f'
      and con.confrelid = 'public.trips'::regclass
      and cardinality(con.conkey) = 2
  loop
    execute format('alter table public.%I drop constraint %I', fk.relname, fk.conname);
  end loop;

  foreach tbl in array array['trip_activities', 'expenses', 'diary_entries'] loop
    if not exists (
      select 1 from pg_constraint con
      where con.conrelid = format('public.%I', tbl)::regclass
        and con.contype = 'f'
        and con.confrelid = 'public.trips'::regclass
        and cardinality(con.conkey) = 1
    ) then
      execute format(
        'alter table public.%I add constraint %I foreign key (trip_id) references public.trips (id) on delete cascade',
        tbl, tbl || '_trip_id_fkey');
    end if;
  end loop;
end $$;

-- 4. Access helpers -----------------------------------------------------------------------------
-- SECURITY DEFINER so the policies can look at trips and trip_members without running into each
-- other's policies. They only ever answer for the signed-in user (auth.uid()).

create or replace function public.trip_role(p_trip_id uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select case
    when t.user_id = (select auth.uid()) then 'owner'
    else (select m.role from public.trip_members m where m.trip_id = t.id and m.user_id = (select auth.uid()))
  end
  from public.trips t
  where t.id = p_trip_id;
$$;
comment on function public.trip_role(uuid) is 'owner, editor or viewer for the signed-in user; null when they are not in the trip.';

create or replace function public.has_trip_role(p_trip_id uuid, p_minimum text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    case public.trip_role(p_trip_id) when 'owner' then 3 when 'editor' then 2 when 'viewer' then 1 end, 0
  ) >= case p_minimum when 'owner' then 3 when 'editor' then 2 else 1 end;
$$;

-- 5. Row level security -------------------------------------------------------------------------

alter table public.trip_members enable row level security;
alter table public.trip_invites enable row level security;
revoke all on public.trip_members, public.trip_invites from anon;
grant select, update, delete on public.trip_members to authenticated;
grant select, insert, delete on public.trip_invites to authenticated;

-- Trips: members can read; only the owner changes or deletes (the existing "own" policies).
-- The user_id check must stay in the policy: when a trip is created (insert ... returning), the
-- new row is not yet visible to has_trip_role(), so without it the owner could not create trips.
drop policy if exists "own select" on public.trips;
drop policy if exists "members select" on public.trips;
create policy "members select" on public.trips for select to authenticated
  using (user_id = (select auth.uid()) or public.has_trip_role(id, 'viewer'));

-- Plan items and expenses: every member reads, editors and the owner write.
do $$
declare
  tbl text;
begin
  foreach tbl in array array['trip_activities', 'expenses'] loop
    execute format('drop policy if exists "own select" on public.%I', tbl);
    execute format('drop policy if exists "own insert" on public.%I', tbl);
    execute format('drop policy if exists "own update" on public.%I', tbl);
    execute format('drop policy if exists "own delete" on public.%I', tbl);
    execute format('drop policy if exists "members select" on public.%I', tbl);
    execute format('drop policy if exists "editors insert" on public.%I', tbl);
    execute format('drop policy if exists "editors update" on public.%I', tbl);
    execute format('drop policy if exists "editors delete" on public.%I', tbl);
    execute format($p$create policy "members select" on public.%I for select to authenticated
      using (public.has_trip_role(trip_id, 'viewer'))$p$, tbl);
    execute format($p$create policy "editors insert" on public.%I for insert to authenticated
      with check (user_id = (select auth.uid()) and public.has_trip_role(trip_id, 'editor'))$p$, tbl);
    execute format($p$create policy "editors update" on public.%I for update to authenticated
      using (public.has_trip_role(trip_id, 'editor')) with check (public.has_trip_role(trip_id, 'editor'))$p$, tbl);
    execute format($p$create policy "editors delete" on public.%I for delete to authenticated
      using (public.has_trip_role(trip_id, 'editor'))$p$, tbl);
  end loop;
end $$;

-- Diary: your own entries, plus entries other members shared with the trip. Only the author
-- changes or deletes an entry, and it can only be written into a trip the author is in.
drop policy if exists "own select" on public.diary_entries;
drop policy if exists "own insert" on public.diary_entries;
drop policy if exists "own update" on public.diary_entries;
drop policy if exists "own delete" on public.diary_entries;
drop policy if exists "author or shared select" on public.diary_entries;
drop policy if exists "members insert" on public.diary_entries;
drop policy if exists "author update" on public.diary_entries;
drop policy if exists "author delete" on public.diary_entries;
create policy "author or shared select" on public.diary_entries for select to authenticated
  using (user_id = (select auth.uid()) or (visibility = 'trip' and public.has_trip_role(trip_id, 'viewer')));
create policy "members insert" on public.diary_entries for insert to authenticated
  with check (user_id = (select auth.uid()) and public.has_trip_role(trip_id, 'viewer'));
create policy "author update" on public.diary_entries for update to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()) and public.has_trip_role(trip_id, 'viewer'));
create policy "author delete" on public.diary_entries for delete to authenticated
  using (user_id = (select auth.uid()));

-- Members: everyone in the trip sees who is in it. The owner changes roles and removes people;
-- anyone can leave. Joining happens only through accept_trip_invite().
drop policy if exists "members select" on public.trip_members;
drop policy if exists "owner update" on public.trip_members;
drop policy if exists "owner or self delete" on public.trip_members;
create policy "members select" on public.trip_members for select to authenticated
  using (public.has_trip_role(trip_id, 'viewer'));
create policy "owner update" on public.trip_members for update to authenticated
  using (public.has_trip_role(trip_id, 'owner')) with check (public.has_trip_role(trip_id, 'owner'));
create policy "owner or self delete" on public.trip_members for delete to authenticated
  using (user_id = (select auth.uid()) or public.has_trip_role(trip_id, 'owner'));

-- Invites: only the owner creates, lists and revokes them.
drop policy if exists "owner select" on public.trip_invites;
drop policy if exists "owner insert" on public.trip_invites;
drop policy if exists "owner delete" on public.trip_invites;
create policy "owner select" on public.trip_invites for select to authenticated
  using (public.has_trip_role(trip_id, 'owner'));
create policy "owner insert" on public.trip_invites for insert to authenticated
  with check (created_by = (select auth.uid()) and public.has_trip_role(trip_id, 'owner'));
create policy "owner delete" on public.trip_invites for delete to authenticated
  using (public.has_trip_role(trip_id, 'owner'));

-- 6. Functions the API calls (RPC) --------------------------------------------------------------

-- Everyone in the trip with their email and role, owner first. Emails live in auth.users, which
-- clients cannot read, so this runs as the function owner after checking membership.
create or replace function public.list_trip_members(p_trip_id uuid)
returns table (user_id uuid, email text, role text, joined_at timestamptz)
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
begin
  if not public.has_trip_role(p_trip_id, 'viewer') then
    raise exception 'Trip not found.' using errcode = 'P0002';
  end if;
  return query
    select t.user_id, u.email::text, 'owner'::text, t.created_at
    from public.trips t left join auth.users u on u.id = t.user_id
    where t.id = p_trip_id
    union all
    select m.user_id, u.email::text, m.role, m.created_at
    from public.trip_members m left join auth.users u on u.id = m.user_id
    where m.trip_id = p_trip_id;
end;
$$;

-- What an invite page shows before joining: which trip and which role. Only for a usable link.
create or replace function public.preview_trip_invite(p_token_hash text)
returns table (trip_id uuid, title text, destination text, start_date date, end_date date, role text, expires_at timestamptz, already_member boolean)
language sql
stable
security definer
set search_path = ''
as $$
  select t.id, t.title, t.destination, t.start_date, t.end_date, i.role, i.expires_at, public.trip_role(t.id) is not null
  from public.trip_invites i
  join public.trips t on t.id = i.trip_id
  where i.token_hash = p_token_hash
    and i.expires_at > now()
    and (i.max_uses is null or i.uses < i.max_uses)
    and (select auth.uid()) is not null;
$$;

-- Joins the trip. Someone already in it keeps their role and does not use up the link.
-- The invite row is locked, so two people cannot both take the last use of a one-person link.
create or replace function public.accept_trip_invite(p_token_hash text)
returns table (trip_id uuid, role text)
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_user uuid := (select auth.uid());
  v_invite public.trip_invites%rowtype;
  v_role text;
begin
  if v_user is null then
    raise exception 'Sign in to join a trip.' using errcode = '42501';
  end if;
  select * into v_invite from public.trip_invites i
  where i.token_hash = p_token_hash and i.expires_at > now()
  for update;
  if not found then
    raise exception 'This invite link is invalid or has expired.' using errcode = 'P0002';
  end if;
  v_role := public.trip_role(v_invite.trip_id);
  if v_role is not null then
    return query select v_invite.trip_id, v_role; -- already in the trip
    return;
  end if;
  if v_invite.max_uses is not null and v_invite.uses >= v_invite.max_uses then
    raise exception 'This invite link is invalid or has expired.' using errcode = 'P0002';
  end if;
  insert into public.trip_members (trip_id, user_id, role) values (v_invite.trip_id, v_user, v_invite.role);
  update public.trip_invites set uses = uses + 1 where id = v_invite.id;
  return query select v_invite.trip_id, v_invite.role;
end;
$$;

revoke execute on function public.trip_role(uuid), public.has_trip_role(uuid, text), public.list_trip_members(uuid),
  public.preview_trip_invite(text), public.accept_trip_invite(text) from public, anon;
grant execute on function public.trip_role(uuid), public.has_trip_role(uuid, text), public.list_trip_members(uuid),
  public.preview_trip_invite(text), public.accept_trip_invite(text) to authenticated;
