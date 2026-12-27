-- What friends did in your trips lately, for the app's notifications: new diary entries (only those
-- shared with the trip), plan items, expenses and paybacks, people joining, and time capsules.
-- Your own changes are left out. Only trips you are in, only the last 14 days, at most 50 items,
-- and for each item only its kind, trip, title, who did it (their profile name, never an email) and
-- when. A SECURITY DEFINER function, because other people's profile names are not readable directly.
--
-- Needs 20261204_trip_members.sql, 20261211_share_links.sql (visibility "public"),
-- 20261212_group_expenses.sql (is_settlement) and 20261216_time_capsules.sql (trip_capsules).
-- Run once in the Supabase SQL Editor (as the postgres role). Safe to run again.

create or replace function public.recent_trip_activity(p_since timestamptz)
returns table (
  kind text, trip_id uuid, trip_title text, item_id uuid, title text,
  actor_id uuid, actor_name text, created_at timestamptz
)
language sql
stable
security definer
set search_path = ''
as $$
  with me as (
    select (select auth.uid()) as id
  ),
  my_trips as (
    select t.id, t.title from public.trips t join me on t.user_id = me.id
    union
    select t.id, t.title from public.trips t join public.trip_members m on m.trip_id = t.id join me on m.user_id = me.id
  ),
  since as (
    select greatest(coalesce(p_since, now() - interval '7 days'), now() - interval '14 days') as at
  ),
  events as (
    select 'entry'::text as kind, e.trip_id, e.id as item_id, e.title, e.user_id as actor_id, e.created_at
      from public.diary_entries e cross join since
      where e.visibility in ('trip', 'public') and e.created_at > since.at
    union all
    select 'plan', a.trip_id, a.id, a.title, a.user_id, a.created_at
      from public.trip_activities a cross join since
      where a.created_at > since.at
    union all
    select case when x.is_settlement then 'payback' else 'expense' end, x.trip_id, x.id, x.title, x.user_id, x.created_at
      from public.expenses x cross join since
      where x.created_at > since.at
    union all
    select 'member', m.trip_id, null::uuid, null::text, m.user_id, m.created_at
      from public.trip_members m cross join since
      where m.created_at > since.at
    union all
    select 'capsule', c.trip_id, c.id, c.title, c.created_by, c.created_at
      from public.trip_capsules c cross join since
      where c.created_at > since.at
  )
  select ev.kind, ev.trip_id, mt.title, ev.item_id, ev.title, ev.actor_id,
    coalesce(nullif(trim(p.full_name), ''), case when nullif(trim(p.username), '') is not null then '@' || trim(p.username) end, 'Someone in your trip'),
    ev.created_at
  from events ev
  join my_trips mt on mt.id = ev.trip_id
  cross join me
  left join public.profiles p on p.id = ev.actor_id
  where me.id is not null and ev.actor_id is distinct from me.id
  order by ev.created_at desc
  limit 50;
$$;
comment on function public.recent_trip_activity(timestamptz) is
  'What others did lately in the signed-in user''s trips (14 days at most, 50 items): kind, trip, title, who and when. Never emails or private entries.';

revoke execute on function public.recent_trip_activity(timestamptz) from public, anon;
grant execute on function public.recent_trip_activity(timestamptz) to authenticated;
