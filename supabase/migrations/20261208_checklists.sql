-- Packing and to-do lists for trips (ported from the Wanderly web backend).
--
-- A shared list is read by everyone in the trip and changed by the owner and editors; a viewer may
-- tick off items assigned to them. A personal list ("my suitcase") is only for the person who made
-- it, so viewers can have one too. Leaving a trip deletes your personal lists there and unassigns
-- your items on its shared lists.
--
-- Needs 20261204_trip_members.sql (has_trip_role). Run once in the Supabase SQL Editor (as the
-- postgres role). Safe to run again.

-- 1. Tables --------------------------------------------------------------------------------------

create table if not exists public.checklists (
  id uuid primary key default gen_random_uuid(),
  trip_id uuid not null references public.trips (id) on delete cascade,
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  title text not null check (char_length(title) between 1 and 100),
  kind text not null default 'packing' check (kind in ('packing', 'todo')),
  personal boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists checklists_trip_id_idx on public.checklists (trip_id);
comment on table public.checklists is 'Packing and to-do lists of a trip. personal = only user_id sees it.';

create table if not exists public.checklist_items (
  id uuid primary key default gen_random_uuid(),
  checklist_id uuid not null references public.checklists (id) on delete cascade,
  text text not null check (char_length(text) between 1 and 200),
  quantity integer not null default 1 check (quantity between 1 and 99),
  category text check (category is null or char_length(category) between 1 and 40),
  -- Who takes care of it (someone in the trip); a viewer may tick items assigned to them.
  assigned_to uuid references auth.users (id) on delete set null,
  checked boolean not null default false,
  checked_by uuid references auth.users (id) on delete set null,
  checked_at timestamptz,
  sort_order integer not null default 0,
  created_at timestamptz not null default now()
);
create index if not exists checklist_items_checklist_id_idx on public.checklist_items (checklist_id);

-- 2. Access helper -------------------------------------------------------------------------------
-- 'edit' or 'read' for the signed-in user, null when they cannot see the list. SECURITY DEFINER so
-- item policies can look at the list without running into the list's own policies.

create or replace function public.checklist_access(p_checklist_id uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select case
    when not public.has_trip_role(c.trip_id, 'viewer') then null
    when c.personal then case when c.user_id = (select auth.uid()) then 'edit' end
    when public.has_trip_role(c.trip_id, 'editor') then 'edit'
    else 'read'
  end
  from public.checklists c
  where c.id = p_checklist_id;
$$;
revoke execute on function public.checklist_access(uuid) from public, anon;
grant execute on function public.checklist_access(uuid) to authenticated;

-- 3. Row level security --------------------------------------------------------------------------

alter table public.checklists enable row level security;
alter table public.checklist_items enable row level security;
revoke all on public.checklists, public.checklist_items from anon;
grant select, insert, update, delete on public.checklists, public.checklist_items to authenticated;

drop policy if exists "members select" on public.checklists;
drop policy if exists "members insert" on public.checklists;
drop policy if exists "editors update" on public.checklists;
drop policy if exists "editors delete" on public.checklists;
create policy "members select" on public.checklists for select to authenticated
  using (public.has_trip_role(trip_id, 'viewer') and (not personal or user_id = (select auth.uid())));
-- Shared lists need an editor or the owner; anyone in the trip may make a personal list.
create policy "members insert" on public.checklists for insert to authenticated
  with check (user_id = (select auth.uid()) and public.has_trip_role(trip_id, case when personal then 'viewer' else 'editor' end));
create policy "editors update" on public.checklists for update to authenticated
  using (case when personal then user_id = (select auth.uid()) else public.has_trip_role(trip_id, 'editor') end)
  with check (case when personal then user_id = (select auth.uid()) else public.has_trip_role(trip_id, 'editor') end);
create policy "editors delete" on public.checklists for delete to authenticated
  using (case when personal then user_id = (select auth.uid()) else public.has_trip_role(trip_id, 'editor') end);

drop policy if exists "list readers select" on public.checklist_items;
drop policy if exists "list editors insert" on public.checklist_items;
drop policy if exists "list editors or assignee update" on public.checklist_items;
drop policy if exists "list editors delete" on public.checklist_items;
create policy "list readers select" on public.checklist_items for select to authenticated
  using (public.checklist_access(checklist_id) is not null);
create policy "list editors insert" on public.checklist_items for insert to authenticated
  with check (public.checklist_access(checklist_id) = 'edit');
-- The API only lets an assignee change `checked`.
create policy "list editors or assignee update" on public.checklist_items for update to authenticated
  using (public.checklist_access(checklist_id) = 'edit' or (assigned_to = (select auth.uid()) and public.checklist_access(checklist_id) = 'read'))
  with check (public.checklist_access(checklist_id) = 'edit' or (assigned_to = (select auth.uid()) and public.checklist_access(checklist_id) = 'read'));
create policy "list editors delete" on public.checklist_items for delete to authenticated
  using (public.checklist_access(checklist_id) = 'edit');

-- 4. Leaving a trip -------------------------------------------------------------------------------

create or replace function public.forget_trip_member_lists()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  delete from public.checklists c where c.trip_id = old.trip_id and c.user_id = old.user_id and c.personal;
  update public.checklist_items i set assigned_to = null
  from public.checklists c
  where c.id = i.checklist_id and c.trip_id = old.trip_id and i.assigned_to = old.user_id;
  return old;
end;
$$;
revoke execute on function public.forget_trip_member_lists() from public, anon, authenticated;

drop trigger if exists trip_members_forget_lists on public.trip_members;
create trigger trip_members_forget_lists after delete on public.trip_members
  for each row execute function public.forget_trip_member_lists();
