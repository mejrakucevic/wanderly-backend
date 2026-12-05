-- Fix: creating a trip failed with "new row violates row-level security policy for table trips"
-- after 20261204_trip_members.sql.
--
-- POST /api/trips inserts the trip and reads it back (insert ... returning). Postgres then checks
-- the select policy on the new row. The "members select" policy only called has_trip_role(), which
-- looks the trip up in public.trips, but the row being inserted is not visible to that lookup yet,
-- so the owner was refused. The owner check now comes first, directly on the row.
--
-- Run once in the Supabase SQL Editor, only if 20261204_trip_members.sql was already run there
-- (the fixed 20261204 file already contains this policy). Safe to run again.

drop policy if exists "members select" on public.trips;
create policy "members select" on public.trips for select to authenticated
  using (user_id = (select auth.uid()) or public.has_trip_role(id, 'viewer'));
